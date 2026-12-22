import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { Message } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata } from '../../../shared/contract/artifactBlob';
import { statSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { isReadOnlyArtifactTool, SCRIPT_EXTENSIONS } from '../../../shared/contract/artifactRoleRegistry';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../shared/i18n/sessionTaskClosingCopy';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { runTouchedPathValues } from './deliverableDiskCheck';
import type { RuntimeContext } from './runtimeContext';

const DELIVERABLE_NAME_RE = /(?<![\p{L}\p{N}_./\\-])[\p{L}\p{N}_-]+\.(?:mp4|mov|webm|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip)\b/giu;
const REVISION_REQUEST_RE = /改稿|修订|二稿|新版|另存|保留原|原件不变|原稿不变|不改原|不要改原|v2\b|revise|revision|keep\s+originals?|without\s+modifying\s+the\s+original/i;
const DELIVERABLE_PRODUCING_TOOLS: ReadonlySet<string> = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'append', 'append_file', 'multiedit',
  'bash', 'notebookedit', 'notebook_edit',
  'ppt_generate', 'docx_generate', 'excel_generate', 'pdf_generate', 'chart_generate',
  'excelautomate', 'pdfautomate', 'docedit',
  'image_generate', 'qrcode_generate', 'mermaid_export', 'text_to_speech', 'image_process',
  'proposecanvasops', 'proposeslidesops', 'proposevideoops',
]);
const FAILED_WAKE_PROMPT_RE = /^后台任务 [^\n]* 已失败，结果摘要：/u;
const PROCESS_SCRIPT_EXTRA_EXTENSIONS: ReadonlySet<string> = new Set([
  '.swift', '.rb', '.go', '.rs', '.c', '.cc', '.cpp', '.h', '.java',
  '.ps1', '.bat', '.cmd', '.command', '.applescript', '.scpt', '.log',
]);
const PROCESS_DIRECTORY_SEGMENTS: ReadonlySet<string> = new Set([
  'inspection', 'inspections', 'frames', 'keyframes', 'renders', 'render',
  'preview', 'previews', 'check', 'checks', 'debug', 'scratch', 'tmp', 'temp',
  'slides_preview', 'theme-samples', 'contact-sheets', 'ocr', 'ocr-up',
]);
const PROCESS_BASENAME_RE = /^(?:outline\.md|slides\.json|prompts\.json|.*contact[-_]?sheet.*\.(?:png|jpe?g|webp))$/i;

export interface FindMissingRequestedOutputsOptions {
  /** 本轮请求起始时间戳（ms）；盘上文件未进 producedPaths 时必须 mtimeMs >= turnStartedAt 才可归属本轮。 */
  turnStartedAt?: number;
  /** 仅当本轮实际执行过真实产出动作（Bash/生成工具/已完成后台任务）时为 true。 */
  hasProducingAction?: boolean;
  /** 显式允许核对历史轮次已存在原件（如多轮改稿的 prior-turn originals）；绝不用于本轮新产物。 */
  allowPreexistingOnDisk?: boolean;
}

export function namedDeliverableFiles(request: string): string[] {
  return [...new Set(request.match(DELIVERABLE_NAME_RE) ?? [])];
}

