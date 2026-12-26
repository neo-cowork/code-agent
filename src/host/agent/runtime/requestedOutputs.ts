import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { Message } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata } from '../../../shared/contract/artifactBlob';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { isReadOnlyArtifactTool, SCRIPT_EXTENSIONS } from '../../../shared/contract/artifactRoleRegistry';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../shared/i18n/sessionTaskClosingCopy';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { findReadOnlyListedInputs } from './listedInputEvidence';
import { runTouchedPathValues } from './deliverableDiskCheck';
import type { RuntimeContext } from './runtimeContext';

import { analyzeRequestedOutputs, extractRawExternalPathTokens } from './requestedOutputParser';
import { asksForFile } from './fileWishes';
import { holdsOtherFiles } from './folderFiles';
import { filesOfOtherFormats, isChangedAsWell, isMaterialFor, isOnlyRead, NEAR, separateFileNames } from './gluedFileNames';
import { analyzeWrittenPaths } from './writtenPaths';
import { resolveStructuredDeliverableContract, type RequestedOutputs } from '../../task/requestedOutputSlots';
import { isCompletedTaskReport } from '../../session/backgroundSettlementHold';
import type { otherTasksOfRequest } from '../../task/otherTasksOfRequest';
import { backgroundWakeForSession } from '../../task/backgroundCompletionWakeScope';
import { expandTilde } from '../../tools/utils/resolveInputPath';

export { analyzeRequestedOutputs };

const CONTRACT_FORMAT_EXTENSION_GROUPS: Record<string, ReadonlySet<string>> = {
  image: new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']),
  png: new Set(['png']),
  jpg: new Set(['jpg', 'jpeg']),
  jpeg: new Set(['jpg', 'jpeg']),
  video: new Set(['mp4', 'mov', 'webm']),
  mp4: new Set(['mp4']),
  mov: new Set(['mov']),
  webm: new Set(['webm']),
  audio: new Set(['wav', 'mp3']),
  pptx: new Set(['pptx', 'ppt']),
  ppt: new Set(['pptx', 'ppt']),
  html: new Set(['html', 'htm']),
  htm: new Set(['html', 'htm']),
};

function normalizeContractComparablePath(filePath: string): string {
  const trimmed = filePath.trim();
  const expanded = trimmed === '~'
    ? os.homedir()
    : trimmed.startsWith('~/')
      ? join(os.homedir(), trimmed.slice(2))
      : trimmed;
  return expanded.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').normalize('NFC').toLowerCase();
}

function matchesContractPath(candidatePath: string, contractPath: string): boolean {
  const normalizedCandidate = normalizeContractComparablePath(candidatePath);
  const normalizedContract = normalizeContractComparablePath(contractPath);
  if (!normalizedCandidate || !normalizedContract) return false;
  if (normalizedCandidate === normalizedContract) return true;
  if (normalizedContract.includes('/') && normalizedCandidate.includes('/')) {
    return normalizedCandidate.endsWith(`/${normalizedContract}`)
      || normalizedContract.endsWith(`/${normalizedCandidate}`);
  }
  if (normalizedContract.includes('/')) {
    return basename(normalizedContract) === normalizedCandidate;
  }
  return basename(normalizedCandidate) === normalizedContract;
}

function formatMatchesFileExtension(format: string, filePath: string): boolean {
  const ext = extname(filePath).slice(1).toLowerCase();
  if (!ext) return false;
  const normalizedFormat = format.replace(/^\./, '').toLowerCase();
  const group = CONTRACT_FORMAT_EXTENSION_GROUPS[normalizedFormat];
  return group ? group.has(ext) : ext === normalizedFormat;
}

function canonicalContractFormat(rawFormat: string): string {
  const format = rawFormat.replace(/^\./, '').toLowerCase();
  if (format === 'png' || format === 'jpg' || format === 'jpeg' || format === 'webp' || format === 'gif' || format === 'svg') return 'image';
  if (format === 'mp4' || format === 'mov' || format === 'webm') return 'video';
  if (format === 'wav' || format === 'mp3') return 'audio';
  if (format === 'ppt') return 'pptx';
  if (format === 'htm') return 'html';
  return format;
}

export interface ResolvedRequestedOutputs {
  source: 'structured' | 'structured_with_fallback' | 'parser_fallback';
  allFiles: string[];
  targetFiles: string[];
  preservedInputs: string[];
  expectedFormats: string[];
  primaryExpectedFormat?: string;
  isReadOnlyVerification: boolean;
  hasNewOutputObligation: boolean;
  allDeliverablesNegated: boolean;
  parserAnalysis?: ReturnType<typeof analyzeRequestedOutputs>;
}

/**
 * 统一解析交付目标：优先消费结构化契约（`RequestedOutputs`），仅在缺失或存在匿名格式槽位时回落到保守文本解析。
 * - `scope: 'task'`（默认）：代表当前 run 自身的交付契约；`readOnly: true` 或全量具名 `outputs` 时完全短路，不再跑正则解析。
 * - `scope: 'user_request'`（前台唤醒续派）：`readOnly: true` 仅代表前置子任务只读，仍核查用户原话中除 `preservedInputs` 外是否还缺全新交付物。
 */
