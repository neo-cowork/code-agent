import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { TaskManagerEvent } from '../../../src/host/task/TaskManager';

type TestSession = {
  id: string;
  title: string;
  messages: Message[];
  workingDirectory: string;
};

const sessionState = vi.hoisted(() => {
  const sessions = new Map<string, TestSession>();
  const manager = {
    getSession: vi.fn(async (id: string) => sessions.get(id) ?? null),
    getCurrentSession: vi.fn(async () => undefined),
    getCurrentSessionId: vi.fn(() => undefined),
    addMessageToSession: vi.fn(async (id: string, message: Message) => {
      const session = sessions.get(id);
      if (session) session.messages.push(message);
    }),
    addMessage: vi.fn(async () => undefined),
    updateSession: vi.fn(async () => undefined),
    getTodos: vi.fn(async () => []),
  };
  return { sessions, manager };
});

const databaseState = vi.hoisted(() => {
  const fallbackRepo = new Proxy({}, {
    get: () => vi.fn(() => undefined),
  });
  const db = new Proxy({ isReady: true }, {
    get(target, property: string) {
      if (property in target) return target[property as keyof typeof target];
      if (property === 'getSession' || property === 'getLatestUserAuthorId') return vi.fn(() => undefined);
      if (property === 'getPendingApprovalRepo' || property === 'getDurableRunRepository') return vi.fn(() => undefined);
      if (property === 'getTurnCostRepo') return vi.fn(() => fallbackRepo);
      if (property === 'getTodos') return vi.fn(() => []);
      if (property === 'saveTodos') return vi.fn(() => undefined);
      return vi.fn(() => undefined);
    },
  });
  return { db };
});

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => sessionState.manager,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => databaseState.db,
}));

import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';
import type { Connector } from '../../../src/host/connectors';
import type { ModelMessage, ModelResponse } from '../../../src/host/model/types';
import { getConfigService } from '../../../src/host/services/core/configService';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../src/host/services/commandCenter/sessionCommandCenter';
import * as foreground from '../../../src/host/services/commandCenter/foregroundWake';
import { executeDelegateTask } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';

type ReminderItem = {
  id: string;
  list: string;
  title: string;
  completed: boolean;
  notes?: string;
  remindAtMs?: number | null;
};

type FaultMode = 'complete_reconcile' | 'list_fails' | 'partial_title_only' | 'empty_then_late_commit';

type ConnectorRun = {
  connector: Connector;
  calls: Array<{ action: string; payload: Record<string, unknown> }>;
  store: ReminderItem[];
  flushLateCommit: () => void;
};

type ReceiptSnapshot = {
  name?: string;
  preview?: string;
  role?: string;
};

type ChildCall = {
  name: string;
  args?: Record<string, unknown>;
  result?: {
    success: boolean;
    output?: string;
    error?: string;
    receipt?: ReceiptSnapshot;
  };
};

const UNIQUE_TITLE = 'Pick up the dry cleaning';
const PROMPT = 'remind me tomorrow 9am to pick up the dry cleaning';
const TIMED_NOTES_TITLE = 'Submit Q1 budget report';
const TIMED_NOTES_BODY = 'attach finance workbook before review';
const TIMED_NOTES_PROMPT = 'remind me tomorrow 9am to submit the Q1 budget report with note "attach finance workbook before review"';
const allowTool: CanUseToolFn = async () => ({ allow: true });

let workspaceRoot = '';
let activeRun: ConnectorRun | undefined;
let activeLifecycleEvents: TaskManagerEvent[] = [];
let modelInference: MockInstance;
let activeCallSpec: { title: string; notes?: string } = { title: UNIQUE_TITLE };
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

function messageText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;
  return message.content.map((part) => part.text ?? part.thinking ?? part.compaction ?? '').join('\n');
}

function timeoutError(): Error & { killed: true; signal: 'SIGTERM' } {
  return Object.assign(new Error('Command failed: osascript'), { killed: true as const, signal: 'SIGTERM' as const });
}

function tomorrowAtNine(): number {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.getTime();
}

