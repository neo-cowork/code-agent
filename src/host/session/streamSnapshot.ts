// ============================================================================
// Stream Snapshot Persistence
//
// Persists one crash-recovery stream per session/run. A session owner marker
// prevents callbacks from an older run from overwriting or clearing a newer
// run's recovery evidence.
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { createLogger } from '../services/infra/logger';
import { CONFIG_DIR_NEW, getUserConfigDir } from '../config/configPaths';
import { redactSecrets, sanitizeLogValue } from '../security/secretRedaction';
import type { StreamSnapshot } from '../model/providers/sseStream';
import type { StreamInterruptionReason } from '../../shared/contract';
import { stripStreamingTaskOutcomeMarker } from '../task/taskOutcomeMarkerStrip';
import {
  drainActiveRunStreamBeforeSnapshotRead,
  sealActiveRunStreamBatches,
} from './activeStreamBatchRegistry';

const logger = createLogger('StreamSnapshot');

const SNAPSHOT_SCHEMA_VERSION = 2 as const;
const SNAPSHOT_DIRECTORY = 'stream-snapshots';
const OWNER_FILE = 'current-run.json';

// 「发现未完成快照」是 per-(session, run, turn) 的事实，第一条 INFO 已完整承载
// （runId/turnId/contentLength/toolCalls）。load 是高频路径（会话 load 与渲染层快照
// 重灌都会到这），同一 key 的后续 load 再打一条只是把调用频率漏进日志——真机
// 200~580 条/分钟的刷屏就是这么来的（N-STREAMSNAPSHOT-LOG-SPAM）。不降 debug：
// 文件 sink 只写 INFO+（logger.ts 的 writeToFile 跳过 DEBUG），降级等于让这条
// 崩溃恢复排查线索从日志现场消失。容量上限沿 renderer 侧 snapshot 信号去重的
// 先例（ipcService notifySnapshotRequired 的 256），插入序逐出最旧 key。
const LOGGED_INCOMPLETE_SNAPSHOT_KEYS = new Map<string, true>();
const MAX_LOGGED_INCOMPLETE_SNAPSHOT_KEYS = 256;

function shouldLogIncompleteSnapshot(data: PersistedSnapshot): boolean {
  const key = `${data.sessionId}:${data.runId}:${data.turnId}`;
  if (LOGGED_INCOMPLETE_SNAPSHOT_KEYS.has(key)) return false;
  LOGGED_INCOMPLETE_SNAPSHOT_KEYS.set(key, true);
  if (LOGGED_INCOMPLETE_SNAPSHOT_KEYS.size > MAX_LOGGED_INCOMPLETE_SNAPSHOT_KEYS) {
    const oldest = LOGGED_INCOMPLETE_SNAPSHOT_KEYS.keys().next().value;
    if (oldest !== undefined) LOGGED_INCOMPLETE_SNAPSHOT_KEYS.delete(oldest);
  }
  return true;
}

export interface StreamSnapshotIdentity {
  workingDir?: string;
  sessionId: string;
  runId: string;
  turnId: string;
}

export interface StreamSnapshotSelector {
  workingDir?: string;
  sessionId: string;
  runId?: string;
}

interface SnapshotOwner {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  workspace: string;
  sessionId: string;
  runId: string;
  claimedAt: number;
}

export interface PersistedSnapshot extends StreamSnapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  workspace: string;
  sessionId: string;
  runId: string;
  turnId: string;
  updatedAt: number;
  streamStatus: 'incomplete' | 'complete';
  stableForExecution: false;
  incompleteToolCallIds: string[];
  interruptionReason?: StreamInterruptionReason;
  /** Recovery is evidence-only. Tool execution must always start from a fresh model turn. */
  executionToolCalls: [];
}