function isInputReferenceInRequest(request: string, filename: string): boolean {
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 明确要求不要覆盖/不修改/保留原样的文件，必为输入文件而非待新生成的产物
  const preserveBefore = new RegExp(`(?:不要覆盖|不覆盖|勿覆盖|不要修改|不修改|不要改动|不改动|原样保留|保留原(?:件|稿)?|do\\s+not\\s+(?:overwrite|modify|edit)|keep|preserve)\\s*[\`"'「『(（]?${escaped}`, 'iu');
  const preserveAfter = new RegExp(`${escaped}[\`"'」』)）]?\\s*(?:不变|未修改|保持不变|原样保留|unchanged)`, 'iu');
  if (preserveBefore.test(request) || preserveAfter.test(request)) return true;

  // 紧跟在「原片/原件/原文件/源文件/素材/附件/工作目录中的/对照」或「把/将/从/convert/from ... 转成/into」后的源文件名，视为输入而非待生成产物
  const inputCue = new RegExp(`(?:原片|原件|原文件|源文件|源素材|素材|附件|输入文件|已有|现有|工作目录(?:中|里)?的|当前目录(?:中|里)?的|把|将|从|读取|检查|分析|基于|根据|existing|source|original|attachment|attached|in\\s+the\\s+working\\s+directory|convert|turn|transform|from|read|inspect|based\\s+on|using)\\s*[\`"'「『(（]?${escaped}`, 'iu');
  const redirectAfter = new RegExp(`${escaped}[\`"'」』)）]?\\s*(?:转成|转为|转换成|转换为|做成|导出成|导出为|改成|另存为|into|to)\\b`, 'iu');
  const outputCue = new RegExp(`(?:生成|制作|输出|导出|交付|另存为?|保存为|写入|做成|产出|create|make|produce|generate|export|save|deliver|into|as)\\s*(?:一份|一个|一张|一段|a|an|the)?\\s*[\`"'「『(（]?${escaped}`, 'iu');
  if (redirectAfter.test(request)) return true;
  return inputCue.test(request) && !outputCue.test(request);
}

/**
 * 核对用户请求中明确点名的目标交付物在本轮是否缺失（仅在工作目录真实存在时核对）。
 * 本轮目标必须具备本轮产出归属证据（producedPaths，或本轮执行过真实产出动作且 mtimeMs >= turnStartedAt）；
 * 绝不因目录里已有旧文件而误判为本轮已交付。
 */
export function findMissingRequestedOutputsOnDisk(
  request: string,
  workingDirectory: string | undefined,
  producedPaths: readonly string[] = [],
  options?: FindMissingRequestedOutputsOptions,
): string[] {
  if (!request.trim() || !workingDirectory?.trim()) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  if (names.length === 0) return [];
  const producedBasenames = new Set<string>();
  const producedResolved = new Set<string>();
  for (const p of producedPaths) {
    const resolvedPath = resolve(workingDirectory, p);
    try {
      const info = statSync(resolvedPath);
      if (info.isFile() && info.size > 0) {
        producedResolved.add(resolvedPath.normalize('NFC'));
        producedBasenames.add(basename(resolvedPath).normalize('NFC').toLowerCase());
      }
    } catch {
      // ignore missing produced path
    }
  }
  const allowPreexisting = options?.allowPreexistingOnDisk === true;
  const allowFreshProducerDisk = options?.hasProducingAction === true
    && typeof options.turnStartedAt === 'number'
    && Number.isFinite(options.turnStartedAt)
    && options.turnStartedAt > 0;
  const missing: string[] = [];
  for (const name of names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS)) {
    const filePath = resolve(workingDirectory, name);
    if (
      producedResolved.has(filePath.normalize('NFC'))
      || producedBasenames.has(name.normalize('NFC').toLowerCase())
    ) {
      continue;
    }
    if (!allowPreexisting && !allowFreshProducerDisk) {
      missing.push(name);
      continue;
    }
    try {
      const info = statSync(filePath);
      if (!info.isFile() || info.size <= 0) {
        missing.push(name);
      } else if (!allowPreexisting && info.mtimeMs < (options?.turnStartedAt ?? Number.POSITIVE_INFINITY)) {
        missing.push(name);
      }
    } catch {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * 多轮改稿场景（NEO-086）：当本轮要求修订/保留原件时，检查此前轮次用户明确请求的原稿是否也在盘上齐全。
 */
function findMissingPriorTurnOriginals(
  messages: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility'>[],
  workingDirectory: string | undefined,
  currentRequest: string,
): string[] {
  if (!workingDirectory?.trim() || !REVISION_REQUEST_RE.test(currentRequest)) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const currentNames = new Set(namedDeliverableFiles(currentRequest).map((name) => name.toLowerCase()));
  const priorVisibleUsers = messages
    .filter((message) => message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && typeof message.content === 'string')
    .map((message) => extractUserRequest(message.content).trim())
    .filter((text) => text && text !== currentRequest.trim());
  if (priorVisibleUsers.length === 0) return [];
  const missing = new Set<string>();
  for (const priorText of priorVisibleUsers) {
    for (const name of findMissingRequestedOutputsOnDisk(priorText, workingDirectory, [], { allowPreexistingOnDisk: true })) {
      if (!currentNames.has(name.toLowerCase())) missing.add(name);
    }
  }
  return [...missing];
}

/**
 * 判别一个落盘文件相对于用户原始请求是否属于过程脚本、检查目录产物或同名异格式替代稿（NEO-090 / NEO-062 / NEO-088）。
 * 被判为 true 时，宿主侧应将其降级为 `role: 'material'`，避免占据正式交付区。
 */
export function isSubstituteOrProcessFileForRequest(filePath: string, request: string | undefined): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const fileName = segments.at(-1) ?? basename(filePath);
  const lowerName = fileName.toLowerCase();
  const ext = extname(lowerName);
  const stem = ext ? lowerName.slice(0, -ext.length) : lowerName;

  const requestedNames = request ? namedDeliverableFiles(request) : [];
  const requestedLower = new Set(requestedNames.map((name) => name.toLowerCase()));
  // 用户明确点名要这个文件本身时，绝不降级
  if (requestedLower.has(lowerName)) return false;

  // 1. 过程/脚本/日志文件（未点名）
  if (SCRIPT_EXTENSIONS.has(ext) || PROCESS_SCRIPT_EXTRA_EXTENSIONS.has(ext)) return true;

  // 2. 位于检查/帧/渲染预览/草稿等中间目录下的文件（未点名）
  const dirSegments = segments.slice(0, -1).map((segment) => segment.toLowerCase());
  if (dirSegments.some((segment) => PROCESS_DIRECTORY_SEGMENTS.has(segment))) return true;

  // 3. 常见过程提纲 / 联系表 / 诊断报告文件（未点名）
  if (PROCESS_BASENAME_RE.test(lowerName)) return true;

  if (!request) return false;

  // 4. 同名异格式替代稿：用户明确要 moon.png，模型却写了 moon.svg（且没要 moon.svg）
  for (const requested of requestedLower) {
    const reqExt = extname(requested);
    const reqStem = reqExt ? requested.slice(0, -reqExt.length) : requested;
    if (reqStem && reqStem === stem && reqExt !== ext) {
      return true;
    }
  }

  // 5. 演示稿导出中间 PDF：用户明确要求 .pptx 且未提 PDF，转换生成的 .pdf 属于过程文件
  if (ext === '.pdf' && requestedNames.some((name) => /\.pptx?$/i.test(name)) && !/\bpdf\b/i.test(request)) {
    return true;
  }

  return false;
}

function lastRealUserIndex(
  messages: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility' | 'timestamp' | 'metadata'>[],
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (
      message.role === 'user'
      && !message.isMeta
      && message.visibility !== 'rewound'
      && typeof message.content === 'string'
      && !isBackgroundWakeMessage(message)
    ) {
      return i;
    }
  }
  return -1;
}

