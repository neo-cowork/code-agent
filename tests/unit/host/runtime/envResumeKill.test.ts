import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, type TestContext, vi } from 'vitest';
vi.unmock('better-sqlite3');

// Includes two fresh Node processes loading the host on a shared CI worker.
// The waiter and completion deadlines are asserted inside the child.
const PROCESS_CASE_TIMEOUT_MS = 120_000;
const useProcessGroup = process.platform !== 'win32';

function killChild(child: ReturnType<typeof spawn>): void {
  if (useProcessGroup) process.kill(-child.pid!, 'SIGKILL');
  else child.kill('SIGKILL');
}

// The fast gate runs one file worker. Build the child once instead of loading the
// host through tsx in 46 processes. Only the script is shared, never the run DB.
let bundleDir: string;
beforeAll(async () => {
  bundleDir = mkdtempSync(path.join(tmpdir(), 'env-kill-bundle-'));
  symlinkSync(realpathSync('node_modules'), path.join(bundleDir, 'node_modules'), 'junction');
  await build({
    entryPoints: ['tests/fixtures/envResumeKillChild.ts'],
    outfile: path.join(bundleDir, 'child.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
});
afterAll(() => {
  if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
});

/** Park a child holding an env_blocked run, SIGKILL it, then run the recover-mode child. */
async function killThenRecover({ onTestFinished }: TestContext, parkMode: string, recoverMode: string): Promise<{ first: string; second: string }> {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-kill-')));
  const file = path.join(directory, 'run.db');
  const script = path.join(bundleDir, 'child.mjs');
  const children: ReturnType<typeof spawn>[] = [];
  let stopped = false;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    for (const owned of children) {
      if (owned.pid && owned.exitCode === null && owned.signalCode === null) {
        try {
          killChild(owned);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
    }
    rmSync(directory, { recursive: true, force: true });
  };
  onTestFinished(cleanup);
  const start = (mode: string, parkPid?: number) => {
    if (stopped) throw new Error('Kill harness already stopped');
    // Recover children need DEBUG=true: CLI mode gates info/warn at the logger instance
    // level, and the EnvResumeWaiter arm/stop lines are the evidence under test.
    const args = [script, mode, directory, file, parkMode];
    if (parkPid !== undefined) args.push(String(parkPid));
    // ProcessEnv keeps the index signature so FORCE_COLOR can be removed.
    // A fresh object of only the keys written here does not have that property,
    // and FORCE_COLOR left set makes Node ignore NO_COLOR in the child.
    const env: NodeJS.ProcessEnv = { ...process.env, CODE_AGENT_CLI_MODE: 'true', CODE_AGENT_WEB_MODE: 'false', DEBUG: mode.startsWith('park') ? 'false' : 'true', CODE_AGENT_NO_RUNTIME_AUTOINSTALL: '1', CODE_AGENT_DATA_DIR: directory, NO_COLOR: '1' };
    delete env.FORCE_COLOR;
    const child = spawn(process.execPath, args, {
      env,
      detached: useProcessGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child); return child;
  };
  let first = '', second = '';
  try {
    const child = start(parkMode);
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await new Promise<void>((resolve, reject) => {
      child.stdout!.on('data', (chunk) => { first += String(chunk); if (/READY \d+/.test(first)) resolve(); });
      child.stderr!.on('data', (chunk) => { first += String(chunk); });
      child.once('error', reject); child.once('exit', (code) => reject(new Error(`park process exited ${code}: ${first}`)));
    });
    expect(first).toContain('env_blocked');
    const early = recoverMode.startsWith('recover-mail-early');
    const earlyChild = early ? start(recoverMode, child.pid) : undefined;
    if (earlyChild) {
      await new Promise<void>((resolve, reject) => {
        let bootSettled = false;
        const take = (chunk: Buffer | string) => {
          second += String(chunk);
          if (!bootSettled && second.includes('BOOTED')) { bootSettled = true; resolve(); }
        };
        earlyChild.stdout!.on('data', take);
        earlyChild.stderr!.on('data', take);
        earlyChild.once('error', reject);
        earlyChild.once('exit', (code) => { if (!bootSettled) reject(new Error(`recover exited ${code} before BOOTED: ${second}`)); });
      });
    }
    const killLine = `KILL -9 ${child.pid}\n`;
    process.stdout.write(killLine);
    killChild(child); await exited;
    expect(child.signalCode).toBe('SIGKILL');
    const next = earlyChild ?? start(recoverMode);
    const code = await new Promise<number | null>((resolve, reject) => {
      if (!earlyChild) {
        next.stdout!.on('data', (chunk) => { second += String(chunk); });
        next.stderr!.on('data', (chunk) => { second += String(chunk); });
      }
      next.once('error', reject); next.once('close', resolve);
    });
    console.log(`PROCESS_ONE_RAW (${parkMode})\n` + first); console.log(`PROCESS_TWO_RAW (${recoverMode})\n` + second);
    if (process.env.ENV_RESUME_EVIDENCE_DIR) {
      const name = `${parkMode}--${recoverMode}`;
      writeFileSync(path.join(process.env.ENV_RESUME_EVIDENCE_DIR, `kill-${name}.log`), first + killLine + second);
    }
    expect(code, second).toBe(0);
    for (const owned of children) expect(() => process.kill(owned.pid!, 0)).toThrow();
    process.stdout.write(`OWNED_PROCESSES_EXITED ${children.map((owned) => owned.pid).join(' ')}\n`);
    return { first, second };
  } finally {
    cleanup();
  }
}

const labeledLine = (raw: string, label: string): string | undefined =>
  raw.split('\n').find((line) => line.startsWith(`${label} `));
/** util.inspect prints `entry` on the lines after the arm log header. */
const armBlock = (raw: string): string => {
  const lines = raw.split('\n');
  const start = lines.findIndex((line) => line.includes('Environment auto-continue armed on session return'));
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && line.trim() === '}');
  return lines.slice(start, end < 0 ? start + 6 : end + 1).join('\n');
};
const countUserMessages = (raw: string): number =>
  (labeledLine(raw, 'MESSAGES')?.match(/"role":"user"/g) ?? []).length;
const countsLine = (raw: string): Record<string, unknown> | undefined => {
  const match = raw.match(/^COUNTS (\{.*\})$/m);
  return match ? JSON.parse(match[1]) as Record<string, unknown> : undefined;
};

describe.concurrent('environment park survives process kill', () => {
  it('startup observes only; REST session return arms the waiter and auto-continues the same run', async (context) => {
    const { second } = await killThenRecover(context, 'park', 'recover');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('ENTRY_REST {"status":200,"success":true,"id":"env-session"');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('GET /sessions/:id');
    expect(second).toContain('AFTER_GREEN');
    expect(second).toContain('"status":"completed"');
    expect(second).toContain('"seenCalls":["env-call"]');
    expect(second).toContain('"seenRuns":["env-run"]');
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it('startup observes only; domain session load return arms the waiter and auto-continues the same run', async (context) => {
    const { second } = await killThenRecover(context, 'park', 'recover-domain');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('ENTRY_DOMAIN {"id":"env-session"}');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('domain:session:load');
    expect(second).toContain('AFTER_GREEN');
    expect(second).toContain('"status":"completed"');
    expect(second).toContain('"seenCalls":["env-call"]');
    expect(second).toContain('"seenRuns":["env-run"]');
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it('three returns inside one poll interval arm exactly one loop with single-loop probe ticks', async (context) => {
    const { second } = await killThenRecover(context, 'park', 'recover-repeat');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect((second.match(/^WAITER_LOG .*armed on session return/gm) ?? []).length).toBe(1);
    expect(second).toContain('AFTER_GREEN');
    expect(second).toContain('"status":"completed"');
    expect(countsLine(second)).toMatchObject({ executions: 1, resumes: 1 });
    const probeCalls = Number(second.match(/^PROBE_CALLS (\d+)$/m)?.[1]);
    expect(probeCalls).toBeGreaterThanOrEqual(2);
    expect(probeCalls).toBeLessThanOrEqual(3);
  }, PROCESS_CASE_TIMEOUT_MS);

  it('without a session return nothing polls or continues even with a green probe registered', async (context) => {
    const { second } = await killThenRecover(context, 'park', 'recover-noentry');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('AFTER_NOENTRY');
    expect(second).toContain('"status":"waiting"');
    expect(second).toContain('PROBE_CALLS 0');
    expect(countsLine(second)).toMatchObject({ resumes: 0 });
    expect(second).not.toContain('Environment auto-continue armed on session return');
  }, PROCESS_CASE_TIMEOUT_MS);

  it('a red environment times the armed loop out after return and stays manually continuable', async (context) => {
    const { second } = await killThenRecover(context, 'park', 'recover-timeout');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('WARN [EnvResumeWaiter] Environment auto-continue stopped');
    expect(second).toContain("reason: 'timeout'");
    expect(second).toContain("runId: 'env-run'");
    expect(second).toContain("sessionId: 'env-session'");
    expect(second).toContain('TIMEOUT_WAITER_LOG');
    expect(second).toContain('AFTER_TIMEOUT');
    expect(labeledLine(second, 'AFTER_TIMEOUT')).toContain('"status":"waiting"');
    expect(second).toContain('AFTER_MANUAL');
    expect(labeledLine(second, 'AFTER_MANUAL')).toContain('"status":"completed"');
    // The manual continue after the timeout completes the run exactly once (the child
    // asserts the auto-continuer count was 0 at AFTER_TIMEOUT before going manual).
    expect(countsLine(second)).toMatchObject({ executions: 1, resumes: 1 });
  }, PROCESS_CASE_TIMEOUT_MS);

  it('a sideEffect tool is never re-executed through the session-return auto-continue', async (context) => {
    const { second } = await killThenRecover(context, 'park-write', 'recover-write');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('AFTER_GREEN');
    expect(second).toContain('"status":"completed"');
    expect(second).toContain('TOOL_BEGINS 1');
    expect(second).toContain('interrupted:');
    expect(second).toContain('"toolCallId":"env-call"');
    expect(countUserMessages(second)).toBe(1);
    expect(countsLine(second)).toMatchObject({ executions: 0, resumes: 1, seenCalls: [], seenRuns: [] });
  }, PROCESS_CASE_TIMEOUT_MS);

  it('④ mail draft, kill before the grant: the park survives restart, then grant + return saves exactly one draft', async (context) => {
    const { first, second } = await killThenRecover(context, 'park-mail', 'recover-mail');
    expect(first).toContain('"target\\":\\"mail');
    expect(labeledLine(first, 'PARK_APPROVAL_CARDS')).toBe('PARK_APPROVAL_CARDS [{"tool":"mail_draft"}]');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('"status":"completed"');
    expect(second).toContain('not run: Mail automation permission was missing');
    expect(second).not.toContain('process crashed');
    expect(labeledLine(second, 'MAIL_DRAFT')).toContain('"attempts":1,"saved":1,"saves":1');
    expect(labeledLine(second, 'APPROVAL_CARDS')).toContain('["mail_draft"]');
    expect(labeledLine(second, 'APPROVAL_CARD_DETAILS')).toBe('APPROVAL_CARD_DETAILS [{"tool":"mail_draft","approvedBeforeRestart":true}]');
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it('④ mail draft, kill after the grant but before the resume: restart resumes the same run and saves one draft, not two', async (context) => {
    const { second } = await killThenRecover(context, 'park-mail', 'recover-mail-granted');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('"status":"completed"');
    expect(second).toContain('not run: Mail automation permission was missing');
    expect(labeledLine(second, 'MAIL_DRAFT')).toContain('"attempts":1,"saved":1,"saves":1');
    expect(labeledLine(second, 'APPROVAL_CARDS')).toContain('["mail_draft"]');
    expect(labeledLine(second, 'APPROVAL_CARD_DETAILS')).toBe('APPROVAL_CARD_DETAILS [{"tool":"mail_draft","approvedBeforeRestart":true}]');
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it.for(['recipient', 'subject', 'body', 'other-run'])('restart approval note is absent when the reissue varies %s', { timeout: PROCESS_CASE_TIMEOUT_MS }, async (variant, context) => {
    const { second } = await killThenRecover(context, 'park-mail', `recover-mail-${variant}`);
    expect(labeledLine(second, 'APPROVAL_CARD_DETAILS')).toBe('APPROVAL_CARD_DETAILS [{"tool":"mail_draft"}]');
  });

  it('restart approval note is absent when the park was skill-preapproved', async (context) => {
    const { first, second } = await killThenRecover(context, 'park-mail-preapproved', 'recover-mail-granted');
    expect(labeledLine(first, 'PARK_APPROVAL_CARDS')).toBe('PARK_APPROVAL_CARDS []');
    expect(labeledLine(second, 'APPROVAL_CARD_DETAILS')).toBe('APPROVAL_CARD_DETAILS [{"tool":"mail_draft"}]');
  }, PROCESS_CASE_TIMEOUT_MS);

  it('mail draft, kill inside the continuation: session return resumes the same run and saves one draft', async (context) => {
    const { first, second } = await killThenRecover(context, 'park-mail-continuing', 'recover-mail-granted');
    expect(labeledLine(first, 'INSIDE_CONTINUATION')).toContain('"status":"running"');
    expect(labeledLine(first, 'KILL_SESSION')).toContain('"status":"running","attempts":1,"saved":0');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(labeledLine(second, 'AFTER_GREEN')).toContain('"runId":"env-run"');
    expect(labeledLine(second, 'AFTER_RETURN')).toContain('"sessionStatus":"idle","runStatus":"completed","userMessages":1');
    expect(labeledLine(second, 'AFTER_RETURN')).toContain('"subjects":["Rollback plan 3"],"seenRuns":["env-run"]');
    expect(labeledLine(second, 'MAIL_DRAFT')).toContain('"attempts":1,"saved":1,"saves":1');
    expect(labeledLine(second, 'APPROVAL_CARDS')).toContain('["mail_draft"]');
    expect(labeledLine(second, 'APPROVAL_CARD_DETAILS')).toBe('APPROVAL_CARD_DETAILS [{"tool":"mail_draft","approvedBeforeRestart":true}]');
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it.for([
    [200, 'recover-mail-model', 'GET /sessions/:id'],
    [500, 'recover-mail-model', 'GET /sessions/:id'],
    [1000, 'recover-mail-model', 'GET /sessions/:id'],
    [200, 'recover-mail-model-domain', 'domain:session:load'],
    [500, 'recover-mail-model-domain', 'domain:session:load'],
    [1000, 'recover-mail-model-domain', 'domain:session:load'],
  ] as const)('model call killed at %dms via %s re-parks env_blocked and saves one draft', { timeout: PROCESS_CASE_TIMEOUT_MS }, async ([offset, recoverMode, entry], context) => {
    const { first, second } = await killThenRecover(context, `park-mail-model-${offset}`, recoverMode);
    const kill = labeledLine(first, 'KILL_SESSION');
    expect(kill).toContain('"phase":"after_model_dispatch"');
    expect(kill).toContain('"envResumePending":{');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(labeledLine(second, 'STARTUP_PARK')).toContain('"status":"waiting"');
    expect(labeledLine(second, 'STARTUP_PARK')).toContain('"interruptCause":"env_blocked"');
    const arm = armBlock(second);
    expect(arm).toContain('Environment auto-continue armed on session return');
    expect(arm).toContain(`entry: '${entry}'`);
    expect(labeledLine(second, 'MAIL_DRAFT')).toContain('"attempts":1,"saved":1,"saves":1');
    expect(labeledLine(second, 'SESSION')).toContain('"status":"idle"');
    expect(labeledLine(second, 'AFTER_GREEN')).not.toContain('"interruptCause":"env_blocked"');
    expect(second).toContain('not run: Mail automation permission was missing');
  });

  it.for([
    ['recover-mail-early', 'GET /sessions/:id'],
    ['recover-mail-early-domain', 'domain:session:load'],
  ] as const)('entry before reclaim via %s waits for the sweeper and saves one draft', { timeout: PROCESS_CASE_TIMEOUT_MS }, async ([recoverMode, entry], context) => {
    const { first, second } = await killThenRecover(context, 'park-mail-early', recoverMode);
    expect(labeledLine(first, 'KILL_SESSION')).toContain('"envResumePending":{');
    expect(second).toContain('BOOTED');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(labeledLine(second, 'AFTER_RECLAIM')).toContain('"status":"waiting"');
    expect(labeledLine(second, 'AFTER_RECLAIM')).toContain('"interruptCause":"env_blocked"');
    expect(labeledLine(second, 'AFTER_RECLAIM_STATE')).toContain('"envResumePending"');
    const arm = armBlock(second);
    expect(arm).toContain('Environment auto-continue armed on session return');
    expect(arm).toContain(`entry: '${entry}'`);
    expect(labeledLine(second, 'MAIL_DRAFT')).toContain('"attempts":1,"saved":1,"saves":1');
    expect(labeledLine(second, 'SESSION')).toContain('"status":"idle"');
    expect(labeledLine(second, 'AFTER_GREEN')).not.toContain('"interruptCause":"env_blocked"');
  });

  it('kill after the resumed tool checkpoint leaves exactly one saved draft', async (context) => {
    const { first, second } = await killThenRecover(context, 'park-mail-tool', 'recover-mail-tool');
    const kill = labeledLine(first, 'KILL_SESSION');
    expect(kill).toContain('"phase":"tool_dispatched"');
    expect(kill).toContain('"envResumePending":null');
    expect(kill).toContain('"saved":1');
    expect(labeledLine(second, 'MAIL_DRAFT')).toContain('"attempts":0,"saved":0,"saves":1');
    expect(second).not.toContain('Environment auto-continue armed on session return');
  }, PROCESS_CASE_TIMEOUT_MS);

  it('calendar fallback: kill + restart + granted + failed auto-continue surfaces fallback and Retry recovers same run', async (context) => {
    const { second } = await killThenRecover(context, 'park-calendar', 'recover-calendar-fail');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('GET /sessions/:id');
    expect(second).toContain('Environment auto-continue continuing');
    expect(labeledLine(second, 'AFTER_CALENDAR_FALLBACK')).toContain('"reason":"failed"');
    expect(labeledLine(second, 'AFTER_CALENDAR_FALLBACK')).toContain('"status":"interrupted"');
    expect(labeledLine(second, 'STALE_RETRY_HTTP')).toBe('STALE_RETRY_HTTP 409');
    expect(labeledLine(second, 'RETRY_HTTP')).toContain('"status":200');
    expect(labeledLine(second, 'AFTER_CALENDAR_RETRY')).toContain('"status":"completed"');
    expect(second).toContain('Project handover');
    expect(countsLine(second)).toMatchObject({ executions: 2, resumes: 1 });
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it('calendar fallback: kill + restart + granted + timed-out auto-continue fences delayed completion and duplicate retry', async (context) => {
    const { second } = await killThenRecover(context, 'park-calendar', 'recover-calendar-timeout');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('domain:session:load');
    expect(second).toContain('Environment auto-continue continuing');
    expect(labeledLine(second, 'AFTER_CALENDAR_FALLBACK')).toContain('"reason":"timeout"');
    expect(labeledLine(second, 'AFTER_CALENDAR_FALLBACK')).toContain('"status":"interrupted"');
    expect(labeledLine(second, 'AFTER_DELAYED_COMPLETION')).toBe('AFTER_DELAYED_COMPLETION {"status":"waiting","resumes":0,"toolMessages":0}');
    expect(labeledLine(second, 'STALE_RETRY_HTTP')).toBe('STALE_RETRY_HTTP 409');
    expect(labeledLine(second, 'DUPLICATE_RETRY_HTTP')).toContain('"alreadyContinuing":true');
    expect(labeledLine(second, 'RETRY_HTTP')).toContain('"status":200');
    expect(labeledLine(second, 'AFTER_CALENDAR_RETRY')).toContain('"status":"completed"');
    expect(second).toContain('Project handover');
    expect(countsLine(second)).toMatchObject({ executions: 2, resumes: 1 });
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);

  it('calendar green path: kill + restart + granted + healthy replay completes automatically without fallback', async (context) => {
    const { second } = await killThenRecover(context, 'park-calendar', 'recover-calendar-green');
    expect(second).toContain('STARTUP_AUTO_CONTINUES 0 RECOVERY_HANDLER_CALLS 0');
    expect(second).toContain('Environment auto-continue armed on session return');
    expect(second).toContain('Environment auto-continue continuing');
    expect(labeledLine(second, 'AFTER_GREEN')).toContain('"status":"completed"');
    expect(second).not.toContain('autoRecoveryFallback');
    expect(second).toContain('Project handover');
    expect(countsLine(second)).toMatchObject({ executions: 1, resumes: 1 });
    expect(countUserMessages(second)).toBe(1);
  }, PROCESS_CASE_TIMEOUT_MS);
});
