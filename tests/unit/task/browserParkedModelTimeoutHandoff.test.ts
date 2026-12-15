// 后台行的终态收线：模型错误不再跳过仍活着的浏览器接管。撞顶、目标中止、已批删除保持原出口。
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';

const sessions = vi.hoisted(() => ({
  session: null as { id: string; title: string; status: string } | null,
  messages: [] as Message[],
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => sessions.session,
    getMessages: async () => sessions.messages,
    getSessionTitle: () => sessions.session?.title,
    addMessageToSession: async () => undefined,
    updateSession: async () => undefined,
  }),
}));

import { BACKGROUND_TASK_BROWSER_TAKEOVER, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../src/shared/constants';
import { closeBackgroundRunAtTerminal, settleBackgroundOnTaskComplete } from '../../../src/host/task/backgroundTaskTerminal';
import { getBackgroundTaskManager, resetBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { recordApprovedRmSettlementTargets } from '../../../src/host/session/approvedRmSettlementTargets';
import { getKeptBrowserRegistry } from '../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import { notificationService } from '../../../src/host/services/infra/notificationService';

const PARK_MESSAGES: Message[] = [
  { id: 'u', role: 'user', content: 'Sign in', timestamp: 1 },
  { id: 'calls', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'fill', name: 'Browser', arguments: {} }] },
  { id: 'results', role: 'tool', content: '', timestamp: 3, toolResults: [
    { toolCallId: 'fill', success: false, metadata: { code: 'SECRET_REF_ORIGIN_MISMATCH', surfaceSessionState: 'waiting_human' } },
  ] },
];

function row(sessionId: string) {
  return getBackgroundTaskManager().getAllTasks().find((task) => task.sessionId === sessionId);
}

describe('background terminal keeps a live browser takeover across a model error', () => {
  const sessionId = 'park-terminal-session';
  const serviceKey = 'park-terminal-browser';
  const runId = 'park-terminal-run';
  let alive: { mockRestore: () => void };

  afterEach(() => {
    alive?.mockRestore();
    getKeptBrowserRegistry().markClosed(sessionId, serviceKey);
    getBackgroundTaskManager().moveToForeground(sessionId);
    resetBackgroundTaskManager();
    vi.restoreAllMocks();
  });

  async function runningRow(): Promise<void> {
    sessions.session = { id: sessionId, title: '登录', status: 'running' };
    sessions.messages = PARK_MESSAGES;
    alive = vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
    vi.spyOn(notificationService, 'notifyNeedsInput').mockImplementation(() => {});
    vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => {});
    vi.spyOn(notificationService, 'retractNeedsInput').mockImplementation(() => {});
    getKeptBrowserRegistry().register({
      conversationId: sessionId,
      serviceKey,
      url: 'http://example.test/login',
      title: 'Login',
      reason: 'takeover',
      browserService: { listTabs: () => [{}] },
    });
    expect(await getBackgroundTaskManager().moveToBackground(sessionId)).toBe(true);
  }

  it('settles the error and the run error with the takeover service key', async () => {
    await runningRow();
    await settleBackgroundOnTaskComplete(sessionId, sessionId, { summary: 'timed out' }, undefined, runId, {
      goalAbortCode: RUN_ERROR_CODE_MAX_ITERATIONS,
      message: 'turn limit',
    });
    expect(row(sessionId)?.status).toBe('running');

    await settleBackgroundOnTaskComplete(sessionId, sessionId, { summary: 'timed out' }, undefined, runId, {
      message: 'Provider API first-byte timeout (30000ms)',
      code: 'RUN_FAILED',
    });
    expect(row(sessionId)).toMatchObject({
      status: 'completed',
      completionMessage: BACKGROUND_TASK_BROWSER_TAKEOVER,
    });

    expect(await getBackgroundTaskManager().moveToBackground(sessionId)).toBe(true);
    const capped = await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map([
      [sessionId, { message: 'max steps', code: RUN_ERROR_CODE_MAX_ITERATIONS, goalAbortCode: RUN_ERROR_CODE_MAX_ITERATIONS }],
    ]), runId);
    expect(capped.settlementInput.status).toBe('error');
    expect(capped.settlementInput.browserTakeoverServiceKey).toBeUndefined();
    expect(row(sessionId)?.status).toBe('failed');
    expect(row(sessionId)?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);

    expect(await getBackgroundTaskManager().moveToBackground(sessionId)).toBe(true);
    const handedOff = await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map([
      [sessionId, { message: 'Provider API HTTP 502', code: 'RUN_FAILED' }],
    ]), runId);
    expect(handedOff.settlementInput).toMatchObject({ status: 'completed', browserTakeoverServiceKey: serviceKey });
    expect(row(sessionId)?.completionMessage).toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);

    getKeptBrowserRegistry().consumeTakeoverPark(sessionId, serviceKey);
    expect(await getBackgroundTaskManager().moveToBackground(sessionId)).toBe(true);
    const missed = await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map([
      [sessionId, { message: 'Provider API first-byte timeout (30000ms)', code: 'RUN_FAILED' }],
    ]), runId);
    expect(missed.settlementInput.status).toBe('error');
    expect(missed.settlementInput.browserTakeoverServiceKey).toBeUndefined();
    expect(row(sessionId)?.status).toBe('failed');
  });

  it('does not replace an approved-rm exit when the model errors beside a live park', async () => {
    await runningRow();
    const dir = mkdtempSync(path.join(tmpdir(), 'park-rm-'));
    const target = path.join(dir, 'keep.txt');
    writeFileSync(target, 'keep');
    recordApprovedRmSettlementTargets(sessionId, runId, [target]);
    const closed = await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map([
      [sessionId, { message: 'Provider API HTTP 502', code: 'RUN_FAILED' }],
    ]), runId);
    expect(closed.settlementInput.status).toBe('error');
    expect(closed.settlementInput.browserTakeoverServiceKey).toBeUndefined();
    expect(row(sessionId)?.completionMessage).not.toBe(BACKGROUND_TASK_BROWSER_TAKEOVER);
  });
});
