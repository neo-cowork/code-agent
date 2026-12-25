// ============================================================================
// 本轮命令输出与最终回复里报告的、盘上核对过的本轮新文件
// （N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// 交付物收尾核对以前只认三处「本轮写过」的账：outputPath / changedFiles / nudge 修改账。
// Bash/脚本写出的文件三处都没有（修改账只记工作目录内），于是明明写出了 Excel，还被追加
// 「文件本轮没有生成」。这里补第四处来源，判据是盘上事实而不是模型声明：
//   · 命令输出（Bash / Process / task_output）里报告的文件；
//   · 最终回复里链接到的文件。
// 两者都经 commandProducedFiles 核对文件存在、非空及本轮时间。
// 收尾核对和 Bash 沿用成品发现规则，最终回复挂卡还可纳入工作区内的过程材料。
// ============================================================================

import { realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Message, ToolResult } from '../../../shared/contract';
import { isReadOnlyArtifactTool, resolveWrittenFileArtifactRole } from '../../../shared/contract/artifactRoleRegistry';
import type { ToolArtifact } from '../../../shared/contract/artifactBlob';
import { collectToolArtifactsFromMetadata } from '../../../shared/contract/artifactBlob';
import { createFileArtifact } from '../../tools/artifacts/artifactMeta';
import {
  collectReportedFilesOnDisk,
  isCommandOutputTool,
} from '../../tools/artifacts/commandProducedFiles';
import { canonicalizeWorkspacePath } from '../../runtime/workspaceScope';
import { isUnlistedInSnapshot, type RunStartFileEvidence, type RunStartPathProbeState, type WorkspaceSnapshot } from '../workspaceSnapshot';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { currentMessages } from './documentEvidenceBoundary';
import { contractFormatExtensions, isSubstituteOrProcessFileForRequest } from './requestedOutputs';
import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('DeliverableDiskCheck');
/** Linux ext4/overlayfs coarse timer tick tolerance (< 190ms pre-request guard, >= 4-20ms kernel jiffy). */
const FS_MTIME_COARSE_TOLERANCE_MS = 50;

interface ProducedFileInput {
  messages: readonly Message[];
  workingDirectory: string;
}

function toolNamesById(messages: readonly Message[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
  }
  return names;
}

/** 库里还原出来的旧行可能没有配对的调用：退回结果自带 artifact 的 sourceTool。 */
function artifactSourceTool(metadata: Record<string, unknown> | undefined): string | undefined {
  const artifact = metadata?.artifact;
  if (!artifact || typeof artifact !== 'object') return undefined;
  const sourceTool = (artifact as { sourceTool?: unknown }).sourceTool;
  return typeof sourceTool === 'string' ? sourceTool : undefined;
}

/** 命令的工作目录取结果里记的 process.cwd；没有就按会话工作目录解析相对路径。 */
function commandWorkingDirectory(result: ToolResult, fallback: string): string {
  const process = result.metadata?.process;
  const cwd = process && typeof process === 'object' ? (process as { cwd?: unknown }).cwd : undefined;
  return typeof cwd === 'string' && cwd.trim() ? cwd : fallback;
}

function commandOutputText(result: ToolResult): string {
  const metaOutput = result.metadata?.output;
  return [
    result.output,
    result.error,
    typeof metaOutput === 'string' ? metaOutput : undefined,
  ].filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n');
}

/**
 * 本轮命令/脚本输出里报告的、盘上核对过的新文件（绝对路径）。
 * 失败的命令也看：脚本先存盘、后在别的行报错是常事，文件在不在由盘决定。
 */
