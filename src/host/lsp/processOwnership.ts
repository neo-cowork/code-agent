// ============================================================================
// LSP process ownership — crash watchdog + ownership-scoped startup cleanup
// ============================================================================
// Language servers are host-owned subprocesses, not session-independent daemons.
// Every spawn is recorded with PID start identity before it can be signalled. POSIX
// servers are started in their own process group, so the group remains the same
// owned tree even if the group leader exits before its descendants.
// ============================================================================

import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { getUserConfigDir } from '../config/configPaths';
import { LSP_PROCESS } from '../../shared/constants/timeouts';

export interface OwnedLspProcessRecord {
  key: string;
  hostPid: number;
  hostStartTime: string | null;
  pid: number;
  startTime: string | null;
  command: string | null;
  executable: string;
  args: string[];
  serverName: string;
  language: string;
  workspaceRoot: string;
  registeredAt: number;
}

interface ProcessIdentity {
  startTime: string;
  command: string;
}

type Verification =
  | 'verified-live'
  | 'verified-group-after-leader-exit'
  | 'already-gone'
  | 'skipped-identity-mismatch'
  | 'skipped-identity-unknown'
  | 'skipped-group-unverified'
  | 'skipped-unsupported-platform';

interface OwnershipPaths {
  dir: string;
  records: string;
  actions: string;
}

function ownershipPaths(dataDir: string = getUserConfigDir()): OwnershipPaths {
  const dir = path.join(dataDir, 'lsp');
  return {
    dir,
    records: path.join(dir, 'owned-processes.json'),
    actions: path.join(dir, 'owned-process-actions.jsonl'),
  };
}

