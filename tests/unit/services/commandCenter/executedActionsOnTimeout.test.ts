import Database from 'better-sqlite3';
vi.unmock('better-sqlite3');
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../../../../src/shared/contract';
import type { ConfigService } from '../../../../src/host/services/core/configService';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../../src/shared/constants';
import { createStreamWatchdog } from '../../../../src/host/model/adapters/streamWatchdog';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { applyTestSessionSchema } from '../../../utils/applyTestSessionSchema';
import { HostReasonCode } from '../../../../src/shared/contract/permission';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import type { SessionManager } from '../../../../src/host/services/infra/sessionManager';
import { ExecutedTaskActionsTracker, wasActionExecuted } from '../../../../src/host/services/commandCenter/executedTaskActions';
import { sensitiveStepHandbackResolution } from '../../../../src/host/permissions/cuaSensitiveStep';

const h = vi.hoisted(() => ({
  manager: undefined as unknown,
  db: undefined as unknown as Database.Database,
  repository: undefined as unknown as SessionRepository,
  scenario: 'return_then_timeout' as 'return_then_timeout' | 'denied_press_key' | 'type_then_denied_return' | 'handed_back_then_timeout'
    | 'no_action' | 'read_only' | 'write_stream' | 'write_sse' | 'write_idle' | 'write_502' | 'return_502' | 'handback_return' | 'write_then_timeout' | 'write_return_then_timeout' | 'failed_writes_then_timeout'
    | 'batch_sent' | 'batch_later_step_failed' | 'batch_return_failed' | 'batch_looked_only' | 'batch_unobserved' | 'write_then_batch',
  locale: 'zh' as 'zh' | 'en',
  ending: 'timeout' as 'timeout' | 'idle' | 'refused',
}));