function collectCommandProducedPaths(input: ProducedFileInput): string[] {
  const names = toolNamesById(input.messages);
  const window = currentMessages(input.messages);
  const sinceMs = window.find((message) => message.role === 'user')?.timestamp ?? 0;
  const paths: string[] = [];
  for (const message of window) {
    for (const result of message.toolResults ?? []) {
      if (!isCommandOutputTool(names.get(result.toolCallId) ?? artifactSourceTool(result.metadata))) continue;
      const text = commandOutputText(result);
      if (!text) continue;
      for (const file of collectReportedFilesOnDisk(text, {
        cwd: commandWorkingDirectory(result, input.workingDirectory),
        sinceMs,
      })) {
        // 严格要求命令输出中命中的盘上文件 mtime 落在请求之后（仅容忍 Linux 粗粒度 FS tick），禁止 ls 把请求前旧文件带过
        if (sinceMs > 0 && file.mtimeMs < sinceMs - FS_MTIME_COARSE_TOLERANCE_MS) continue;
        if (!paths.includes(file.path)) paths.push(file.path);
      }
    }
  }
  return paths;
}

/**
 * 回复里的链接以哪一刻为「本轮起点」：最后一条不是后台唤醒消息的 user 消息。
 * 后台唤醒轮的唤醒消息是宿主脚手架；被唤醒汇报的文件是用户那条请求派出去的后台任务写的，
 * 早于唤醒、晚于请求——按唤醒消息算就成了「旧文件」。
 */
function replyFreshnessAnchor(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && !isBackgroundWakeMessage(message)) return message.timestamp;
  }
  return 0;
}

/** 最终回复里链接到的、盘上核对过的本轮新文件（绝对路径）。 */
function collectReplyProducedPaths(input: ProducedFileInput & { finalText: string }, forReplyArtifacts = false): string[] {
  const sinceMs = replyFreshnessAnchor(input.messages);
  return collectReportedFilesOnDisk(input.finalText, {
    cwd: input.workingDirectory,
    sinceMs,
    forReplyArtifacts,
  })
    // A reply can mention input or pre-existing files. Never apply command-level
    // clock tolerance to verbal mentions in the reply — allow only coarse FS tick jitter.
    .filter((file) => file.mtimeMs >= sinceMs - FS_MTIME_COARSE_TOLERANCE_MS)
    .map((file) => file.path);
}

/** 本轮写出的文件里「命令输出 / 最终回复报告的」那一部分：两处来源合并去重后的绝对路径。 */
export function collectProducedPathsThisRun(input: ProducedFileInput & { finalText?: string }): string[] {
  const paths = collectCommandProducedPaths(input);
  if (!input.finalText) return paths;
  for (const filePath of collectReplyProducedPaths({ messages: input.messages, workingDirectory: input.workingDirectory, finalText: input.finalText })) {
    if (!paths.includes(filePath)) paths.push(filePath);
  }
  return paths;
}

/** 本会话非只读工具结果已经挂过的文件路径（NFC 归一化）：回复再链接到它们时不重复挂；Read 等只读工具不上屏，不拦回复挂卡。 */
function toolCarriedFilePaths(messages: readonly Message[]): Set<string> {
  const names = toolNamesById(messages);
  const carried = new Set<string>();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (isReadOnlyArtifactTool(names.get(result.toolCallId))) continue;
      for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
        if (isReadOnlyArtifactTool(artifact.sourceTool)) continue;
        if (artifact.path) carried.add(artifact.path.normalize('NFC'));
      }
    }
  }
  return carried;
}

/**
 * 最终回复链接到、本轮工具结果却没报过的新文件 → 挂到最终消息上的文件 artifact
 * （与工具结果里的 artifact 同一形状，聊天流和概览按同一条产物链列出）。
 * 典型来源：派出去的后台任务在别的记录里跑，文件路径只随结果摘要回到这条回复里。
 * 没有这样的文件时返回 undefined。
 */
function latestRealUserRequestText(messages: readonly Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && typeof message.content === 'string' && !isBackgroundWakeMessage(message)) {
      return extractUserRequest(message.content);
    }
  }
  return undefined;
}