function isCompletedBackgroundWake(message: Pick<Message, 'role' | 'content' | 'metadata'>): boolean {
  if (message.role !== 'user') return false;
  const isWake = isBackgroundWakeMessage(message) || message.metadata?.relayedInput?.source === 'background-wake';
  if (!isWake) return false;
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  if (!content || FAILED_WAKE_PROMPT_RE.test(content)) return false;
  const unverifiedLeads = Object.values(SESSION_TASK_UNVERIFIED_REPORT_LEAD);
  return !unverifiedLeads.some((lead) => content.includes(lead));
}

function collectCurrentTurnOutputAttribution(ctx: RuntimeContext): {
  written: Set<string>;
  writtenBasenames: Set<string>;
  hasProducingAction: boolean;
  turnStartedAt: number | undefined;
} {
  const messages = ctx.messages ?? [];
  const userIndex = lastRealUserIndex(messages);
  const turnMessages = userIndex >= 0 ? messages.slice(userIndex) : messages;
  const userTimestamp = userIndex >= 0 ? messages[userIndex]?.timestamp : undefined;
  const ctxTurnStart = ctx.turn?.turnStartTime;
  const turnStartedAt = typeof userTimestamp === 'number' && Number.isFinite(userTimestamp) && userTimestamp > 0
    ? userTimestamp
    : typeof ctxTurnStart === 'number' && Number.isFinite(ctxTurnStart) && ctxTurnStart > 0
      ? ctxTurnStart
      : undefined;

  const written = new Set<string>();
  const addWritten = (raw: unknown) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    written.add(resolve(ctx.workingDirectory, raw.trim()).normalize('NFC'));
  };

  for (const file of runTouchedPathValues(messages, ctx.nudgeManager, [], true)) {
    addWritten(file);
  }
  if (turnStartedAt !== undefined && typeof ctx.nudgeManager?.getModifiedFilesSince === 'function') {
    for (const file of ctx.nudgeManager.getModifiedFilesSince(turnStartedAt)) {
      addWritten(file);
    }
  }

  const toolNamesById = new Map<string, string>();
  for (const message of turnMessages) {
    for (const call of message.toolCalls ?? []) {
      toolNamesById.set(call.id, call.name.toLowerCase());
    }
  }

  let hasProducingToolCall = false;
  let hasBackgroundWake = false;
  for (let i = 0; i < turnMessages.length; i++) {
    const message = turnMessages[i];
    if (i > 0 && isCompletedBackgroundWake(message)) {
      hasBackgroundWake = true;
    }
    for (const call of message.toolCalls ?? []) {
      if (DELIVERABLE_PRODUCING_TOOLS.has(call.name.toLowerCase())) {
        hasProducingToolCall = true;
      }
    }
    for (const result of message.toolResults ?? []) {
      if (!result.success) continue;
      const toolName = toolNamesById.get(result.toolCallId);
      if (toolName && DELIVERABLE_PRODUCING_TOOLS.has(toolName)) {
        hasProducingToolCall = true;
      }
      if (Array.isArray(result.metadata?.changedFiles)) result.metadata.changedFiles.forEach(addWritten);
      addWritten(result.outputPath);
      addWritten(result.metadata?.outputPath);
      if (toolName && DELIVERABLE_PRODUCING_TOOLS.has(toolName)) {
        addWritten(result.metadata?.filePath);
      }
      if (!isReadOnlyArtifactTool(toolName)) {
        for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
          if (!isReadOnlyArtifactTool(artifact.sourceTool)) {
            addWritten(artifact.path);
          }
        }
      }
    }
    if (message.role !== 'user' && Array.isArray(message.artifacts)) {
      for (const artifact of message.artifacts) {
        const candidatePath = (artifact as { path?: unknown }).path;
        addWritten(candidatePath);
      }
    }
  }

  const writtenBasenames = new Set<string>();
  for (const resolvedPath of written) {
    try {
      const info = statSync(resolvedPath);
      if (info.isFile() && info.size > 0) {
        writtenBasenames.add(basename(resolvedPath).normalize('NFC').toLowerCase());
      }
    } catch {
      // ignore non-existent written path
    }
  }

  return {
    written,
    writtenBasenames,
    hasProducingAction: written.size > 0 || hasProducingToolCall || hasBackgroundWake,
    turnStartedAt,
  };
}