const storage: Pick<SessionManager, 'addMessageToSession' | 'updateMessage'> = {
  addMessageToSession: async (sessionId, message) => {
    h.repository.addMessage(sessionId, message);
  },
  updateMessage: async (id, patch) => {
    h.repository.updateMessage(id, patch);
  },
};

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => storage }));
vi.mock('../../../../src/host/services', () => ({ getSessionManager: () => storage, notificationService: {} }));
vi.mock('../../../../src/host/task/TaskManager', async (original) => ({
  ...await original<typeof import('../../../../src/host/task/TaskManager')>(),
  getTaskManager: () => h.manager,
}));
vi.mock('../../../../src/host/task/backgroundTaskSessionContext', () => ({ getBackgroundTaskSessionContext: async () => null }));
vi.mock('../../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    constructor(private readonly options: { onEvent: (event: AgentEvent) => Promise<void> }) {}
    setSessionId() {}
    setWorkspaceScopeAuthority() {}
    async cancel() {}
    getMessages() { return []; }
    async sendMessage() {
      const emit = (event: AgentEvent) => this.options.onEvent(event);
      if (h.scenario === 'no_action') throw new Error('first-byte timeout');
      if (h.scenario === 'read_only') {
        await emit({ type: 'tool_call_start', data: { id: 'read', name: 'Read', arguments: { file_path: WRITTEN_FILE } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'read', success: true, output: WRITTEN_CONTENT } });
        throw new Error('first-byte timeout');
      }
      if (h.scenario === 'write_stream' || h.scenario === 'write_sse') {
        await emit({ type: 'tool_call_start', data: { id: 'save', name: 'Write', arguments: { file_path: WRITTEN_FILE } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'save', success: true, output: 'saved',
          metadata: { outputPath: WRITTEN_FILE, executionStarted: true } } });
        if (h.scenario === 'write_sse') throw new Error('Xiaomi stream inactivity timeout (45000ms)');
        const watchdog = createStreamWatchdog(DEFAULT_MODEL, 1, 0, { inactivityTimeoutMs: 5 });
        try {
          watchdog.observe({ type: 'text-delta', id: 'partial', text: 'Checking action items' });
          await new Promise<void>(resolve => watchdog.signal.addEventListener('abort', () => resolve(), { once: true }));
          throw watchdog.failure(new Error('aborted'), 0).effectiveErr;
        } finally {
          watchdog.stop();
        }
      }
      if (h.scenario === 'return_502') {
        await emit({ type: 'tool_call_start', data: { id: 'key', name: 'Computer', arguments: { action: 'key', key: 'return' } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'key', success: true, output: 'sent',
          metadata: { executionStarted: true, mcpStructuredContent: { effect: 'unverifiable', verified: false } } } });
        throw Object.assign(new Error('HTTP 502 Bad Gateway'), { statusCode: 502 });
      }
      if (h.scenario === 'handback_return') {
        const handback = sensitiveStepHandbackResolution({ kind: 'password' }, 'done_by_user');
        await emit({ type: 'tool_call_start', data: { id: 'pw', name: 'mcp__cua-driver__type_text', arguments: { text: 'PRIVATE-TEXT' } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'pw', success: true, output: handback.result,
          metadata: { ...handback.metadata, executionStarted: false } } });
        await emit({ type: 'tool_call_start', data: { id: 'key', name: 'Computer', arguments: { action: 'key', key: 'return' } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'key', success: true, output: 'sent' } });
        throw new Error('first-byte timeout');
      }
      if (h.scenario === 'write_idle' || h.scenario === 'write_502' || h.scenario === 'write_then_timeout' || h.scenario === 'write_return_then_timeout') {
        await emit({ type: 'tool_call_start', data: { id: 'w-1', name: 'Write', arguments: { file_path: WRITTEN_FILE, content: WRITTEN_CONTENT } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'w-1', success: true, output: `Created file: ${WRITTEN_FILE}`, metadata: { outputPath: WRITTEN_FILE } } });
        await emit({ type: 'tool_call_start', data: { id: 'w-2', name: 'Edit', arguments: { file_path: 'notes/decisions.md', old_string: WRITTEN_CONTENT, new_string: 'x' } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'w-2', success: true, output: 'edited', metadata: { outputPath: WRITTEN_FILE } } });
        if (h.scenario === 'write_return_then_timeout') {
          await emit({ type: 'tool_call_start', data: { id: 'k-ret', name: 'mcp__cua-driver__press_key', arguments: { key: 'return', pid: 4242 } } });
          await emit({
            type: 'tool_call_end',
            data: {
              toolCallId: 'k-ret', success: true, output: 'Pressed return on pid 4242 (delivery_mode:foreground).',
              metadata: { mcpStructuredContent: { effect: 'unverifiable', path: 'key_events_fg', verified: false }, executionStarted: true },
            },
          });
        }
        if (h.scenario === 'write_idle') return new Promise<void>(resolve => { this.cancel = async () => resolve(); });
        if (h.scenario === 'write_502') throw Object.assign(new Error('HTTP 502 Bad Gateway'), { statusCode: 502 });
        throw new Error('Xiaomi API first-byte timeout (60000ms)');
      }
      if (h.scenario in BATCHES) {
        const batch = BATCHES[h.scenario as keyof typeof BATCHES];
        if (h.scenario === 'write_then_batch') {
          await emit({ type: 'tool_call_start', data: { id: 'w-1', name: 'Write', arguments: { file_path: WRITTEN_FILE, content: WRITTEN_CONTENT } } });
          await emit({ type: 'tool_call_end', data: { toolCallId: 'w-1', success: true, output: 'saved', metadata: { outputPath: WRITTEN_FILE, executionStarted: true } } });
        }
        await emit({ type: 'tool_call_start', data: { id: 'batch', name: 'Computer', arguments: { action: 'computer_batch', actions: batch.actions } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'batch', ...batch.result } });
        if (h.ending === 'idle') return new Promise<void>(resolve => { this.cancel = async () => resolve(); });
        if (h.ending === 'refused') throw new Error('Workspace is locked');
        throw new Error('Xiaomi API first-byte timeout (60000ms)');
      }
      if (h.scenario === 'failed_writes_then_timeout') {
        await emit({ type: 'tool_call_start', data: { id: 'w-denied', name: 'Write', arguments: { file_path: WRITTEN_FILE, content: WRITTEN_CONTENT } } });
        await emit({
          type: 'tool_call_end',
          data: {
            toolCallId: 'w-denied', success: false, output: 'denied',
            metadata: { hostReason: { code: HostReasonCode.PermissionDeniedByUser }, denialSource: 'user', executionStarted: false, outputPath: WRITTEN_FILE },
          },
        });
        for (const metadata of [{ executionStarted: false }, { skipped: true }]) {
          await emit({ type: 'tool_call_start', data: { id: 'w-skip', name: 'Write', arguments: { file_path: WRITTEN_FILE } } });
          await emit({ type: 'tool_call_end', data: { toolCallId: 'w-skip', success: true, output: '', metadata } });
        }
        await emit({ type: 'tool_call_start', data: { id: 'w-failed', name: 'Edit', arguments: { file_path: WRITTEN_FILE, old_string: 'a', new_string: 'b' } } });
        await emit({ type: 'tool_call_end', data: { toolCallId: 'w-failed', success: false, error: 'old_string not found', metadata: { outputPath: WRITTEN_FILE } } });
        throw new Error('first-byte timeout');
      }
      if (h.scenario === 'return_then_timeout') {
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-read', name: 'mcp__cua-driver__get_window_state', arguments: {} },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: { toolCallId: 'c-read', success: true, output: 'window state' },
        });
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-click', name: 'mcp__cua-driver__click', arguments: { element_token: 'secret-token' } },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: { toolCallId: 'c-click', success: true, output: 'clicked' },
        });
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-type', name: 'mcp__cua-driver__type_text', arguments: { text: 'DO-NOT-LEAK-PASSWORD' } },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: { toolCallId: 'c-type', success: true, output: 'typed' },
        });
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-ret', name: 'mcp__cua-driver__press_key', arguments: { key: 'Return' } },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: { toolCallId: 'c-ret', success: true, output: 'submitted' },
        });
        throw new Error('Model first-byte timeout');
      }
      if (h.scenario === 'handed_back_then_timeout') {
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-handed-back', name: 'mcp__cua-driver__type_text', arguments: { text: 'DO-NOT-LEAK-PASSWORD' } },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: {
            toolCallId: 'c-handed-back', success: true, output: 'SENSITIVE_STEP_SKIPPED_BY_USER',
            metadata: { ...sensitiveStepHandbackResolution({ kind: 'password' }, 'skipped').metadata, executionStarted: false },
          },
        });
        throw new Error('Model first-byte timeout');
      }
      if (h.scenario === 'type_then_denied_return') {
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-click-2', name: 'mcp__cua-driver__click', arguments: {} },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: { toolCallId: 'c-click-2', success: true, output: 'clicked' },
        });
        await this.options.onEvent({
          type: 'tool_call_start',
          data: { id: 'c-type-2', name: 'mcp__cua-driver__type_text', arguments: { text: 'DO-NOT-LEAK-PASSWORD' } },
        });
        await this.options.onEvent({
          type: 'tool_call_end',
          data: { toolCallId: 'c-type-2', success: true, output: 'typed' },
        });
      }
      await this.options.onEvent({
        type: 'tool_call_start',
        data: { id: 'c-denied', name: 'mcp__cua-driver__press_key', arguments: { key: 'Return' } },
      });
      await this.options.onEvent({
        type: 'tool_call_end',
        data: {
          toolCallId: 'c-denied',
          success: false,
          output: 'denied',
          metadata: {
            hostReason: { code: HostReasonCode.PermissionDeniedByUser },
            denialSource: 'user',
            executionStarted: false,
          },
        },
      });
      throw new Error('Model first-byte timeout');
    }
  },
}));