export async function collectReplyFileArtifacts(input: ProducedFileInput & {
  finalText: string;
  excludedPaths?: readonly string[];
  requestedOutputs?: import('../../task/requestedOutputSlots').RequestedOutputs;
}): Promise<ToolArtifact[] | undefined> {
  const carried = toolCarriedFilePaths(input.messages);
  for (const excluded of input.excludedPaths ?? []) carried.add(resolve(excluded).normalize('NFC'));
  const paths = collectReplyProducedPaths(input, true).filter((filePath) => !carried.has(filePath.normalize('NFC')));
  if (paths.length === 0) return undefined;
  const userRequest = latestRealUserRequestText(input.messages);
  const artifacts = await Promise.all(paths.map(async (filePath) => {
    const artifact = await createFileArtifact(filePath, 'assistant', undefined, { role: resolveWrittenFileArtifactRole(filePath) }).catch(() => undefined);
    if (!artifact) return undefined;
    return isSubstituteOrProcessFileForRequest(filePath, userRequest, input.requestedOutputs, input.workingDirectory)
      ? { ...artifact, role: 'material' as const }
      : artifact;
  }));
  return artifacts.filter((artifact): artifact is ToolArtifact => artifact !== undefined);
}

/**
 * 用户点名的产物本轮写过（mtime 不早于本轮用户消息）且非空时，不再追加「本轮没有生成」。
 * 只看存在不够：上一轮留下的同名旧文件会盖掉「这轮没交付」，用户以为文件已更新。
 */
export function namedRequestedFileWrittenThisTurn(text: string, workingDirectory: string, format: string, turnStartedAt: number): boolean {
  // Longest first, so `docx` is not read as `doc`.
  const extension = contractFormatExtensions(format).sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(String.raw`([^\s"'「」]+\.(?:${extension}))`, 'gi');
  const root = resolve(workingDirectory);
  for (const match of text.matchAll(re)) {
    const raw = match[1];
    const trimmed = /^[A-Za-z]:[\\/]/.test(raw) ? raw : raw.replace(/^.*[:：]/, '');
    if (!trimmed) continue;
    const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(root, trimmed);
    if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) continue;
    try {
      const info = statSync(candidate);
      if (info.isFile() && info.size > 0 && info.mtimeMs >= turnStartedAt - FS_MTIME_COARSE_TOLERANCE_MS) return true;
    } catch {
      // 点名的文件还不在盘上。
    }
  }
  return false;
}

// Match the literal names of verified files, never infer a filename from prose.
// A suffix inside a longer word is ambiguous, including adjoining Han characters.
function coversName(prefix: string, name: string, plan = ''): boolean {
  if (!prefix.endsWith(name)) return false;
  const before = prefix.slice(0, -name.length);
  if (/[\w.-]$/.test(before) && /^[\w.-]/.test(name)) return false;
  if (!/\p{Script=Han}$/u.test(before) || !/^\p{Script=Han}/u.test(name)) return true;
  // For joined Han text require an independent, delimited mention in the plan.
  if (/^\p{Script=Han}\./u.test(name)) return false;
  const index = plan.indexOf(name);
  return index >= 0 && !/\p{Script=Han}$/u.test(plan.slice(0, index));
}

const FORMAT_EXTENSIONS: Record<string, string> = { image: 'png|jpe?g', video: 'mp4|mov|webm', audio: 'wav|mp3', pptx: 'pptx|ppt', html: 'html?' };

/** A path as the run's starting listing keys it: workspace-relative, `/`-separated, NFC. */
function baselineKey(root: string, workspace: string, path: string): string {
  return relative(path.startsWith(workspace) ? workspace : root, path).split(sep).join('/').normalize('NFC');
}

type RunStartState = RunStartPathProbeState;

/**
 * State of one explicitly named path when the run started. The probe keys are canonical;
 * the lexical resolved key is also checked because a guard can make startup canonicalization
 * impossible. No entry means the bounded probe did not cover this path, not that it was absent.
 */
function boundedRunStartState(evidence: RunStartFileEvidence | undefined, path: string): RunStartState | undefined {
  if (!evidence) return undefined;
  const keys = [path.normalize('NFC')];
  try {
    const canonical = canonicalizeWorkspacePath(path).normalize('NFC');
    if (!keys.includes(canonical)) keys.unshift(canonical);
  } catch {
    // A path that can no longer be canonicalized cannot use affirmative run-start evidence.
  }
  const states = keys.map((key) => evidence.entries.get(key)).filter((state): state is RunStartState => state !== undefined);
  if (states.includes('unknown')) return 'unknown';
  return states[0];
}