function fakeRemindersConnector(mode: FaultMode): ConnectorRun {
  const calls: ConnectorRun['calls'] = [];
  const store: ReminderItem[] = [];
  const pendingLateCommits: Array<() => void> = [];
  const connector: Connector = {
    id: 'reminders',
    label: 'Reminders (fault injection)',
    capabilities: ['create_reminder', 'list_reminders'],
    getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: ['create_reminder', 'list_reminders'] }),
    getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: ['create_reminder', 'list_reminders'] }),
    execute: async (action, payload) => {
      calls.push({ action, payload: { ...payload } });
      if (action === 'create_reminder') {
        const list = String(payload.list ?? 'Reminders');
        const title = String(payload.title);
        const notes = typeof payload.notes === 'string' ? payload.notes : undefined;
        const remindAtMs = typeof payload.remind_at_ms === 'number' ? payload.remind_at_ms : undefined;
        if (mode === 'partial_title_only') {
          store.push({
            id: `fault-partial-${store.length + 1}`,
            list,
            title,
            completed: false,
            notes: '',
            remindAtMs: null,
          });
          throw timeoutError();
        }
        if (mode === 'empty_then_late_commit') {
          const item: ReminderItem = {
            id: `fault-late-${pendingLateCommits.length + 1}`,
            list,
            title,
            completed: false,
            ...(notes !== undefined ? { notes } : {}),
            ...(remindAtMs !== undefined ? { remindAtMs } : {}),
          };
          pendingLateCommits.push(() => {
            store.push(item);
          });
          throw timeoutError();
        }
        store.push({
          id: `fault-${store.length + 1}`,
          list,
          title,
          completed: false,
          ...(notes !== undefined ? { notes } : {}),
          ...(remindAtMs !== undefined ? { remindAtMs } : {}),
        });
        throw timeoutError();
      }
      if (action === 'list_reminders') {
        if (mode === 'list_fails') throw timeoutError();
        return { data: [...store] };
      }
      throw new Error(`unexpected connector action: ${action}`);
    },
  };
  return {
    connector,
    calls,
    store,
    flushLateCommit: () => {
      while (pendingLateCommits.length > 0) {
        pendingLateCommits.shift()?.();
      }
    },
  };
}

function toolContext(sessionId: string): ToolContext {
  return {
    sessionId,
    workingDir: workspaceRoot,
    workspace: workspaceRoot,
    workspaceScope: createWorkspaceScope(`fault-project-${sessionId}`, [{
      sourceId: `fault-source-${sessionId}`,
      path: workspaceRoot,
      role: 'primary',
      access: 'read_write',
    }]),
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: vi.fn(),
  };
}

function childTranscript(events: Array<{ sessionId: string; event: AgentEvent }>): ChildCall[] {
  const calls: ChildCall[] = [];
  for (const { event } of events) {
    if (event.type === 'tool_call_start') {
      const data = event.data as { name?: unknown; arguments?: unknown };
      if (typeof data.name === 'string') {
        calls.push({
          name: data.name,
          ...(data.arguments && typeof data.arguments === 'object' ? { args: data.arguments as Record<string, unknown> } : {}),
        });
      }
    }
    if (event.type === 'tool_call_end') {
      const data = event.data as {
        toolCallId?: unknown;
        success?: unknown;
        output?: unknown;
        error?: unknown;
        metadata?: { artifact?: { name?: unknown; preview?: unknown; role?: unknown } };
      };
      const prior = calls.at(-1);
      if (!prior || typeof data.toolCallId !== 'string') continue;
      const artifact = data.metadata?.artifact;
      const receipt: ReceiptSnapshot | undefined = artifact
        ? {
            ...(typeof artifact.name === 'string' ? { name: artifact.name } : {}),
            ...(typeof artifact.preview === 'string' ? { preview: artifact.preview } : {}),
            ...(typeof artifact.role === 'string' ? { role: artifact.role } : {}),
          }
        : undefined;
      prior.result = {
        success: data.success === true,
        ...(typeof data.output === 'string' ? { output: data.output } : {}),
        ...(typeof data.error === 'string' ? { error: data.error } : {}),
        ...(receipt ? { receipt } : {}),
      };
    }
  }
  return calls;
}

async function waitForTerminal(sessionId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const task = getSessionCommandCenter().list(sessionId)[0];
    if (task && ['completed', 'failed', 'cancelled'].includes(task.status)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`background task did not reach a terminal state: ${JSON.stringify(getSessionCommandCenter().list(sessionId))}`);
}

