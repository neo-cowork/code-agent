// ============================================================================
// LSP process ownership — deterministic fault-injection tests (no mocks)
// ============================================================================
// Real child processes, real ps identity, real cleanup. The matrix pins the
// contract acceptance ③ depends on:
// - a verified owned leftover is terminated (group and descendants)
// - a recycled/mismatched PID is never signalled (control process survives)
// - an unrelated process is never touched
// - already-gone rows are reaped without signalling anything
// - a live owner host is never reaped by startup cleanup
// ============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  registerOwnedLanguageServer,
  terminateOwnedLanguageServer,
  cleanupOwnedLanguageServersAfterDaemonLock,
  type OwnedLspProcessRecord,
} from '../../../../src/host/lsp/processOwnership';

function psIdentity(pid: number): { startTime: string; command: string } | null {
  try {
    const raw = execFileSync('ps', ['-p', String(pid), '-o', 'lstart=,command='], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const parsed = /^(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*)$/.exec(raw);
    return parsed ? { startTime: parsed[1], command: parsed[2] } : null;
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnSleeper(label: string): number {
  const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, 30000) // ${label}`], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  if (typeof child.pid !== 'number') throw new Error('sleeper spawn failed');
  return child.pid;
}

function killTree(pid: number): void {
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}

function writeRecords(dataDir: string, records: OwnedLspProcessRecord[]): void {
  const dir = path.join(dataDir, 'lsp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'owned-processes.json'), `${JSON.stringify(records, null, 2)}\n`);
}

function readActionLog(dataDir: string): Array<Record<string, unknown>> {
  const file = path.join(dataDir, 'lsp', 'owned-process-actions.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function fabricateRecord(pid: number, overrides: Partial<OwnedLspProcessRecord>): OwnedLspProcessRecord {
  const identity = psIdentity(pid);
  return {
    key: `test-ws:typescript:${pid}`,
    hostPid: 999_999_999, // definitely dead — no such pid
    hostStartTime: 'Wed Dec 16 00:00:00 2020',
    pid,
    startTime: identity?.startTime ?? null,
    command: identity?.command ?? null,
    executable: '/fake/typescript-language-server',
    args: ['--stdio'],
    serverName: 'typescript-language-server',
    language: 'typescript',
    workspaceRoot: '/test-ws',
    registeredAt: Date.now(),
    ...overrides,
  };
}

describe('LSP process ownership (fault injection, real processes)', () => {
  let dataDir: string;
  const priorDataDir = process.env.CODE_AGENT_DATA_DIR;
  const cleanupPids: number[] = [];

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-ownership-test-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });

  afterEach(() => {
    for (const pid of cleanupPids.splice(0)) killTree(pid);
    if (priorDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = priorDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('shebang-script identity matches after env interpreter rewrite (spawn normalization)', async () => {
    // `#!/usr/bin/env node` scripts read as `/usr/bin/env node <script>` in the first
    // milliseconds and `node <script>` afterwards. Registration must capture an identity
    // that still verifies at terminate time.
    const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-shebang-'));
    const script = path.join(scriptDir, 'fake-ls');
    fs.writeFileSync(script, '#!/usr/bin/env node\nsetTimeout(() => {}, 30000);\n', { mode: 0o755 });
    const child = spawn(script, [], { detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid!;
    cleanupPids.push(pid);

    const record = registerOwnedLanguageServer({
      pid,
      executable: script,
      args: [],
      serverName: 'fake-ls',
      language: 'typescript',
      workspaceRoot: '/test-ws',
      dataDir,
    });
    expect(record.startTime).toBeTruthy();
    expect(record.command).toBeTruthy();
    expect(record.command).not.toContain('/usr/bin/env');

    // let the interpreter rewrite settle, then termination must verify live — not skip
    await new Promise((resolve) => setTimeout(resolve, 800));
    const verification = await terminateOwnedLanguageServer(record, 'test-cleanup', dataDir);
    expect(verification).toBe('verified-live');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(isAlive(pid)).toBe(false);
    fs.rmSync(scriptDir, { recursive: true, force: true });
  });

  it('startup cleanup terminates a verified owned leftover but never a mismatched or unrelated process', async () => {
    const owned = spawnSleeper('owned-leftover');
    const mismatched = spawnSleeper('recycled-control');
    const unrelated = spawnSleeper('unrelated-control');
    cleanupPids.push(owned, mismatched, unrelated);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const ownedRecord = fabricateRecord(owned, {});
    const mismatchRecord = fabricateRecord(mismatched, {
      key: `test-ws:python:${mismatched}`,
      language: 'python',
      // fabricate a command that does not match the live process: a recycled PID scenario
      command: 'node /totally/different/server.js --stdio',
    });
    const goneRecord = fabricateRecord(owned, {
      key: 'test-ws:go:999999998',
      language: 'go',
      pid: 999_999_998,
      startTime: null,
      command: null,
    });
    writeRecords(dataDir, [ownedRecord, mismatchRecord, goneRecord]);

    await cleanupOwnedLanguageServersAfterDaemonLock(dataDir);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(isAlive(owned)).toBe(false);
    expect(isAlive(mismatched)).toBe(true);
    expect(isAlive(unrelated)).toBe(true);

    const rows = readActionLog(dataDir).filter((row) => row.action === 'startup-cleanup');
    const byReason = new Map(rows.map((row) => [String(row.reason), row]));
    expect(byReason.get('terminated-leftover')?.pid).toBe(owned);
    expect(byReason.get('skipped-identity-mismatch')?.pid).toBe(mismatched);

    // unrelated was never in the ledger: no row may mention it at all
    expect(JSON.stringify(rows)).not.toContain(String(unrelated));
  });

  it('startup cleanup skips records whose owner host is still alive', async () => {
    const owned = spawnSleeper('owned-by-live-host');
    cleanupPids.push(owned);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const record = fabricateRecord(owned, {
      hostPid: process.pid,
      hostStartTime: psIdentity(process.pid)?.startTime ?? null,
    });
    writeRecords(dataDir, [record]);

    await cleanupOwnedLanguageServersAfterDaemonLock(dataDir);
    expect(isAlive(owned)).toBe(true);
    const rows = readActionLog(dataDir).filter((row) => row.action === 'startup-cleanup');
    expect(rows.some((row) => row.reason === 'skipped-owner-alive')).toBe(true);
    expect(rows.some((row) => row.reason === 'terminated-leftover')).toBe(false);
  });
});
