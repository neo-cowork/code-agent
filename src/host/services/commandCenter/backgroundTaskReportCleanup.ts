import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeliverableArtifact } from '../../../shared/contract/artifactRoleRegistry';
import type { NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import { isSubstituteOrProcessFileForRequest } from '../../agent/runtime/requestedOutputs';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';
import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { delegatedOriginalUserRequest, isDelegatedTaskPrompt } from './delegationGuidance';

const FILE_ACTION_HREF_RE = /^!(open|preview)(?:([:?])(.*))?$/;
const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const USER_STEER_SUFFIX_RE = /\n\n(?:改道要求|补充要求)：([\s\S]*)$/;
const NEGATED_SCREENSHOT_RE = /(?:不要|不用|无需|不必|别)\s*(?:截图|截屏|截一?[张个份幅下]|留证)|\b(?:no|without|do\s+not\s+(?:take|keep|save|include)|don't\s+(?:take|keep|save|include))(?:\s+(?:any|a))?\s+(?:screenshots?|screen\s*shots?|screen\s*captures?|screencaps?|evidence)\b/giu;
const SCREENSHOT_OR_EVIDENCE_REQUEST_RE = /截图|截屏|截一?[张个份幅下]|留证|留存[^\n，。,.；;]{0,8}(?:图|证)|\b(?:screenshots?|screen\s*shots?|screen\s*captures?|screencaps?|evidence)\b/iu;

const SCREENSHOT_SOURCE_TOOLS = new Set([
  'browser',
  'browser_action',
  'browser_navigate',
  'screenshot',
  'screenshot_page',
  'computer',
  'computer_use',
  'gui_agent',
]);
const DEDICATED_SCREENSHOT_TOOLS = new Set(['screenshot', 'screenshot_page']);
const SCREENSHOT_SOURCE_KEYS = new Set(['path', 'screenshotPath', 'screenshot_path', 'imagePath']);
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

const unrequestedScreenshotRuns = new Set<string>();
const originalUserRequestsByRunId = new Map<string, string>();
const userSteerInstructionsByTaskId = new Map<string, string[]>();

function setBackgroundRunScreenshotDemotion(runId: string, demoteScreenshots: boolean): void {
  if (!runId) return;
  if (demoteScreenshots) unrequestedScreenshotRuns.add(runId);
  else unrequestedScreenshotRuns.delete(runId);
}

export function clearAllBackgroundRunScreenshotDemotions(): void {
  unrequestedScreenshotRuns.clear();
  userSteerInstructionsByTaskId.clear();
  originalUserRequestsByRunId.clear();
}

export function getBackgroundRunOriginalUserRequest(runId: string | undefined): string | undefined {
  return runId ? originalUserRequestsByRunId.get(runId) : undefined;
}

export function shouldDemoteBackgroundRunScreenshots(runId: string | undefined): boolean {
  return Boolean(runId && unrequestedScreenshotRuns.has(runId));
}

function decodeActionPath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseActionHref(href: string): { action: 'open' | 'preview'; target: string | null } | null {
  const match = href.match(FILE_ACTION_HREF_RE);
  if (!match) return null;
  const action = match[1] as 'open' | 'preview';
  const separator = match[2];
  const payload = match[3] ?? '';
  if (separator === '?') {
    return { action, target: new URLSearchParams(payload.replace(/\+/g, '%2B')).get('path') };
  }
  if (separator === ':') {
    return { action, target: decodeActionPath(payload) };
  }
  return { action, target: null };
}

function findBalancedActionClose(source: string, openParenPos: number): number | undefined {
  if (source[openParenPos] !== '(' || source[openParenPos + 1] !== '!') return undefined;
  const prefix = source.slice(openParenPos + 2, openParenPos + 11);
  if (!/^(?:open|preview)(?:[:?)]|$)/.test(prefix)) return undefined;
  return findLinkClose(source, openParenPos);
}

function findLinkClose(source: string, openParenPos: number): number | undefined {
  let depth = 1;
  for (let pos = openParenPos + 1; pos < source.length; pos += 1) {
    const ch = source[pos];
    if (/[\r\n]/.test(ch) || (source[openParenPos + 1] === '!' && /[<>`]/.test(ch))) return undefined;
    if (ch === '\\' && /[()\\]/.test(source[pos + 1] ?? '')) {
      pos += 1;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return pos;
    }
  }
  return undefined;
}

function plainTextFromMarkdownLabel(raw: string): string {
  return raw
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/\\([\\[\]()*_`])/g, '$1')
    .trim();
}

function resolveExistingFilePath(candidate: string, workingDirectory?: string): string | null {
  let target = candidate.trim();
  if (!target || /[\0\r\n]/.test(target) || HTTP_URL_RE.test(target)) return null;
  if (/^file:\/\//i.test(target)) {
    try {
      target = fileURLToPath(target);
    } catch {
      return null;
    }
  }
  const pathsToCheck: string[] = [];
  if (path.isAbsolute(target)) {
    pathsToCheck.push(target);
  } else if (workingDirectory?.trim()) {
    pathsToCheck.push(path.resolve(workingDirectory, target));
  }
  for (const resolved of pathsToCheck) {
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch {
      // Not an existing regular file.
    }
  }
  return null;
}

function formatUrlReplacement(displayLabel: string, plainLabel: string, url: string): string {
  const cleanUrl = url.trim();
  if (!plainLabel || plainLabel === cleanUrl || plainLabel.includes(cleanUrl)) {
    return displayLabel.trim() || cleanUrl;
  }
  return `${displayLabel} (${cleanUrl})`;
}

function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/([[\]\\])/g, '\\$1');
}