export async function stoppedFileSummary(
  ctx: RuntimeContext,
  request: string,
  english: boolean,
  reply = '',
  options?: { trustAttributedFreshDiskFiles?: boolean },
): Promise<string> {
  if (ctx.channelGuest || !ctx.workingDirectory) return '';
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  if (names.length === 0) return '';
  const { written, writtenBasenames, hasProducingAction, turnStartedAt } = collectCurrentTurnOutputAttribution(ctx);
  const trustFreshAttributed = options?.trustAttributedFreshDiskFiles === true;
  const lines = (await Promise.all(names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS).map(async name => {
    const file = resolve(ctx.workingDirectory, name);
    const normalizedFile = file.normalize('NFC');
    const unverified = english ? 'not verified' : '未核实';
    const stat = await lstat(file).catch(() => undefined);
    const existsNonEmpty = Boolean(stat?.isFile() && stat.size > 0);
    const inWritten = written.has(normalizedFile) || writtenBasenames.has(name.normalize('NFC').toLowerCase());
    const freshFromCurrentTurnProducer = trustFreshAttributed
      && existsNonEmpty
      && hasProducingAction
      && turnStartedAt !== undefined
      && (stat?.mtimeMs ?? 0) >= turnStartedAt;
    if (trustFreshAttributed && (inWritten || freshFromCurrentTurnProducer) && (existsNonEmpty || writtenBasenames.has(name.normalize('NFC').toLowerCase()))) {
      // 仅在具备本轮真实写入归属证据（本轮写入账/产物路径，或本轮执行过真实生成工具/后台任务且 mtimeMs >= turnStartedAt）时确认交付
      if (reply.includes(name)) return '';
      return '- [' + name + '](!open:' + name + ')';
    }
    const alreadyCovered = reply.includes(name) && (inWritten || reply.includes(name + ' · '));
    if (alreadyCovered) return '';
    if (!inWritten) return '- ' + name + ' · ' + unverified;
    if (!existsNonEmpty && !writtenBasenames.has(name.normalize('NFC').toLowerCase())) return '- ' + name + ' · ' + unverified;
    return '- [' + name + '](!open:' + name + ') · ' + (english ? 'written, checks incomplete' : '已写入，未完成检查');
  }))).filter(Boolean);
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  for (const orig of missingOriginals) {
    if (!reply.includes(orig)) {
      lines.push('- ' + orig + ' · ' + (english ? 'earlier-turn original missing' : '首版原件缺失'));
    }
  }
  if (/附上|附带|随附/.test(request) && /对照|对比/.test(request)) {
    const normalized = (text: string) => text.replace(/\s+/g, '').toUpperCase();
    for (const label of ['原网页', '原PPTX']) {
      if (normalized(request).includes(label) && !normalized(reply).includes(label)) {
        lines.push('- ' + label + ' · 未核实');
      }
    }
  }
  if (!lines.length) return '';
  return '\n\n' + lines.join('\n');
}

