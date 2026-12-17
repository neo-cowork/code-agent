// ============================================================================
// LSP workspace lifecycle — per-workspace/language reuse and owner release
// ============================================================================
// Ownership is deliberately separate from LSPServerManager: a manager owns one
// workspace's protocol state, while this module coalesces concurrent workspace
// activation, reference-counts session owners, reaps idle references, and clears
// the process-global manager during bounded host shutdown.
// ============================================================================

import * as path from 'path';
import { realpathSync } from 'fs';
import { defaultLSPConfigs, LSPServerManager } from './manager';
import type { LSPServer } from './server';
import { beginLspInitialization } from '../services/infra/loopBreadcrumbs';
import { LSP_PROCESS } from '../../shared/constants/timeouts';

export type LSPReleaseReason =
  | 'session-close'
  | 'session-archived'
  | 'session-deleted'
  | 'workspace-switch'
  | 'idle-timeout'
  | 'host-shutdown'
  | 'manager-shutdown'
  | (string & {});

type WorkspaceEntryState = 'starting' | 'ready' | 'closing';

interface WorkspaceOwner {
  ownerId: string;
  lastActivityAt: number;
}

interface WorkspaceEntry {
  key: string;
  workspaceRoot: string;
  normalizedWorkspaceRoot: string;
  workspaceFolders: string[];
  folderFingerprint: string;
  manager: LSPServerManager;
  state: WorkspaceEntryState;
  owners: Map<string, WorkspaceOwner>;
  /** 条目级活性：lease 刷新与真实 LSP 请求都续它——空闲回收钉在「无人使用」，
   *  而不是「没人重新点火」。长 turn 持续打 LSP 请求时不会被误杀（ai-review 预审）。 */
  lastActivityAt: number;
  initializePromise: Promise<LSPServerManager>;
  closePromise: Promise<void> | null;
}

const workspaceEntries = new Map<string, WorkspaceEntry>();

/** 还在等 closePromise 的获取登记。owner 在等待窗口内被删除/归档时必须能
 * 作废这次获取——否则关停落地后它会照样起替代进程、挂上 stale owner，
 * 无使用者也要等空闲超时才回收（验收②重开窗口缺口）。 */
interface PendingAcquisition {
  ownerId: string;
  cancelled: boolean;
}
const pendingAcquisitions = new Set<PendingAcquisition>();

let latestManager: LSPServerManager | null = null;
let idleReaperTimer: ReturnType<typeof setInterval> | undefined;
let idleSweepInProgress = false;