function shortenReportPaths(text: string, workingDirectory?: string): string {
  const cwd = workingDirectory && path.isAbsolute(workingDirectory) ? workingDirectory.replace(/[\\/]+$/, '') : '';
  const roots = [cwd, os.homedir()].filter(root => root && text.includes(root));
  if (!roots.length) return text;

  const alternatives = roots.map(root => root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  // Require a start of token and a complete directory segment. Consume the separator only for children.
  const tokenStart = /(?<![\w./\\~%-])/;
  const segmentEnd = /([/\\]|(?=$|[\s"'`\])>,;:，。；、）」】*]|\.(?:\s|$)))/;
  const prefix = new RegExp(`${tokenStart.source}(${alternatives})${segmentEnd.source}`, 'g');
  const shorten = (value: string) => value.replace(prefix, (_, root, separator) =>
    root === cwd ? (separator ? '' : '.') : '~' + separator);

  // Link destinations can contain spaces and nested parentheses. Only rewrite the visible parts.
  let start = 0;
  let result = '';
  for (let pos = text.indexOf(']('); pos !== -1; pos = text.indexOf('](', pos + 1)) {
    const end = findLinkClose(text, pos + 1);
    if (end === undefined) continue;
    result += shorten(text.slice(start, pos)) + text.slice(pos, end + 1);
    start = end + 1;
    pos = end;
  }
  return result + shorten(text.slice(start));
}

// A label-only link would otherwise lose its destination when its absolute label is shortened.
function fileActionSuffix(original: string, action: string, candidate: string): string {
  if (original !== `(!${action})` || !path.isAbsolute(candidate)) return original;
  return `(!${action}:${encodeURI(candidate).replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
}

/** The link to show for a host-authored action; undefined unwraps the link to plain text. */
type KeepActionLink = (link: string) => string | undefined;

function normalizeProseSegment(
  segment: string,
  workingDirectory: string | undefined,
  allowFileLinks: boolean,
  keepActionLink?: KeepActionLink,
): string {
  if (!segment.includes('(!')) return shortenReportPaths(segment, workingDirectory);

  let out = '';
  let index = 0;

  while (index < segment.length) {
    // 1. Markdown link `[label](!open...)` / `[label](!preview...)` (not image `![...]`)
    if (segment[index] === '[' && segment[index - 1] !== '!') {
      let closeBracket = -1;
      for (let pos = index + 1; pos < segment.length; pos += 1) {
        if (segment[pos] === '\n' || segment[pos] === '\r') break;
        if (segment[pos] === '\\') {
          pos += 1;
          continue;
        }
        if (segment[pos] === '[') break;
        if (segment[pos] === ']') {
          closeBracket = pos;
          break;
        }
      }
      if (closeBracket !== -1 && segment[closeBracket + 1] === '(') {
        const action = /^\(!(?:send|add|ticket)\)/.exec(segment.slice(closeBracket + 1));
        if (action) {
          const link = segment.slice(index, closeBracket + 1 + action[0].length);
          out += keepActionLink?.(link) ?? plainTextFromMarkdownLabel(segment.slice(index + 1, closeBracket));
          index = closeBracket + 1 + action[0].length;
          continue;
        }
        const closeParen = findBalancedActionClose(segment, closeBracket + 1);
        if (closeParen !== undefined) {
          const rawLabel = segment.slice(index + 1, closeBracket);
          const rawHref = segment.slice(closeBracket + 2, closeParen).replace(/\\([()\\])/g, '$1');
          const parsed = parseActionHref(rawHref);
          if (parsed) {
            const plainLabel = plainTextFromMarkdownLabel(rawLabel);
            const candidate = (parsed.target?.trim() || plainLabel).trim();
            if (HTTP_URL_RE.test(candidate)) {
              out += formatUrlReplacement(rawLabel || candidate, plainLabel, candidate);
            } else if (allowFileLinks && resolveExistingFilePath(candidate, workingDirectory)) {
              out += segment.slice(index, closeBracket + 1)
                + fileActionSuffix(segment.slice(closeBracket + 1, closeParen + 1), parsed.action, candidate);
            } else {
              out += rawLabel || plainLabel;
            }
            index = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 2. Inline code span `` `...` `` — if immediately followed by `(!open...)`, normalize; otherwise keep literal code intact.
    if (segment[index] === '`') {
      let ticks = 1;
      while (segment[index + ticks] === '`') ticks += 1;
      const fence = '`'.repeat(ticks);
      const closeCode = segment.indexOf(fence, index + ticks);
      if (closeCode !== -1) {
        const afterCode = closeCode + ticks;
        const codeValue = segment.slice(index + ticks, closeCode);
        if (!/[\r\n]/.test(codeValue) && segment[index - 1] !== '!' && segment[afterCode] === '(') {
          const closeParen = findBalancedActionClose(segment, afterCode);
          if (closeParen !== undefined) {
            const rawHref = segment.slice(afterCode + 1, closeParen).replace(/\\([()\\])/g, '$1');
            const parsed = parseActionHref(rawHref);
            if (parsed) {
              const candidate = (parsed.target?.trim() || codeValue.trim()).trim();
              if (HTTP_URL_RE.test(candidate)) {
                out += formatUrlReplacement(codeValue.trim() || candidate, codeValue.trim(), candidate);
              } else if (allowFileLinks && resolveExistingFilePath(candidate, workingDirectory)) {
                out += `[${escapeMarkdownLinkLabel(codeValue)}]${fileActionSuffix(segment.slice(afterCode, closeParen + 1), parsed.action, candidate)}`;
              } else {
                out += codeValue;
              }
              index = closeParen + 1;
              continue;
            }
          }
        }
        out += segment.slice(index, afterCode);
        index = afterCode;
        continue;
      }
    }

    // 3. Bare `(!open...)` / `(!preview...)` attached to prose or URL (e.g. `填写时(!open)`, `report.md(!open)`)
    if (segment[index] === '(' && segment[index + 1] === '!') {
      const closeParen = findBalancedActionClose(segment, index);
      if (closeParen !== undefined) {
        const rawHref = segment.slice(index + 1, closeParen).replace(/\\([()\\])/g, '$1');
        const parsed = parseActionHref(rawHref);
        if (parsed) {
          const tokenMatch = /([^\s,，。；;：:、!！?？()（）[\]【】"'「」『』<>]+)$/.exec(out);
          const precedingToken = tokenMatch?.[1] ?? '';
          const candidate = (parsed.target?.trim() || precedingToken).trim();
          if (HTTP_URL_RE.test(candidate)) {
            if (precedingToken) out = out.slice(0, out.length - precedingToken.length);
            out += formatUrlReplacement(precedingToken || candidate, precedingToken, candidate);
          } else if (allowFileLinks && resolveExistingFilePath(candidate, workingDirectory)) {
            const label = precedingToken || path.basename(candidate);
            if (precedingToken) out = out.slice(0, out.length - precedingToken.length);
            out += `[${escapeMarkdownLinkLabel(label)}]${fileActionSuffix(segment.slice(index, closeParen + 1), parsed.action, candidate)}`;
          } else if (!precedingToken && out.endsWith(' ') && /^[,，。；;：:、.!！?？)\]}]/.test(segment.slice(closeParen + 1))) {
            out = out.slice(0, -1);
          }
          index = closeParen + 1;
          continue;
        }
      }
    }

    out += segment[index];
    index += 1;
  }

  return shortenReportPaths(out, workingDirectory);
}

function transformOutsideFencedCode(
  text: string | undefined,
  workingDirectory: string | undefined,
  allowFileLinks: boolean,
  keepActionLink?: KeepActionLink,
): string | undefined {
  if (!text) return text;
  return text
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g)
    .map((part, idx) => (idx % 2 === 1 ? part : normalizeProseSegment(part, workingDirectory, allowFileLinks, keepActionLink)))
    .join('');
}