export function requestedOutputs(
  request: string,
  options?: {
    workingDirectory?: string;
    messages?: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility'>[];
  },
): string {
  const files = namedDeliverableFiles(request);
  const missingOriginals = options?.messages
    ? findMissingPriorTurnOriginals(options.messages, options.workingDirectory, request)
    : [];
  const parts: string[] = [];
  if (files.length >= 2) {
    parts.push(
      'Reconcile the entire user request, including prior turns and any interrupted work. '
      + 'For each requested output (including originals requested for comparison), report a verified link or explicitly say missing, failed or pending. '
      + 'Do not count inputs, process scripts, or substitute formats as completed outputs. Check these filenames from the request: '
      + files.join(', ') + '.',
    );
  }
  if (missingOriginals.length > 0) {
    parts.push(
      'Earlier-turn originals missing on disk: ' + missingOriginals.join(', ') + '. '
      + 'Preserve any existing original files unchanged, and either produce or explicitly report these missing earlier-turn originals.',
    );
  }
  return parts.length ? '\n' + parts.join('\n') : '';
}

export function lastUserText(ctx: RuntimeContext): string {
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const message = ctx.messages[i];
    if (message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && typeof message.content === 'string') return extractUserRequest(message.content);
  }
  return '';
}

function isReadOnlyMention(request: string): boolean {
  const hasProduceVerb = /制作|生成|创建|做|导出|保存|另存|输出|交付|改稿|修订|修改|写|绘制|录制|裁剪|合成|\b(?:create|make|produce|generate|export|save|deliver|write|build|edit|revise|render|record|trim|draw)\b/i.test(request);
  return !hasProduceVerb;
}

export async function failedOutputSummary(ctx: RuntimeContext): Promise<string> {
  if (!ctx.workingDirectory || ctx.channelGuest || ctx.unattendedTurn || !ctx.messages?.length) return '';
  const request = lastUserText(ctx);
  if (!request || isReadOnlyMention(request)) return '';
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  if (names.length < 1) return '';
  return (await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request))).trim();
}

export async function reconcileFinalOutputs(ctx: RuntimeContext, message: Message): Promise<void> {
  if (!message.content.trim() || !ctx.workingDirectory || ctx.channelGuest) return;
  const request = lastUserText(ctx);
  if (!request || isReadOnlyMention(request)) return;
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  if (names.length < 2 && missingOriginals.length === 0) return;
  const extra = await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request), message.content, { trustAttributedFreshDiskFiles: true });
  if (!extra) return;
  message.content += extra;
  if (message.contentParts?.length) message.contentParts = [...message.contentParts, { type: 'text', text: extra }];
  delete message.responsesOutput;
}
