// @vitest-environment jsdom
// Evidence class: hermetic-protocol. The host publisher, the host snapshot accumulator, the renderer event hooks,
// the turn projection and the card are production code; macOS permission readings and storage are stubbed.
import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, ToolResult } from '../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../src/shared/contract/envAssist';

const host = vi.hoisted(() => ({ rows: [] as unknown[], dialogOpen: false, remindersDataPending: false }));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  // EventKit "denied" is 2, an Apple events refusal is -1743. An open macOS dialog keeps the shell from answering at all.
  resolveShellBridgeClientFromEnv: () => ({
    post: () => (host.dialogOpen ? new Promise(() => undefined) : Promise.resolve({ status: 2, code: -1743 })),
  }),
}));
vi.mock('../../../src/host/connectors/native/passiveAutomation', async (original) => ({
  ...await original<typeof import('../../../src/host/connectors/native/passiveAutomation')>(),
  isDataAccessPending: () => host.remindersDataPending,
}));
vi.mock('../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => host.rows as Message[],
    addMessageToSession: async (_sessionId: string, message: Message) => {
      const index = (host.rows as Message[]).findIndex((row) => row.id === message.id);
      if (index < 0) host.rows.push(message);
      else host.rows[index] = message;
    },
  }),
}));

import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { publishEnvAssistNotice, publishEnvAssistToolNotice } from '../../../src/host/permissions/envAssist/toolNotice';
import { useAgentEffects, type AgentEffectsProps } from '../../../src/renderer/hooks/agent/useAgentEffects';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useEnvAssistStore } from '../../../src/renderer/stores/envAssistStore';
import { initializeSessionStore, useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';

const SESSION_ID = 'denied-card-session';
const RUN_ID = 'denied-card-run';
const PRELUDE = '我先查一下，再整理会议纪要。';
const REPLY = '会议纪要的三条要点：范围、回退、分工。';
const SESSION: SessionWithMeta = {
  id: SESSION_ID, title: '会议要点', modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
  createdAt: 1, updatedAt: 1, status: 'idle', messageCount: 0, turnCount: 0,
};
const TARGETS = [['calendar', 'calendar'], ['mail', 'mail'], ['reminders', 'reminders_create']] as const;

const listeners = new Map<string, Set<(payload: unknown) => void>>();
const invokeDomain = vi.fn();
const rows = () => host.rows as Message[];
const liveMessages = () => useSessionStore.getState().messages;
const isRunning = () => useAppStore.getState().processingSessionIds.has(SESSION_ID);

function installBridge(): void {
  const on = (channel: string, callback: (payload: unknown) => void) => {
    const bucket = listeners.get(channel) ?? new Set<(payload: unknown) => void>();
    bucket.add(callback);
    listeners.set(channel, bucket);
    return () => bucket.delete(callback);
  };
  const bridge = { invoke: vi.fn(async () => undefined), on, off: () => undefined };
  Object.assign(window, { domainAPI: { invoke: invokeDomain }, codeAgentAPI: bridge, electronAPI: bridge });
}

let seq = 0;
let clock = 0;
let accumulator = new MessageDeltaAccumulator();

/** Same order as AgentRunController.emitAgentEvent: the final snapshot goes out just before the event that ends the turn. */
function emit(event: AgentEvent): void {
  accumulator.apply(SESSION_ID, event);
  const ending = event.type === 'turn_end' || event.type === 'agent_complete';
  const snapshot = ending ? accumulator.getSnapshot(SESSION_ID, true) : null;
  const outgoing: AgentEvent[] = snapshot ? [{ type: 'message_snapshot', data: snapshot }, event] : [event];
  if (snapshot) accumulator.clear(SESSION_ID);
  for (const out of outgoing) {
    seq += 1;
    act(() => {
      for (const callback of listeners.get('agent:event') ?? []) {
        callback({ streamEpoch: 'http:test', seq, sessionId: SESSION_ID, ...structuredClone(out) });
      }
    });
  }
}

function mountEffects(): void {
  const noop = () => undefined;
  const app = useAppStore.getState();
  const session = useSessionStore.getState();
  const props: AgentEffectsProps = {
    addMessage: session.addMessage,
    appendStreamingMessageDelta: (id, delta) => {
      const target = liveMessages().find((message) => message.id === id);
      if (!target) return;
      session.updateMessage(id, {
        content: `${target.content}${delta.content ?? ''}`,
        ...(delta.reasoning ? { reasoning: `${target.reasoning ?? ''}${delta.reasoning}` } : {}),
      });
    },
    currentSessionId: SESSION_ID,
    currentTurnMessageIdRef: { current: null },
    enqueuePermissionRequest: app.enqueuePermissionRequest,
    flushRef: { current: noop },
    flushStreamingMessages: noop,
    lastEventAtRef: { current: Date.now() },
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queueUpdate: noop,
    setActiveToolProgress: noop,
    setIsInterrupting: noop,
    setIsProcessing: app.setIsProcessing,
    setPendingPermissionRequest: app.setPendingPermissionRequest,
    setResearchDetected: noop,
    setSessionTaskComplete: app.setSessionTaskComplete,
    setSessionTaskProgress: app.setSessionTaskProgress,
    setSessionTasks: session.setSessionTasks,
    setTodos: session.setTodos,
    setToolTimeoutWarning: noop,
    shiftQueuedPermissionRequest: app.shiftQueuedPermissionRequest,
    updateMessage: session.updateMessage,
  };
  renderHook(() => useAgentEffects(props));
}

const nextTimestamp = () => { clock += 1_000; return clock; };

function commit(message: Message): void {
  rows().push(message);
  emit({ type: 'message', data: message });
}

function startTurn(turnId: string, text: string): void {
  emit({ type: 'turn_start', data: { turnId } });
  emit({ type: 'message_delta', data: { role: 'assistant', path: 'reasoning', op: 'append', text: `想一想 ${turnId}`, turnId } });
  emit({ type: 'message_delta', data: { role: 'assistant', path: 'content', op: 'append', text, turnId } });
}

/** The model turn that issues the tool call, up to the point where the tool has failed. */
function openToolTurn(tool: string, withRead = true): void {
  startTurn('turn-1', PRELUDE);
  const toolCalls = [
    { id: 'call-target', name: tool, arguments: { action: 'list' } },
    ...(withRead ? [{ id: 'call-read', name: 'Read', arguments: { file_path: '会议纪要.md' } }] : []),
  ];
  commit({
    id: 'row-1', role: 'assistant', content: PRELUDE, reasoning: '想一想 turn-1', timestamp: nextTimestamp(), toolCalls,
    metadata: { correlation: { turnId: 'turn-1' } },
  });
  for (const call of toolCalls) emit({ type: 'tool_call_start', data: { ...call, turnId: 'turn-1' } });
}

function closeToolTurn(refused: ToolResult, withRead = true): void {
  const results: ToolResult[] = [refused, ...(withRead ? [{ toolCallId: 'call-read', success: true, output: '范围、回退、分工', duration: 14 }] : [])];
  for (const result of results) emit({ type: 'tool_call_end', data: result });
  rows().push({ id: 'row-tools', role: 'tool', content: '', timestamp: nextTimestamp(), toolResults: results });
  emit({ type: 'turn_end', data: { turnId: 'turn-1' } });
}

function finishRun(): void {
  startTurn('turn-2', REPLY);
  commit({
    id: 'row-2', role: 'assistant', content: REPLY, reasoning: '想一想 turn-2', timestamp: nextTimestamp(),
    metadata: { correlation: { turnId: 'turn-2' } },
  });
  emit({ type: 'turn_end', data: { turnId: 'turn-2' } });
  emit({ type: 'agent_complete', data: null });
}

async function refuse(tool: string, code = 'not_authorized'): Promise<ToolResult> {
  clock += 1_000;
  vi.spyOn(Date, 'now').mockReturnValue(clock);
  const result: ToolResult = { toolCallId: 'call-target', success: false, error: code, metadata: { code } };
  await publishEnvAssistToolNotice({ toolName: tool, result, sessionId: SESSION_ID, runId: RUN_ID, onEvent: emit });
  vi.mocked(Date.now).mockRestore();
  return result;
}

/** What the reader sees, top to bottom, without ids that only exist on one side of a reload. */
function timeline(messages: Message[]): string[] {
  return projectTurns(hydrateToolCallResults(messages), SESSION_ID, false).turns.flatMap((turn) => turn.nodes).map((node) => {
    if (node.metadata?.envAssist) return `card:${node.metadata.envAssist.sentenceKey}|${node.content}|${node.reasoning ?? ''}`;
    return node.toolCall ? `tool:${node.toolCall.name}` : `${node.type}:${node.content}|${node.reasoning ?? ''}`;
  });
}

function showChat(messages: Message[]): void {
  const turns = projectTurns(hydrateToolCallResults(messages), SESSION_ID, isRunning()).turns;
  render(<>{turns.map((turn) => <TurnCard key={turn.turnId} turn={turn} sessionId={SESSION_ID} forceExpanded />)}</>);
}

async function expectOneDeniedCard(target: 'calendar' | 'mail' | 'reminders', lang: 'zh' | 'en'): Promise<void> {
  const copy = languages[lang].env;
  await waitFor(() => expect(screen.getByRole('button', { name: copy.allow.openSettings })).toBeTruthy());
  const cards = screen.getAllByTestId('env-assist-card');
  expect(cards).toHaveLength(1);
  expect(cards[0].textContent).toBe(`${copy.sentence[`${target}Denied`]}${copy.askAgainAfterAllowing}${copy.allow.openSettings}`);
}

describe('a permission card reaches the open chat as its own row', () => {
  beforeAll(async () => {
    installBridge();
    invokeDomain.mockResolvedValue({ success: true, data: [] });
    await initializeSessionStore();
  });

  beforeEach(() => {
    installBridge();
    invokeDomain.mockReset().mockImplementation(async (domain: string, action: string) => {
      if (domain !== 'domain:envAssist') return { success: true, data: [] };
      return { success: true, data: action === 'getAvailability' ? { available: true } : { status: 'checked' } };
    });
    accumulator = new MessageDeltaAccumulator();
    host.dialogOpen = false;
    host.remindersDataPending = false;
    clock = 1_798_081_000_000;
    const user: Message = { id: 'row-user', role: 'user', content: '看看明天的日程，再把会议纪要总结成三条。', timestamp: clock };
    host.rows = [user];
    useTerminalRunGuardStore.setState({ terminalBySession: new Map(), unendedRuns: new Set() });
    useTaskStore.setState({ sessionStates: {} });
    useEnvAssistStore.setState({ notices: {} });
    useAppStore.setState({ processingSessionIds: new Set(), isProcessing: false, language: 'zh' });
    useSessionStore.setState({ currentSessionId: SESSION_ID, sessions: [SESSION], messages: [user], streamSnapshot: null });
    mountEffects();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useSessionStore.setState({ currentSessionId: null, messages: [], sessions: [] });
  });

  it.each(TARGETS.flatMap(([target, tool]) => (['zh', 'en'] as const).map((lang) => ({ target, tool, lang }))))(
    'shows one denied $target card with Open System Settings while the run goes on, and the same after a reload ($lang)',
    async ({ target, tool, lang }) => {
      useAppStore.setState({ language: lang });
      openToolTurn(tool);
      const refused = await refuse(tool);
      const notice = refused.metadata?.envAssist as EnvAssistNotice;
      expect(notice).toMatchObject({ sentenceKey: `env.sentence.${target}Denied`, action: { kind: 'open_settings_pane' } });
      expect(notice.parkedToolCallId).toBeUndefined();

      // The run is still working on the rest: the card neither ends the turn nor touches its draft.
      expect(isRunning()).toBe(true);
      expect(liveMessages().find((message) => message.id === 'turn-1')).toMatchObject({ content: PRELUDE, metadata: { correlation: { turnId: 'turn-1' } } });
      expect(liveMessages().at(-1)?.id).toBe(`env-assist:${notice.id}`);

      closeToolTurn(refused);
      expect(isRunning()).toBe(true);
      finishRun();
      expect(isRunning()).toBe(false);

      const expected = [
        'user:看看明天的日程，再把会议纪要总结成三条。|', `assistant_text:${PRELUDE}|想一想 turn-1`, 'tool:Read',
        `card:env.sentence.${target}Denied||`, `assistant_text:${REPLY}|想一想 turn-2`,
      ];
      expect(timeline(liveMessages())).toEqual(expected);
      showChat(liveMessages());
      await expectOneDeniedCard(target, lang);
      cleanup();

      // A reload reads the stored rows; a reconnect merges them into what is already on screen.
      expect(timeline(rows())).toEqual(expected);
      showChat(rows());
      await expectOneDeniedCard(target, lang);
      cleanup();
      invokeDomain.mockImplementation(async (_domain: string, action: string) => ({
        success: true, data: action === 'load' ? { ...SESSION, messages: rows() } : [],
      }));
      await act(async () => { await useSessionStore.getState().switchSession(SESSION_ID, { force: true }); });
      expect(timeline(liveMessages())).toEqual(expected);
    },
  );

  // Nobody has answered the first macOS dialog: the waiting step stays, and the card joins it while the user watches.
  it.each((['mail', 'reminders'] as const).flatMap((target) => (['zh', 'en'] as const).map((lang) => ({
    target, tool: target === 'mail' ? 'mail' : 'reminders_create', lang,
  }))))('shows the waiting $tool step, one card under it and the reply below the card without a reload ($lang)', async ({ target, tool, lang }) => {
    useAppStore.setState({ language: lang });
    host.dialogOpen = true;
    openToolTurn(tool, false);
    const waiting = await refuse(tool, 'awaiting_permission');
    const notice = waiting.metadata?.envAssist as EnvAssistNotice;
    expect(notice).toMatchObject({ sentenceKey: `env.sentence.${target}`, action: { kind: 'request_grant' } });
    expect(notice.parkedToolCallId).toBeUndefined();
    const runningAfterCard = isRunning();
    closeToolTurn(waiting, false);
    finishRun();

    const expected = [
      'user:看看明天的日程，再把会议纪要总结成三条。|', `assistant_text:${PRELUDE}|想一想 turn-1`, `tool:${tool}`,
      `card:env.sentence.${target}||`, `assistant_text:${REPLY}|想一想 turn-2`,
    ];
    const copy = languages[lang];
    const waitingCopy = { mail: { zh: '等你允许访问邮件', en: 'Waiting for you to allow Mail' }, reminders: { zh: '等你允许访问提醒事项', en: 'Waiting for you to allow Reminders' } }[target][lang];
    for (const messages of [liveMessages(), rows()]) {
      expect(timeline(messages)).toEqual(expected);
      showChat(messages);
      await waitFor(() => expect(screen.getByRole('button', { name: copy.env.allow[target] })).toBeTruthy());
      const steps = screen.getAllByText(new RegExp(waitingCopy));
      const cards = screen.getAllByTestId('env-assist-card');
      expect([steps.length, cards.length]).toEqual([1, 1]);
      expect(cards[0].textContent).toBe(`${copy.env.sentence[target]}${copy.env.allow[target]}`);
      const reply = screen.getByText(REPLY);
      expect(steps[0].compareDocumentPosition(cards[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(cards[0].compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(cards[0].contains(reply)).toBe(false);
      cleanup();
    }
    expect(runningAfterCard).toBe(true);
  });

  it.each(['reminders', 'reminders_update', 'reminders_delete'])('adds no card for %s while the Reminders data dialog is waiting for an answer', async (tool) => {
    host.dialogOpen = true;
    host.remindersDataPending = true;
    openToolTurn(tool, false);
    closeToolTurn(await refuse(tool, 'awaiting_permission'), false);
    finishRun();
    showChat(liveMessages());
    expect(screen.getAllByText(/等你允许访问提醒事项/)).toHaveLength(1);
    expect(screen.queryByTestId('env-assist-card')).toBeNull();
  });

  it('asking again in the same chat keeps the one card where it was', async () => {
    openToolTurn('calendar');
    closeToolTurn(await refuse('calendar'));
    finishRun();
    const before = liveMessages().map((message) => message.id);
    expect(before).toEqual(['row-user', 'turn-1', `env-assist:${RUN_ID}|perm_calendars|calendar`, 'row-2']);
    await refuse('calendar');
    expect(liveMessages().map((message) => message.id)).toEqual(before);
  });

  it.each(['zh', 'en'] as const)('settles the parked mail_send row as not run in %s while the second confirmation is pending, without reload or raw English', async (lang) => {
    useAppStore.setState({ language: lang });
    const sendArgs = { to: ['user@example.com'], subject: '周报已交', body: '本周周报已经提交' };
    startTurn('turn-1', '');
    commit({
      id: 'row-send-1', role: 'assistant', content: '', timestamp: nextTimestamp(),
      toolCalls: [{ id: 'call-send-1', name: 'mail_send', arguments: sendArgs }],
      metadata: { correlation: { turnId: 'turn-1' } },
    });
    emit({ type: 'tool_call_start', data: { id: 'call-send-1', name: 'mail_send', arguments: sendArgs, turnId: 'turn-1' } });
    const cardNotice: EnvAssistNotice = {
      id: `${RUN_ID}|perm_automation|mail`, sessionId: SESSION_ID, runId: RUN_ID,
      class: 'perm_automation', target: { id: 'mail', labelKey: 'env.target.mail' },
      phase: 'resolved', sentenceKey: 'env.sentence.mail', doneKey: 'env.done.mail',
      resume: { mode: 'auto' }, parkedToolCallId: 'call-send-1', updatedAt: nextTimestamp(),
    };
    await publishEnvAssistNotice(cardNotice, emit);
    // Live broadcast from nativeRecoveryHost.interrupt settles call-send-1 before the model re-issues call-send-2.
    emit({
      type: 'message',
      data: {
        id: 'row-send-1:interrupted-tool-result:call-send-1',
        role: 'tool',
        content: '',
        timestamp: nextTimestamp(),
        toolResults: [{
          toolCallId: 'call-send-1',
          success: false,
          error: 'not run: system access was missing, so nothing was changed. Now that access is granted, call this tool again once with the same arguments.',
          duration: 0,
          metadata: { code: 'ENV_BLOCKED_NOT_RUN', executionStarted: false },
        }],
      },
    });
    startTurn('turn-2', '');
    commit({
      id: 'row-send-2', role: 'assistant', content: '', timestamp: nextTimestamp(),
      toolCalls: [{ id: 'call-send-2', name: 'mail_send', arguments: sendArgs }],
      metadata: { correlation: { turnId: 'turn-2' } },
    });
    emit({ type: 'tool_call_start', data: { id: 'call-send-2', name: 'mail_send', arguments: sendArgs, turnId: 'turn-2' } });
    useAppStore.setState({
      processingSessionIds: new Set([SESSION_ID]),
      pendingPermissionRequest: {
        requestId: 'perm-send-2', sessionId: SESSION_ID, tool: 'mail_send', type: 'file_write',
        parentToolUseId: 'call-send-2', forceConfirm: true, details: sendArgs,
      } as never,
      pendingPermissionSessionId: SESSION_ID,
    });

    showChat(liveMessages());
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('not run:');
    expect(text).not.toContain('system access was missing');
    if (lang === 'zh') {
      expect(text).toContain('未执行');
      expect(text).not.toContain('正在发送邮件');
      expect(text).not.toContain('发送了邮件');
    } else {
      expect(text).toContain('Not run');
      expect(text).not.toContain('Sending email');
      expect(text).not.toContain('Sent email');
    }
  });

  // The host stores these cards the same way, and none of them marks a parked tool call.
  it.each<Pick<EnvAssistNotice, 'class' | 'phase' | 'sentenceKey' | 'target'>>([
    { class: 'perm_automation', phase: 'needs_user', sentenceKey: 'env.sentence.mail', target: { id: 'mail', labelKey: 'env.target.mail' } },
    { class: 'perm_files', phase: 'needs_user', sentenceKey: 'env.sentence.filesDelete', target: { id: 'files', labelKey: 'env.target.files' } },
    { class: 'login_expired', phase: 'needs_user', sentenceKey: 'env.sentence.loginExpired', target: { id: 'Notion', labelKey: 'env.target.Notion' } },
    { class: 'runtime_missing', phase: 'fixing', sentenceKey: 'env.sentence.pythonPreparing', target: { id: 'python', labelKey: 'env.target.python' } },
    { class: 'offline', phase: 'fixing', sentenceKey: 'env.offline.waiting', target: undefined },
  ])('adds a $class card that parks no tool call without ending the turn', async (card) => {
    openToolTurn('Bash');
    const notice: EnvAssistNotice = {
      ...card, id: `${RUN_ID}|${card.class}|x`, sessionId: SESSION_ID, runId: RUN_ID, resume: { mode: 'manual' }, updatedAt: nextTimestamp(),
    };
    await publishEnvAssistNotice(notice, emit);
    expect(isRunning()).toBe(true);
    emit({ type: 'turn_end', data: { turnId: 'turn-1' } });
    expect(liveMessages().map((message) => [message.id, message.content])).toEqual([
      ['row-user', '看看明天的日程，再把会议纪要总结成三条。'], ['turn-1', PRELUDE], [`env-assist:${notice.id}`, ''],
    ]);
  });
});