/**
 * Shorten visible paths and flatten action choices in a background task's report before it enters chat:
 * real files stay clickable links, page/URL references become plain text or URLs, non-file labels drop `(!open)`.
 */
export function normalizeBackgroundTaskReportText(
  text: string | undefined,
  workingDirectory?: string,
  keepActionLink?: KeepActionLink,
): string | undefined {
  return transformOutsideFencedCode(text, workingDirectory, true, keepActionLink);
}

const HAN_RE = /\p{Script=Han}/u;

function withoutFileName(text: string, name: string): string {
  const stem = name.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  return text.split(name).join(' ').split(stem || name).join(' ');
}

/**
 * A wake report reads in one language. The model sometimes writes the report in English and still labels a file link in
 * Chinese (`[打开 notes.md](!open:notes.md)`): the system prompt says to localize labels and it picks the UI or
 * saved-preference language. Wording in the wake notice lowers the rate but does not remove it (1 in 50 real runs).
 * When nothing else in the reply is Chinese, relabel such a link with the file's own name, the form host-built links use.
 * Chinese file names are left alone, and a reply that has Chinese prose is returned unchanged.
 */
export function relabelChineseFileLinksInNonChineseReply(text: string | undefined): string | undefined {
  if (!text || !text.includes('](!') || !HAN_RE.test(text)) return text;
  const parts = text.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g);
  const links: Array<{ part: number; labelStart: number; labelEnd: number; label: string; name: string }> = [];
  let prose = '';
  parts.forEach((part, partIndex) => {
    if (partIndex % 2 === 1) return;
    let index = 0;
    while (index < part.length) {
      if (part[index] === '`') {
        let ticks = 1;
        while (part[index + ticks] === '`') ticks += 1;
        const closeCode = part.indexOf('`'.repeat(ticks), index + ticks);
        if (closeCode !== -1) {
          index = closeCode + ticks;
          continue;
        }
      }
      if (part[index] === '[' && part[index - 1] !== '!') {
        const closeBracket = part.slice(index + 1).search(/(?<!\\)[\]\n\r[]/) + index + 1;
        if (closeBracket > index && part[closeBracket] === ']' && part[closeBracket + 1] === '(') {
          const closeParen = findBalancedActionClose(part, closeBracket + 1);
          const parsed = closeParen === undefined
            ? null
            : parseActionHref(part.slice(closeBracket + 2, closeParen).replace(/\\([()\\])/g, '$1'));
          const name = parsed?.target?.trim().split(/[\\/]/).filter(Boolean).pop();
          if (closeParen !== undefined && name) {
            links.push({ part: partIndex, labelStart: index + 1, labelEnd: closeBracket, label: part.slice(index + 1, closeBracket), name });
            index = closeParen + 1;
            continue;
          }
        }
      }
      prose += part[index];
      index += 1;
    }
    prose += '\n';
  });
  const proseWithoutNames = links.reduce((rest, link) => withoutFileName(rest, link.name), prose);
  if (HAN_RE.test(proseWithoutNames) || !/[A-Za-z]{2}/.test(proseWithoutNames)) return text;
  for (const link of links.reverse()) {
    if (!HAN_RE.test(withoutFileName(plainTextFromMarkdownLabel(link.label), link.name))) continue;
    const part = parts[link.part];
    parts[link.part] = part.slice(0, link.labelStart) + escapeMarkdownLinkLabel(link.name) + part.slice(link.labelEnd);
  }
  return parts.join('');
}