import { TaskManager } from '../../../../src/host/task/TaskManager';
import { getBackgroundTaskLedger } from '../../../../src/host/task/backgroundTaskLedger';
import { SessionCommandCenter, type SessionCommandTask } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createForegroundWake } from '../../../../src/host/services/commandCenter/foregroundWake';
vi.mock('../../../../src/host/services/commandCenter/sessionTaskResultLocale', () => ({ resolveSessionTaskResultLocale: () => h.locale }));

interface WakeOptions { allowedToolNames: string[]; turnSystemContext: string[] }

const WRITTEN_FILE = '/tmp/cua-project/notes/decisions.md';
const WRITTEN_CONTENT = 'DO-NOT-LEAK-FILE-CONTENT';

const CLICK = { action: 'click', x: 10, y: 20 };
const RETURN = { action: 'key', key: 'return' };
const TYPED = { action: 'type', text: 'DO-NOT-LEAK-PASSWORD' };
/** What the batch executor returns: one entry per attempted step, nothing for the steps after a failure. */
const attempted = (actions: Array<{ action: string }>, failedAt?: number) => actions
  .slice(0, failedAt === undefined ? undefined : failedAt + 1)
  .map(({ action }, index) => index === failedAt
    ? { index, action, success: false, error: 'DO-NOT-LEAK-STEP-ERROR' }
    : { index, action, success: true });
const batchResult = (actions: Array<{ action: string }>, failedAt?: number) => ({
  success: failedAt === undefined,
  ...(failedAt === undefined ? { output: 'computer_batch completed' } : { error: `batch failed at index ${failedAt}` }),
  metadata: { executionStarted: true, results: attempted(actions, failedAt) },
});
const BATCHES = {
  batch_sent: { actions: [CLICK, TYPED, RETURN], result: batchResult([CLICK, TYPED, RETURN]) },
  batch_later_step_failed: { actions: [RETURN, CLICK, TYPED], result: batchResult([RETURN, CLICK, TYPED], 1) },
  batch_return_failed: { actions: [RETURN, CLICK], result: batchResult([RETURN, CLICK], 0) },
  batch_looked_only: { actions: [{ action: 'move', x: 1, y: 2 }, { action: 'scroll', direction: 'down' }],
    result: batchResult([{ action: 'move' }, { action: 'scroll' }]) },
  batch_unobserved: { actions: [CLICK, RETURN], result: { ...batchResult([CLICK, RETURN]), success: false,
    error: 'Action was delivered, but required post-action observation failed',
    metadata: { ...batchResult([CLICK, RETURN]).metadata, actionDelivered: true } } },
  write_then_batch: { actions: [CLICK, RETURN], result: batchResult([CLICK, RETURN]) },
};

/** Runs the real foreground wake for a settled task and returns the prompt that wakes the main chat. */
async function wakePromptFor(task: SessionCommandTask): Promise<string[]> {
  const prompts: string[] = [];
  const wake = createForegroundWake({
    getTaskManager: () => ({
      getSessionState: () => ({ status: 'idle' }),
      getWaitingQueue: () => [],
      hasActivePrimaryRun: () => false,
      getOrCreateCurrentOrchestrator: () => ({
        isProcessing: () => false,
        getMessages: () => [],
        sendMessage: async (prompt: string) => { prompts.push(prompt); },
      }),
      setSessionContext: () => undefined,
      deliverForegroundReply: async () => undefined,
      setWorkingDirectory: () => undefined,
      on: () => undefined,
      onRunIdle: () => undefined,
      emitAgentEventForSession: () => undefined,
      observeAgentEvents: () => () => undefined,
    }) as never,
    loadSession: async () => ({ id: 'session-cua-timeout', messages: [] }) as never,
    hasQueuedUserInput: () => false,
    isVoiceSession: () => false,
    recordWakeFailureNote: async () => undefined,
    recordWakeDeferredNote: async () => undefined,
    setTimeout: (cb) => setTimeout(cb, 0),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    isOwnerSignedIn: () => true,
    logger: { info: () => undefined, warn: () => undefined },
  });
  await wake(task, 'failed');
  return prompts;
}