/** Persist the stop cause before cancellation publishes a terminal session state. */
export function markStreamSnapshotInterruptionReason(
  selector: StreamSnapshotSelector,
  reason: StreamInterruptionReason,
  stoppedTurn?: Pick<StreamSnapshotIdentity, 'turnId'> & Pick<StreamSnapshot, 'content'>,
): void {
  try {
    const owner = readOwner(selector);
    if (!owner || (selector.runId && selector.runId !== owner.runId)) return;
    const filePath = getStreamSnapshotPath({ ...selector, runId: owner.runId });
    const snapshot = readJsonFile<PersistedSnapshot>(filePath);
    if (
      snapshot?.schemaVersion !== SNAPSHOT_SCHEMA_VERSION
      || snapshot.sessionId !== owner.sessionId
      || snapshot.runId !== owner.runId
      || (stoppedTurn && stoppedTurn.turnId !== snapshot.turnId)
      || snapshot.isFinal
    ) return;
    const stoppedContent = selector.runId === owner.runId && stoppedTurn
      ? sanitizeSnapshotText(stripStreamingTaskOutcomeMarker(stoppedTurn.content))
      : '';
    const extendsSnapshot = stoppedContent.trim()
      && (!snapshot.content.trim() || stoppedContent.startsWith(snapshot.content));
    atomicWriteJson(filePath, {
      ...snapshot,
      content: extendsSnapshot ? stoppedContent : snapshot.content,
      interruptionReason: reason,
      updatedAt: Date.now(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.debug(`Failed to mark stream snapshot interruption reason: ${message}`);
  }
}

function requireIdentityPart(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`Stream snapshot ${name} must be non-empty`);
  return normalized;
}

function resolveWorkspace(workingDir?: string): string {
  const workspace = path.resolve(workingDir || process.cwd());
  return fs.realpathSync(workspace);
}

function encodeSnapshotSegment(value: string): string {
  const encoded = Buffer.from(value, 'utf8').toString('base64url');
  if (encoded.length <= 120) return encoded;
  return `sha256-${createHash('sha256').update(value).digest('hex')}`;
}

type SnapshotScope = Pick<StreamSnapshotSelector, 'workingDir' | 'sessionId'>;

/**
 * 快照放在应用数据目录（按工作区路径哈希分桶），不写进用户选的工作文件夹——
 * 否则只读定时任务也会在用户的笔记夹里留下 .code-agent/stream-snapshots。
 */
function getWorkspaceSnapshotRoot(workspace: string): string {
  const key = createHash('sha256').update(workspace).digest('hex').slice(0, 16);
  return path.join(getUserConfigDir(), SNAPSHOT_DIRECTORY, key);
}

/** 旧版本写在工作文件夹里的位置：只读回退，用于认出旧版崩溃留下的快照，绝不在此创建/删除。 */
function getLegacyWorkspaceSnapshotRoot(workspace: string): string {
  return path.join(workspace, CONFIG_DIR_NEW, SNAPSHOT_DIRECTORY);
}

/**
 * 「旧位置已被取代」标记目录（同在应用数据目录，与 owner 根并列，不混进快照根以免被当成恢复证据）。
 * 某会话在新位置认领过 owner 后，旧版本留在工作文件夹里的同会话快照不再提供：
 * 新 run 的 clear 只能清新位置，旧位置是用户夹里的东西，不许写/删，只能靠标记让它失效。
 */
function getLegacySupersededDirectory(workspace: string): string {
  return `${getWorkspaceSnapshotRoot(workspace)}.legacy-superseded`;
}

function markLegacySuperseded(identity: SnapshotScope): void {
  const dir = getLegacySupersededDirectory(resolveWorkspace(identity.workingDir));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, encodeSnapshotSegment(requireIdentityPart(identity.sessionId, 'sessionId'))), '');
}

function isLegacySuperseded(workspace: string, sessionSegment: string): boolean {
  return fs.existsSync(path.join(getLegacySupersededDirectory(workspace), sessionSegment));
}

function getSessionSnapshotDirectory(selector: SnapshotScope): string {
  const sessionId = requireIdentityPart(selector.sessionId, 'sessionId');
  return path.join(getWorkspaceSnapshotRoot(resolveWorkspace(selector.workingDir)), encodeSnapshotSegment(sessionId));
}