/** Plain-text surfaces (240-char ledger summary, task_status output) never render markdown links, so strip all `!open`/`!preview` syntax. */
export function stripInlineFileActionsForPlainText(text: string | undefined): string | undefined {
  return transformOutsideFencedCode(text, undefined, false);
}

function extractOriginalUserRequest(task: {
  id?: string;
  prompt: string;
  options?: { browserShellDetourUserPrompt?: string };
}): string {
  const parts: string[] = [];
  if (typeof task.options?.browserShellDetourUserPrompt === 'string' && task.options.browserShellDetourUserPrompt.trim()) {
    parts.push(task.options.browserShellDetourUserPrompt.trim());
  }
  if (isDelegatedTaskPrompt(task.prompt)) {
    const originalRequest = delegatedOriginalUserRequest(task.prompt);
    if (originalRequest) parts.push(originalRequest);
    const steerMatch = USER_STEER_SUFFIX_RE.exec(task.prompt);
    if (steerMatch?.[1]?.trim()) parts.push(steerMatch[1].trim());
  } else if (!parts.length && task.prompt.trim()) {
    parts.push(task.prompt.trim());
  }
  const extraSteers = task.id ? userSteerInstructionsByTaskId.get(task.id) : undefined;
  if (extraSteers?.length) parts.push(...extraSteers);
  return parts.join('\n');
}