async function runScenario(
  mode: FaultMode,
  sessionId: string,
  events: Array<{ sessionId: string; event: AgentEvent }>,
  options: { prompt?: string; title?: string; notes?: string } = {},
): Promise<{
  run: ConnectorRun;
  events: Array<{ sessionId: string; event: AgentEvent }>;
  calls: ChildCall[];
  terminalText: string;
  delegateResult: unknown;
}> {
  activeCallSpec = {
    title: options.title ?? UNIQUE_TITLE,
    ...(options.notes !== undefined ? { notes: options.notes } : {}),
  };
  activeRun = fakeRemindersConnector(mode);
  getConnectorRegistry().register(activeRun.connector);
  const session: TestSession = {
    id: sessionId,
    title: 'Reminder fault injection',
    messages: [],
    workingDirectory: workspaceRoot,
  };
  sessionState.sessions.set(sessionId, session);

  const delegateResult = await executeDelegateTask({
    title: 'Create a reminder',
    short_name: options.title ?? 'dry cleaning',
    lane_key: `reminder-fault-${sessionId}`,
    submission_key: `reminder-fault-${sessionId}`,
    prompt: options.prompt ?? PROMPT,
  }, toolContext(sessionId), allowTool);
  expect(delegateResult.ok, 'reminder delegation must start before injecting the timeout').toBe(true);
  await waitForTerminal(sessionId);

  const terminalMessage = [...session.messages].reverse().find((message) => {
    const metadata = message.metadata;
    return metadata !== undefined
      && typeof metadata === 'object'
      && 'backgroundTaskResult' in metadata
      && Boolean(metadata.backgroundTaskResult);
  });
  const terminalText = typeof terminalMessage?.content === 'string' ? terminalMessage.content : '';
  const calls = childTranscript(events);
  const childSessionEvent = activeLifecycleEvents.at(-1);
  const taskId = typeof childSessionEvent?.data === 'object'
    && childSessionEvent.data !== null
    && 'taskId' in childSessionEvent.data
    && typeof childSessionEvent.data.taskId === 'string'
    ? childSessionEvent.data.taskId
    : undefined;
  console.log(`CHILD_SESSION_EVENT ${JSON.stringify({ sessionId, taskId, event: childSessionEvent ?? null })}`);
  console.log(`CHILD_TOOL_CALLS ${JSON.stringify(calls)}`);
  console.log(`CONNECTOR_TRACE ${JSON.stringify(activeRun.calls.map((c) => c.action))}`);
  console.log(`STORE_CONTENTS ${JSON.stringify(activeRun.store)}`);
  console.log(`TERMINAL_RESULT ${JSON.stringify(terminalText)}`);
  console.log(`DELEGATE_RESULT ${JSON.stringify(delegateResult)}`);
  return { run: activeRun, events, calls, terminalText, delegateResult };
}

function setupTaskManager(): Array<{ sessionId: string; event: AgentEvent }> {
  const manager = initTaskManager({ maxConcurrentTasks: 1 });
  manager.on('task_started', (event) => activeLifecycleEvents.push(event));
  const events: Array<{ sessionId: string; event: AgentEvent }> = [];
  manager.initialize({
    configService: getConfigService(),
    onAgentEvent: (sessionId, event) => {
      events.push({ sessionId, event });
      if (event.type === 'permission_request') {
        const requestId = (event.data as { id?: unknown } | null)?.id;
        if (typeof requestId === 'string') {
          setTimeout(() => manager.handlePermissionResponse(sessionId, requestId, 'allow'), 0);
        }
      }
    },
  });
  resetSessionCommandCenterForTest();
  return events;
}