export function resolveRequestedOutputs(
  request: string,
  contract?: RequestedOutputs,
  options?: { scope?: 'task' | 'user_request' },
): ResolvedRequestedOutputs {
  if (!contract) {
    const analysis = analyzeRequestedOutputs(request);
    return {
      source: 'parser_fallback',
      allFiles: analysis.allFiles,
      targetFiles: analysis.targetFiles,
      preservedInputs: [...analysis.excludedFiles],
      expectedFormats: [],
      isReadOnlyVerification: analysis.isReadOnlyVerification,
      hasNewOutputObligation: analysis.hasNewOutputObligation,
      allDeliverablesNegated: analysis.allDeliverablesNegated,
      parserAnalysis: analysis,
    };
  }

  const view = resolveStructuredDeliverableContract(contract);
  const scope = options?.scope ?? 'task';

  if (view.readOnly) {
    if (scope === 'task') {
      return {
        source: 'structured',
        allFiles: view.preservedInputs,
        targetFiles: [],
        preservedInputs: view.preservedInputs,
        expectedFormats: [],
        isReadOnlyVerification: true,
        hasNewOutputObligation: false,
        allDeliverablesNegated: false,
      };
    }
    const analysis = analyzeRequestedOutputs(request);
    const remainingTargets = analysis.targetFiles.filter(
      (file) => !view.preservedInputs.some((input) => matchesContractPath(file, input)),
    );
    if (remainingTargets.length === 0) {
      return {
        source: 'structured',
        allFiles: [...new Set([...view.preservedInputs, ...analysis.allFiles])],
        targetFiles: [],
        preservedInputs: view.preservedInputs,
        expectedFormats: [],
        isReadOnlyVerification: true,
        hasNewOutputObligation: false,
        allDeliverablesNegated: analysis.allDeliverablesNegated,
        parserAnalysis: analysis,
      };
    }
    return {
      source: 'structured_with_fallback',
      allFiles: [...new Set([...remainingTargets, ...view.preservedInputs, ...analysis.allFiles])],
      targetFiles: remainingTargets,
      preservedInputs: view.preservedInputs,
      expectedFormats: [],
      isReadOnlyVerification: false,
      hasNewOutputObligation: true,
      allDeliverablesNegated: false,
      parserAnalysis: analysis,
    };
  }

  if (view.expectedOutputs.length > 0 && !view.hasUnnamedFormatSlot) {
    return {
      source: 'structured',
      allFiles: [...new Set([...view.expectedOutputs, ...view.preservedInputs])],
      targetFiles: view.expectedOutputs,
      preservedInputs: view.preservedInputs,
      expectedFormats: view.expectedFormats,
      primaryExpectedFormat: view.expectedFormats[0] ? canonicalContractFormat(view.expectedFormats[0]) : undefined,
      isReadOnlyVerification: false,
      hasNewOutputObligation: true,
      allDeliverablesNegated: false,
    };
  }

  const analysis = analyzeRequestedOutputs(request);
  const unnamedFormats = contract.outputs
    .filter((slot) => !slot.file)
    .map((slot) => slot.format.replace(/^\./, '').toLowerCase())
    .filter(Boolean);
  const extraTargets = analysis.targetFiles.filter((file) => {
    if (view.preservedInputs.some((input) => matchesContractPath(file, input))) return false;
    if (view.expectedOutputs.some((expected) => matchesContractPath(file, expected))) return false;
    return unnamedFormats.some((format) => formatMatchesFileExtension(format, file));
  });
  const targetFiles = [...view.expectedOutputs, ...extraTargets];
  return {
    source: 'structured_with_fallback',
    allFiles: [...new Set([...targetFiles, ...view.preservedInputs])],
    targetFiles,
    preservedInputs: view.preservedInputs,
    expectedFormats: view.expectedFormats,
    primaryExpectedFormat: view.expectedFormats[0] ? canonicalContractFormat(view.expectedFormats[0]) : undefined,
    isReadOnlyVerification: false,
    hasNewOutputObligation: true,
    allDeliverablesNegated: false,
    parserAnalysis: analysis,
  };
}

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
  /** 可选结构化交付契约；存在时优先消费，缺失时回落纯文本解析。 */
  requestedOutputs?: RequestedOutputs;
  /** 契约作用域：task（默认，当前 run 自身）或 user_request（前台唤醒续派检查整轮用户原请求）。 */
  contractScope?: 'task' | 'user_request';
}

function safeRealpath(filePath: string): string | undefined {
  try {
    return realpathSync(filePath).normalize('NFC');
  } catch {
    return undefined;
  }
}