function shouldKeepBackgroundTaskScreenshots(task: {
  id?: string;
  prompt: string;
  options?: { browserShellDetourUserPrompt?: string };
}): boolean {
  const userRequest = extractOriginalUserRequest(task);
  if (!userRequest) return false;
  const scrubbed = userRequest.replace(NEGATED_SCREENSHOT_RE, ' ');
  return SCREENSHOT_OR_EVIDENCE_REQUEST_RE.test(scrubbed);
}

export function syncBackgroundTaskScreenshotPolicy(
  task: { id: string; prompt: string; options?: { browserShellDetourUserPrompt?: string } },
  userInstruction?: string,
): void {
  if (userInstruction?.trim()) {
    const existing = userSteerInstructionsByTaskId.get(task.id) ?? [];
    existing.push(userInstruction.trim());
    userSteerInstructionsByTaskId.set(task.id, existing);
  }
  originalUserRequestsByRunId.set(task.id, extractOriginalUserRequest(task));
  setBackgroundRunScreenshotDemotion(task.id, !shouldKeepBackgroundTaskScreenshots(task));
}

export function collectBackgroundTaskDeliverables(
  artifacts: readonly NormalizedToolArtifactMeta[] | undefined,
  task: { id?: string; prompt: string; options?: { browserShellDetourUserPrompt?: string; requestedOutputs?: RequestedOutputs } },
): NormalizedToolArtifactMeta[] {
  return filterBackgroundTaskDeliverables(
    artifacts,
    shouldKeepBackgroundTaskScreenshots(task),
    extractOriginalUserRequest(task),
    task.options?.requestedOutputs,
  );
}

export function prepareSettledBackgroundTaskReport(
  task: {
    id: string;
    prompt: string;
    options?: { browserShellDetourUserPrompt?: string; requestedOutputs?: RequestedOutputs };
    workspaceScope?: { primaryRoot?: string };
    rawDetail?: string;
    conclusion?: string;
  },
  detail: string | undefined,
  modelNote: string | undefined,
  artifacts: readonly NormalizedToolArtifactMeta[] | undefined,
): {
  detail: string | undefined;
  plainDetail: string | undefined;
  modelNote: string | undefined;
  artifacts: NormalizedToolArtifactMeta[];
} {
  unrequestedScreenshotRuns.delete(task.id);
  originalUserRequestsByRunId.delete(task.id);
  const keepArtifacts = collectBackgroundTaskDeliverables(artifacts, task);
  userSteerInstructionsByTaskId.delete(task.id);
  const workingDirectory = task.workspaceScope?.primaryRoot;
  const normalizedDetail = normalizeBackgroundTaskReportText(detail, workingDirectory);
  task.rawDetail = normalizeBackgroundTaskReportText(task.rawDetail, workingDirectory);
  task.conclusion = normalizeBackgroundTaskReportText(task.conclusion, workingDirectory);
  return {
    detail: normalizedDetail,
    plainDetail: stripInlineFileActionsForPlainText(normalizedDetail),
    modelNote: normalizeBackgroundTaskReportText(modelNote, workingDirectory),
    artifacts: keepArtifacts,
  };
}