/** Run-start fact for a candidate: affirmative direct probe first, complete recursive listing second. */
function stateAtRunStartDetailed(
  path: string,
  key: string,
  baseline: WorkspaceSnapshot | undefined,
  evidence: RunStartFileEvidence | undefined,
): { state: RunStartState; source: 'bounded' | 'snapshot' | 'none' } {
  const probed = boundedRunStartState(evidence, path);
  if (probed) return { state: probed, source: 'bounded' };
  if (!baseline || baseline.truncated || isUnlistedInSnapshot(baseline, key)) return { state: 'unknown', source: 'none' };
  return {
    state: new Set([...baseline.entries.keys()].map((entry) => entry.normalize('NFC'))).has(key) ? 'present' : 'absent',
    source: 'snapshot',
  };
}

export function stateAtRunStart(
  path: string,
  key: string,
  baseline: WorkspaceSnapshot | undefined,
  evidence: RunStartFileEvidence | undefined,
): RunStartState {
  return stateAtRunStartDetailed(path, key, baseline, evidence).state;
}

/**
 * A delegated prompt can name its file without a creation verb next to a format word
 * (「整理成一个新的 CSV 文件 meeting-actions.csv」). The requested format is then that of a file
 * this run created, absent from its starting listing, whose name the prompt states.
 */
export function namedCreatedFormat(
  text: string, root: string, paths: string[], baseline: WorkspaceSnapshot | undefined,
  runStartEvidence?: RunStartFileEvidence,
): string | undefined {
  if (!runStartEvidence && (!baseline || baseline.truncated)) return undefined;
  try {
    const workspace = realpathSync(root) + sep;
    for (const path of new Set(paths.map((value) => resolve(root, value)))) {
      const name = basename(path).normalize('NFC');
      const extension = extname(name).slice(1).toLowerCase();
      const key = baselineKey(root, workspace, path);
      if (!extension || stateAtRunStart(path, key, baseline, runStartEvidence) !== 'absent' || resolveWrittenFileArtifactRole(path) !== 'deliverable') continue;
      if (!text.normalize('NFC').includes(name)) continue;
      return Object.keys(FORMAT_EXTENSIONS).find((format) => new RegExp(`^(?:${FORMAT_EXTENSIONS[format]})$`).test(extension)) ?? extension;
    }
  } catch {
    // The workspace is gone: no format.
  }
  return undefined;
}

/**
 * The files of the requested format this run delivered, or [] when the disk cannot show it.
 * `baseline` lists the workspace as the run found it. A file in it is an input or the target of
 * an in-place save; only a file the run created is a new output. Every file of the format that
 * the request or plan names must be written this run or have existed before it. When bounded
 * evidence supplies that run-start fact, a successful closeout leaves a path-free usage record.
 */