function normalizeWorkspacePath(input: string): string {
  const resolved = path.resolve(input);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function normalizeWorkspaceFolders(workspaceRoot: string, workspaceFolders: string[]): string[] {
  const folders = workspaceFolders.length > 0 ? workspaceFolders : [workspaceRoot];
  return Array.from(new Set(folders.map(normalizeWorkspacePath)));
}

function workspaceKey(normalizedRoot: string, normalizedFolders: string[]): string {
  return `${normalizedRoot}\n${normalizedFolders.join('\n')}`;
}

function configuredPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function idleTtlMs(): number {
  return configuredPositiveInt('CODE_AGENT_LSP_IDLE_REAP_TTL_MS', LSP_PROCESS.IDLE_REAP_TTL_MS);
}

function idleScanMs(): number {
  return configuredPositiveInt('CODE_AGENT_LSP_IDLE_REAP_SCAN_MS', LSP_PROCESS.IDLE_REAP_SCAN_MS);
}

function serverRows(manager: LSPServerManager): Array<{
  language: string;
  serverName: string;
  executable: string;
  pid: number | 'none';
  state: string;
}> {
  return Array.from(manager.getAllServers().values(), (server: LSPServer) => ({
    language: server.getLanguageKey(),
    serverName: server.getConfig().name,
    executable: server.getExecutable(),
    pid: server.getProcessPid() ?? 'none',
    state: server.getState(),
  }));
}

function logLifecycleRows(entry: WorkspaceEntry, reason: string, ownerId: string): void {
  const rows = serverRows(entry.manager);
  if (rows.length === 0) {
    console.log(`[LSP lifecycle] reason=${reason} workspace=${entry.normalizedWorkspaceRoot} language=none server=none executable=none pid=none owner=${ownerId} owners=${entry.owners.size}`);
    return;
  }
  for (const row of rows) {
    console.log(`[LSP lifecycle] reason=${reason} workspace=${entry.normalizedWorkspaceRoot} language=${row.language} server=${row.serverName} executable=${row.executable} pid=${row.pid} owner=${ownerId} owners=${entry.owners.size} state=${row.state}`);
  }
}

function forgetLatestManager(manager: LSPServerManager): void {
  if (latestManager === manager) {
    latestManager = null;
  }
}

function rememberLatestManager(manager: LSPServerManager): void {
  latestManager = manager;
}

function createWorkspaceEntry(workspaceRoot: string, workspaceFolders: string[], displayRoot?: string): WorkspaceEntry {
  const normalizedRoot = normalizeWorkspacePath(workspaceRoot);
  const normalizedFolders = normalizeWorkspaceFolders(workspaceRoot, workspaceFolders);
  const key = workspaceKey(normalizedRoot, normalizedFolders);
  const manager = new LSPServerManager(normalizedRoot, normalizedFolders);
  for (const config of defaultLSPConfigs) {
    manager.registerServer(config);
  }

  const entry: WorkspaceEntry = {
    key,
    workspaceRoot: normalizedRoot,
    normalizedWorkspaceRoot: normalizedRoot,
    workspaceFolders: normalizedFolders,
    folderFingerprint: normalizedFolders.join('\n'),
    manager,
    state: 'starting',
    owners: new Map(),
    lastActivityAt: Date.now(),
    initializePromise: Promise.resolve(manager),
    closePromise: null,
  };
  manager.setActivityCallback(() => {
    entry.lastActivityAt = Date.now();
  });

  const endInitialization = beginLspInitialization(displayRoot ?? normalizedRoot);
  entry.initializePromise = (async () => {
    try {
      await manager.initialize();
      if (entry.state === 'starting') entry.state = 'ready';
      return manager;
    } catch (error) {
      if (workspaceEntries.get(key) === entry) workspaceEntries.delete(key);
      forgetLatestManager(manager);
      console.error(`[LSP lifecycle] reason=initialization-failed workspace=${normalizedRoot} error=${error instanceof Error ? error.message : String(error)}`);
      throw error;
    } finally {
      endInitialization();
    }
  })();
  return entry;
}

async function closeEntry(entry: WorkspaceEntry, reason: LSPReleaseReason, ownerId: string): Promise<void> {
  if (entry.closePromise) return entry.closePromise;
  entry.state = 'closing';
  // 关停期间条目必须留在图上可被后来者发现：末位 owner 释放到旧进程真正退出
  // 之间有一个窗口，若立即删行，新来的 acquire 找不到 closing 条目、等不到
  // closePromise，会在同一工作区同语言重复起服务（验收①的重开竞态缺口）。
  // 行在 closePromise 落地后才删除，等待者随后重建的就是唯一替代实例。
  forgetLatestManager(entry.manager);
  logLifecycleRows(entry, `release-start:${reason}`, ownerId);
  entry.closePromise = entry.manager.shutdown(reason).then(() => {
    if (workspaceEntries.get(entry.key) === entry) workspaceEntries.delete(entry.key);
    forgetLatestManager(entry.manager);
    console.log(`[LSP lifecycle] reason=release-complete:${reason} workspace=${entry.normalizedWorkspaceRoot} owner=${ownerId} owners=0`);
  }, (error: unknown) => {
    // shutdown 理论上不拒（per-server 错误已内化），但万一拒了，条目不许永远卡在
    // closing——否则后来的 acquire 会全部挂在 rejected promise 上。删行放行重建。
    if (workspaceEntries.get(entry.key) === entry) workspaceEntries.delete(entry.key);
    forgetLatestManager(entry.manager);
    console.error(`[LSP lifecycle] reason=release-failed:${reason} workspace=${entry.normalizedWorkspaceRoot} owner=${ownerId} error=${error instanceof Error ? error.message : String(error)}`);
  });
  return entry.closePromise;
}

function findEntriesForWorkspace(workspaceRoot: string): WorkspaceEntry[] {
  const normalizedRoot = normalizeWorkspacePath(workspaceRoot);
  return Array.from(workspaceEntries.values()).filter((entry) => entry.normalizedWorkspaceRoot === normalizedRoot);
}

function ensureIdleReaper(): void {
  if (idleReaperTimer) return;
  idleReaperTimer = setInterval(() => {
    if (idleSweepInProgress) return;
    idleSweepInProgress = true;
    void sweepIdleWorkspaceOwners().finally(() => {
      idleSweepInProgress = false;
    });
  }, idleScanMs());
  (idleReaperTimer as { unref?: () => void }).unref?.();
}

async function sweepIdleWorkspaceOwners(): Promise<void> {
  const expiresBefore = Date.now() - idleTtlMs();
  const sweeps: Promise<void>[] = [];
  for (const entry of Array.from(workspaceEntries.values())) {
    // 条目级活性判定：任一属主 lease 刷新或任何真实 LSP 请求都会续期。
    // 只要还有人在用，条目里个别「沉默但未删未归档」的属主记录留着无害——
    // 精确释放由 close/archive/delete 负责，空闲扫描只是被遗忘会话的兜底。
    if (entry.lastActivityAt <= expiresBefore) {
      for (const owner of Array.from(entry.owners.values())) {
        sweeps.push(releaseOwnerFromEntry(entry, owner.ownerId, 'idle-timeout'));
      }
    }
  }
  await Promise.all(sweeps);
}

/**
 * Acquire the shared manager for a normalized workspace-folder configuration.
 * Concurrent callers for the same key attach to the same in-flight initialization.
 */
export async function initializeLSPManager(
  workspaceRoot: string,
  workspaceFolders: string[] = [workspaceRoot],
  options: { ownerId?: string } = {},
): Promise<LSPServerManager> {
  const normalizedRoot = normalizeWorkspacePath(workspaceRoot);
  const normalizedFolders = normalizeWorkspaceFolders(workspaceRoot, workspaceFolders);
  const key = workspaceKey(normalizedRoot, normalizedFolders);
  const ownerId = options.ownerId ?? `manual:${normalizedRoot}`;

  const acquisition: PendingAcquisition = { ownerId, cancelled: false };
  pendingAcquisitions.add(acquisition);
  try {
    return await acquireWorkspaceEntry(normalizedRoot, normalizedFolders, key, ownerId, workspaceRoot, acquisition);
  } finally {
    pendingAcquisitions.delete(acquisition);
  }
}

async function acquireWorkspaceEntry(
  normalizedRoot: string,
  normalizedFolders: string[],
  key: string,
  ownerId: string,
  displayRoot: string,
  acquisition: PendingAcquisition,
): Promise<LSPServerManager> {
  let entry = workspaceEntries.get(key);
  while (entry?.state === 'closing') {
    await entry.closePromise;
    entry = workspaceEntries.get(key);
  }
  if (acquisition.cancelled) {
    // 等待期间 owner 已被终局释放：不许起替代进程、不许挂 stale owner。
    // 其它等待者不受影响——它们各自持有自己的 acquisition。
    throw new Error(`LSP acquisition cancelled for owner ${ownerId}`);
  }
  if (entry?.manager.isShutdown()) {
    // 直接 manager.shutdown()（不停 lifecycle）的旧式关停：条目里的 server 已
    // retired，复用它等于交付死管理器。当作已关闭处理，下一位获取者起新实例。
    workspaceEntries.delete(key);
    forgetLatestManager(entry.manager);
    entry = undefined;
  }

  const reused = Boolean(entry);
  if (!entry) {
    entry = createWorkspaceEntry(normalizedRoot, normalizedFolders, displayRoot);
    workspaceEntries.set(key, entry);
  }

  const hadOwner = entry.owners.has(ownerId);
  entry.owners.set(ownerId, { ownerId, lastActivityAt: Date.now() });
  entry.lastActivityAt = Date.now();
  rememberLatestManager(entry.manager);
  ensureIdleReaper();
  if (reused) {
    // 首轮安装/启动失败（npm 冷安装竞态、网络抖动）不会让条目自愈——initialize
    // 的 promise 已完成，复用只会一直拿到残缺状态。每次获取都尽力补一次，
    // 管理器内部对重试频率有背书，失败依旧非阻塞。
    entry.manager.retryFailedServers();
  }

  const manager = await entry.initializePromise;
  // 只在「初次创建」或「新属主挂到既有条目」时打行——每轮 lease 刷新也走这里，
  // 全量打行会把宿主日志刷成噪声。验收所需的 reuse/acquire 证据形状不受影响：
  // N 个会话依次挂上同一工作区 => 1 行 acquire + N-1 行 reuse。
  if (entry.state !== 'closing' && (!reused || !hadOwner)) {
    logLifecycleRows(entry, reused ? 'reuse' : 'acquire', ownerId);
  }
  return manager;
}

/** Legacy ambient manager lookup; workspace-aware consumers pass workspaceRoot. */
export function getLSPManager(workspaceRoot?: string): LSPServerManager | null {
  if (workspaceRoot) {
    const candidates = findEntriesForWorkspace(workspaceRoot).filter((entry) => entry.state !== 'closing' && !entry.manager.isShutdown());
    // 与 getLSPManagerForFile 同一偏向：目录数更少（更专一）者优先、插入序兜底，
    // 保证按工作区查询与按文件路由选中同一个管理器。
    candidates.sort((a, b) => a.workspaceFolders.length - b.workspaceFolders.length);
    if (candidates.length > 0) return candidates[0].manager;
    return null;
  }
  return latestManager?.isShutdown() === false ? latestManager : null;
}

/** Pick the manager whose normalized workspace folders contain the file, preferring the longest root. */
export function getLSPManagerForFile(filePath: string): LSPServerManager | null {
  const normalizedFile = normalizeWorkspacePath(filePath);
  // 多根工作区要按全部 workspaceFolders 匹配——只看主根会把附加根里的文件
  // 漏给全局兜底，另一工作区激活后就被路由到错误的服务器（ai-review 预审）。
  const scored: Array<{ entry: WorkspaceEntry; rootLength: number }> = [];
  for (const entry of workspaceEntries.values()) {
    if (entry.state === 'closing' || entry.manager.isShutdown()) continue;
    for (const folder of entry.workspaceFolders) {
      if (normalizedFile === folder || normalizedFile.startsWith(`${folder}${path.sep}`)) {
        scored.push({ entry, rootLength: folder.length });
        break;
      }
    }
  }
  // 同主根的单根/多根条目并存时必须有确定性且与 getLSPManager(workspaceRoot)
  // 一致的偏向，否则诊断写入和查询会落到不同管理器（ai-review 预审）。
  // 根更长者优先；并列时目录数更少（更专一）者优先；再并列按插入序（sort 稳定）。
  scored.sort((a, b) =>
    b.rootLength - a.rootLength
    || a.entry.workspaceFolders.length - b.entry.workspaceFolders.length);
  return scored[0]?.entry.manager ?? null;
}

function releaseOwnerFromEntry(entry: WorkspaceEntry, ownerId: string, reason: LSPReleaseReason): Promise<void> {
  if (!entry.owners.delete(ownerId)) return Promise.resolve();
  console.log(`[LSP lifecycle] reason=release-owner:${reason} workspace=${entry.normalizedWorkspaceRoot} owner=${ownerId} owners=${entry.owners.size}`);
  if (entry.owners.size === 0) {
    return closeEntry(entry, reason, ownerId);
  }
  return Promise.resolve();
}

/** Release every workspace reference held by an owner. Shared owners keep the server alive. */
export async function releaseLSPWorkspaceOwner(ownerId: string, reason: LSPReleaseReason): Promise<void> {
  // 等待 close 的挂起获取还没挂上任何条目，下面的条目遍历看不见；先作废，
  // 否则关停落地后替代进程照样起来（验收②重开窗口缺口）。排队/动态 import
  // 工作由会话终局钩子在「请求释放的当下」作废——这里不能代办：release 是
  // fire-and-forget 异步落地，晚些执行时会把解除归档后 genuine reactivation 的
  // 新 token 也误伤。之后的真实重新点火走新 acquisition，不受这次作废影响。
  for (const pending of pendingAcquisitions) {
    if (pending.ownerId === ownerId) pending.cancelled = true;
  }
  const closing: Promise<void>[] = [];
  for (const entry of Array.from(workspaceEntries.values())) {
    closing.push(releaseOwnerFromEntry(entry, ownerId, reason));
  }
  await Promise.all(closing);
}

/** Bounded host-exit shutdown: stop every workspace manager and clear ambient references. */
export async function shutdownLSPManager(reason: LSPReleaseReason = 'host-shutdown'): Promise<void> {
  const entries = Array.from(workspaceEntries.values());
  await Promise.all(entries.map((entry) => closeEntry(entry, reason, 'host')));
  latestManager = null;
}

/** Stop the idle scan during the final host shutdown; tests use the same production function. */
export function stopLSPWorkspaceIdleReaper(): void {
  if (!idleReaperTimer) return;
  clearInterval(idleReaperTimer);
  idleReaperTimer = undefined;
}