describe('delegated reminders_create timeout fault injection', () => {
  const wakes: Promise<void>[] = [];
  beforeEach(() => {
    const wake = foreground.createForegroundWake();
    vi.spyOn(foreground, 'createForegroundWake').mockReturnValue((task, status) => {
      const run = wake(task, status);
      wakes.push(run);
      return run;
    });
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    resetProtocolRegistry();
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-reminder-fault-'));
    // Keep user hooks out of the run and HOME outside the delegated workspace.
    vi.stubEnv('HOME', fs.mkdtempSync(path.join(os.tmpdir(), 'neo-reminder-home-')));
    activeLifecycleEvents = [];
    activeCallSpec = { title: UNIQUE_TITLE };
    sessionState.sessions.clear();
    sessionState.manager.addMessageToSession.mockClear();
    sessionState.manager.getSession.mockClear();
    const config = getConfigService();
    const originalGetSettings = config.getSettings.bind(config);
    vi.spyOn(config, 'getSettings').mockImplementation(() => {
      const settings = originalGetSettings();
      return {
        ...settings,
        connectors: { ...settings.connectors, enabledNative: ['reminders'] },
        permissions: {
          ...settings.permissions,
          autoApprove: {
            ...settings.permissions.autoApprove,
            read: true,
            write: true,
            execute: true,
            network: true,
            dangerous: true,
          },
        },
      };
    });
    vi.spyOn(config, 'isDevModeAutoApproveEnabled').mockReturnValue(true);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    let createAttempt = 0;
    modelInference = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (
      messages,
      tools,
      config,
      onStream,
    ): Promise<ModelResponse> => {
      const toolResults = messages.filter((message) => message.role === 'tool');
      const latestToolResult = toolResults.at(-1);
      if (latestToolResult) {
        const resultText = messageText(latestToolResult);
        // Simulate a retry-prone model: if the tool claims nothing was created or advises retrying once,
        // issue a second reminders_create call (which would create duplicates on partial/late writes).
        if (
          createAttempt === 1
          && (/Nothing was created/i.test(resultText) || /at most retry reminders_create once/i.test(resultText))
        ) {
          createAttempt += 1;
          const retryCall = {
            id: `fault-reminder-create-retry-${createAttempt}`,
            name: 'reminders_create',
            arguments: {
              list: 'Reminders',
              title: activeCallSpec.title,
              ...(activeCallSpec.notes ? { notes: activeCallSpec.notes } : {}),
              remind_at_ms: tomorrowAtNine(),
            },
          };
          onStream?.({ type: 'tool_call_start', toolCall: { index: 0, id: retryCall.id, name: retryCall.name } });
          onStream?.({ type: 'complete', finishReason: 'tool_calls' });
          return {
            type: 'tool_use',
            content: 'Tool reported nothing was created; retrying reminders_create once.',
            toolCalls: [retryCall],
            finishReason: 'tool_calls',
            actualProvider: config.provider,
            actualModel: config.model,
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        }
        onStream?.({ type: 'text', content: resultText });
        onStream?.({ type: 'complete', finishReason: 'stop' });
        return {
          type: 'text',
          content: resultText,
          finishReason: 'stop',
          actualProvider: config.provider,
          actualModel: config.model,
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      }
      if (!tools.some((tool) => tool.name === 'reminders_create')) {
        throw new Error('fault-injection model did not receive reminders_create');
      }
      createAttempt += 1;
      const toolCall = {
        id: 'fault-reminder-create',
        name: 'reminders_create',
        arguments: {
          list: 'Reminders',
          title: activeCallSpec.title,
          ...(activeCallSpec.notes ? { notes: activeCallSpec.notes } : {}),
          remind_at_ms: tomorrowAtNine(),
        },
      };
      onStream?.({ type: 'tool_call_start', toolCall: { index: 0, id: toolCall.id, name: toolCall.name } });
      onStream?.({ type: 'complete', finishReason: 'tool_calls' });
      return {
        type: 'tool_use',
        content: 'Creating the requested reminder through reminders_create.',
        toolCalls: [toolCall],
        finishReason: 'tool_calls',
        actualProvider: config.provider,
        actualModel: config.model,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    });
  });

  afterEach(async () => {
    // A terminal row can precede the foreground turn. Keep HOME and model
    // isolation in place until that turn has released its workspace.
    await Promise.all(wakes.splice(0));
    modelInference?.mockRestore();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (activeRun) getConnectorRegistry().unregister(activeRun.connector.id);
    activeRun = undefined;
    resetSessionCommandCenterForTest();
    resetTaskManager();
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
    resetProtocolRegistry();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it('Scenario A: timeout after create reconciles the delegated child to one reminder', async () => {
    const events = setupTaskManager();
    const result = await runScenario('complete_reconcile', 'delegated-reminder-a', events);
    const reminderCalls = result.run.calls.filter((call) => call.action === 'create_reminder');
    const listCalls = result.run.calls.filter((call) => call.action === 'list_reminders');
    const transcript = JSON.stringify({ calls: result.calls, events: result.events, terminal: result.terminalText, delegate: result.delegateResult });
    console.log(`RAW_ASSERTIONS_A ${JSON.stringify({
      titleCount: result.run.store.filter((item) => item.title === UNIQUE_TITLE).length,
      createReminderCalls: reminderCalls.length,
      listReminderCalls: listCalls.length,
      bashCalls: result.calls.filter((call) => call.name === 'Bash').length,
      osascriptDashE: (transcript.match(/osascript -e/g) ?? []).length,
    })}`);
    expect(result.run.store.filter((item) => item.title === UNIQUE_TITLE)).toHaveLength(1);
    expect(reminderCalls).toHaveLength(1);
    expect(listCalls).toHaveLength(1);
    expect(result.calls.filter((call) => call.name === 'Bash')).toHaveLength(0);
    expect(transcript).not.toContain('osascript -e');
    expect(result.calls[0]?.result?.success).toBe(true);
    expect(result.calls[0]?.result?.output).toMatch(/already exists.*not created again/i);
    expect(activeLifecycleEvents).toHaveLength(1);
  });

  it('Scenario B: timeout plus failed listing tells the delegated child to stop and check Reminders', async () => {
    const events = setupTaskManager();
    const result = await runScenario('list_fails', 'delegated-reminder-b', events);
    const reminderCalls = result.run.calls.filter((call) => call.action === 'create_reminder');
    const transcript = JSON.stringify(result);
    console.log(`RAW_ASSERTIONS_B ${JSON.stringify({
      createReminderCalls: reminderCalls.length,
      bashCalls: result.calls.filter((call) => call.name === 'Bash').length,
      receipt: result.calls[0]?.result?.receipt ?? null,
      terminalText: result.terminalText,
    })}`);
    expect(reminderCalls).toHaveLength(1);
    expect(result.calls.filter((call) => call.name === 'Bash')).toHaveLength(0);
    expect(result.calls[0]?.result?.success).toBe(false);
    expect(result.calls[0]?.result?.error).toMatch(/do not retry blindly/i);
    expect(result.calls[0]?.result?.error).toMatch(/check the Reminders list/i);
    expect(result.calls[0]?.result?.error).toMatch(/Do not work around this by running osascript/i);
    expect(result.calls[0]?.result?.receipt?.name).toBe(`创建提醒未确认：${UNIQUE_TITLE}`);
    expect(result.calls[0]?.result?.receipt?.preview).toContain('创建结果未确认');
    expect(result.calls[0]?.result?.receipt?.preview).not.toContain('创建提醒失败');
    expect(result.terminalText).toContain('｜未核实｜');
    expect(result.terminalText).toContain('创建结果未确认');
    expect(result.terminalText).toContain('提醒事项');
    expect(result.terminalText).not.toContain('已失败');
    expect(result.terminalText).not.toContain('Nothing was created');
    expect(result.terminalText).not.toContain('Do not work around this');
    expect(result.terminalText).not.toMatch(/recreate|create .* again/i);
    expect(transcript).not.toContain('osascript -e');
  });

  it('Scenario C: timeout leaving a title-only partial item discloses it, keeps unconfirmed receipt, and prevents model retry', async () => {
    const events = setupTaskManager();
    const result = await runScenario('partial_title_only', 'delegated-reminder-c', events, {
      prompt: TIMED_NOTES_PROMPT,
      title: TIMED_NOTES_TITLE,
      notes: TIMED_NOTES_BODY,
    });
    const reminderCalls = result.run.calls.filter((call) => call.action === 'create_reminder');
    const listCalls = result.run.calls.filter((call) => call.action === 'list_reminders');
    const receipt = result.calls[0]?.result?.receipt;
    console.log(`RAW_ASSERTIONS_C ${JSON.stringify({
      toolCalls: result.calls.map((c) => c.name),
      createReminderCalls: reminderCalls.length,
      listReminderCalls: listCalls.length,
      receipt: receipt ?? null,
      store: result.run.store,
      terminalText: result.terminalText,
    })}`);

    expect(result.calls.filter((call) => call.name === 'reminders_create')).toHaveLength(1);
    expect(result.calls.filter((call) => call.name === 'Bash')).toHaveLength(0);
    expect(reminderCalls).toHaveLength(1);
    expect(listCalls).toHaveLength(1);
    expect(result.calls[0]?.result?.success).toBe(false);
    expect(result.calls[0]?.result?.error).toContain('创建结果未完全确认');
    expect(result.calls[0]?.result?.error).toContain(TIMED_NOTES_TITLE);
    expect(result.calls[0]?.result?.error).toContain('缺少提醒时间');
    expect(result.calls[0]?.result?.error).toContain('缺少备注');
    expect(result.calls[0]?.result?.error).not.toContain('Nothing was created');
    expect(result.calls[0]?.result?.error).not.toMatch(/at most retry reminders_create once/i);
    expect(receipt?.name).toBe(`创建提醒未确认：${TIMED_NOTES_TITLE}`);
    expect(receipt?.name).not.toContain('创建提醒失败');
    expect(receipt?.preview).toContain(`创建提醒未确认：${TIMED_NOTES_TITLE}`);
    expect(receipt?.preview).toContain('Reminders');
    expect(receipt?.preview).toContain('缺少提醒时间');
    expect(receipt?.preview).toContain('缺少备注');
    expect(receipt?.preview).toContain('不要重复创建或直接重试');
    expect(receipt?.preview).not.toContain('创建提醒失败');
    expect(result.terminalText).toContain('｜未核实｜');
    expect(result.terminalText).toContain('创建结果未完全确认');
    expect(result.terminalText).toContain(TIMED_NOTES_TITLE);
    expect(result.terminalText).not.toContain('已失败');
    expect(result.terminalText).not.toContain('Nothing was created');
    expect(result.terminalText).not.toContain('Do not work around this');
    expect(result.run.store).toHaveLength(1);
    expect(result.run.store[0]).toMatchObject({
      list: 'Reminders',
      title: TIMED_NOTES_TITLE,
      notes: '',
      remindAtMs: null,
    });
  });

  it('Scenario D: timeout with empty lookup reports uncertain receipt, prevents retry, and late persistence leaves one timed item', async () => {
    const events = setupTaskManager();
    const result = await runScenario('empty_then_late_commit', 'delegated-reminder-d', events, {
      prompt: TIMED_NOTES_PROMPT,
      title: TIMED_NOTES_TITLE,
      notes: TIMED_NOTES_BODY,
    });
    const reminderCalls = result.run.calls.filter((call) => call.action === 'create_reminder');
    const listCalls = result.run.calls.filter((call) => call.action === 'list_reminders');
    const receipt = result.calls[0]?.result?.receipt;
    const storeBeforeLateCommit = [...result.run.store];
    result.run.flushLateCommit();
    console.log(`RAW_ASSERTIONS_D ${JSON.stringify({
      toolCalls: result.calls.map((c) => c.name),
      createReminderCalls: reminderCalls.length,
      listReminderCalls: listCalls.length,
      receipt: receipt ?? null,
      storeBeforeLateCommit,
      storeAfterLateCommit: result.run.store,
      terminalText: result.terminalText,
    })}`);

    expect(result.calls.filter((call) => call.name === 'reminders_create')).toHaveLength(1);
    expect(result.calls.filter((call) => call.name === 'Bash')).toHaveLength(0);
    expect(reminderCalls).toHaveLength(1);
    expect(listCalls).toHaveLength(1);
    expect(result.calls[0]?.result?.success).toBe(false);
    expect(result.calls[0]?.result?.error).toContain('创建结果尚不确定');
    expect(result.calls[0]?.result?.error).toContain('写入可能稍后才生效');
    expect(result.calls[0]?.result?.error).not.toContain('Nothing was created');
    expect(result.calls[0]?.result?.error).not.toMatch(/at most retry reminders_create once/i);
    expect(receipt?.name).toBe(`创建提醒结果不确定：${TIMED_NOTES_TITLE}`);
    expect(receipt?.name).not.toContain('创建提醒失败');
    expect(receipt?.preview).toContain(`创建提醒结果不确定：${TIMED_NOTES_TITLE}`);
    expect(receipt?.preview).toContain('创建结果尚不确定');
    expect(receipt?.preview).toContain('写入可能稍后才生效');
    expect(receipt?.preview).toContain('不要盲目重试');
    expect(receipt?.preview).not.toContain('创建提醒失败');
    expect(result.terminalText).toContain('｜未核实｜');
    expect(result.terminalText).toContain('创建结果尚不确定');
    expect(result.terminalText).not.toContain('已失败');
    expect(result.terminalText).not.toContain('Nothing was created');
    expect(result.terminalText).not.toContain('Do not work around this');
    expect(storeBeforeLateCommit).toHaveLength(0);
    expect(result.run.store).toHaveLength(1);
    expect(result.run.store[0]).toMatchObject({
      list: 'Reminders',
      title: TIMED_NOTES_TITLE,
      notes: TIMED_NOTES_BODY,
      remindAtMs: expect.any(Number),
    });
  });
});
