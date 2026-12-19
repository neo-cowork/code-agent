import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SLOT_FLOWS } from '../../../scripts/e2e-core/calendarFlows';
import type { CoreResult } from '../../../scripts/e2e-core/result';
import type { AttemptEnv, FlowDef } from '../../../scripts/e2e-core/types';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.resetModules();
});

async function run(mode: 'clean' | 'cleanup' | 'both' | 'probe') {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'core-attempt-'));
  const screenshot = vi.fn(async () => {});
  const close = vi.fn();
  const cancelSessions = vi.fn();
  const stopCapture = vi.fn();
  const page = { goto: vi.fn(), getByTestId: () => ({ waitFor: vi.fn() }), screenshot };
  const context = { newPage: () => page, route: vi.fn(), close };
  const browser = { newContext: () => context, close: vi.fn(async () => {}) };
  const step = vi.fn(async (env: AttemptEnv) => {
    env.sessionIds.push('scenario');
    if (mode === 'both') throw new Error('update failed');
  });
  const cleanup = vi.fn(async () => {
    if (mode !== 'clean') throw new Error('tagged event remains');
  });
  const calendar = SLOT_FLOWS[0];
  const flow: FlowDef = {
    ...calendar, requiresFirstRun: true, steps: [{ text: 'update', run: step }],
    probe: mode === 'probe' ? calendar.probe : undefined,
    cleanup: mode === 'probe' ? calendar.cleanup : cleanup,
  };
  const dumpSlotDb = vi.fn(() => ({
    file: 'snapshot',
    data: { sessions: [], messages: mode === 'cleanup' ? [{
      role: 'assistant', session_id: 'scenario', metadata: JSON.stringify({ agentError: { category: 'auth', httpStatus: 401 } }),
    }] : [] },
  }));
  vi.stubEnv('NEO_E2E_CALENDAR', '');
  vi.stubEnv('CODE_AGENT_E2E', '1');
  vi.doMock('playwright', () => ({ chromium: { launch: () => browser } }));
  vi.doMock('../../../scripts/e2e-core/args', () => ({ parseArgs: () => ({ slot: 2, repeat: 1, out }) }));
  vi.doMock('../../../scripts/e2e-core/calendarFlows', () => ({ pickSlotFlows: () => [flow] }));
  vi.doMock('../../../scripts/e2e-core/flows', () => ({ CORE_FLOW_IDS: [] }));
  vi.doMock('../../../scripts/e2e-core/server', () => ({ captureEvents: () => stopCapture, cancelSessions }));
  vi.doMock('../../../scripts/e2e-core/slotAttach', () => ({ attachSlot: () => ({ port: 0 }), dumpSlotDb }));
  let finish!: (code: number) => void;
  const exit = new Promise<number>(resolve => { finish = resolve; });
  vi.spyOn(process, 'exit').mockImplementation(code => {
    finish(Number(code));
    return undefined as never;
  });
  // The CLI's attempt watchdog normally dies with process.exit.
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    await import('../../../scripts/e2e-core/run');
    const code = await exit;
    const result: CoreResult = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
    const attempt = result.flows[0].attempts[0];
    expect(attempt.db).toBe('snapshot');
    expect(screenshot).toHaveBeenCalledOnce();
    expect(stopCapture).toHaveBeenCalledOnce();
    expect(cancelSessions).toHaveBeenCalledWith(expect.anything(), mode === 'probe' ? [] : ['scenario']);
    expect(close).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalledOnce();
    return { code, attempt, step };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

it('fails cleanup despite a historical provider denial', async () => {
  const { code, attempt } = await run('cleanup');
  expect(attempt.status).toBe('fail');
  expect(attempt.failedStep).toEqual({ n: 2, text: 'cleanup' });
  expect(attempt.reason).toContain('cleanup 失败：tagged event remains');
  expect(code).toBe(1);
});

it('preserves the original failed step and both reasons', async () => {
  const { code, attempt } = await run('both');
  expect(attempt.status).toBe('fail');
  expect(attempt.failedStep).toEqual({ n: 1, text: 'update' });
  expect(attempt.reason).toContain('update failed');
  expect(attempt.reason).toContain('cleanup 失败：tagged event remains');
  expect(code).toBe(1);
});

it('passes a clean attempt', async () => {
  const { code, attempt } = await run('clean');
  expect(attempt.status).toBe('pass');
  expect(code).toBe(0);
});

it('stops at the Calendar probe without mutation', async () => {
  const { code, attempt, step } = await run('probe');
  expect(attempt.failedStep).toEqual({ n: 0, text: expect.stringContaining('NEO_E2E_CALENDAR') });
  expect(attempt.reason).toBe('');
  expect(step).not.toHaveBeenCalled();
  expect(code).toBe(1);
});