describe('ExecutedTaskActionsTracker', () => {
  it('captures mutating desktop and browser actions without leaking secrets or bare printable keys', () => {
    const tracker = new ExecutedTaskActionsTracker();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['mcp__cua-driver__get_window_state', {}],
      ['mcp__cua-driver__press_key', { key: 'Return' }],
      ['mcp__cua-driver__press_key', { key: 'p' }],
      ['mcp__cua-driver__type_text', { text: 'my-secret-password' }],
      ['mcp__cua-driver__hotkey', { keys: ['cmd', 'v'] }],
      ['computer_use', { action: 'observe' }],
      ['computer_use', { action: 'act', mutation: { kind: 'click', elementRef: 'el_123' } }],
      ['computer_use', { action: 'act', mutation: { kind: 'press_key', key: 'Enter' } }],
      ['Browser', { action: 'execute_goal', sentFormData: true }],
      ['Browser', { action: 'press_key', key: 'Enter' }],
    ];
    calls.forEach(([name, args], i) => {
      tracker.recordStart('t1', `c${i}`, name, args);
      tracker.recordEnd('t1', `c${i}`, true);
    });
    const task: { id: string; executedActions?: string[] } = { id: 't1' };
    const note = tracker.applyOnSettle(task, 'failed', 'timeout', undefined, 'en');
    expect(task.executedActions).toEqual([
      'pressed Return',
      'key press',
      'typed text',
      'hotkey Cmd+V',
      'click',
      'pressed Enter',
      'pressed Enter',
    ]);
    expect(note).toContain('pressed Return');
    expect(note).toContain('do not by themselves prove a submission was sent or succeeded');
    expect(note).not.toContain('my-secret-password');
    expect(note).not.toContain('el_123');
    expect(note).not.toMatch(/\bp\b/);
  });

  it('never labels a key press that types a character, even with Shift or Option held', () => {
    const tracker = new ExecutedTaskActionsTracker();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['mcp__cua-driver__press_key', { key: 'p', modifiers: ['shift'] }],
      ['mcp__cua-driver__press_key', { key: '7', modifiers: ['option', 'shift'] }],
      ['mcp__cua-driver__hotkey', { keys: ['shift', 'q'] }],
      ['mcp__cua-driver__press_key', { key: 'v', modifiers: ['cmd', 'shift'] }],
      ['mcp__cua-driver__press_key', { key: 'tab', modifiers: ['shift'] }],
    ];
    calls.forEach(([name, args], i) => {
      tracker.recordStart('typed', `c${i}`, name, args);
      tracker.recordEnd('typed', `c${i}`, true);
    });
    expect(tracker.sentActions('typed', 'en')?.labels)
      .toEqual(['key press', 'hotkey', 'pressed Cmd+Shift+V', 'pressed Shift+Tab']);
  });

  it('limits saved files on cancellation and hides paths outside the project', () => {
    const tracker = new ExecutedTaskActionsTracker();
    const task = { id: 'cancel', workspaceScope: { primaryRoot: '/tmp/project' }, stopped: { content: 'Stopped.' } };
    for (let i = 0; i < 14; i++) {
      tracker.recordStart(task.id, String(i), 'Append', { file_path: `/tmp/outside/report-${i}.md` });
      tracker.recordEnd(task.id, String(i), true);
    }
    const note = tracker.applyOnSettle(task, 'cancelled', 'Stopped.', undefined, 'en');
    expect(note).toContain('saved file report-0.md');
    expect(note).toContain('2 more steps');
    expect(task.stopped.content).toContain('2 more files');
    expect(note + task.stopped.content).not.toMatch(/outside|report-13/);
  });

  it('caps formatted actions and formats bilingual notes', () => {
    for (const [locale, tail] of [['zh', '另有 2 步'], ['en', '2 more steps']] as const) {
      const tracker = new ExecutedTaskActionsTracker();
      for (let i = 0; i < 14; i += 1) {
        tracker.recordStart(`t-${locale}`, `c${i}`, 'mcp__cua-driver__click', {});
        tracker.recordEnd(`t-${locale}`, `c${i}`, true);
      }
      const task: { id: string; executedActions?: string[] } = { id: `t-${locale}` };
      const note = tracker.applyOnSettle(task, 'failed', 'timeout', undefined, locale);
      expect(task.executedActions?.at(-1)).toBe(tail);
      expect(note).toContain(tail);
    }
  });

  it('asks for a check only when a click, key press or typing went through', () => {
    const tracker = new ExecutedTaskActionsTracker();
    const settle = (id: string, name: string, args: Record<string, unknown>) => {
      tracker.recordStart(id, 'c', name, args);
      tracker.recordEnd(id, 'c', true);
      const sent = tracker.sentActions(id, 'en');
      return { sent, note: tracker.applyOnSettle({ id }, 'failed', 'timeout', undefined, 'en') };
    };
    const scrolled = settle('scroll', 'mcp__cua-driver__scroll', { direction: 'down' });
    expect(scrolled.sent).toBeUndefined();
    expect(scrolled.note).not.toContain('check the target window or page first');
    const batch = (id: string, ...actions: string[]) => settle(id, 'computer_use', {
      action: 'computer_batch', actions: actions.map((action) => ({ action })),
    });
    expect(batch('batch-scroll', 'scroll', 'move').sent).toBeUndefined();
    expect(batch('batch-empty').sent).toBeUndefined();
    expect(batch('batch-click', 'move', 'click').sent?.labels).toEqual(['click']);
    const clicked = settle('click', 'computer_use', { action: 'smart_click', text: 'Pay now' });
    expect(clicked.sent).toEqual({ labels: ['click'], locale: 'en' });
    expect(clicked.note).toContain('check the target window or page first');
  });

  it.each(['Computer', 'computer_use'])('labels the delivered steps of a %s batch in order', (tool) => {
    const labels = (actions: unknown, success: boolean, metadata?: Record<string, unknown>) => {
      const tracker = new ExecutedTaskActionsTracker();
      tracker.recordStart('batch', 'c', tool, { action: 'computer_batch', actions });
      tracker.recordEnd('batch', 'c', wasActionExecuted({ success, metadata }), metadata);
      const task: { id: string; executedActions?: string[] } = { id: 'batch' };
      const sent = tracker.sentActions('batch', 'en')?.labels;
      const note = tracker.applyOnSettle(task, 'failed', 'timeout', undefined, 'en');
      expect(`${note} ${sent}`).not.toMatch(/DO-NOT-LEAK|batch|\bp\b/);
      return { all: task.executedActions, sent };
    };
    const steps = [CLICK, { action: 'move', x: 1, y: 2 }, TYPED, { action: 'scroll' }, { action: 'key', key: 'p' }, { action: 'key', key: 's', modifiers: ['cmd'] }, RETURN];
    const inOrder = ['click', 'typed text', 'scroll', 'key press', 'pressed Cmd+S', 'pressed Return'];
    expect(labels(steps, true).all).toEqual(inOrder);
    expect(labels(steps, true, { results: attempted(steps) })).toEqual({ all: inOrder, sent: inOrder.filter((label) => label !== 'scroll') });
    // The step that failed and the ones after it were not carried out.
    expect(labels(steps, false, { executionStarted: true, results: attempted(steps, 4) }).all).toEqual(['click', 'typed text', 'scroll']);
    expect(labels([RETURN, CLICK], false, { executionStarted: true, results: attempted([RETURN, CLICK], 0) }).all).toBeUndefined();
    expect(labels([RETURN], false, { executionStarted: false }).all).toBeUndefined();
    expect(labels([RETURN], false, { executionStarted: true, results: attempted([RETURN]), skipped: true }).all).toBeUndefined();
    // The indexed result says what ran when it differs from the arguments seen at the start.
    expect(labels('[]', true, { results: attempted([CLICK, RETURN]) }).all).toEqual(['click', 'key press']);
    expect(labels([TYPED], true, { results: attempted([CLICK]) }).all).toEqual(['click']);
  });

  it('keeps a delivered key press when only the look afterwards failed', () => {
    const tracker = new ExecutedTaskActionsTracker();
    tracker.recordStart('look', 'c', 'computer_use', RETURN);
    const metadata = { executionStarted: true, actionDelivered: true };
    tracker.recordEnd('look', 'c', wasActionExecuted({ success: false, metadata }), metadata);
    expect(tracker.sentActions('look', 'en')?.labels).toEqual(['pressed Return']);
  });
});

