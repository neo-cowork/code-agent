import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import type { AgentEvent, Message, ToolCall } from '../../../src/shared/contract';
import { BACKGROUND_TASK_WRITE_UNCONFIRMED } from '../../../src/shared/constants';
import { AwaitingAutomationPermission } from '../../../src/host/connectors/native/appleScriptFailure';

type TestSession = {
  id: string;
  title: string;
  type: 'chat';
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
      if (!session) return;
      const existingIndex = session.messages.findIndex((item) => item.id === message.id);
      if (existingIndex >= 0) session.messages[existingIndex] = message;
      else session.messages.push(message);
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
  const sqliteStub = {
    prepare: () => ({
      all: () => [],
      get: () => undefined,
      run: () => ({ changes: 0 }),
    }),
  };
  const db = new Proxy({ isReady: true }, {
    get(target, property: string) {
      if (property in target) return target[property as keyof typeof target];
      if (property === 'getDb') return () => sqliteStub;
      if (property === 'getRecentMessages') {
        return (sessionId: string) => [...(sessionState.sessions.get(sessionId)?.messages ?? [])];
      }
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
import { executeDelegateTask, executeTaskStatus } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { TASK_OUTCOME_MARKER } from '../../../src/host/task/taskOutcomeMarkerStrip';
import { finalizeSessionTaskStatus } from '../../../src/renderer/utils/sessionTaskStatusFinalize';
import { formatSessionTaskOutput } from '../../../src/renderer/utils/sessionTaskPresentation';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { projectBackgroundReceipts } from '../../../src/renderer/utils/backgroundReceiptProjection';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { zh, en } from '../../../src/renderer/i18n';

type ReminderItem = {
  id: string;
  list: string;
  title: string;
  completed: boolean;
  notes?: string;
  remindAtMs?: number | null;
};

type FaultMode =
  | 'list_fails_then_late_commit'
  | 'list_truncated_then_late_commit'
  | 'partial_title_only'
  | 'empty_then_late_commit'
  | 'confirmed_reconciled'
  | 'confirmed_read_failed'
  | 'awaiting_permission'
  | 'not_authorized';
const summary = 'Finance approved the budget. The review is on Thursday.';
type ChildReplyStyle = 'realistic_structured' | 'echo_tool_error' | 'summary' | 'marker';

type ConnectorRun = {
  connector: Connector;
  calls: Array<{ action: string; payload: Record<string, unknown> }>;
  store: ReminderItem[];
  flushLateCommit: () => void;
};

const TITLE = 'Submit Q1 budget report';
const NOTES = 'attach finance workbook before review';
const PROMPT_ZH = '明天上午9点提醒我提交 Q1 预算报告，备注：评审前附上财务工作簿';
const PROMPT_EN = 'Remind me tomorrow at 9am to submit the Q1 budget report with note "attach finance workbook before review"';
const allowTool: CanUseToolFn = async () => ({ allow: true });

let workspaceRoot = '';
let activeRun: ConnectorRun | undefined;
let activeLocale: 'zh' | 'en' = 'zh';
let activeReplyStyle: ChildReplyStyle = 'realistic_structured';
let modelInference: MockInstance;
let foregroundModelCalls = 0;
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

function messageText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;
  return message.content.map((part) => part.text ?? part.thinking ?? part.compaction ?? '').join('\n');
}

function timeoutError(): Error & { killed: true; signal: 'SIGTERM' } {
  return Object.assign(new Error('Command failed: osascript'), { killed: true as const, signal: 'SIGTERM' as const });
}

function readFailedError(): Error & { stderr: string } {
  return Object.assign(new Error('Command failed: osascript'), {
    stderr: 'execution error: Reminders got an error: AppleEvent handler failed. (-10000)',
  });
}

function notAuthorizedError(): Error & { stderr: string } {
  return Object.assign(new Error('Command failed: osascript'), {
    stderr: 'execution error: Not authorized to send Apple events to Reminders. (-1743)',
  });
}

function tomorrowAtNine(): number {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.getTime();
}

function fakeRemindersConnector(mode: FaultMode): ConnectorRun {
  const calls: ConnectorRun['calls'] = [];
  const store: ReminderItem[] = mode === 'list_truncated_then_late_commit'
    ? Array.from({ length: 200 }, (_, idx) => ({
        id: `existing-${idx + 1}`,
        list: 'Reminders',
        title: `Existing task ${idx + 1}`,
        completed: false,
        notes: '',
        remindAtMs: null,
      }))
    : [];
  const pendingLateCommits: Array<() => void> = [];
  const connector: Connector = {
    id: 'reminders',
    label: 'Reminders (presentation fault injection)',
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
        if (mode === 'awaiting_permission') {
          throw new AwaitingAutomationPermission();
        }
        if (mode === 'not_authorized') {
          throw notAuthorizedError();
        }
        if (mode === 'confirmed_read_failed') {
          throw readFailedError();
        }
        if (mode === 'confirmed_reconciled') {
          store.push({
            id: `reconciled-${store.length + 1}`,
            list,
            title,
            completed: false,
            ...(notes !== undefined ? { notes } : {}),
            ...(remindAtMs !== undefined ? { remindAtMs } : {}),
          });
          throw timeoutError();
        }
        if (mode === 'partial_title_only') {
          store.push({
            id: `partial-${store.length + 1}`,
            list,
            title,
            completed: false,
            notes: '',
            remindAtMs: null,
          });
          throw timeoutError();
        }
        const item: ReminderItem = {
          id: `late-${pendingLateCommits.length + 1}`,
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
      if (action === 'list_reminders') {
        if (mode === 'list_fails_then_late_commit') {
          throw timeoutError();
        }
        if (mode === 'not_authorized') {
          throw notAuthorizedError();
        }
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
      while (pendingLateCommits.length > 0) pendingLateCommits.shift()?.();
    },
  };
}

function toolContext(sessionId: string, parentTurnId: string): ToolContext {
  return {
    sessionId,
    turnId: parentTurnId,
    workingDir: workspaceRoot,
    workspace: workspaceRoot,
    workspaceScope: createWorkspaceScope(`presentation-project-${sessionId}`, [{
      sourceId: `presentation-source-${sessionId}`,
      path: workspaceRoot,
      role: 'primary',
      access: 'read_write',
    }]),
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: vi.fn(),
  };
}

type SettlementKind = 'fixed_reply' | 'stop_note' | 'completed';

async function waitForSettledPresentation(sessionId: string, settlement: SettlementKind): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const task = getSessionCommandCenter().list(sessionId)[0];
    const session = sessionState.sessions.get(sessionId);
    const hasResult = session?.messages.some((m) => Boolean(m.metadata?.backgroundTaskResult));
    const hasFixedReply = session?.messages.some((m) => m.role === 'assistant' && m.id.startsWith('session-write-unconfirmed-'));
    const hasStopNote = session?.messages.some((m) => Boolean(m.metadata?.backgroundTaskStopped));
    const ready = settlement === 'fixed_reply'
      ? hasFixedReply
      : settlement === 'stop_note'
        ? hasStopNote
        : task?.status === 'completed';
    if (
      task
      && ['completed', 'failed', 'cancelled'].includes(task.status)
      && hasResult
      && ready
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`delegated presentation did not settle: ${JSON.stringify({
    tasks: getSessionCommandCenter().list(sessionId),
    messages: sessionState.sessions.get(sessionId)?.messages,
  })}`);
}

async function runDelegatedThroughFinalPresentation(input: {
  sessionId: string;
  mode: FaultMode;
  locale: 'zh' | 'en';
  replyStyle?: ChildReplyStyle;
  settlement?: SettlementKind;
}) {
  activeLocale = input.locale;
  activeReplyStyle = input.replyStyle ?? 'realistic_structured';
  foregroundModelCalls = 0;
  activeRun = fakeRemindersConnector(input.mode);
  getConnectorRegistry().register(activeRun.connector);

  const manager = initTaskManager({ maxConcurrentTasks: 1 });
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

  const userPrompt = input.replyStyle === 'summary' || input.replyStyle === 'marker'
    ? `Summarize the budget discussion. ${PROMPT_EN}`
    : input.locale === 'zh' ? PROMPT_ZH : PROMPT_EN;
  const delegateCallId = `delegate-call-${input.sessionId}`;
  const parentTurnId = `turn-${input.sessionId}`;
  const session: TestSession = {
    id: input.sessionId,
    title: 'Reminder presentation check',
    type: 'chat',
    workingDirectory: workspaceRoot,
    messages: [
      { id: `user-${input.sessionId}`, role: 'user', content: userPrompt, timestamp: Date.now() - 1000 },
    ],
  };
  sessionState.sessions.set(input.sessionId, session);

  const delegateResult = await executeDelegateTask({
    title: 'Create a reminder',
    short_name: TITLE,
    lane_key: `presentation-${input.sessionId}`,
    submission_key: `presentation-${input.sessionId}`,
    prompt: userPrompt,
  }, { ...toolContext(input.sessionId, parentTurnId), currentToolCallId: delegateCallId }, allowTool);
  expect(delegateResult.ok, 'reminder delegation must start before checking its reply').toBe(true);

  const delegateMeta = delegateResult.ok ? delegateResult.meta : undefined;
  const delegateToolCall: ToolCall = {
    id: delegateCallId,
    name: 'delegate_task',
    arguments: { title: 'Create a reminder', short_name: TITLE, prompt: userPrompt },
    result: {
      toolCallId: delegateCallId,
      success: delegateResult.ok,
      output: delegateResult.ok ? delegateResult.output : undefined,
      metadata: delegateMeta,
    },
  };
  // Record the parent dispatch turn in session history so renderer projection sees the exact user -> delegate_task -> final reply flow.
  session.messages.push({
    id: 'parent-handoff-msg',
    role: 'assistant',
    content: input.locale === 'zh' ? '我来帮你创建这条提醒。' : 'I will create that reminder for you.',
    timestamp: Date.now() - 500,
    toolCalls: [delegateToolCall],
    toolResults: [delegateToolCall.result!],
  });

  await waitForSettledPresentation(input.sessionId, input.settlement ?? 'fixed_reply');

  const task = getSessionCommandCenter().list(input.sessionId)[0];
  const ledgerTask = getBackgroundTaskLedger().listTasks({ sessionId: input.sessionId }).find((item) => item.id === task?.id);
  const bgResultMessage = session.messages.find((m) => Boolean(m.metadata?.backgroundTaskResult));
  const stopNoteMessage = session.messages.find((m) => Boolean(m.metadata?.backgroundTaskStopped));
  const finalAssistantMessage = [...session.messages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.id !== 'parent-handoff-msg' && !m.isMeta && m.content.trim().length > 0);
  const broadcastAssistantMessages = events
    .filter(({ sessionId, event }) => sessionId === input.sessionId && event.type === 'message')
    .map(({ event }) => event.data as Message)
    .filter((m) => m.role === 'assistant' && !m.isMeta && m.content.trim().length > 0);

  const t = input.locale === 'zh' ? zh : en;
  const baseProjection = projectTurns(session.messages, input.sessionId, false);
  const finalProjection = projectBackgroundReceipts(
    baseProjection,
    ledgerTask ? [ledgerTask] : [],
    [],
    t,
  );
  const visibleAssistantNodes = finalProjection.turns
    .flatMap((turn) => turn.nodes)
    .filter((node) => node.type === 'assistant_text' && node.content.trim().length > 0);
  const finalVisibleReply = visibleAssistantNodes.at(-1)?.content ?? '';
  const delegationPresentation = deriveDelegationPresentation(
    delegateToolCall,
    ledgerTask ? [ledgerTask] : [],
    [],
    t,
  );

  const toolEndEvent = events.find(({ event }) => event.type === 'tool_call_end')?.event.data as {
    success?: boolean;
    error?: string;
    userMessage?: string;
    metadata?: { code?: string; createOutcome?: string; artifact?: { name?: string; preview?: string; role?: string } };
  } | undefined;

  return {
    run: activeRun,
    task,
    ledgerTask,
    bgResultMessage,
    stopNoteMessage,
    finalAssistantMessage,
    liveResults: events.flatMap(({ event }) =>
      event.type === 'message' && (event.data as Message).metadata?.backgroundTaskResult ? [event.data as Message] : []),
    broadcastAssistantMessages,
    finalVisibleReply,
    delegationPresentation,
    toolReceipt: toolEndEvent?.metadata?.artifact,
    toolEndEvent,
    foregroundModelCalls,
  };
}

describe('delegated reminders_create final user-facing presentation', () => {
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
    resetBackgroundTaskLedgerForTest();
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-reminder-presentation-'));
    // Keep user hooks out of the run and HOME outside the delegated workspace.
    vi.stubEnv('HOME', fs.mkdtempSync(path.join(os.tmpdir(), 'neo-reminder-home-')));
    sessionState.sessions.clear();
    sessionState.manager.addMessageToSession.mockClear();
    sessionState.manager.getSession.mockClear();

    const config = getConfigService();
    const originalGetSettings = config.getSettings.bind(config);
    vi.spyOn(config, 'getSettings').mockImplementation(() => {
      const settings = originalGetSettings();
      return {
        ...settings,
        ui: { ...settings.ui, language: activeLocale },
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

    modelInference = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (
      messages,
      tools,
      modelConfig,
      onStream,
    ): Promise<ModelResponse> => {
      const isWakeTurn = messages.some((m) => messageText(m).includes('后台任务') && messageText(m).includes('结果摘要'));
      if (isWakeTurn) {
        foregroundModelCalls += 1;
        const wakeMsg = messages.map(messageText).join('\n');
        const text = wakeMsg.includes('已完成')
          ? (activeLocale === 'zh' ? `已在提醒事项中创建「${TITLE}」。` : `Created the reminder "${TITLE}".`)
          : (activeLocale === 'zh' ? '提醒事项操作失败，请稍后重试。' : 'Could not create the reminder; please try again.');
        onStream?.({ type: 'text', content: text });
        onStream?.({ type: 'complete', finishReason: 'stop' });
        return {
          type: 'text',
          content: text,
          finishReason: 'stop',
          actualProvider: modelConfig.provider,
          actualModel: modelConfig.model,
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      }

      const toolResults = messages.filter((message) => message.role === 'tool');
      const latestToolResult = toolResults.at(-1);
      if (latestToolResult) {
        const resultText = messageText(latestToolResult);
        const succeeded = /^(?:已创建提醒|Reminder created|Reminder already exists)/u.test(resultText.trim());
        const mixed = activeReplyStyle === 'summary' || activeReplyStyle === 'marker';
        const content = mixed
          ? TASK_OUTCOME_MARKER + JSON.stringify({
            status: 'partial', reason: 'Reminder not confirmed', otherWork: activeReplyStyle === 'marker' ? summary : undefined,
          }) + (activeReplyStyle === 'summary' ? `\n${summary}\n${resultText}` : '')
          : succeeded
          ? (activeLocale === 'zh'
            ? `${TASK_OUTCOME_MARKER}{"status":"done","reason":"提醒已创建"}\n已在提醒事项中创建「${TITLE}」。`
            : `${TASK_OUTCOME_MARKER}{"status":"done","reason":"Reminder created"}\nCreated the reminder "${TITLE}".`)
          : activeReplyStyle === 'echo_tool_error'
            ? resultText
            : activeLocale === 'zh'
              ? `${TASK_OUTCOME_MARKER}{"status":"failed","reason":"提醒事项创建超时未确认"}\n已尝试创建提醒，但系统响应超时，请先在提醒事项中核对。`
              : `${TASK_OUTCOME_MARKER}{"status":"failed","reason":"Reminder creation timed out without confirmation"}\nAttempted to create the reminder, but Reminders timed out; check Reminders first.`;
        onStream?.({ type: 'text', content });
        onStream?.({ type: 'complete', finishReason: 'stop' });
        return {
          type: 'text',
          content,
          finishReason: 'stop',
          actualProvider: modelConfig.provider,
          actualModel: modelConfig.model,
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      }

      if (!tools.some((tool) => tool.name === 'reminders_create')) {
        throw new Error('delegated model did not receive reminders_create');
      }
      const toolCall = {
        id: 'presentation-reminder-create',
        name: 'reminders_create',
        arguments: {
          list: 'Reminders',
          title: TITLE,
          notes: NOTES,
          remind_at_ms: tomorrowAtNine(),
        },
      };
      onStream?.({ type: 'tool_call_start', toolCall: { index: 0, id: toolCall.id, name: toolCall.name } });
      onStream?.({ type: 'complete', finishReason: 'tool_calls' });
      return {
        type: 'tool_use',
        content: 'Creating the requested reminder.',
        toolCalls: [toolCall],
        finishReason: 'tool_calls',
        actualProvider: modelConfig.provider,
        actualModel: modelConfig.model,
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
    resetBackgroundTaskLedgerForTest();
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
    }
    resetProtocolRegistry();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it.each(['zh', 'en'] as const)('Scenario C (%s): final visible reply discloses missing fields without false failure, internal guidance, or duplicate creation', async (locale) => {
    const out = await runDelegatedThroughFinalPresentation({
      sessionId: `presentation-c-${locale}`,
      mode: 'partial_title_only',
      locale,
    });
    const createCount = out.run.calls.filter((c) => c.action === 'create_reminder').length;
    const listCount = out.run.calls.filter((c) => c.action === 'list_reminders').length;
    console.log(`FINAL_PRESENTATION_C_${locale.toUpperCase()} ${JSON.stringify({
      locale,
      createCount,
      listCount,
      foregroundModelCalls: out.foregroundModelCalls,
      toolReceipt: out.toolReceipt,
      backgroundTaskResult: {
        content: out.bgResultMessage?.content,
        status: out.bgResultMessage?.metadata?.backgroundTaskResult?.status,
      },
      finalAssistantReply: out.finalAssistantMessage?.content,
      projectedVisibleReply: out.finalVisibleReply,
      delegationPresentation: {
        state: out.delegationPresentation?.state,
        unconfirmedWrite: out.delegationPresentation?.unconfirmedWrite,
        retryUnavailable: out.delegationPresentation?.retryUnavailable,
        failure: out.delegationPresentation?.failure,
      },
      store: out.run.store,
    })}`);

    expect(createCount).toBe(1);
    expect(listCount).toBe(1);
    expect(out.foregroundModelCalls).toBe(0);
    expect(out.stopNoteMessage).toBeUndefined();
    expect(out.broadcastAssistantMessages.at(-1)?.content).toBe(out.finalAssistantMessage?.content);
    expect(out.finalVisibleReply).toBe(out.finalAssistantMessage?.content);
    expect(out.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('unverified');
    expect(out.ledgerTask?.failure?.reason).toBe(BACKGROUND_TASK_WRITE_UNCONFIRMED);
    expect(out.delegationPresentation?.unconfirmedWrite).toBe(true);
    expect(out.delegationPresentation?.retryUnavailable).toBe(true);
    expect(out.run.store).toHaveLength(1);
    expect(out.run.store[0]).toMatchObject({ list: 'Reminders', title: TITLE, notes: '', remindAtMs: null });

    const surfaces = [
      out.finalVisibleReply,
      out.bgResultMessage?.content ?? '',
      out.delegationPresentation?.failure ?? '',
      out.toolReceipt?.name ?? '',
      out.toolReceipt?.preview ?? '',
    ];
    for (const surface of surfaces) {
      expect(surface).not.toContain('已失败');
      expect(surface).not.toContain('Nothing was created');
      expect(surface).not.toContain('Do not work around this');
      expect(surface).not.toContain('osascript');
      expect(surface).not.toContain('reminders_create');
    }

    if (locale === 'zh') {
      expect(out.bgResultMessage?.content).toContain('｜未核实｜');
      expect(out.finalVisibleReply).toContain('创建结果未完全确认');
      expect(out.finalVisibleReply).toContain('Reminders');
      expect(out.finalVisibleReply).toContain(TITLE);
      expect(out.finalVisibleReply).toContain('缺少备注');
      expect(out.finalVisibleReply).toContain('缺少提醒时间');
      expect(out.finalVisibleReply).toContain('不要重复创建或直接重试');
      expect(out.toolReceipt?.name).toBe(`创建提醒未确认：${TITLE}`);
    } else {
      expect(out.bgResultMessage?.content).toContain('| not verified |');
      expect(out.finalVisibleReply).toContain('Creation could not be fully confirmed');
      expect(out.finalVisibleReply).toContain(TITLE);
      expect(out.finalVisibleReply).toContain('missing notes');
      expect(out.finalVisibleReply).toContain('missing reminder time');
      expect(out.finalVisibleReply).not.toMatch(/[\u4e00-\u9fff]/);
      expect(out.toolReceipt?.name).toBe(`Reminder creation unconfirmed: ${TITLE}`);
    }
  });

  it.each(['zh', 'en'] as const)('Scenario D (%s): final visible reply reports uncertainty without false failure or internal guidance, and late persistence lands one complete item', async (locale) => {
    const out = await runDelegatedThroughFinalPresentation({
      sessionId: `presentation-d-${locale}`,
      mode: 'empty_then_late_commit',
      locale,
    });
    const createCount = out.run.calls.filter((c) => c.action === 'create_reminder').length;
    const listCount = out.run.calls.filter((c) => c.action === 'list_reminders').length;
    const storeBeforeLateCommit = [...out.run.store];
    out.run.flushLateCommit();
    console.log(`FINAL_PRESENTATION_D_${locale.toUpperCase()} ${JSON.stringify({
      locale,
      createCount,
      listCount,
      foregroundModelCalls: out.foregroundModelCalls,
      toolReceipt: out.toolReceipt,
      backgroundTaskResult: {
        content: out.bgResultMessage?.content,
        status: out.bgResultMessage?.metadata?.backgroundTaskResult?.status,
      },
      finalAssistantReply: out.finalAssistantMessage?.content,
      projectedVisibleReply: out.finalVisibleReply,
      delegationPresentation: {
        state: out.delegationPresentation?.state,
        unconfirmedWrite: out.delegationPresentation?.unconfirmedWrite,
        retryUnavailable: out.delegationPresentation?.retryUnavailable,
        failure: out.delegationPresentation?.failure,
      },
      storeBeforeLateCommit,
      storeAfterLateCommit: out.run.store,
    })}`);

    expect(createCount).toBe(1);
    expect(listCount).toBe(1);
    expect(out.foregroundModelCalls).toBe(0);
    expect(out.stopNoteMessage).toBeUndefined();
    expect(out.finalVisibleReply).toBe(out.finalAssistantMessage?.content);
    expect(out.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('unverified');
    expect(out.ledgerTask?.failure?.reason).toBe(BACKGROUND_TASK_WRITE_UNCONFIRMED);
    expect(out.delegationPresentation?.unconfirmedWrite).toBe(true);
    expect(out.delegationPresentation?.retryUnavailable).toBe(true);
    expect(storeBeforeLateCommit).toHaveLength(0);
    expect(out.run.store).toHaveLength(1);
    expect(out.run.store[0]).toMatchObject({
      list: 'Reminders',
      title: TITLE,
      notes: NOTES,
      remindAtMs: expect.any(Number),
    });

    const surfaces = [
      out.finalVisibleReply,
      out.bgResultMessage?.content ?? '',
      out.delegationPresentation?.failure ?? '',
      out.toolReceipt?.name ?? '',
      out.toolReceipt?.preview ?? '',
    ];
    for (const surface of surfaces) {
      expect(surface).not.toContain('已失败');
      expect(surface).not.toContain('Nothing was created');
      expect(surface).not.toContain('Do not work around this');
      expect(surface).not.toContain('osascript');
      expect(surface).not.toContain('reminders_create');
    }

    if (locale === 'zh') {
      expect(out.bgResultMessage?.content).toContain('｜未核实｜');
      expect(out.finalVisibleReply).toContain('创建结果尚不确定');
      expect(out.finalVisibleReply).toContain('写入可能稍后才生效');
      expect(out.finalVisibleReply).toContain('不要盲目重试');
      expect(out.toolReceipt?.name).toBe(`创建提醒结果不确定：${TITLE}`);
    } else {
      expect(out.bgResultMessage?.content).toContain('| not verified |');
      expect(out.finalVisibleReply).toContain('Creation outcome is uncertain');
      expect(out.finalVisibleReply).toContain('may still finish late');
      expect(out.finalVisibleReply).toContain('do not retry blindly');
      expect(out.finalVisibleReply).not.toMatch(/[\u4e00-\u9fff]/);
      expect(out.toolReceipt?.name).toBe(`Reminder creation uncertain: ${TITLE}`);
    }
  });

  it.each(['summary', 'marker'] as const)('retains independent work from the child %s without echoing the write error', async (replyStyle) => {
    const out = await runDelegatedThroughFinalPresentation({
      sessionId: `presentation-mixed-${replyStyle}`, mode: 'empty_then_late_commit', locale: 'en', replyStyle,
    });
    const result = out.bgResultMessage?.metadata?.backgroundTaskResult;
    expect(out.bgResultMessage?.content).toContain(summary);
    expect(result?.outcome).toEqual({ status: 'partial', reason: 'Reminder not confirmed' });
    expect(out.ledgerTask?.metadata?.resultMarkdown).toContain(summary);
    expect(result?.status).toBe('unverified');
    expect(result?.summary).toBe(out.finalVisibleReply);
    expect(out.finalVisibleReply).toContain('uncertain');
    expect(out.foregroundModelCalls).toBe(0);
    for (const value of [out.bgResultMessage?.content, out.ledgerTask?.metadata?.resultMarkdown, out.finalVisibleReply]) {
      expect(value).not.toMatch(/Do not work around this|osascript|reminders_create|__NEO_TASK_OUTCOME__/i);
    }
  });

  it.each(['zh', 'en'] as const)('finishes a running status poll live, on reload and on a new lookup (%s)', async (locale) => {
    const sessionId = `presentation-poll-${locale}`;
    const out = await runDelegatedThroughFinalPresentation({ sessionId, mode: 'list_fails_then_late_commit', locale });
    const t = locale === 'zh' ? zh : en;
    const poll: ToolCall = {
      id: 'poll', name: 'task_status', arguments: {},
      result: { toolCallId: 'poll', success: true, output: '', metadata: {
        sessionTask: { outcome: 'status', tasks: [{ shortName: out.task.shortName, status: 'running' }] },
      } },
    };
    const first: Message = { id: 'poll-msg', role: 'assistant', content: '', timestamp: 0, toolCalls: [poll] };
    for (const messages of [[out.bgResultMessage!], out.liveResults]) {
      const card = finalizeSessionTaskStatus(poll, [first, ...messages]);
      expect(formatSessionTaskOutput(card.result?.metadata, '', t)).toContain(t.chat.delegationReceipt.unconfirmed);
    }
    const after = await executeTaskStatus({}, toolContext(sessionId, 'turn'), allowTool);
    expect(after.ok && formatSessionTaskOutput(after.meta, '', t)).toContain(t.chat.delegationReceipt.unconfirmed);
    expect(after.ok && after.output).not.toContain('未完成');
  });

  it('strips internal tool guidance even when the delegated child echoes raw tool error text verbatim', async () => {
    const out = await runDelegatedThroughFinalPresentation({
      sessionId: 'presentation-echo-guard',
      mode: 'empty_then_late_commit',
      locale: 'zh',
      replyStyle: 'echo_tool_error',
    });
    expect(out.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('unverified');
    expect(out.bgResultMessage?.content).not.toContain('已失败');
    expect(out.bgResultMessage?.content).not.toContain('Do not work around this');
    expect(out.finalVisibleReply).toContain('创建结果尚不确定');
    expect(out.finalVisibleReply).not.toContain('Do not work around this');
    expect(out.finalVisibleReply).not.toContain('osascript');
  });

  it.each([
    ['B1', 'list_fails_then_late_commit', 'zh'],
    ['B1', 'list_fails_then_late_commit', 'en'],
    ['B2', 'list_truncated_then_late_commit', 'zh'],
    ['B2', 'list_truncated_then_late_commit', 'en'],
  ] as const)('Scenario %s (%s, %s): projects unconfirmed outcome without false failure, internal guidance, or duplicate creation after late write', async (scenario, mode, locale) => {
    const out = await runDelegatedThroughFinalPresentation({
      sessionId: `presentation-${scenario.toLowerCase()}-${locale}`,
      mode,
      locale,
    });
    const createCount = out.run.calls.filter((c) => c.action === 'create_reminder').length;
    const listCount = out.run.calls.filter((c) => c.action === 'list_reminders').length;
    const matchingBefore = out.run.store.filter((item) => item.title === TITLE);
    const totalBefore = out.run.store.length;
    out.run.flushLateCommit();
    const matchingAfter = out.run.store.filter((item) => item.title === TITLE);
    console.log(`FINAL_PRESENTATION_${scenario}_${locale.toUpperCase()} ${JSON.stringify({
      scenario,
      locale,
      createCount,
      listCount,
      foregroundModelCalls: out.foregroundModelCalls,
      toolCreateOutcome: out.toolEndEvent?.metadata?.createOutcome,
      toolReceipt: out.toolReceipt,
      backgroundTaskResult: {
        content: out.bgResultMessage?.content,
        status: out.bgResultMessage?.metadata?.backgroundTaskResult?.status,
      },
      finalAssistantReply: out.finalAssistantMessage?.content,
      projectedVisibleReply: out.finalVisibleReply,
      delegationPresentation: {
        state: out.delegationPresentation?.state,
        unconfirmedWrite: out.delegationPresentation?.unconfirmedWrite,
        retryUnavailable: out.delegationPresentation?.retryUnavailable,
        failure: out.delegationPresentation?.failure,
      },
      totalStoreBeforeLateCommit: totalBefore,
      matchingBeforeLateCommit: matchingBefore,
      totalStoreAfterLateCommit: out.run.store.length,
      matchingAfterLateCommit: matchingAfter,
    })}`);

    expect(createCount).toBe(1);
    expect(listCount).toBe(1);
    expect(out.foregroundModelCalls).toBe(0);
    expect(out.toolEndEvent?.metadata?.createOutcome).toBe('unconfirmed');
    expect(out.stopNoteMessage).toBeUndefined();
    expect(out.broadcastAssistantMessages.at(-1)?.content).toBe(out.finalAssistantMessage?.content);
    expect(out.finalVisibleReply).toBe(out.finalAssistantMessage?.content);
    expect(out.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('unverified');
    expect(out.ledgerTask?.failure?.reason).toBe(BACKGROUND_TASK_WRITE_UNCONFIRMED);
    expect(out.delegationPresentation?.unconfirmedWrite).toBe(true);
    expect(out.delegationPresentation?.retryUnavailable).toBe(true);

    expect(matchingBefore).toHaveLength(0);
    expect(matchingAfter).toHaveLength(1);
    expect(matchingAfter[0]).toMatchObject({
      list: 'Reminders',
      title: TITLE,
      notes: NOTES,
      remindAtMs: expect.any(Number),
    });

    const surfaces = [
      out.finalVisibleReply,
      out.bgResultMessage?.content ?? '',
      out.delegationPresentation?.failure ?? '',
      out.toolReceipt?.name ?? '',
      out.toolReceipt?.preview ?? '',
    ];
    for (const surface of surfaces) {
      expect(surface).not.toContain('已失败');
      expect(surface).not.toContain('没有完成');
      expect(surface).not.toContain("didn't finish");
      expect(surface).not.toContain('Nothing was created');
      expect(surface).not.toContain('Do not work around this');
      expect(surface).not.toContain('osascript');
      expect(surface).not.toContain('reminders_create');
      expect(surface).not.toContain('check the Reminders list');
    }

    if (locale === 'zh') {
      expect(out.bgResultMessage?.content).toContain('｜未核实｜');
      expect(out.finalVisibleReply).toContain('创建结果未确认');
      expect(out.finalVisibleReply).toContain('提醒事项');
      expect(out.finalVisibleReply).toContain('不要盲目重试');
      expect(out.toolReceipt?.name).toBe(`创建提醒未确认：${TITLE}`);
    } else {
      expect(out.bgResultMessage?.content).toContain('| not verified |');
      expect(out.finalVisibleReply).toContain('Creation result is unconfirmed');
      expect(out.finalVisibleReply).toContain('check Reminders first');
      expect(out.finalVisibleReply).toContain('do not retry blindly');
      expect(out.finalVisibleReply).not.toMatch(/[\u4e00-\u9fff]/);
      expect(out.toolReceipt?.name).toBe(`Reminder creation unconfirmed: ${TITLE}`);
    }
  });

  it('preserves confirmed reconciled success after timeout as completed without unconfirmed write state', async () => {
    const reconciled = await runDelegatedThroughFinalPresentation({
      sessionId: 'presentation-confirmed-reconciled',
      mode: 'confirmed_reconciled',
      locale: 'zh',
      settlement: 'completed',
    });
    expect(reconciled.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('completed');
    expect(reconciled.ledgerTask?.status).toBe('completed');
    expect(reconciled.delegationPresentation?.state).toBe('completed');
    expect(reconciled.delegationPresentation?.unconfirmedWrite).toBeUndefined();
    expect(reconciled.toolReceipt?.name).toBe(`已创建提醒：${TITLE}`);
    expect(reconciled.run.store).toHaveLength(1);
  });

  it('preserves confirmed failures without applying unconfirmed write presentation', async () => {
    const confirmed = await runDelegatedThroughFinalPresentation({
      sessionId: 'presentation-confirmed-fail',
      mode: 'confirmed_read_failed',
      locale: 'zh',
      settlement: 'stop_note',
    });
    expect(confirmed.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('failed');
    expect(confirmed.bgResultMessage?.content).toContain('｜已失败｜');
    expect(confirmed.stopNoteMessage).toBeDefined();
    expect(confirmed.finalAssistantMessage?.id ?? '').not.toMatch(/^session-write-unconfirmed-/);
    expect(confirmed.toolReceipt?.name).toBe(`创建提醒失败：${TITLE}`);
    expect(confirmed.delegationPresentation?.unconfirmedWrite).toBeUndefined();
    expect(confirmed.delegationPresentation?.retryUnavailable).toBe(false);
  });

  it('preserves awaiting_permission flows without applying unconfirmed write presentation', async () => {
    const pending = await runDelegatedThroughFinalPresentation({
      sessionId: 'presentation-awaiting-permission',
      mode: 'awaiting_permission',
      locale: 'zh',
      settlement: 'stop_note',
    });
    expect(pending.run.calls.map((c) => c.action)).toEqual(['create_reminder']);
    expect(pending.toolEndEvent?.metadata?.createOutcome).toBeUndefined();
    expect(pending.stopNoteMessage).toBeDefined();
    expect(pending.finalAssistantMessage?.id ?? '').not.toMatch(/^session-write-unconfirmed-/);
    expect(pending.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('failed');
    expect(pending.delegationPresentation?.unconfirmedWrite).toBeUndefined();
  });

  it('preserves permission-denied (not_authorized) flows without hijacking them into unconfirmed write presentation', async () => {
    const denied = await runDelegatedThroughFinalPresentation({
      sessionId: 'presentation-not-authorized',
      mode: 'not_authorized',
      locale: 'zh',
      settlement: 'stop_note',
    });
    expect(denied.run.calls.map((c) => c.action)).toEqual(['create_reminder', 'list_reminders']);
    expect(denied.stopNoteMessage).toBeDefined();
    expect(denied.finalAssistantMessage?.id ?? '').not.toMatch(/^session-write-unconfirmed-/);
    expect(denied.bgResultMessage?.metadata?.backgroundTaskResult?.status).toBe('failed');
    expect(denied.bgResultMessage?.content).toContain('｜已失败｜');
    expect(denied.delegationPresentation?.unconfirmedWrite).toBeUndefined();
    expect(denied.delegationPresentation?.retryUnavailable).toBe(false);
  });
});