function getLegacySessionSnapshotDirectory(selector: SnapshotScope): string {
  const sessionId = requireIdentityPart(selector.sessionId, 'sessionId');
  return path.join(getLegacyWorkspaceSnapshotRoot(resolveWorkspace(selector.workingDir)), encodeSnapshotSegment(sessionId));
}

function getOwnerPath(selector: SnapshotScope): string {
  return path.join(getSessionSnapshotDirectory(selector), OWNER_FILE);
}

type StreamSnapshotRun = Omit<StreamSnapshotIdentity, 'turnId'>;

export function getStreamSnapshotPath(identity: StreamSnapshotRun): string {
  const runId = requireIdentityPart(identity.runId, 'runId');
  return path.join(getSessionSnapshotDirectory(identity), `${encodeSnapshotSegment(runId)}.json`);
}

function atomicWriteJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function readOwner(selector: SnapshotScope, sessionDir = getSessionSnapshotDirectory(selector)): SnapshotOwner | null {
  const owner = readJsonFile<SnapshotOwner>(path.join(sessionDir, OWNER_FILE));
  if (
    owner?.schemaVersion !== SNAPSHOT_SCHEMA_VERSION
    || owner.workspace !== resolveWorkspace(selector.workingDir)
    || owner.sessionId !== selector.sessionId.trim()
    || !owner.runId?.trim()
  ) {
    return null;
  }
  return owner;
}