describe('FB-6022 executed actions survive first-byte timeout', () => {
  let center: SessionCommandCenter;
  const woke: SessionCommandTask[] = [];

  beforeEach(() => {
    woke.length = 0;
    h.db = new Database(':memory:');
    applyTestSessionSchema(h.db);
    h.repository = new SessionRepository(h.db);
    h.repository.createSession({
      id: 'session-cua-timeout',
      title: 'Login test',
      modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
      createdAt: 1,
      updatedAt: 1,
    });
    const manager = new TaskManager();
    manager.initialize({ configService: {} as ConfigService, onAgentEvent: () => undefined });
    h.manager = manager;
    center = new SessionCommandCenter(manager, {
      wakeForegroundBrain: async (task) => { woke.push({ ...task }); },
    });
  });

  afterEach(() => {
    center?.dispose();
    h.db.close();
  });

  it('records executed click, typed text (redacted), and Return before first-byte timeout and instructs foreground wake not to deny them', async () => {
    h.scenario = 'return_then_timeout';
    center.spawn({
      sessionId: 'session-cua-timeout',
      title: '登录提交',
      shortName: '登录提交',
      laneKey: 'desktop',
      submissionKey: 'fb-6022-timeout',
      prompt: '在登录窗口输入密码并按回车',
      workspaceScope: createWorkspaceScope('project-cua', [{ sourceId: 'root', path: '/tmp/cua-project', role: 'primary', access: 'read_write' }]),
    });
    await vi.waitFor(() => {
      expect(woke).toHaveLength(1);
    });
    const task = woke[0];
    expect(task.status).toBe('failed');
    expect(task.executedActions).toEqual(['点击', '输入文本', '按下 Return 键']);
    expect(task.resultText).toContain('停下前已执行的操作：点击、输入文本、按下 Return 键');
    expect(task.resultText).toContain('不证明业务提交已发送或已成功');
    expect(task.resultText).not.toContain('DO-NOT-LEAK-PASSWORD');
    expect(task.resultText).not.toContain('secret-token');
    expect(task.resultDisplayText).toBe('Model first-byte timeout');
    expect(getBackgroundTaskLedger().getTask(task.id)?.failure?.message).toBe(task.stopped?.content);
    // What the user reads: check the window first, and only then an offer to continue.
    const note = task.stopped?.content ?? '';
    expect(note).toContain('停下前已经执行了：点击、输入文本、按下 Return 键，结果还没有确认。');
    expect(note.indexOf('请先看一下目标窗口或页面')).toBeGreaterThan(-1);
    expect(note.indexOf('回复「继续」')).toBeGreaterThan(note.indexOf('请先看一下目标窗口或页面'));
    expect(note).not.toContain('让它重试');

    const prompts: string[] = [];
    const wakeOptions: WakeOptions[] = [];
    const wake = createForegroundWake({
      getTaskManager: () => ({
        getSessionState: () => ({ status: 'idle' }),
        getWaitingQueue: () => [],
        hasActivePrimaryRun: () => false,
        getOrCreateCurrentOrchestrator: () => ({
          isProcessing: () => false,
          getMessages: () => [],
          sendMessage: async (prompt: string, _attachments: unknown, options: WakeOptions) => { prompts.push(prompt); wakeOptions.push(options); },
        }),
        setSessionContext: () => undefined,
        deliverForegroundReply: async () => undefined,
        setWorkingDirectory: () => undefined,
        on: () => undefined,
        onRunIdle: () => undefined,
        emitAgentEventForSession: () => undefined,
        observeAgentEvents: () => () => undefined,
      }) as never,
      loadSession: async () => ({ id: 'session-cua-timeout', messages: [] }) as never,
      hasQueuedUserInput: () => false,
      isVoiceSession: () => false,
      recordWakeFailureNote: async () => undefined,
      recordWakeDeferredNote: async () => undefined,
      setTimeout: (cb) => setTimeout(cb, 0),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      isOwnerSignedIn: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });
    await wake(task, 'failed');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('按下 Return 键');
    expect(prompts[0]).toContain('不要将这些已执行的操作说成未执行');
    expect(prompts[0]).toContain('不证明业务提交已发送或已成功');
    expect(prompts[0]).not.toContain('未按回车或未提交');
    // What the main chat is told to say, in the same order.
    const ask = prompts[0].indexOf('请用户先查看目标窗口或页面');
    expect(prompts[0]).toContain('这些操作已经发出、结果还没有确认');
    expect(ask).toBeGreaterThan(-1);
    expect(prompts[0].indexOf('才可以提出继续')).toBeGreaterThan(ask);
    // wake_noop hides the whole turn, so this report must not be able to end with it.
    expect(wakeOptions[0].allowedToolNames).toContain('task_status');
    expect(wakeOptions[0].allowedToolNames).not.toContain('wake_noop');
    expect(wakeOptions[0].turnSystemContext.join('\n')).not.toContain('wake_noop');
    // Nothing sent: the parent may still decide there is nothing worth saying.
    await wake({ ...task, id: 'nothing-sent', executedActions: undefined, sentActions: undefined }, 'failed');
    expect(wakeOptions[1].allowedToolNames).toContain('wake_noop');
    expect(wakeOptions[1].turnSystemContext.join('\n')).toContain('只调用 wake_noop');
  });

  it('does not claim typing was sent when the step was handed back to the user', async () => {
    h.scenario = 'handed_back_then_timeout';
    center.spawn({
      sessionId: 'session-cua-timeout', title: '登录提交', shortName: '登录提交', laneKey: 'desktop',
      submissionKey: 'fb-6022-handed-back', prompt: '在登录窗口输入密码并按回车',
      workspaceScope: createWorkspaceScope('project-cua', [{ sourceId: 'root', path: '/tmp/cua-project', role: 'primary', access: 'read_write' }]),
    });
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    expect(woke[0].status).toBe('failed');
    expect(woke[0].sentActions).toBeUndefined();
    expect(woke[0].executedActions).toBeUndefined();
    expect(woke[0].stopped?.content).toContain('你可以回复「继续」让它重试');
  });

  it('does not record a denied press_key that never executed', async () => {
    h.scenario = 'denied_press_key';
    center.spawn({
      sessionId: 'session-cua-timeout',
      title: '登录提交',
      shortName: '登录提交',
      laneKey: 'desktop',
      submissionKey: 'fb-6022-denied',
      prompt: '在登录窗口按回车',
      workspaceScope: createWorkspaceScope('project-cua', [{ sourceId: 'root', path: '/tmp/cua-project', role: 'primary', access: 'read_write' }]),
    });
    await vi.waitFor(() => {
      expect(woke).toHaveLength(1);
    });
    expect(woke[0].executedActions).toBeUndefined();
    expect(woke[0].resultText).not.toContain('停下前已执行的操作');
    expect(woke[0].resultText).not.toContain('请用户先查看目标窗口或页面');
    expect(woke[0].stopped?.content)
      .toBe('后台任务中途停止了：运行时间太长，被自动停止了。你可以回复「继续」让它重试，已经看过的内容不会丢。');
  });

  it('allows reporting an unsent submission when click and type succeeded but Return was denied', async () => {
    h.scenario = 'type_then_denied_return';
    center.spawn({
      sessionId: 'session-cua-timeout',
      title: '登录提交',
      shortName: '登录提交',
      laneKey: 'desktop',
      submissionKey: 'fb-6022-type-then-denied',
      prompt: '在登录窗口输入密码并按回车',
      workspaceScope: createWorkspaceScope('project-cua', [{ sourceId: 'root', path: '/tmp/cua-project', role: 'primary', access: 'read_write' }]),
    });
    await vi.waitFor(() => {
      expect(woke).toHaveLength(1);
    });
    const task = woke[0];
    expect(task.executedActions).toEqual(['点击', '输入文本']);
    expect(task.resultText).toContain('停下前已执行的操作：点击、输入文本');
    expect(task.resultText).toContain('不证明业务提交已发送或已成功');
    expect(task.resultText).not.toContain('未按回车或未提交');
    expect(task.resultText).not.toContain('DO-NOT-LEAK-PASSWORD');

    const prompts: string[] = [];
    const wakeOptions: WakeOptions[] = [];
    const wake = createForegroundWake({
      getTaskManager: () => ({
        getSessionState: () => ({ status: 'idle' }),
        getWaitingQueue: () => [],
        hasActivePrimaryRun: () => false,
        getOrCreateCurrentOrchestrator: () => ({
          isProcessing: () => false,
          getMessages: () => [],
          sendMessage: async (prompt: string, _attachments: unknown, options: WakeOptions) => { prompts.push(prompt); wakeOptions.push(options); },
        }),
        setSessionContext: () => undefined,
        deliverForegroundReply: async () => undefined,
        setWorkingDirectory: () => undefined,
        on: () => undefined,
        onRunIdle: () => undefined,
        emitAgentEventForSession: () => undefined,
        observeAgentEvents: () => () => undefined,
      }) as never,
      loadSession: async () => ({ id: 'session-cua-timeout', messages: [] }) as never,
      hasQueuedUserInput: () => false,
      isVoiceSession: () => false,
      recordWakeFailureNote: async () => undefined,
      recordWakeDeferredNote: async () => undefined,
      setTimeout: (cb) => setTimeout(cb, 0),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      isOwnerSignedIn: () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });
    await wake(task, 'failed');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('不证明业务提交已发送或已成功');
    expect(prompts[0]).not.toContain('未按回车或未提交');
  });

  function spawnWriteTask(key: string): void {
    center.spawn({
      sessionId: 'session-cua-timeout', title: '整理会议纪要', shortName: '整理会议纪要', laneKey: 'files',
      submissionKey: key, prompt: '把会议纪要里的决定保存到 decisions.md',
      workspaceScope: createWorkspaceScope('project-cua', [{ sourceId: 'root', path: '/tmp/cua-project', role: 'primary', access: 'read_write' }]),
    });
  }

  it.each(['no_action', 'read_only'] as const)('adds no receipt for %s', async (scenario) => {
    h.scenario = scenario;
    spawnWriteTask(scenario);
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    expect(woke[0].executedActions).toBeUndefined();
    expect(woke[0].resultText).not.toContain(WRITTEN_CONTENT);
  });

  function expectPersistedWrite(task: SessionCommandTask) {
    const row = h.repository.getMessages(task.sessionId).find(message => message.id === `session-task-result-${task.id}`);
    expect(row?.content).toContain('decisions.md');
    expect(row?.metadata?.backgroundTaskResult?.summary).toContain('decisions.md');
    const stored = getBackgroundTaskLedger().getTask(task.id);
    expect(stored?.failure?.message).toContain('notes/decisions.md');
    expect(stored?.failure?.message).toBe(row?.metadata?.backgroundTaskResult?.summary);
    expect(stored?.metadata?.resultMarkdown).toBe(stored?.failure?.message);
    expect(stored?.sentActions).toBeUndefined();
  }

  it('persists the file in the idle result and card', async () => {
    center.dispose();
    h.scenario = 'write_idle';
    center = new SessionCommandCenter(h.manager as TaskManager, {
      wakeForegroundBrain: async (task) => { woke.push({ ...task }); },
      slotLedgerOptions: { slotTimeoutMs: 100, cleanupIntervalMs: 50 },
    });
    spawnWriteTask('idle');
    await vi.waitFor(() => expect(woke).toHaveLength(1), { timeout: 3000 });
    expect(woke[0].detail).toContain('没有响应');
    expect(getBackgroundTaskLedger().getTask(woke[0].id)?.failure?.message).toContain('没有响应');
    expectPersistedWrite(woke[0]);
  });

  it.each([
    ['write_stream', 'stream inactivity timeout'],
    ['write_sse', 'Xiaomi stream inactivity timeout (45000ms)'],
  ] as const)('keeps the file on the English card after %s stalls mid-response', async (scenario, diagnostic) => {
    h.scenario = scenario;
    h.locale = 'en';
    try {
      spawnWriteTask(scenario);
      await vi.waitFor(() => expect(woke).toHaveLength(1));
      const task = woke[0];
      expect(task.detail).toBe(diagnostic);
      expect(task.sentActions).toBeUndefined();
      const message = getBackgroundTaskLedger().getTask(task.id)?.failure?.message;
      expect(message).toContain('Saved before stopping: notes/decisions.md.');
      expect(message).not.toMatch(/stream inactivity timeout|[一-龥]/i);
      expect(message).toContain('waiting for the rest of the response');
      expect(task.stopped?.content).toBe(message);
      expectPersistedWrite(task);
    } finally {
      h.locale = 'zh';
    }
  });

  it('reports a saved file after HTTP 502', async () => {
    h.scenario = 'write_502';
    spawnWriteTask('bad-gateway');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    expect(woke[0].status).toBe('failed');
    expectPersistedWrite(woke[0]);
    expect(woke[0].detail).toBe('HTTP 502 Bad Gateway');
    expect(getBackgroundTaskLedger().getTask(woke[0].id)?.failure?.message).toContain('模型服务暂时不可用');
    expect(woke[0].resultText).toContain('已保存文件 notes/decisions.md');
    expect((await wakePromptFor(woke[0]))[0]).toContain('已保存文件 notes/decisions.md');
  });

  it('keeps Return, the cause and the check in the terminal ledger after HTTP 502', async () => {
    h.scenario = 'return_502';
    spawnWriteTask('return-bad-gateway');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    const task = woke[0];
    expect(task.detail).toBe('HTTP 502 Bad Gateway');
    const stored = getBackgroundTaskLedger().getTask(task.id);
    expect(stored?.sentActions).toBe(true);
    expect(stored?.failure?.message).toContain('按下 Return 键');
    expect(stored?.failure?.message).toContain('模型服务暂时不可用');
    expect(stored?.failure?.message).toContain('结果还没有确认');
    expect(stored?.failure?.message).toContain('请先看一下目标窗口或页面');
    expect(stored?.metadata?.resultMarkdown).toBe(stored?.failure?.message);
    expect(stored?.failure?.message).not.toContain('Bad Gateway');
  });

  it('distinguishes the user password step from Return sent by Neo', async () => {
    h.scenario = 'handback_return';
    spawnWriteTask('password');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    expect(woke[0].executedActions).toEqual(['按下 Return 键']);
    expect(woke[0].resultText).toContain('你亲手完成了密码步骤');
    expect(woke[0].resultText).toContain('这些操作已经发出');
    expect(JSON.stringify(woke)).not.toContain('PRIVATE-TEXT');
  });

  it('names a file written before a first-byte timeout as already saved, without its absolute path or contents, and does not count it as a sent action', async () => {
    h.scenario = 'write_then_timeout';
    h.locale = 'zh';
    spawnWriteTask('fb-6022-write');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    const task = woke[0];
    expect(task.status).toBe('failed');
    expect(task.executedActions).toEqual(['已保存文件 notes/decisions.md']);
    expect(task.sentActions).toBeUndefined();
    expect(task.resultText).toContain('停下前已执行的操作：已保存文件 notes/decisions.md');
    expect(task.stopped?.content).toContain('停下前已保存：notes/decisions.md。');
    expect(task.stopped?.content).not.toContain('first-byte timeout');
    const ledger = getBackgroundTaskLedger().getTask(task.id);
    expect(ledger?.failure?.message).toBe(task.stopped?.content);
    expect(ledger?.summary).toBe(task.stopped?.content);
    expect(ledger?.metadata?.resultMarkdown).toBe(task.stopped?.content);
    expect(ledger?.sentActions).toBeUndefined();
    const prompts = await wakePromptFor(task);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('本次任务在停止前已成功执行以下操作：已保存文件 notes/decisions.md');
    expect(prompts[0]).toContain('不要将这些已执行的操作说成未执行');
    expect(prompts[0]).not.toContain('这些操作已经发出、结果还没有确认');
    for (const text of [task.resultText, task.stopped?.content, task.summary, prompts[0]]) {
      expect(text ?? '').not.toContain('/tmp/cua-project');
      expect(text ?? '').not.toContain(WRITTEN_CONTENT);
    }
  });

  it('reports both the written file and the Return key press, and keeps the check-first instruction', async () => {
    h.scenario = 'write_return_then_timeout';
    h.locale = 'zh';
    spawnWriteTask('fb-6022-write-return');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    const task = woke[0];
    expect(task.executedActions).toEqual(['已保存文件 notes/decisions.md', '按下 Return 键']);
    expect(task.sentActions).toBe(true);
    expect(task.resultText).toContain('已保存文件 notes/decisions.md、按下 Return 键');
    expect(task.resultText).toContain('请用户先查看目标窗口或页面');
    expect(task.stopped?.content).toContain('请先看一下目标窗口或页面');
    expect(task.stopped?.content).toContain('停下前已保存：notes/decisions.md。');
    const prompts = await wakePromptFor(task);
    expect(prompts[0]).toContain('已保存文件 notes/decisions.md、按下 Return 键');
    expect(prompts[0]).toContain('这些操作已经发出、结果还没有确认');
    expect(prompts[0]).not.toContain(WRITTEN_CONTENT);
    expect(prompts[0]).not.toContain('pid 4242');
  });

  it.each([
    ['batch_sent', '点击、输入文本、按下 Return 键'],
    ['batch_later_step_failed', '按下 Return 键'],
    ['batch_unobserved', '点击、按下 Return 键'],
  ] as const)('names every input a desktop batch delivered before the timeout: %s', async (scenario, labels) => {
    h.scenario = scenario;
    spawnWriteTask(scenario);
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    const task = woke[0];
    const stored = getBackgroundTaskLedger().getTask(task.id);
    const row = h.repository.getMessages(task.sessionId).find(message => message.id === `session-task-result-${task.id}`);
    const prompt = (await wakePromptFor(task))[0];
    expect(task.executedActions).toEqual(labels.split('、'));
    expect(stored?.sentActions).toBe(true);
    expect(stored?.failure?.message).toContain(`停下前已经执行了：${labels}，结果还没有确认。请先看一下目标窗口或页面`);
    expect(row?.metadata?.backgroundTaskResult?.summary).toBe(stored?.failure?.message);
    expect(prompt).toContain(`已成功执行以下操作：${labels}。`);
    expect(prompt).toContain('这些操作已经发出、结果还没有确认');
    expect(prompt).toContain('不证明业务提交已发送或已成功');
    for (const text of [JSON.stringify(task), JSON.stringify(stored), JSON.stringify(row), prompt]) {
      expect(text).not.toMatch(/批量桌面操作|computer_batch|DO-NOT-LEAK/);
    }
  });

  it('does not say Return was sent when that step of the batch failed', async () => {
    h.scenario = 'batch_return_failed';
    spawnWriteTask('batch-return-failed');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    expect(woke[0].executedActions).toBeUndefined();
    expect(woke[0].sentActions).toBeUndefined();
    expect(getBackgroundTaskLedger().getTask(woke[0].id)?.failure?.message).not.toMatch(/Return|已经执行/);
    expect((await wakePromptFor(woke[0]))[0]).not.toContain('Return');
  });

  it('asks for no check after a batch that only moved and scrolled', async () => {
    h.scenario = 'batch_looked_only';
    spawnWriteTask('batch-looked-only');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    expect(woke[0].executedActions).toEqual(['滚动']);
    expect(woke[0].sentActions).toBeUndefined();
    expect(getBackgroundTaskLedger().getTask(woke[0].id)?.failure?.message).not.toContain('请先看一下目标窗口');
    expect((await wakePromptFor(woke[0]))[0]).not.toContain('这些操作已经发出');
  });

  it.each([
    ['timeout', 'The background task stopped partway while waiting for a response.'],
    ['idle', 'stopped responding'],
    ['refused', 'Workspace is locked'],
  ] as const)('keeps the English card in English when a batch only moved and scrolled before: %s', async (ending, cause) => {
    center.dispose();
    center = new SessionCommandCenter(h.manager as TaskManager, {
      wakeForegroundBrain: async (task) => { woke.push({ ...task }); },
      ...(ending === 'idle' ? { slotLedgerOptions: { slotTimeoutMs: 100, cleanupIntervalMs: 50 } } : {}),
    });
    h.scenario = 'batch_looked_only';
    h.locale = 'en';
    h.ending = ending;
    try {
      spawnWriteTask(`batch-looked-only-${ending}`);
      await vi.waitFor(() => expect(woke).toHaveLength(1), { timeout: 3000 });
      const message = getBackgroundTaskLedger().getTask(woke[0].id)?.failure?.message;
      expect(message).toContain(cause);
      expect(message).not.toMatch(/[一-龥]|first-byte/);
    } finally {
      h.locale = 'zh';
      h.ending = 'timeout';
    }
  });

  it.each([
    ['zh', ['已保存文件 notes/decisions.md', '点击', '按下 Return 键'], '点击、按下 Return 键，结果还没有确认', '停下前已保存：notes/decisions.md。'],
    ['en', ['saved file notes/decisions.md', 'click', 'pressed Return'], 'click, pressed Return. The result is unconfirmed', 'Saved before stopping: notes/decisions.md.'],
  ] as const)('reports a saved file together with the inputs of a later batch (%s)', async (locale, actions, sent, saved) => {
    h.scenario = 'write_then_batch';
    h.locale = locale;
    try {
      spawnWriteTask(`write-then-batch-${locale}`);
      await vi.waitFor(() => expect(woke).toHaveLength(1));
      expect(woke[0].executedActions).toEqual(actions);
      const stored = getBackgroundTaskLedger().getTask(woke[0].id);
      expect(stored?.sentActions).toBe(true);
      expect(stored?.failure?.message).toContain(sent);
      expect(stored?.failure?.message).toContain(saved);
      expect((await wakePromptFor(woke[0]))[0]).toContain(actions.join('、'));
    } finally {
      h.locale = 'zh';
    }
  });

  it('does not report a denied or failed write', async () => {
    h.scenario = 'failed_writes_then_timeout';
    h.locale = 'zh';
    spawnWriteTask('fb-6022-failed-writes');
    await vi.waitFor(() => expect(woke).toHaveLength(1));
    const task = woke[0];
    expect(task.executedActions).toBeUndefined();
    expect(task.sentActions).toBeUndefined();
    expect(task.resultText).not.toContain('已保存文件');
    expect(task.stopped?.content).not.toContain('停下前已保存');
  });

  it('words the written-file receipt in English for the English UI', async () => {
    h.scenario = 'write_then_timeout';
    h.locale = 'en';
    try {
      spawnWriteTask('fb-6022-write-en');
      await vi.waitFor(() => expect(woke).toHaveLength(1));
      const task = woke[0];
      expect(task.executedActions).toEqual(['saved file notes/decisions.md']);
      expect(task.resultText).toContain('Actions already executed before stopping: saved file notes/decisions.md.');
      expect(task.stopped?.content).not.toMatch(/[一-龥]/);
      expect(task.stopped?.content).toContain('Saved before stopping: notes/decisions.md.');
      expect(task.stopped?.content).not.toContain('first-byte timeout');
    } finally {
      h.locale = 'zh';
    }
  });
});