export function projectSettledBackgroundOutputRefs(
  task: { id: string; updatedAt: number },
  artifacts: readonly NormalizedToolArtifactMeta[],
): void {
  const ledger = getBackgroundTaskLedger();
  artifacts.forEach((artifact, index) => {
    ledger.addOutputRef({
      id: `${task.id}:output:${index + 1}`,
      taskId: task.id,
      type: artifact.path ? 'file' : 'url',
      label: artifact.label,
      path: artifact.path,
      uri: artifact.url,
      mimeType: artifact.mimeType,
      size: artifact.sizeBytes,
      createdAt: task.updatedAt,
      metadata: {
        artifactId: artifact.artifactId,
        kind: artifact.kind,
        role: artifact.role,
        sourceTool: artifact.sourceTool,
        sha256: artifact.sha256,
      },
    });
  });
}

export function isBrowserOrComputerScreenshotArtifact(artifact: {
  kind?: string;
  sourceTool?: string;
  label?: string;
  name?: string;
  path?: string;
  metadata?: Record<string, unknown>;
}): boolean {
  const legacyBrowser = artifact.metadata?.legacyBrowserArtifact;
  if (legacyBrowser && typeof legacyBrowser === 'object' && (legacyBrowser as { kind?: unknown }).kind === 'download') {
    return false;
  }
  const fileRef = artifact.path || artifact.name || artifact.label || '';
  const isImage = artifact.kind === 'image' || IMAGE_EXT_RE.test(fileRef);
  if (!isImage) return false;

  const tool = (artifact.sourceTool ?? '').trim().toLowerCase();
  if (DEDICATED_SCREENSHOT_TOOLS.has(tool)) return true;
  if (SCREENSHOT_SOURCE_TOOLS.has(tool)) {
    const sourceKey = typeof artifact.metadata?.sourceKey === 'string' ? artifact.metadata.sourceKey : '';
    const autoPersisted = artifact.metadata?.autoPersisted === true;
    const base = path.basename(fileRef);
    if (
      !sourceKey
      || SCREENSHOT_SOURCE_KEYS.has(sourceKey)
      || autoPersisted
      || /^screenshot[_-]/i.test(base)
      || /[\\/](?:tool-)?screenshots[\\/]/i.test(artifact.path ?? '')
    ) {
      return true;
    }
  }
  return /^screenshot[_-]/i.test(path.basename(fileRef))
    && /[\\/](?:tool-)?screenshots[\\/]/i.test(artifact.path ?? '');
}

function filterBackgroundTaskDeliverables<
  T extends {
    kind: string;
    role?: string;
    sourceTool?: string;
    label?: string;
    name?: string;
    path?: string;
    metadata?: Record<string, unknown>;
  },
>(
  artifacts: readonly T[] | undefined,
  keepScreenshots: boolean,
  originalUserRequest?: string,
  requestedOutputs?: RequestedOutputs,
): T[] {
  if (!artifacts?.length) return [];
  const adjusted = artifacts.map((artifact) => {
    if (!keepScreenshots && isBrowserOrComputerScreenshotArtifact(artifact)) {
      return { ...artifact, role: 'material' };
    }
    const fileRef = artifact.path || artifact.name || artifact.label;
    if (fileRef && isSubstituteOrProcessFileForRequest(fileRef, originalUserRequest, requestedOutputs)) {
      return { ...artifact, role: 'material' };
    }
    return artifact;
  });
  return adjusted.filter((artifact) => isDeliverableArtifact(artifact));
}