function isPosixGroupPlatform(): boolean {
  return process.platform === 'darwin' || process.platform === 'linux';
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function isGroupAlive(pid: number): boolean {
  if (!isPosixGroupPlatform()) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * 解释器shebang 脚本（typescript-language-server / pyright-langserver 都是
 * `#!/usr/bin/env node` 脚本）在 spawn 后的几十到几百毫秒内，ps command 还是
 * `/usr/bin/env node <script>`，env 定位到解释器后改写成 `node <script>`。
 * 注册瞬间采到的多是前者，终止时读到的是后者——不做归一化，身份核验永远
 * mismatch，ownership 路径等于虚设（实测 r1 release 行全是
 * skipped-identity-mismatch，真杀靠的是 child.kill 兜底）。归一化不影响
 * rust-analyzer/gopls 这类编译二进制（无前缀，原样通过）。
 */
function normalizeCommandIdentity(command: string): string {
  return command.replace(/^\/usr\/bin\/env\s+/, '');
}

function readProcessIdentity(pid: number): ProcessIdentity | null {
  if (!isPosixGroupPlatform()) return null;
  try {
    const raw = execFileSync('ps', ['-p', String(pid), '-o', 'lstart=,command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const parsed = /^(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*)$/.exec(raw);
    return parsed ? { startTime: parsed[1], command: normalizeCommandIdentity(parsed[2]) } : null;
  } catch {
    return null;
  }
}

function readRecordsFile(paths: OwnershipPaths): OwnedLspProcessRecord[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(paths.records, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is OwnedLspProcessRecord => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const record = value as Partial<OwnedLspProcessRecord>;
      return typeof record.key === 'string'
        && typeof record.hostPid === 'number'
        && typeof record.pid === 'number'
        && typeof record.executable === 'string'
        && Array.isArray(record.args)
        && typeof record.serverName === 'string'
        && typeof record.language === 'string'
        && typeof record.workspaceRoot === 'string'
        && typeof record.registeredAt === 'number'
        && (typeof record.startTime === 'string' || record.startTime === null)
        && (typeof record.command === 'string' || record.command === null)
        && (typeof record.hostStartTime === 'string' || record.hostStartTime === null);
    });
  } catch {
    return [];
  }
}

function writeRecordsFile(paths: OwnershipPaths, records: OwnedLspProcessRecord[]): void {
  fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  const temporary = `${paths.records}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, paths.records);
}

function appendAction(paths: OwnershipPaths, action: Record<string, unknown>): void {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), ...action });
  try {
    fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(paths.actions, `${line}\n`, { mode: 0o600 });
  } catch {
    // The console line below is the live log sink; the JSONL file is diagnostic evidence.
  }
  console.log(`[LSP process] ${line}`);
}

function upsertRecord(record: OwnedLspProcessRecord, dataDir?: string): OwnershipPaths {
  const paths = ownershipPaths(dataDir);
  const records = readRecordsFile(paths).filter((existing) => existing.key !== record.key);
  records.push(record);
  writeRecordsFile(paths, records);
  return paths;
}

function removeRecord(key: string, dataDir?: string): void {
  const paths = ownershipPaths(dataDir);
  const records = readRecordsFile(paths);
  const remaining = records.filter((record) => record.key !== key);
  if (remaining.length !== records.length) writeRecordsFile(paths, remaining);
}

/**
 * 进程组存活但组长已死时的归属Marker。组长死后 pid/pgid 可能被无关任务回收
 * 并重建同名进程组，仅凭「组还在」就发信号会误杀无辜（ai-review 预审）。
 * 用可执行路径推一个成员命令行里必然出现的标记：
 * - npm 装的 server：标记截到 node_modules/ 为止——含 dataDir 路径，实例级唯一，
 *   组长子孙（如 tsserver 是 node_modules/typescript/lib/...）都落在其下；
 * - 其它带路径的 binary：用可执行路径全串；
 * - 裸命令名（rust-analyzer/gopls）：没有可靠标记，返回 null，调用方保守跳过——
 *   宁可漏杀不可错杀。实践中裸命令 server 多为单进程，组长一死组即空。
 */
function ownershipGroupMarker(record: OwnedLspProcessRecord): string | null {
  const executable = record.executable;
  const nmIndex = executable.indexOf('/node_modules/');
  if (nmIndex >= 0) return executable.slice(0, nmIndex + '/node_modules/'.length);
  if (executable.includes('/')) return executable;
  return null;
}

/** 组内是否至少有一个成员的命令行携带归属 marker（即该组确实由我们的子进程构成）。 */
function groupCarriesOwnershipMarker(record: OwnedLspProcessRecord): boolean {
  const marker = ownershipGroupMarker(record);
  if (!marker) return false;
  try {
    const raw = execFileSync('ps', ['-eo', 'pid=,pgid=,command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return raw.split('\n').some((line) => {
      const parsed = /^\s*(\d+)\s+(\d+)\s+(\S.*)$/.exec(line.trim());
      return Boolean(parsed && Number(parsed[2]) === record.pid && parsed[3].includes(marker));
    });
  } catch {
    return false;
  }
}

function verifyOwnedProcess(record: OwnedLspProcessRecord): Verification {
  const alive = isAlive(record.pid);
  const identity = alive ? readProcessIdentity(record.pid) : null;

  if (alive && identity) {
    const zombieWithSameStart = identity.command.endsWith('<defunct>') && identity.startTime === record.startTime;
    if (identity.startTime === record.startTime && identity.command === record.command) return 'verified-live';
    if (zombieWithSameStart && isPosixGroupPlatform()) return 'verified-group-after-leader-exit';
    return 'skipped-identity-mismatch';
  }

  if (alive) return 'skipped-identity-unknown';
  if (isPosixGroupPlatform()) {
    if (!isGroupAlive(record.pid)) return 'already-gone';
    // 组长已死时僵尸分支已在上面凭 startTime 钉死归属（僵尸占位期间 pid 不可能
    // 被回收）；能走到这里的组存活没有任何身份背书，必须验成员 marker 防 pgid 回收。
    return groupCarriesOwnershipMarker(record) ? 'verified-group-after-leader-exit' : 'skipped-group-unverified';
  }
  return isPosixGroupPlatform() ? 'already-gone' : 'skipped-unsupported-platform';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function signalOwnedTree(record: OwnedLspProcessRecord, signal: NodeJS.Signals): void {
  if (isPosixGroupPlatform()) {
    try {
      process.kill(-record.pid, signal);
      return;
    } catch {
      // The group can disappear between verification and signal; fall through to the root PID.
    }
  }
  try {
    process.kill(record.pid, signal);
  } catch {
    // Already gone.
  }
}

async function terminateVerifiedTree(record: OwnedLspProcessRecord): Promise<void> {
  if (!isPosixGroupPlatform()) {
    if (process.platform === 'win32' && isAlive(record.pid)) {
      try {
        const killer = spawn('taskkill', ['/pid', String(record.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        killer.on?.('error', () => {
          // Best effort only; startup cleanup records the skip if the root is already gone.
        });
        killer.unref?.();
      } catch {
        // Best effort only; startup cleanup records the skip if the root is already gone.
      }
    }
    return;
  }

  const aliveOrGroup = () => isAlive(record.pid) || isGroupAlive(record.pid);
  if (!aliveOrGroup()) return;
  signalOwnedTree(record, 'SIGTERM');
  const startedAt = Date.now();
  let escalated = false;
  while (aliveOrGroup()) {
    if (Date.now() - startedAt >= LSP_PROCESS.TERMINATE_CONFIRM_MS) return;
    if (!escalated && Date.now() - startedAt >= LSP_PROCESS.TERMINATE_GRACE_MS) {
      escalated = true;
      signalOwnedTree(record, 'SIGKILL');
    }
    await delay(LSP_PROCESS.TERMINATE_POLL_MS);
  }
}

function hostIdentity(): { pid: number; startTime: string | null } {
  return { pid: process.pid, startTime: readProcessIdentity(process.pid)?.startTime ?? null };
}

/** Embedded watchdog: independent of the host process group, watches the owning host
 * PID and sweeps only records whose PID/start-time/command identity still matches. */
const WATCHDOG_SCRIPT = String.raw`
const fs = require('fs');
const { execFileSync } = require('child_process');
const [parentPidText, parentStartTime, recordsPath, actionsPath, pollMsText, graceMsText] = process.argv.slice(1);
const parentPid = Number(parentPidText);
const pollMs = Number(pollMsText);
const graceMs = Number(graceMsText);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function log(action) {
  try { fs.appendFileSync(actionsPath, JSON.stringify({ timestamp: new Date().toISOString(), source: 'watchdog', ...action }) + '\n'); } catch {}
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error && error.code === 'EPERM'; }
}
function groupAlive(pid) {
  try { process.kill(-pid, 0); return true; } catch (error) { return error && error.code === 'EPERM'; }
}
function normalizeCommandIdentity(command) {
  return command.replace(/^\/usr\/bin\/env\s+/, '');
}
function identity(pid) {
  try {
    const raw = execFileSync('ps', ['-p', String(pid), '-o', 'lstart=,command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const parsed = /^(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*)$/.exec(raw);
    return parsed ? { startTime: parsed[1], command: normalizeCommandIdentity(parsed[2]) } : null;
  } catch { return null; }
}
function parentGone() {
  if (!alive(parentPid)) return true;
  const current = identity(parentPid);
  if (current && current.command.endsWith('<defunct>')) return true;
  if (current && parentStartTime && current.startTime !== parentStartTime) return true;
  return false;
}
function ownershipGroupMarker(record) {
  const executable = record.executable || '';
  const nmIndex = executable.indexOf('/node_modules/');
  if (nmIndex >= 0) return executable.slice(0, nmIndex + '/node_modules/'.length);
  if (executable.includes('/')) return executable;
  return null;
}
function groupCarriesOwnershipMarker(record) {
  const marker = ownershipGroupMarker(record);
  if (!marker) return false;
  try {
    const raw = execFileSync('ps', ['-eo', 'pid=,pgid=,command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return raw.split('\n').some((line) => {
      const parsed = /^\s*(\d+)\s+(\d+)\s+(\S.*)$/.exec(line.trim());
      return Boolean(parsed && Number(parsed[2]) === record.pid && parsed[3].includes(marker));
    });
  } catch { return false; }
}
function verify(record) {
  const isAlive = alive(record.pid);
  const current = isAlive ? identity(record.pid) : null;
  if (isAlive && current) {
    if (current.startTime === record.startTime && current.command === record.command) return 'verified-live';
    if (current.command.endsWith('<defunct>') && current.startTime === record.startTime) return 'verified-group-after-leader-exit';
    return 'skipped-identity-mismatch';
  }
  if (isAlive) return 'skipped-identity-unknown';
  if (!groupAlive(record.pid)) return 'already-gone';
  return groupCarriesOwnershipMarker(record) ? 'verified-group-after-leader-exit' : 'skipped-group-unverified';
}
async function terminate(record, verification) {
  if (!verification.startsWith('verified')) return verification;
  try { process.kill(-record.pid, 'SIGTERM'); } catch { try { process.kill(record.pid, 'SIGTERM'); } catch {} }
  await sleep(graceMs);
  if (alive(record.pid) || groupAlive(record.pid)) {
    try { process.kill(-record.pid, 'SIGKILL'); } catch { try { process.kill(record.pid, 'SIGKILL'); } catch {} }
  }
  return 'terminated';
}
async function sweep() {
  let records = [];
  try { records = JSON.parse(fs.readFileSync(recordsPath, 'utf8')); } catch {}
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || record.hostPid !== parentPid) continue;
    if (parentStartTime && record.hostStartTime && record.hostStartTime !== parentStartTime) continue;
    const verification = verify(record);
    const outcome = await terminate(record, verification);
    log({
      action: 'abrupt-host-death-cleanup', reason: outcome,
      verification, workspaceRoot: record.workspaceRoot, language: record.language,
      serverName: record.serverName, executable: record.executable, pid: record.pid,
      hostPid: record.hostPid,
    });
  }
  process.exit(0);
}
const timer = setInterval(() => { if (parentGone()) { clearInterval(timer); void sweep(); } }, pollMs);
if (parentGone()) { clearInterval(timer); void sweep(); }
`;

let watchdogPid: number | undefined;

function ensureWatchdog(paths: OwnershipPaths): void {
  if (!isPosixGroupPlatform()) return;
  if (watchdogPid !== undefined && isAlive(watchdogPid)) return;
  const host = hostIdentity();
  try {
    const child = spawn(process.execPath, [
      '-e',
      WATCHDOG_SCRIPT,
      String(host.pid),
      host.startTime ?? '',
      paths.records,
      paths.actions,
      String(LSP_PROCESS.WATCHDOG_POLL_MS),
      String(LSP_PROCESS.TERMINATE_GRACE_MS),
    ], {
      detached: true,
      stdio: 'ignore',
    });
    const spawnedPid = child.pid;
    child.on?.('error', (error: Error) => {
      if (spawnedPid === undefined || watchdogPid === spawnedPid) {
        watchdogPid = undefined;
      }
      appendAction(paths, {
        action: 'watchdog-error',
        reason: (error as NodeJS.ErrnoException).code ?? 'spawn-error',
        error: error.message,
        hostPid: host.pid,
      });
    });
    child.unref?.();
    watchdogPid = typeof spawnedPid === 'number' ? spawnedPid : undefined;
  } catch (error) {
    watchdogPid = undefined;
    appendAction(paths, {
      action: 'watchdog-error',
      reason: (error as NodeJS.ErrnoException)?.code ?? 'spawn-throw',
      error: error instanceof Error ? error.message : String(error),
      hostPid: host.pid,
    });
  }
}

/**
 * Register a just-spawned language server before any initialization traffic is
 * trusted. The caller keeps the returned record and passes it to terminate/unregister.
 */
export function registerOwnedLanguageServer(input: {
  pid: number;
  executable: string;
  args: string[];
  serverName: string;
  language: string;
  workspaceRoot: string;
  dataDir?: string;
}): OwnedLspProcessRecord {
  const host = hostIdentity();
  const identity = readProcessIdentity(input.pid);
  const record: OwnedLspProcessRecord = {
    key: `${input.workspaceRoot}:${input.language}:${input.pid}`,
    hostPid: host.pid,
    hostStartTime: host.startTime,
    pid: input.pid,
    startTime: identity?.startTime ?? null,
    command: identity?.command ?? null,
    executable: input.executable,
    args: [...input.args],
    serverName: input.serverName,
    language: input.language,
    workspaceRoot: input.workspaceRoot,
    registeredAt: Date.now(),
  };
  const paths = upsertRecord(record, input.dataDir);
  appendAction(paths, {
    action: 'register', reason: 'spawned', workspaceRoot: record.workspaceRoot,
    language: record.language, serverName: record.serverName,
    executable: record.executable, pid: record.pid, hostPid: record.hostPid,
    identity: record.startTime && record.command ? 'verified' : 'unavailable',
  });
  ensureWatchdog(paths);
  return record;
}

/** Terminate an owned server tree after verifying PID identity; safe to call after the leader exited. */
export async function terminateOwnedLanguageServer(
  record: OwnedLspProcessRecord,
  reason: string,
  dataDir?: string,
): Promise<Verification> {
  const verification = verifyOwnedProcess(record);
  const paths = ownershipPaths(dataDir);
  if (verification === 'verified-live' || verification === 'verified-group-after-leader-exit') {
    await terminateVerifiedTree(record);
  }
  removeRecord(record.key, dataDir);
  appendAction(paths, {
    action: 'terminate', reason, verification, workspaceRoot: record.workspaceRoot,
    language: record.language, serverName: record.serverName,
    executable: record.executable, pid: record.pid, hostPid: record.hostPid,
  });
  return verification;
}

function ownerIsStillAlive(record: OwnedLspProcessRecord): boolean | null {
  if (!isAlive(record.hostPid)) return false;
  if (!record.hostStartTime) return null;
  const identity = readProcessIdentity(record.hostPid);
  if (!identity) return null;
  if (identity.command.endsWith('<defunct>')) return false;
  return identity.startTime === record.hostStartTime;
}

/**
 * Startup cleanup, called only after the per-data-dir daemon lock is acquired.
 * A live verified owner is never touched; a recycled or unverifiable PID is skipped.
 */
export async function cleanupOwnedLanguageServersAfterDaemonLock(dataDir: string = getUserConfigDir()): Promise<void> {
  const paths = ownershipPaths(dataDir);
  const records = readRecordsFile(paths);
  if (records.length === 0) return;

  for (const record of records) {
    const ownerAlive = ownerIsStillAlive(record);
    if (ownerAlive === true) {
      appendAction(paths, {
        action: 'startup-cleanup', reason: 'skipped-owner-alive', workspaceRoot: record.workspaceRoot,
        language: record.language, serverName: record.serverName, executable: record.executable,
        pid: record.pid, hostPid: record.hostPid,
      });
      continue;
    }
    if (ownerAlive === null) {
      appendAction(paths, {
        action: 'startup-cleanup', reason: 'skipped-owner-identity-unknown', workspaceRoot: record.workspaceRoot,
        language: record.language, serverName: record.serverName, executable: record.executable,
        pid: record.pid, hostPid: record.hostPid,
      });
      continue;
    }

    const verification = verifyOwnedProcess(record);
    if (verification === 'verified-live' || verification === 'verified-group-after-leader-exit') {
      await terminateVerifiedTree(record);
      removeRecord(record.key, dataDir);
    } else if (verification === 'already-gone' || verification === 'skipped-identity-mismatch') {
      // A mismatch means this PID no longer belongs to the recorded server; retaining
      // the row would only risk a future false positive after another recycle.
      removeRecord(record.key, dataDir);
    }
    appendAction(paths, {
      action: 'startup-cleanup', reason: verification === 'verified-live' || verification === 'verified-group-after-leader-exit'
        ? 'terminated-leftover'
        : verification,
      verification,
      workspaceRoot: record.workspaceRoot,
      language: record.language,
      serverName: record.serverName,
      executable: record.executable,
      pid: record.pid,
      hostPid: record.hostPid,
    });
  }
}