function removeSnapshotFile(filePath: string): void {
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  const dir = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}.`;
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    if (entry.startsWith(prefix) && entry.endsWith('.tmp')) {
      fs.rmSync(path.join(dir, entry), { force: true });
    }
  }
}

function activateStreamSnapshot(identity: StreamSnapshotIdentity): SnapshotOwner {
  const workspace = resolveWorkspace(identity.workingDir);
  const sessionId = requireIdentityPart(identity.sessionId, 'sessionId');
  const runId = requireIdentityPart(identity.runId, 'runId');
  const owner: SnapshotOwner = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    workspace,
    sessionId,
    runId,
    claimedAt: Date.now(),
  };
  const sessionDir = getSessionSnapshotDirectory(identity);
  fs.mkdirSync(sessionDir, { recursive: true });

  // The owner marker selects the only recoverable run. Older run files remain
  // physically isolated until the current owner settles, which lets a stale
  // callback clean only its own file without racing the new owner.
  atomicWriteJson(getOwnerPath(identity), owner);
  return owner;
}

function sanitizeToolArguments(argumentsJson: string): string {
  try {
    const parsed = JSON.parse(argumentsJson) as unknown;
    return JSON.stringify(sanitizeLogValue(parsed));
  } catch {
    return redactSecrets(argumentsJson).replace(
      /((?:"|')?(?:api[-_]?key|authorization|cookie|credential|password|secret|token)(?:"|')?\s*:\s*(?:"|'))[^"']*/gi,
      '$1***REDACTED***',
    );
  }
}

function sanitizeSnapshotText(value: string): string {
  return redactSecrets(value).replace(
    /(\b(?:api[-_]?key|authorization|cookie|credential|password|secret|token)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1***REDACTED***',
  );
}

function sanitizeSnapshot(snapshot: StreamSnapshot): StreamSnapshot {
  return {
    ...snapshot,
    content: sanitizeSnapshotText(stripStreamingTaskOutcomeMarker(snapshot.content, snapshot.isFinal)),
    reasoning: sanitizeSnapshotText(stripStreamingTaskOutcomeMarker(snapshot.reasoning, snapshot.isFinal)),
    toolCalls: snapshot.toolCalls.map((toolCall) => ({
      ...toolCall,
      arguments: sanitizeToolArguments(toolCall.arguments),
    })),
  };
}

export function getIncompleteToolCallIds(snapshot: Pick<StreamSnapshot, 'toolCalls' | 'isFinal'>): string[] {
  if (snapshot.isFinal) return [];
  const incompleteIds: string[] = [];
  for (const toolCall of snapshot.toolCalls || []) {
    if (!toolCall.name || !toolCall.arguments) {
      incompleteIds.push(toolCall.id);
      continue;
    }
    try {
      JSON.parse(toolCall.arguments);
    } catch {
      incompleteIds.push(toolCall.id);
    }
  }
  return incompleteIds;
}

function writeOwnedSnapshot(snapshot: StreamSnapshot, identity: StreamSnapshotIdentity): boolean {
  const owner = readOwner(identity);
  if (owner?.runId !== identity.runId.trim()) {
    logger.debug('Ignored stream snapshot from stale run owner', {
      sessionId: identity.sessionId,
      runId: identity.runId,
      activeRunId: owner?.runId,
    });
    return false;
  }

  const sanitized = sanitizeSnapshot(snapshot);
  const incompleteToolCallIds = getIncompleteToolCallIds(sanitized);
  const filePath = getStreamSnapshotPath(identity);
  const previous = readJsonFile<PersistedSnapshot>(filePath);
  const interruptionReason = previous?.runId === owner.runId
    ? previous.interruptionReason
    : undefined;
  if (!sanitized.isFinal && typeof sanitized.deltaSeq === 'number') {
    sealActiveRunStreamBatches({
      workspace: owner.workspace,
      sessionId: owner.sessionId,
      runId: owner.runId,
    });
  }
  const data: PersistedSnapshot = {
    ...sanitized,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    workspace: owner.workspace,
    sessionId: owner.sessionId,
    runId: owner.runId,
    turnId: requireIdentityPart(identity.turnId, 'turnId'),
    updatedAt: Date.now(),
    streamStatus: sanitized.isFinal ? 'complete' : 'incomplete',
    stableForExecution: false,
    incompleteToolCallIds,
    ...(interruptionReason ? { interruptionReason } : {}),
    executionToolCalls: [],
  };
  atomicWriteJson(filePath, data);
  return true;
}

/** Save a snapshot and make this run the active recovery owner for direct callers. */
export function saveStreamSnapshot(snapshot: StreamSnapshot, identity: StreamSnapshotIdentity): void {
  try {
    activateStreamSnapshot(identity);
    writeOwnedSnapshot(snapshot, identity);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.debug(`Failed to save stream snapshot: ${message}`);
  }
}

/** Load evidence only for the currently owned run of a session. */
export function loadStreamSnapshot(selector: StreamSnapshotSelector): PersistedSnapshot | null {
  try {
    let sessionDir = getSessionSnapshotDirectory(selector);
    let owner = readOwner(selector, sessionDir);
    let usingLegacyDirectory = false;
    if (!owner && !isLegacySuperseded(resolveWorkspace(selector.workingDir), encodeSnapshotSegment(requireIdentityPart(selector.sessionId, 'sessionId')))) {
      // 只读回退：旧版本把快照写在工作文件夹的 .code-agent 里
      sessionDir = getLegacySessionSnapshotDirectory(selector);
      owner = readOwner(selector, sessionDir);
      usingLegacyDirectory = true;
    }
    if (!owner || (selector.runId && selector.runId.trim() !== owner.runId)) return null;

    if (!usingLegacyDirectory) {
      drainActiveRunStreamBeforeSnapshotRead({
        workspace: owner.workspace,
        sessionId: owner.sessionId,
        runId: owner.runId,
      });
    }

    const filePath = path.join(sessionDir, `${encodeSnapshotSegment(owner.runId)}.json`);
    const data = readJsonFile<PersistedSnapshot>(filePath);
    if (
      data?.schemaVersion !== SNAPSHOT_SCHEMA_VERSION
      || data.workspace !== owner.workspace
      || data.sessionId !== owner.sessionId
      || data.runId !== owner.runId
      || data.isFinal
    ) {
      return null;
    }

    const incompleteToolCallIds = getIncompleteToolCallIds(data);
    if (shouldLogIncompleteSnapshot(data)) {
      logger.info('Found incomplete stream snapshot', {
        sessionId: data.sessionId,
        runId: data.runId,
        turnId: data.turnId,
        contentLength: data.content.length,
        toolCallCount: data.toolCalls.length,
        incompleteToolCallIds,
        timestamp: new Date(data.timestamp).toISOString(),
      });
    }
    return {
      ...data,
      streamStatus: 'incomplete',
      stableForExecution: false,
      incompleteToolCallIds,
      executionToolCalls: [],
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.debug(`Failed to load stream snapshot: ${message}`);
    return null;
  }
}

/** Clear only the named run. A stale owner cannot clear the active owner marker. */
export function clearStreamSnapshot(identity: StreamSnapshotRun): void {
  try {
    removeSnapshotFile(getStreamSnapshotPath(identity));
    const owner = readOwner(identity);
    if (owner?.runId === identity.runId.trim()) {
      fs.rmSync(getSessionSnapshotDirectory(identity), { recursive: true, force: true });
      // 新 run 干净收尾后，旧位置同会话的快照不再是未清证据；只在应用数据目录留标记，不碰用户夹。
      // 必须在 clear 之后而非认领时写：认领到首包落盘之间旧快照仍是唯一证据。
      markLegacySuperseded(identity);
    } else if (!owner && readOwner(identity, getLegacySessionSnapshotDirectory(identity))?.runId === identity.runId.trim()) {
      markLegacySuperseded(identity);
    }
  } catch {
    // Snapshot cleanup is best effort and must not fail the run.
  }
}

/**
 * 这个工作区里是否还有未清除的快照 run 文件（断流恢复证据）。
 *
 * owner 标记（current-run.json）不算证据——只有配上 run 文件 loadStreamSnapshot
 * 才读得回内容；干净收尾（isFinal → clearStreamSnapshot）会把整个会话快照目录
 * 连标记一起移除。目录缺失/空目录 = 没有证据；读不出来（非 ENOENT）按有证据
 * 处理（fail-safe：判定不了就不许删）。
 *
 * 懒开目录回收（workDirectoryMaterializer 删空任务夹前）用它挡住恢复证据：
 * 终错/停止路径刻意把 incomplete 快照留在盘上，供会话重进时读回、渲染
 * 「继续上次中断回复」决策槽——删了它恢复链就断了。
 */
export function hasUnclearedStreamSnapshots(workingDir: string): boolean {
  try {
    const workspace = resolveWorkspace(workingDir);
    if (dirHoldsSnapshotFile(getWorkspaceSnapshotRoot(workspace))) return true;
    // 旧位置逐会话判断：已被新 run 取代的会话不再算未清证据
    const legacyRoot = getLegacyWorkspaceSnapshotRoot(workspace);
    const entries = readSnapshotDirents(legacyRoot);
    if (!entries) return true;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (isLegacySuperseded(workspace, entry.name)) continue;
        if (dirHoldsSnapshotFile(path.join(legacyRoot, entry.name))) return true;
        continue;
      }
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function readSnapshotDirents(dir: string): fs.Dirent[] | null {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    // ENOENT = 目录不在/已清空；其它读失败判不了，按有证据处理
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
}

function dirHoldsSnapshotFile(dir: string): boolean {
  const entries = readSnapshotDirents(dir);
  if (!entries) return true;
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      if (dirHoldsSnapshotFile(path.join(dir, entry.name))) return true;
      continue;
    }
    // 除 owner 标记外的任何文件（run 快照、.tmp 残片）、符号链接、非常规条目都算要保的内容
    if (!entry.isFile() || entry.name !== OWNER_FILE) return true;
  }
  return false;
}

/** Create a callback permanently bound to one run owner. */
export function createSnapshotHandler(identity: StreamSnapshotIdentity): (snapshot: StreamSnapshot) => void {
  try {
    activateStreamSnapshot(identity);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.debug(`Failed to activate stream snapshot: ${message}`);
  }

  return (snapshot: StreamSnapshot) => {
    try {
      const accepted = writeOwnedSnapshot(snapshot, identity);
      if (accepted && snapshot.isFinal) clearStreamSnapshot(identity);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.debug(`Failed to save stream snapshot: ${message}`);
    }
  };
}