export function verifyRequestedWrites(
  request: string, plan: string | undefined, format: string, root: string, since: number, paths: string[],
  baseline: WorkspaceSnapshot | undefined,
  runStartEvidence?: RunStartFileEvidence,
  taskId?: string,
): { path: string; sizeBytes: number }[] {
  // Without a complete listing from the run's start a rewritten input looks like a new file.
  const startStates = new Map<string, RunStartState>();
  const startSources = new Map<string, 'bounded' | 'snapshot' | 'none'>();
  const finish = (files: { path: string; sizeBytes: number }[]) => {
    const affirmativeAbsentFiles = files.filter(({ path }) => startStates.get(path) === 'absent' && startSources.get(path) === 'bounded').length;
    if (files.length && runStartEvidence && affirmativeAbsentFiles > 0) {
      logger.info('close-out: bounded run-start file evidence credited', {
        event: 'deliverable_run_start_evidence_used',
        taskId: taskId ?? null,
        probeBudget: runStartEvidence.probeBudget,
        probed: runStartEvidence.probed,
        affirmativeAbsentFiles,
        unknownEntries: [...runStartEvidence.entries.values()].filter((state) => state === 'unknown').length,
      });
    }
    return files;
  };
  if (!since || !paths.length || (!runStartEvidence && (!baseline || baseline.truncated))) return finish([]);
  const suffix = String.raw`\.(?:${FORMAT_EXTENSIONS[format] ?? format})`;
  const fileType = new RegExp(suffix + '$', 'i');
  const candidates = new Map<string, { path: string; sizeBytes: number }>();
  try {
    const workspace = realpathSync(root) + sep;
    const local = (path: string) => relative(path.startsWith(workspace) ? workspace : root, path);
    for (const path of new Set(paths.map((value) => resolve(root, value)))) {
      if (!fileType.test(path) || resolveWrittenFileArtifactRole(path) !== 'deliverable') continue;
      const start = stateAtRunStartDetailed(path, baselineKey(root, workspace, path), baseline, runStartEvidence);
      // Unknown run-start evidence cannot distinguish a new output from an old file.
      if (start.state === 'unknown') continue;
      const info = statSync(path, { throwIfNoEntry: false });
      if (!info?.isFile() || !info.size || info.mtimeMs < since - FS_MTIME_COARSE_TOLERANCE_MS || !realpathSync(path).startsWith(workspace)) continue;
      startStates.set(path, start.state);
      startSources.set(path, start.source);
      candidates.set(path, { path, sizeBytes: info.size });
    }
    if (!candidates.size) return finish([]);

    const written = [...candidates.values()];
    const known = (path: string) => ({ path, name: basename(path).normalize('NFC') });
    const files = written.map(({ path }) => known(path)).sort((a, b) => b.name.length - a.name.length);
    const oldPaths = new Map<string, string>();
    if (baseline && !baseline.truncated) {
      for (const key of baseline.entries.keys()) {
        const normalized = key.normalize('NFC');
        if (fileType.test(normalized)) oldPaths.set(resolve(root, normalized).normalize('NFC'), resolve(root, normalized));
      }
    }
    for (const [path, state] of runStartEvidence?.entries ?? []) {
      if (state === 'present' && fileType.test(path)) oldPaths.set(path.normalize('NFC'), path);
    }
    const old = [...oldPaths.values()].map((path) => known(path));
    const fallback = plan?.normalize('NFC') ?? '';
    const named = new Set<string>();
    for (const text of [request.normalize('NFC'), fallback]) {
      for (const match of text.matchAll(new RegExp(suffix + '\\b', 'gi'))) {
        const prefix = text.slice(0, match.index + match[0].length);
        const matches = (path: string, name: string, context = '') => {
          if (!coversName(prefix, name, context)) return false;
          if (!/[/\\]$/.test(prefix.slice(0, -name.length))) return true;
          const normalized = prefix.replaceAll('\\', '/');
          const relativePath = local(path);
          return [resolve(root, relativePath), resolve(workspace, relativePath), relativePath, './' + relativePath, basename(root) + '/' + relativePath]
            .some((value) => {
              const target = value.normalize('NFC').replaceAll('\\', '/');
              return normalized.endsWith(target) && !/[\p{L}\p{N}_./-]$/u.test(normalized.slice(0, -target.length));
            });
        };
        const hit = files.find(({ path, name }) => matches(path, name))
          ?? old.find(({ path, name }) => matches(path, name))
          ?? (text !== fallback ? files.find(({ path, name }) => matches(path, name, fallback)) : undefined);
        // A named file that was neither written this run nor present before it was not produced.
        if (!hit) return finish([]);
        named.add(hit.path);
      }
    }
    const created = written.filter(({ path }) => startStates.get(path) === 'absent');
    if (!named.size) return finish(created);
    const namedCreated = created.filter(({ path }) => named.has(path));
    if (namedCreated.length) return finish(namedCreated);
    // No named file is new: an in-place save counts only when this run rewrote every named file
    // and created nothing else. A named file left untouched may be a destination from an earlier turn.
    return finish(!created.length && [...named].every((path) => candidates.has(path)) ? written.filter(({ path }) => named.has(path)) : []);
  } catch {
    return finish([]);
  }
}