function isWithinDirectory(candidatePath: string, rootDir: string): boolean {
  const normalizedRoot = rootDir.normalize('NFC');
  const normalizedCandidate = candidatePath.normalize('NFC');
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${sep}`);
}

/**
 * 提取请求文本中明确写出的、位于工作目录之外且真实存在的目标目录（如「输出到 /Users/.../记账/ 下」）。
 * 仅用于把显式外部目标目录拼成精确规范路径（resolve(externalDir, name)），
 * 绝不放宽工作目录内的跨子目录 basename 匹配（preview/absent.mp4 仍绝不能冒充根目录 absent.mp4）。
 */
function extractExplicitExternalRoots(request: string, resolvedRoot: string, realRoot: string | undefined): string[] {
  const rawTokens = extractRawExternalPathTokens(request);
  const dirs: string[] = [];
  const seen = new Set<string>();
  const tryAddDir = (dirPath: string) => {
    const resolvedDir = resolve(dirPath).normalize('NFC');
    if (seen.has(resolvedDir)) return;
    if (isWithinDirectory(resolvedDir, resolvedRoot)) return;
    const realDir = safeRealpath(resolvedDir);
    if (realRoot && realDir && isWithinDirectory(realDir, realRoot)) return;
    seen.add(resolvedDir);
    dirs.push(resolvedDir);
  };
  for (const raw of rawTokens) {
    const expanded = raw.startsWith('~/') || raw.startsWith('~\\')
      ? join(os.homedir(), raw.slice(2))
      : raw;
    const asWritten = expanded.replace(/[\\/]+$/, '');
    // "Save it in /some/folder." ends the sentence, not the folder name. The path as written wins if it exists.
    for (const candidate of new Set([asWritten, asWritten.replace(/[.,;:!?]+$/, '').replace(/[\\/]+$/, '')])) {
      if (!candidate) continue;
      try {
        const info = statSync(candidate);
        if (info.isDirectory()) tryAddDir(candidate);
        else if (info.isFile()) tryAddDir(dirname(candidate));
        break;
      } catch {
        // 忽略不存在的路径
      }
    }
  }
  return dirs;
}


/**
 * 识别只读验证类请求（同时满足禁止修改、存在验证意图且没有任何肯定子句要求新建/另存/导出/输出新文件）。
 * 交付收尾闸与前台唤醒续派共用此单一真源，防止只读验证被误判为缺件或续派制作。
 */
export function isReadOnlyVerificationRequest(text: string): boolean {
  return analyzeRequestedOutputs(text).isReadOnlyVerification;
}

export function namedDeliverableFiles(request: string): string[] {
  return analyzeRequestedOutputs(request).allFiles;
}

/**
 * 核对用户请求中明确点名的目标交付物在本轮是否缺失（仅在工作目录真实存在时核对）。
 * 本轮目标必须具备精确规范路径的本轮产出归属证据（producedPaths，或本轮执行过真实产出动作且 mtimeMs >= turnStartedAt）；
 * 严禁用裸 basename 跨目录冒充，绝不因目录里已有旧文件而误判为本轮已交付。
 */
export function findMissingRequestedOutputsOnDisk(
  request: string,
  workingDirectory: string | undefined,
  producedPaths: readonly string[] = [],
  options?: FindMissingRequestedOutputsOptions,
): string[] {
  if ((!request.trim() && !options?.requestedOutputs) || !workingDirectory?.trim()) return [];
  const resolved = resolveRequestedOutputs(request, options?.requestedOutputs, {
    scope: options?.contractScope ?? 'task',
  });
  if (resolved.isReadOnlyVerification) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const names = resolved.targetFiles;
  if (names.length === 0) return [];
  const resolvedRoot = resolve(workingDirectory).normalize('NFC');
  const realRoot = safeRealpath(resolvedRoot);
  const externalRoots = request.trim() ? extractExplicitExternalRoots(request, resolvedRoot, realRoot) : [];
  const targetRoots = [
    { resolved: resolvedRoot, real: realRoot },
    ...externalRoots.map((dir) => ({ resolved: dir, real: safeRealpath(dir) })),
  ];
  const producedResolved = new Set<string>();
  for (const p of producedPaths) {
    const resolvedPath = resolve(workingDirectory, p);
    try {
      const info = statSync(resolvedPath);
      if (info.isFile() && info.size > 0) {
        producedResolved.add(resolvedPath.normalize('NFC'));
        const realProduced = safeRealpath(resolvedPath);
        if (realProduced) producedResolved.add(realProduced);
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
  const untouched = new Set<string>();
  /** 本轮写过、但工具没报路径的文件（脚本改的）。 */
  const writtenUnreported: string[] = [];
  const turnStart = options?.turnStartedAt ?? 0;
  for (const name of names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS)) {
    const candidateFiles: Array<{ filePath: string; normalizedFile: string; realFilePath: string | undefined }> = [];
    const expandedAbsolute = name.startsWith('~/')
      ? resolve(os.homedir(), name.slice(2))
      : (isAbsolute(name) ? resolve(name) : undefined);
    if (expandedAbsolute) {
      candidateFiles.push({
        filePath: expandedAbsolute,
        normalizedFile: expandedAbsolute.normalize('NFC'),
        realFilePath: safeRealpath(expandedAbsolute),
      });
    } else {
      for (const root of targetRoots) {
        const filePath = resolve(root.resolved, name);
        if (!isWithinDirectory(filePath, root.resolved)) continue;
        candidateFiles.push({
          filePath,
          normalizedFile: filePath.normalize('NFC'),
          realFilePath: root.real ? resolve(root.real, name).normalize('NFC') : undefined,
        });
      }
    }
    if (candidateFiles.length === 0) {
      missing.push(name);
      continue;
    }
    if (
      candidateFiles.some(
        ({ normalizedFile, realFilePath }) =>
          producedResolved.has(normalizedFile)
          || (realFilePath !== undefined && producedResolved.has(realFilePath)),
      )
    ) {
      continue;
    }
    for (const { filePath, normalizedFile } of candidateFiles) {
      try {
        const info = statSync(filePath);
        if (!info.isFile() || info.size <= 0) continue;
        if (info.mtimeMs < turnStart) untouched.add(name);
        else if (allowFreshProducerDisk) writtenUnreported.push(normalizedFile);
      } catch {
        // 不在盘上
      }
    }
    if (!allowPreexisting && !allowFreshProducerDisk) {
      missing.push(name);
      continue;
    }
    const satisfiedOnDisk = candidateFiles.some(({ filePath }) => {
      try {
        const info = statSync(filePath);
        if (!info.isFile() || info.size <= 0) return false;
        if (!allowPreexisting && info.mtimeMs < (options?.turnStartedAt ?? Number.POSITIVE_INFINITY)) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    });
    if (!satisfiedOnDisk) {
      missing.push(name);
    }
  }
  // 交接时明说的产出不靠措辞豁免，哪怕同一份契约里还有没写文件名的产出。
  const contract = options?.requestedOutputs;
  const declared = contract ? resolveStructuredDeliverableContract(contract).expectedOutputs : [];
  const editedFormats = (contract?.outputs ?? []).filter((slot) => slot.edit && !slot.file).map((slot) => slot.format.replace(/^\./, '').toLowerCase()).filter(Boolean);
  const readOnly = findReadOnlyListedInputs({
    request, requestFiles: resolved.allFiles, missing, produced: [...producedResolved, ...writtenUnreported],
    isUntouchedExistingFile: (name) => untouched.has(name) && !declared.includes(name) && !editedFormats.some((format) => formatMatchesFileExtension(format, name)),
  });
  return missing.filter((name) => !readOnly.has(name));
}

/**
 * The files of the request that the task lists as its inputs. A name that is not the same path stands for one file
 * at most, and for a file in a folder only when that file is there to be read.
 */
function requestedFilesListedAsInputs(request: string, workingDirectory: string, inputs: readonly string[]): Set<string> {
  const named = namedDeliverableFiles(request);
  const locate = (file: string) => resolve(workingDirectory, expandTilde(file)).normalize('NFC');
  return new Set(inputs.flatMap((input) => {
    const samePath = named.filter((name) => locate(name) === locate(input));
    if (samePath.length > 0) return samePath;
    const alike = named.filter((name) => matchesContractPath(name, input));
    return alike.length === 1 && (basename(alike[0]) === alike[0] || existsSync(locate(alike[0]))) ? alike : [];
  }));
}

const isBareName = (file: string) => basename(file) === file;
const sameFileName = (file: string) => (other: string) => basename(other).normalize('NFC').toLowerCase() === basename(file).normalize('NFC').toLowerCase();

/**
 * The files a finished task still owes the user, under the names the user and the task's own list give them.
 * The session status and the "not verified" lines both follow this one answer.
 * - A path the user wrote out counts only at that exact place.
 * - For a bare name, the list says where the file belongs. Without a folder there, it is the one file of that name the
 *   task recorded, or else one of the other tasks of the same request (`siblingPaths`).
 * - A folder the user wrote out for that name counts instead. A file of another request (`otherRequestFiles`) does not.
 * - `separateFileNames` decides which name is meant. Folders described in words are not interpreted.
 */
export function undeliveredOutputs(
  userRequest: string,
  workingDirectory: string | undefined,
  producedPaths: readonly string[],
  input: { turnStartedAt: number; contract?: RequestedOutputs; hasProducingAction: boolean } & ReturnType<typeof otherTasksOfRequest>,
): string[] {
  if (!workingDirectory?.trim()) return [];
  const { turnStartedAt, contract, hasProducingAction, othersRunning, siblingPaths, otherRequestFiles } = input;
  const listed = contract ? resolveStructuredDeliverableContract(contract).expectedOutputs : [];
  // The strict check skips a project folder that is gone, but then its files are gone too.
  if (!safeRealpath(workingDirectory)) return [...new Set([...analyzeRequestedOutputs(userRequest).targetFiles, ...listed])];

  const locate = (file: string) => {
    const path = resolve(workingDirectory, expandTilde(file));
    return safeRealpath(path) ?? path.normalize('NFC');
  };
  const stat = (file: string) => {
    try {
      return statSync(locate(file));
    } catch {
      return undefined;
    }
  };
  const ownFiles = new Set([...producedPaths, ...siblingPaths].map(locate));
  /** Still as the task of another request left it, and no task of this request recorded it. */
  const isOfOtherRequest = (file: string) => {
    const path = locate(file);
    return !ownFiles.has(path) && otherRequestFiles.some((other) => locate(other.path) === path && Math.floor(stat(path)?.mtimeMs ?? Infinity) <= other.endedAt);
  };
  const isFresh = (file: string) => {
    const info = stat(file);
    return Boolean(info?.isFile() && info.size > 0 && info.mtimeMs >= turnStartedAt) && !isOfOtherRequest(file);
  };
  const inOwnWords = analyzeRequestedOutputs(userRequest);
  const asks = asksForFile(userRequest, inOwnWords.allFiles, (file) => Boolean(stat(file)?.isFile()) && !isFresh(file));
  if (!asks && !contract?.outputs.length) return [];
  // A file on both lists is one the task edits, so it is owed like any other output.
  const inputPaths = (contract?.inputs ?? []).filter((file) => !listed.some((output) => locate(output) === locate(file)));
  const isAmong = (files: readonly string[], file: string) => files.some(isBareName(file) ? sameFileName(file) : (other) => locate(other) === locate(file));
  const isOutput = (file: string) => isAmong([...listed, ...producedPaths, ...siblingPaths], file) || isFresh(file);
  const isKnown = (file: string) => isOutput(file) || isAmong(inputPaths, file) || Boolean(stat(file)?.isFile());
  const saved = [...listed, ...producedPaths, ...siblingPaths].filter(isFresh);
  // Not every tool records what it saves. A file that is there under the end of a written name counts as well.
  const hasSaved = saved.length > 0 || inOwnWords.allFiles.map((name) => name.slice(-NEAR)).some((name) => [...name].some((_, at) => isFresh(name.slice(at))));
  const hasDelivered = contract?.readOnly ? listed.length === 0 : hasSaved && listed.every((file) => saved.some(sameFileName(file)));
  const { request, targets } = separateFileNames(userRequest, { isOutput, isKnown, hasDelivered });
  const analysis = analyzeRequestedOutputs(request);
  const strictlyMissing = (requestedOutputs: RequestedOutputs) => [...new Set([
    ...findMissingRequestedOutputsOnDisk(request, workingDirectory, producedPaths, {
      turnStartedAt, hasProducingAction, requestedOutputs, contractScope: 'user_request',
    }),
    ...resolveStructuredDeliverableContract(requestedOutputs).expectedOutputs.filter(isOfOtherRequest),
  ])];

  const inputs = requestedFilesListedAsInputs(request, workingDirectory, inputPaths);
  const written = analyzeWrittenPaths(request);
  // The separated text can look like a mere check although the user's own words ask for a file.
  const named = analysis.isReadOnlyVerification && inOwnWords.isReadOnlyVerification ? [] : [...new Set([
    ...targets, ...analysis.targetFiles, ...filesOfOtherFormats(userRequest, { isOutput, isKnown }),
    // The parser reads "save X to …" as an input. The task's list and the folder behind it know better.
    ...[...analysis.excludedFiles].filter((name) => isBareName(name) && !analysis.targetFiles.some(sameFileName(name))
      && (listed.some(sameFileName(name)) || written.savedToFolder.includes(name) || isChangedAsWell(request, name))),
    // One that already exists is a file to read, unless the user asks to save it or the task saved something under its name.
    ...written.outsideOutputs.map(({ path, named }) => ({ file: locate(path), named }))
      .filter(({ file, named }) => named || !stat(file) || [...listed, ...producedPaths].some(sameFileName(file))).map(({ file }) => file),
  ])].filter((name) => !inputs.has(name) && !inputPaths.some((file) => locate(file) === name));
  const toSave = named.filter((name) => isOutput(name) || !stat(name)?.isFile());
  // The parser knows no .csv or .md. One that is there under the name the user gives is a file to save as well.
  const isNamed = (name: string) => request.includes(name) && !/[\w-]$/.test(request.slice(0, request.indexOf(name)));
  const others = [...new Set([...toSave, ...[...analysis.allFiles].filter(isOutput), ...saved.map((file) => basename(file)).filter(isNamed)])];
  // Old files are owed only when the request asks to change them. The new file may have no name there: 弄一份表给我.
  const asked = named.filter((name) => asks && (toSave.includes(name) || !((others.length === 0 && isOnlyRead(request, name, analysis))
    || isMaterialFor(request, name, others.length > 0 ? others : saved.map((file) => basename(file)), analysis))));

  const notOutputs = new Set([...inputPaths, ...[...analysis.excludedFiles].filter((name) => !isBareName(name))].map(locate));
  const knownInputs = [...inputPaths, ...[...analysis.excludedFiles].filter((name) => !asked.includes(name))];
  // "Save the totals in reports/ as X", "the sales are stored in data/": both can be a folder to read from. It is one
  // when an input is in it. With no input known elsewhere, or a wording that rather tells where files are, any file will do.
  const isReadFrom = (folder: string, unclear: 'to save' | 'to read') => (
    knownInputs.some((file) => isWithinDirectory(locate(file), locate(folder)) || existsSync(join(locate(folder), basename(file))))
    || ((unclear === 'to read' || !knownInputs.some(stat)) && holdsOtherFiles(locate(folder), (file) => asked.some(sameFileName(file))))
  );
  const folders = written.folders.map((folder) => ({
    ...folder,
    places: folder.places.filter((paths) => !paths.some((path) => stat(path)?.isFile() || (folder.unclear && isReadFrom(path, folder.unclear)))),
  })).filter(({ places }) => places.length > 0);
  // The project folder may itself be the one the user names.
  const isProjectFolder = (folder: string) => folder.replace(/\/+$/, '') === basename(resolve(workingDirectory));
  /** Undefined: the user wrote no folder for this file. */
  const isInItsFolders = (name: string): boolean | undefined => {
    const own = folders.filter(({ files }) => files?.some(sameFileName(name)));
    const wanted = own.length > 0 ? own : folders.filter(({ files }) => !files);
    if (wanted.length === 0) return undefined;
    const isIn = ({ places, files }: typeof wanted[number]) => {
      const holds = (paths: string[]) => paths.some((folder) => isFresh(join(locate(folder), name)) || (isProjectFolder(folder) && isFresh(name)));
      // One file for north/ and south/ goes to both. Two files may be meant for one each.
      return (files ?? asked).length === 1 ? places.every(holds) : places.some(holds);
    };
    const named = wanted.filter((folder) => folder.isNamedWithFile);
    return (named.length > 0 && named.every(isIn)) || wanted.some((folder) => !folder.isNamedWithFile && isIn(folder));
  };
  const isDelivered = (name: string): boolean => {
    // ./report.xlsx: written out as well, although the parser drops the dot.
    if (userRequest.includes(`./${name}`) && !userRequest.includes(`../${name}`)) return hasProducingAction && isFresh(name);
    if (isBareName(name) && asked.filter(sameFileName(name)).length === 1) {
      const isInPlace = isInItsFolders(name);
      if (isInPlace !== undefined) return hasProducingAction && isInPlace;
      const entries = listed.filter(sameFileName(name));
      const planned = entries.some((file) => !isBareName(file));
      const recorded = producedPaths.filter(sameFileName(name));
      const elsewhere = entries.length + recorded.length === 0 ? siblingPaths.filter(sameFileName(name)) : [];
      const candidates = [...new Set((planned ? entries : [...recorded, ...elsewhere]).map(locate))];
      if (hasProducingAction && candidates.length === 1 && !notOutputs.has(candidates[0]) && (planned || isFresh(candidates[0]))) {
        return isFresh(candidates[0]);
      }
    }
    return strictlyMissing({ outputs: [{ format: extname(name).slice(1), file: name }], inputs: [] }).length === 0;
  };

  // A list that names only a format takes the names from the request. Any file of that kind the task saved settles them.
  const isSettled = (name: string) => !listed.includes(name) && saved.some((file) => extname(file) === extname(name));
  const ownMissing = contract ? strictlyMissing(contract).filter((name) => !isSettled(name)) : [];
  // A bare name in the task's list stands for whatever the user asked for under that name, which is checked below.
  const undelivered = new Set(ownMissing.filter((name) => !isBareName(name) || !asked.some(sameFileName(name))));
  for (const name of asked) {
    const isOwnShare = ownMissing.includes(name) || (isBareName(name) && listed.some(sameFileName(name)));
    if ((contract && othersRunning && !isOwnShare) || isDelivered(name)) continue;
    undelivered.add(name);
    if (!isBareName(name)) continue;
    // The task may list the same file with a folder. Both names go missing together.
    listed.filter((file) => sameFileName(name)(file) && !asked.some((other) => other !== name && locate(other) === locate(file)))
      .forEach((file) => undelivered.add(file));
  }
  return [...undelivered];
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
function workspaceRelativeDirSegments(
  normalizedPath: string,
  workingDirectory?: string,
): string[] {
  const stripMacPrivate = (value: string) => value.replace(/^\/private(\/(?:tmp|var)(?:\/|$))/i, '$1');
  const clean = stripMacPrivate(normalizedPath);
  if (workingDirectory?.trim()) {
    const cleanRoot = stripMacPrivate(workingDirectory.replace(/\\/g, '/').trim()).replace(/\/+$/, '');
    if (cleanRoot) {
      const lowerClean = clean.toLowerCase();
      const lowerRoot = cleanRoot.toLowerCase();
      if (lowerClean === lowerRoot) return [];
      if (lowerClean.startsWith(`${lowerRoot}/`)) {
        const rel = clean.slice(cleanRoot.length + 1);
        return rel.split('/').filter(Boolean).slice(0, -1).map((segment) => segment.toLowerCase());
      }
    }
  }
  // 未提供 workingDirectory 时，绝不把系统临时根目录（/tmp/<work>/...、/var/folders/...）当作工作区内的过程子目录。
  if (/^\/(?:tmp|temp|var\/folders)\//i.test(clean)) {
    const rest = clean
      .replace(/^\/(?:tmp|temp)\/[^/]+\/?/i, '')
      .replace(/^\/var\/folders\/[^/]+\/[^/]+\/[^/]+\/[^/]+\/?/i, '');
    return rest.split('/').filter(Boolean).slice(0, -1).map((segment) => segment.toLowerCase());
  }
  const allSegments = clean.split('/').filter(Boolean);
  const dirs = allSegments.slice(0, -1).map((segment) => segment.toLowerCase());
  // 绝对路径第一段为系统根目录名（如 /tmp、/var），不按工作区过程目录判。
  if (clean.startsWith('/') && dirs.length > 0 && (dirs[0] === 'tmp' || dirs[0] === 'temp' || dirs[0] === 'private')) {
    return dirs.slice(1);
  }
  return dirs;
}

export function isSubstituteOrProcessFileForRequest(
  filePath: string,
  request: string | undefined,
  contract?: RequestedOutputs,
  workingDirectory?: string,
): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const fileName = segments.at(-1) ?? basename(filePath);
  const lowerName = fileName.toLowerCase();
  const ext = extname(lowerName);
  const stem = ext ? lowerName.slice(0, -ext.length) : lowerName;

  const normalizedLower = normalized.toLowerCase();
  const contractView = contract ? resolveStructuredDeliverableContract(contract) : undefined;
  if (contractView) {
    // 结构化契约显式点名的预期产出绝不降级；显式声明的保留输入绝不占正式交付区
    if (contractView.expectedOutputs.some((req) => matchesContractPath(normalized, req))) {
      return false;
    }
    if (contractView.preservedInputs.some((inp) => matchesContractPath(normalized, inp))) {
      return true;
    }
  }

  const requestedNames = contractView && contractView.expectedOutputs.length > 0 && !contractView.hasUnnamedFormatSlot
    ? contractView.expectedOutputs
    : request
      ? namedDeliverableFiles(request)
      : [];
  const requestedLower = new Set(requestedNames.map((name) => name.toLowerCase()));
  // 用户明确点名要这个文件本身时，绝不降级
  for (const req of requestedLower) {
    if (req.includes('/')) {
      if (normalizedLower === req || normalizedLower.endsWith(`/${req}`)) return false;
    } else if (lowerName === req) {
      return false;
    }
  }

  // 1. 过程/脚本/日志文件（未点名）
  if (SCRIPT_EXTENSIONS.has(ext) || PROCESS_SCRIPT_EXTRA_EXTENSIONS.has(ext)) return true;

  // 2. 位于检查/帧/渲染预览/草稿等中间目录下的文件（未点名；只看工作区相对子目录，不误伤 /tmp 下的工作区根）
  const dirSegments = workspaceRelativeDirSegments(normalized, workingDirectory);
  if (dirSegments.some((segment) => PROCESS_DIRECTORY_SEGMENTS.has(segment))) return true;

  // 3. 常见过程提纲 / 联系表 / 诊断报告文件（未点名）
  if (PROCESS_BASENAME_RE.test(lowerName)) return true;

  if (!request && !contractView) return false;

  // 4. 同名异格式替代稿：用户明确要 moon.png，模型却写了 moon.svg（且没要 moon.svg）
  for (const requested of requestedLower) {
    const reqBase = basename(requested);
    const reqExt = extname(reqBase);
    const reqStem = reqExt ? reqBase.slice(0, -reqExt.length) : reqBase;
    if (reqStem && reqStem === stem && reqExt !== ext) {
      return true;
    }
  }

  // 5. 演示稿导出中间 PDF：用户明确要求 .pptx 且未提 PDF，转换生成的 .pdf 属于过程文件
  if (ext === '.pdf') {
    if (contractView && contractView.expectedFormats.length > 0) {
      if (
        contractView.expectedFormats.some((format) => format === 'pptx' || format === 'ppt')
        && !contractView.expectedFormats.includes('pdf')
      ) {
        return true;
      }
    } else if (request && requestedNames.some((name) => /\.pptx?$/i.test(name)) && !/\bpdf\b/i.test(request)) {
      return true;
    }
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

export function isCompletedBackgroundWake(message: Pick<Message, 'role' | 'content' | 'metadata'>): boolean {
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
    const resolvedPath = resolve(ctx.workingDirectory, raw.trim());
    written.add(resolvedPath.normalize('NFC'));
    const realPath = safeRealpath(resolvedPath);
    if (realPath) written.add(realPath);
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

  return {
    written,
    hasProducingAction: written.size > 0 || hasProducingToolCall || hasBackgroundWake,
    turnStartedAt,
  };
}

/** When only the report broke off: exactly the files that also keep the session failed. */
function undeliveredByReportedTask(ctx: RuntimeContext): readonly string[] | undefined {
  return isCompletedTaskReport(ctx.sessionId) ? backgroundWakeForSession(ctx.sessionId)?.undelivered : undefined;
}

/** The same answer for the task's own last message. That message is all the user has when the report breaks off. */
function undeliveredByDelegatedRun(ctx: RuntimeContext, request: string, contract?: RequestedOutputs): readonly string[] | undefined {
  if (ctx.messages.findLast(({ role }) => role === 'user')?.metadata?.relayedInput?.source !== 'delegated-task') return undefined;
  const { written, hasProducingAction, turnStartedAt = Infinity } = collectCurrentTurnOutputAttribution(ctx);
  return undeliveredOutputs(request, ctx.workingDirectory, [...written], { turnStartedAt, contract, hasProducingAction, othersRunning: false, siblingPaths: [], otherRequestFiles: [] });
}

export async function stoppedFileSummary(
  ctx: RuntimeContext,
  request: string,
  english: boolean,
  reply = '',
  options?: { trustAttributedFreshDiskFiles?: boolean; requestedOutputs?: RequestedOutputs },
): Promise<string> {
  if (ctx.channelGuest || !ctx.workingDirectory) return '';
  const contract = options?.requestedOutputs ?? ctx.requestedOutputs;
  const resolved = resolveRequestedOutputs(request, contract);
  if (resolved.isReadOnlyVerification) return '';
  const trustFreshAttributed = options?.trustAttributedFreshDiskFiles === true;
  const undelivered = trustFreshAttributed ? undeliveredByDelegatedRun(ctx, request, contract) : undeliveredByReportedTask(ctx);
  // Names that are not from the list may still have the wording in front of them: 结果存为region-summary.xlsx.
  const names = resolved.source === 'structured' || !undelivered ? resolved.targetFiles : [...new Set(
    resolved.targetFiles.map((name) => (undelivered.includes(name) ? name : undelivered.find((file) => name.endsWith(file)) ?? name)),
  )];
  // The parser may also have taken a file for an input that the task still owes.
  if (resolved.source === 'parser_fallback') names.push(...(undelivered ?? []).filter((file) => !names.some(sameFileName(file))));
  if (names.length === 0) return '';
  const { written, hasProducingAction, turnStartedAt } = collectCurrentTurnOutputAttribution(ctx);
  const resolvedRoot = resolve(ctx.workingDirectory).normalize('NFC');
  const realRoot = safeRealpath(resolvedRoot);
  const lines = (await Promise.all(names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS).map(async name => {
    const file = resolve(ctx.workingDirectory, name);
    const unverified = english ? 'not verified' : '未核实';
    const normalizedFile = file.normalize('NFC');
    const realFile = realRoot ? resolve(realRoot, name).normalize('NFC') : undefined;
    const inWritten = written.has(normalizedFile) || (realFile !== undefined && written.has(realFile));
    const stat = await lstat(file).catch(() => undefined);
    const existsNonEmpty = Boolean(stat?.isFile() && stat.size > 0);
    const freshFromCurrentTurnProducer = trustFreshAttributed
      && existsNonEmpty
      && hasProducingAction
      && turnStartedAt !== undefined
      && (stat?.mtimeMs ?? 0) >= turnStartedAt;
    if (undelivered && !undelivered.includes(name) && !inWritten && !freshFromCurrentTurnProducer) return '';
    if (!isWithinDirectory(file, resolvedRoot)) return reply.includes(name + ' · ') ? '' : '- ' + name + ' · ' + unverified;
    if (trustFreshAttributed && existsNonEmpty && (inWritten || freshFromCurrentTurnProducer)) {
      // 仅在目标规范路径真实落盘非空且具备本轮归属证据（本轮写入账/产物路径，或本轮执行过真实生成工具/后台任务且 mtimeMs >= turnStartedAt）时确认交付
      if (reply.includes(name)) return '';
      return '- [' + name + '](!open:' + name + ')';
    }
    const alreadyCovered = reply.includes(name) && ((inWritten && existsNonEmpty) || reply.includes(name + ' · '));
    if (alreadyCovered) return '';
    if (!inWritten || !existsNonEmpty) return '- ' + name + ' · ' + unverified;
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
    contract?: RequestedOutputs;
    contractScope?: 'task' | 'user_request';
  },
): string {
  const resolved = resolveRequestedOutputs(request, options?.contract, {
    scope: options?.contractScope ?? 'task',
  });
  const files = resolved.isReadOnlyVerification ? [] : resolved.targetFiles;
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

function isReadOnlyMention(analysis: ReturnType<typeof analyzeRequestedOutputs>): boolean {
  if (analysis.isReadOnlyVerification) return true;
  const hasProduceVerb = /制作|生成|创建|做|导出|保存|另存|输出|交付|改稿|修订|修改|写|绘制|录制|裁剪|合成|\b(?:create|make|produce|generate|export|save|deliver|write|build|edit|revise|render|record|trim|draw)\b/i.test(analysis.maskedFullText);
  return !hasProduceVerb;
}

export async function failedOutputSummary(ctx: RuntimeContext): Promise<string> {
  if (!ctx.workingDirectory || ctx.channelGuest || ctx.unattendedTurn || !ctx.messages?.length) return '';
  const request = lastUserText(ctx);
  if (!request && !ctx.requestedOutputs) return '';
  const resolved = resolveRequestedOutputs(request, ctx.requestedOutputs);
  if (resolved.isReadOnlyVerification) return '';
  const isNothingAskedFor = resolved.targetFiles.length === 0
    || (resolved.source === 'parser_fallback' && resolved.parserAnalysis && isReadOnlyMention(resolved.parserAnalysis));
  if (isNothingAskedFor && !undeliveredByReportedTask(ctx)?.length) return '';
  const summary = (await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request))).trim();
  const wake = backgroundWakeForSession(ctx.sessionId);
  const turn = ctx.messages.slice(ctx.messages.findLastIndex(({ role }) => role === 'user') + 1);
  if (wake) wake.onlyHostWarned = Boolean(summary) && !turn.some(({ role, content }) => role === 'assistant' && content.trim());
  return summary;
}

export async function reconcileFinalOutputs(ctx: RuntimeContext, message: Message): Promise<void> {
  if (!message.content.trim() || !ctx.workingDirectory || ctx.channelGuest) return;
  const request = lastUserText(ctx);
  if (!request && !ctx.requestedOutputs) return;
  const resolved = resolveRequestedOutputs(request, ctx.requestedOutputs);
  if (resolved.isReadOnlyVerification) return;
  if (resolved.source === 'parser_fallback' && resolved.parserAnalysis && isReadOnlyMention(resolved.parserAnalysis)) return;
  const names = resolved.targetFiles;
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  if (names.length < 2 && missingOriginals.length === 0) return;
  const extra = await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request), message.content, { trustAttributedFreshDiskFiles: true });
  if (!extra) return;
  message.content += extra;
  if (message.contentParts?.length) message.contentParts = [...message.contentParts, { type: 'text', text: extra }];
  delete message.responsesOutput;
}
