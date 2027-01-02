import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { SessionCommandTask } from '../../../src/host/services/commandCenter/sessionCommandCenter';

const orchestratorState = vi.hoisted(() => ({
  messageRuns: [] as Message[][],
}));

const projectionState = vi.hoisted(() => ({
  addMessage: vi.fn(),
  language: 'zh' as 'zh' | 'en',
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    private readonly messages = orchestratorState.messageRuns.shift() ?? [];
    sendMessage = vi.fn().mockResolvedValue(undefined);
    setSessionId = vi.fn();
    setMessages = vi.fn();
    setWorkingDirectory = vi.fn();
    setWorkspaceScopeAuthority = vi.fn();
    getMessages = () => this.messages;
  },
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' },
  AppWindow: { getAllWindows: () => [] },
  hasInteractiveUi: () => false,
}));

vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: () => undefined,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false }),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: projectionState.addMessage }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: projectionState.language } }),
  }),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => {
      if (name === 'Write' || name === 'Edit') return { permissionLevel: 'write' };
      if (name === 'Bash' || name === 'mcp__cua-driver__click') return { permissionLevel: 'execute' };
      if (name === 'Read' || name === 'read_xlsx') return { permissionLevel: 'read' };
      return undefined;
    },
  }),
}));

import { sensitiveStepHandbackResolution } from '../../../src/host/permissions/cuaSensitiveStep';
import { modelVisibleTaskResultContent } from '../../../src/host/services/commandCenter/taskResultHandback';
import {
  ENTRY_CLAIMS, HELPER_TEXT_SOURCES, INVOICE_LINE, NONSENSE, PASSWORD_RECEIPT, REMAINING_WORK, helperFinalText,
} from './handbackReceiptClaims';
import { TaskManager, getTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { projectTerminalResult } from '../../../src/host/services/commandCenter/terminalResultProjection';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import {
  getBackgroundTaskLedger,
  resetBackgroundTaskLedgerForTest,
} from '../../../src/host/task/backgroundTaskLedger';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';

const APPROVAL_ZH = '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。';
const APPROVAL_EN = 'The background task could not finish: an action that needed your approval was never approved, so it stopped.';
const REPAIR_ZH = '后台任务没能完成：它调用的工具连续出错，已停止。';

function runMessages(input: {
  calls: Array<{
    id: string;
    name: string;
    arguments?: Record<string, unknown>;
    success: boolean;
    metadata?: Record<string, unknown>;
    output?: string;
  }>;
  conclusion: string;
}): Message[] {
  return [
    {
      id: 'assistant-tools',
      role: 'assistant',
      content: '',
      timestamp: 1,
      toolCalls: input.calls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments ?? {} })),
    },
    {
      id: 'tool-results',
      role: 'tool',
      content: '',
      timestamp: 2,
      toolResults: input.calls.map((call) => ({
        toolCallId: call.id,
        success: call.success,
        ...(call.success ? { output: call.output ?? 'ok' } : { error: 'tool failed' }),
        ...(call.metadata ? { metadata: call.metadata } : {}),
      })),
    },
    { id: 'assistant-final', role: 'assistant', content: input.conclusion, timestamp: 3 },
  ];
}

function approvalTimeoutMetadata(): Record<string, unknown> {
  return {
    hostReason: {
      code: HostReasonCode.PermissionDeniedTimeout,
      modelText: 'Permission approval timed out.',
    },
  };
}

function resultCards(): Message[] {
  return projectionState.addMessage.mock.calls
    .map((call) => call[1] as Message)
    .filter((message) => message.metadata?.backgroundTaskResult);
}

async function runProjectedTask(
  messages: Message[],
  expectedStatus: 'completed' | 'failed',
  language: 'zh' | 'en' = 'zh',
) {
  projectionState.language = language;
  orchestratorState.messageRuns.push(messages);
  const manager = new TaskManager({ maxConcurrentTasks: 1 });
  manager.initialize({ configService: {} as never, onAgentEvent: vi.fn() });
  const wakeForegroundBrain = vi.fn();
  const center = new SessionCommandCenter(manager, {
    projectTerminalResult,
    persistMemberInput: vi.fn(),
    wakeForegroundBrain,
  });
  const spawned = await center.spawn({
    sessionId: 'session-1',
    title: 'Read page titles',
    shortName: 'titles',
    laneKey: 'titles',
    submissionKey: 'titles-1',
    prompt: 'read the two page titles',
    workspaceScope: createWorkspaceScope('project-1', [{
      sourceId: 'primary', path: '/work', role: 'primary', access: 'read_write',
    }]),
  });
  if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');

  await vi.waitFor(() => expect(center.list('session-1')[0]?.status).toBe(expectedStatus));
  await vi.waitFor(() => expect(resultCards()).toHaveLength(1));
  const task = center.list('session-1')[0];
  const card = resultCards()[0];
  const ledger = getBackgroundTaskLedger().listTasks({ sessionId: 'session-1' })[0];
  center.dispose();
  return { task, card, ledger, wakeForegroundBrain };
}

describe('background terminal failure projection', () => {
  beforeEach(() => {
    orchestratorState.messageRuns.length = 0;
    projectionState.addMessage.mockReset();
    projectionState.language = 'zh';
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it('delivers the recorded user payment to the parent instead of the child claiming the click', async () => {
    const handback = sensitiveStepHandbackResolution({ kind: 'payment', elementLabel: 'Pay now' }, 'done_by_user');
    const { card, wakeForegroundBrain } = await runProjectedTask(runMessages({
      calls: [{
        id: 'payment-click', name: 'mcp__cua-driver__click', success: true,
        output: handback.result,
        metadata: { ...handback.metadata, executionStarted: false },
      }],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"done","reason":"I clicked Pay now."}\nI clicked Pay now and confirmed the order.',
    }), 'completed', 'en');

    const report = 'You completed the payment yourself. Neo did not click the payment button.';
    expect(modelVisibleTaskResultContent(card)).toContain(report);
    expect(card.content).not.toContain('I clicked');
    expect(projectionState.addMessage.mock.calls.map((call) => call[1])).toContainEqual(expect.objectContaining({
      role: 'assistant',
      content: report,
    }));
    expect(wakeForegroundBrain).not.toHaveBeenCalled();
  });

  // Foreground wake, background-agent wake and voice runs read an assistant message without a task id as their own reply.
  it('announces the stored hand-back receipt to the chat window only, never to run observers', async () => {
    const windowEvents: Array<{ sessionId: string; event: AgentEvent }> = [];
    const observed: AgentEvent[] = [];
    getTaskManager().initialize({ configService: {} as never, onAgentEvent: (sessionId, event) => windowEvents.push({ sessionId, event }) });
    const stopObserving = getTaskManager().observeAgentEvents((_sessionId, event) => observed.push(event));
    try {
      const handback = sensitiveStepHandbackResolution({ kind: 'payment', elementLabel: 'Pay now' }, 'done_by_user');
      await runProjectedTask(runMessages({
        calls: [{ id: 'payment-click', name: 'mcp__cua-driver__click', success: true, output: handback.result,
          metadata: { ...handback.metadata, executionStarted: false } }],
        conclusion: '__NEO_TASK_OUTCOME__{"status":"done"}\nI clicked Pay now.',
      }), 'completed');

      const stored = projectionState.addMessage.mock.calls.map((call) => call[1] as Message)
        .filter((message) => message.role === 'assistant');
      expect(stored).toEqual([expect.objectContaining({ content: '你亲手完成了付款。Neo 没有点击付款按钮。' })]);
      expect(windowEvents).toEqual([{ sessionId: 'session-1', event: { type: 'message', data: stored[0] } }]);
      expect(observed).toEqual([]);
    } finally {
      stopObserving();
      resetTaskManager();
    }
  });

  it('reports a separate completed desktop action alongside the recorded payment', async () => {
    const handback = sensitiveStepHandbackResolution({ kind: 'payment', elementLabel: 'Pay now' }, 'done_by_user');
    const { card } = await runProjectedTask(runMessages({
      calls: [
        { id: 'favourite-click', name: 'mcp__cua-driver__click', success: true,
          output: '✅ Performed AXPress on [1] AXButton "Add to favourites".' },
        { id: 'payment-click', name: 'mcp__cua-driver__click', success: true, output: handback.result,
          metadata: { ...handback.metadata, executionStarted: false } },
      ],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"done","reason":"Both steps are done."}\nI added the headphones to favourites and clicked Pay now. Want me to click it again?',
    }), 'completed', 'en');

    expect(modelVisibleTaskResultContent(card)).toContain('Add to favourites');
    expect(projectionState.addMessage.mock.calls.map((call) => call[1])).toContainEqual(expect.objectContaining({
      role: 'assistant',
      content: expect.stringMatching(/You completed the payment yourself\.[\s\S]*Add to favourites/),
    }));
    expect(card.content).not.toMatch(/clicked Pay now|click it again/);
  });

  it.each([
    { outcome: 'done_by_user', expectedStatus: 'completed', receipt: '你亲手完成了付款。' },
    { outcome: 'skipped', expectedStatus: 'failed', receipt: '付款步骤已跳过。' },
  ] as const)('settles $outcome independently of the child’s partial report', async ({ outcome, expectedStatus, receipt }) => {
    const handback = sensitiveStepHandbackResolution({ kind: 'payment' }, outcome);
    const { card, wakeForegroundBrain } = await runProjectedTask(runMessages({
      calls: [{
        id: 'payment-click', name: 'mcp__cua-driver__click', success: true,
        output: handback.result,
        metadata: { ...handback.metadata, executionStarted: false },
      }],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"partial","reason":"I did not click Pay now."}\nWant me to try again?',
    }), expectedStatus);

    expect(card.content).toContain(receipt);
    expect(card.content).not.toMatch(/Pay now|再试一次|try again/);
    expect(wakeForegroundBrain).not.toHaveBeenCalled();
  });

  it('preserves other unfinished work after a user completes the payment', async () => {
    const handback = sensitiveStepHandbackResolution({ kind: 'payment' }, 'done_by_user');
    const { card } = await runProjectedTask(runMessages({
      calls: [{
        id: 'payment-click', name: 'mcp__cua-driver__click', success: true,
        output: handback.result,
        metadata: { ...handback.metadata, executionStarted: false },
      }],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"partial","remainingWork":true,"reason":"The receipt was unavailable."}\nPayment done.',
    }), 'failed', 'en');

    // The helper flags unfinished work. The host says so in its own fixed sentence and does not repeat the helper's reason.
    expect(card.content).toContain('You completed the payment yourself.');
    expect(card.content).toContain('The full request is still unfinished.');
    const stored = projectionState.addMessage.mock.calls.map((call) => call[1] as Message);
    expect(stored).toContainEqual(expect.objectContaining({
      role: 'assistant',
      content: 'You completed the payment yourself. Neo did not click the payment button.\n\nThe full request is still unfinished.',
    }));
    expect(JSON.stringify(stored)).not.toMatch(/The receipt was unavailable|Payment done/);
  });

  it('does not count a hand-back as successful execution that clears a separate command failure', async () => {
    const handback = sensitiveStepHandbackResolution({ kind: 'payment' }, 'done_by_user');
    const { card } = await runProjectedTask(runMessages({
      calls: [
        { id: 'failed-command', name: 'Bash', success: false, metadata: { code: 'COMMAND_FAILED' } },
        {
          id: 'payment-click', name: 'mcp__cua-driver__click', success: true,
          output: handback.result,
          metadata: { ...handback.metadata, executionStarted: false },
        },
      ],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"done"}\nEverything worked.',
    }), 'failed', 'en');

    expect(card.content).toContain('You completed the payment yourself.');
    expect(card.metadata?.backgroundTaskResult?.status).toBe('failed');
  });

  it('① approval timeout projects a failed task and one plain Chinese sentence', async () => {
    const { task, card, ledger } = await runProjectedTask(runMessages({
      calls: [{ id: 'browser-1', name: 'browser_action', success: false, metadata: approvalTimeoutMetadata() }],
      conclusion: '<tool_call>{"targetRef":"e1"}</tool_call>Approval timed out.',
    }), 'failed');

    expect(task.detail).toBe(APPROVAL_ZH);
    expect(ledger).toMatchObject({ status: 'failed', summary: APPROVAL_ZH });
    expect(card.content).toBe(`[任务结果] titles｜已失败｜${APPROVAL_ZH}`);
    expect(card.metadata?.backgroundTaskResult).toMatchObject({ status: 'failed', summary: APPROVAL_ZH });
    expect(card.content).not.toContain('targetRef');
  });

  it('② exhausted tool-argument repair projects a failed task without raw markup', async () => {
    const { task, card, ledger } = await runProjectedTask(runMessages({
      calls: [{
        id: 'browser-1', name: 'browser_action', success: false, metadata: { repairExhausted: true },
      }],
      conclusion: '<tool-args-repair-exhausted>{"targetRef":"e2"}</tool-args-repair-exhausted>',
    }), 'failed');

    expect(task.detail).toBe(REPAIR_ZH);
    expect(ledger).toMatchObject({ status: 'failed', summary: REPAIR_ZH });
    expect(card.content).toBe(`[任务结果] titles｜已失败｜${REPAIR_ZH}`);
    expect(card.metadata?.backgroundTaskResult).toMatchObject({ status: 'failed', summary: REPAIR_ZH });
    expect(card.content).not.toMatch(/<|targetRef/);
    expect(card.metadata?.backgroundTaskResult?.summary).not.toMatch(/<|targetRef/);
  });

  it('uses the same locale resolution for the English approval-timeout sentence', async () => {
    const { card } = await runProjectedTask(runMessages({
      calls: [{ id: 'browser-1', name: 'Browser', success: false, metadata: approvalTimeoutMetadata() }],
      conclusion: 'The browser approval timed out.',
    }), 'failed', 'en');

    expect(card.content).toBe(`[Task result] titles | failed | ${APPROVAL_EN}`);
    expect(card.metadata?.backgroundTaskResult).toMatchObject({ status: 'failed', summary: APPROVAL_EN });
  });

  it('③ keeps an earlier timeout recovered by a later successful browser result completed', async () => {
    const { task, card, ledger } = await runProjectedTask(runMessages({
      calls: [
        { id: 'browser-1', name: 'Browser', success: false, metadata: approvalTimeoutMetadata() },
        { id: 'browser-2', name: 'Browser', success: true },
      ],
      conclusion: 'example.com — Example Domain',
    }), 'completed');

    expect(task.detail).toBe('example.com — Example Domain');
    expect(ledger).toMatchObject({ status: 'completed', summary: 'example.com — Example Domain' });
    expect(card.content).toBe('[任务结果] titles｜已完成｜example.com — Example Domain');
  });

  it('keeps a delivered artifact completed even when the last tool result timed out', async () => {
    const { task, card } = await runProjectedTask(runMessages({
      calls: [{
        id: 'browser-1',
        name: 'Browser',
        success: false,
        metadata: {
          ...approvalTimeoutMetadata(),
          artifact: {
            artifactId: 'titles-1', kind: 'document', role: 'deliverable', sourceTool: 'Browser', path: '/work/titles.md',
          },
        },
      }],
      conclusion: 'The verified titles are in titles.md.',
    }), 'completed');

    expect(task.status).toBe('completed');
    expect(card.metadata?.backgroundTaskResult).toMatchObject({
      status: 'completed', summary: 'The verified titles are in titles.md.',
    });
  });

  it.each(['resultText', 'summary'] as const)('④ strips tool_call and longcat markup from %s through projectTerminalResult', async (field) => {
    const raw = [
      'Page titles:',
      '<tool_call>{"name":"browser_action","arguments":{"targetRef":"e3"}}</tool_call>',
      '<longcat_tool_call>{"name":"browser_action","arguments":{"targetRef":"e4"}}</longcat_tool_call>',
      'Example Domain',
    ].join('\n');
    const task: SessionCommandTask = {
      id: 'task-markup', sessionId: 'session-1', title: 'Read titles', shortName: 'titles',
      laneKey: 'titles', submissionKey: 'titles-markup', prompt: 'read titles',
      workspaceScope: createWorkspaceScope('project-1', [{
        sourceId: 'primary', path: '/work', role: 'primary', access: 'read_write',
      }]),
      status: 'completed', attempt: 1, createdAt: 1, updatedAt: 2, [field]: raw,
    };

    await projectTerminalResult(task, 'completed');

    expect(resultCards()).toHaveLength(1);
    const card = resultCards()[0];
    expect(card.metadata?.backgroundTaskResult?.summary).toBe('Page titles:\n\nExample Domain');
    expect(card.content).not.toMatch(/<\/?(?:tool_call|longcat_tool_call)>|targetRef/);
    expect(card.metadata?.backgroundTaskResult?.summary).not.toMatch(/<\/?(?:tool_call|longcat_tool_call)>|targetRef/);
  });

  it('card strips an unclosed <tool_call> tail (card-only scope)', async () => {
    const { buildSessionTaskResultMessage } = await import('../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery');
    const card = buildSessionTaskResultMessage(
      { id: 'task-open', shortName: 'titles' }, 'completed',
      'Done.\n<tool_call>{"targetRef":"e6"', 'result-open', 'en',
    );
    expect(card.metadata?.backgroundTaskResult?.summary).toBe('Done.');
    expect(card.content).not.toMatch(/<tool_call>|targetRef/);
  });

  it('cleans the shared builder used by deferred restart recovery', async () => {
    const { buildSessionTaskResultMessage } = await import('../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery');
    const card = buildSessionTaskResultMessage(
      { id: 'task-restart', shortName: 'titles' },
      'completed',
      'Recovered.\n<tool_call>{"targetRef":"e5"}</tool_call>',
      'result-restart',
      'en',
    );

    expect(card.content).toBe('[Task result] titles | finished | Recovered.');
    expect(card.metadata?.backgroundTaskResult?.summary).toBe('Recovered.');
  });

  it.each([APPROVAL_ZH, APPROVAL_EN, REPAIR_ZH])('keeps the terminal failure notice to one sentence without a URL suffix', async (detail) => {
    const { resolveStoppedTaskOutcome } = await import('../../../src/host/services/commandCenter/sessionTaskStopConclusion');
    expect(resolveStoppedTaskOutcome({ status: 'failed', detail, lastUrl: 'https://example.com' })).toEqual({
      status: 'failed', detail, notice: detail, kind: 'error',
    });
  });

  // The chat row and the result card carry the terminal receipt. It is built from tool receipts alone, so the helper's
  // own words are absent whatever they say, and the invoice line appears only with its text-entry receipt.
  const chatCases = (['zh', 'en'] as const).flatMap(locale => [...ENTRY_CLAIMS[locale], NONSENSE[locale]]
    .flatMap(said => HELPER_TEXT_SOURCES.flatMap(source => [false, true].map(invoice => [locale, source, invoice, said] as const))));
  it.each(chatCases)('projects only receipt lines after a Password hand-back (%s, %s, invoice receipt %s): %s', async (locale, source, invoice, said) => {
    const target = { pid: 42, window_id: 7 };
    const invoices = { pid: 42, window_id: 9 };
    const handback = sensitiveStepHandbackResolution({ kind: 'password', elementLabel: 'Password' }, 'done_by_user');
    const status = source === 'reason' ? 'failed' : 'completed';
    const run = await runProjectedTask(runMessages({
      calls: [
        ...(invoice ? [
          { id: 'i', name: 'mcp__cua-driver__type_text', arguments: { ...invoices, text: 'INV-2041' }, success: true },
          { id: 'ir', name: 'mcp__cua-driver__get_window_state', arguments: invoices, success: true,
            output: `- [3] AXTextField = "INV-2041" (${locale === 'zh' ? '发票号' : 'Invoice number'})` },
        ] : []),
        { id: 'h', name: 'mcp__cua-driver__click', arguments: { ...target, element_index: 1 }, success: true, output: handback.result, metadata: { ...handback.metadata, executionStarted: false } },
        { id: 'k', name: 'mcp__cua-driver__press_key', arguments: { ...target, key: 'return' }, success: true },
        { id: 'r', name: 'mcp__cua-driver__get_window_state', arguments: target, success: true, output: `- AXStaticText = "${locale === 'zh' ? '已签到' : 'Checked in'}"` },
      ],
      conclusion: helperFinalText(source, said),
    }), status, locale);
    const report = PASSWORD_RECEIPT[locale] + (invoice ? `\n\n${INVOICE_LINE[locale]}` : '');
    const stored = projectionState.addMessage.mock.calls.map(call => call[1] as Message);
    const rows = stored.filter(row => row.role === 'assistant');
    expect(rows.map(row => row.content)).toEqual([status === 'failed' ? `${report}\n\n${REMAINING_WORK[locale]}` : report]);
    expect(rows[0].id).toBe(`session-task-sensitive-step-${run.task.id}`);
    if (status === 'completed') expect(run.card.metadata?.backgroundTaskResult?.summary).toBe(report);
    expect(run.card.content).toContain(report);
    expect(run.task.sensitiveStepReport).toBe(report);
    // Neither the chat, the card, the task nor the ledger repeats the helper or the typed value.
    const everywhere = JSON.stringify([stored, run.task, run.ledger]);
    expect(everywhere).not.toContain(said);
    expect(everywhere).not.toContain('INV-2041');
    if (!invoice) expect(everywhere).not.toMatch(/发票|invoice/iu);
    expect(run.wakeForegroundBrain).not.toHaveBeenCalled();
  });

  it('settles refused and accepted password hand-back Return submissions through projectTerminalResult without waking foreground', async () => {
    const target = { pid: 42, window_id: 7 };
    const snap = (statusText: string, value = '') => {
      const tree = [
        '- [0] AXWindow "Check-In" [actions=[raise]]',
        `  - [1] AXTextField = "${value}" (Password) [actions=[showmenu,confirm]]`,
        `  - AXStaticText = "${statusText}"`,
      ].join('\n');
      return {
        output: `window_id=7 pid=42 elements=2\n\n${tree}\n`,
        metadata: {
          mcpStructuredContent: {
            pid: 42,
            window_id: 7,
            elements: [
              { role: 'AXWindow', label: 'Check-In' },
              { role: 'AXTextField', label: 'Password', value },
            ],
            tree_markdown: `${tree}\n`,
          },
        },
      };
    };
    const handback = sensitiveStepHandbackResolution({ kind: 'password', elementLabel: 'Password' }, 'done_by_user');

    // Refused replay: helper reports partial, settles failed, full receipt in assistant row and card, no wake, idempotent re-projection.
    const refusedReceipt = 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Passphrase not accepted”.';
    const refusedRun = await runProjectedTask(runMessages({
      calls: [
        { id: 'r1', name: 'mcp__cua-driver__get_window_state', arguments: target, success: true, ...snap('Waiting for passphrase') },
        { id: 'h1', name: 'mcp__cua-driver__click', arguments: { ...target, element_index: 1 }, success: true, output: handback.result, metadata: { ...handback.metadata, executionStarted: false } },
        { id: 'k1', name: 'mcp__cua-driver__press_key', arguments: { ...target, key: 'return' }, success: true },
        { id: 'r2', name: 'mcp__cua-driver__get_window_state', arguments: target, success: true, ...snap('Passphrase not accepted', '••••••') },
      ],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"partial","reason":"Passphrase not accepted"}\nPassphrase not accepted',
    }), 'failed', 'en');

    expect(refusedRun.task.status).toBe('failed');
    expect(refusedRun.ledger).toMatchObject({ status: 'failed' });
    expect(refusedRun.wakeForegroundBrain).not.toHaveBeenCalled();
    const refusedAssistantRows = projectionState.addMessage.mock.calls
      .map((call) => call[1] as Message)
      .filter((message) => message.role === 'assistant');
    expect(refusedAssistantRows).toHaveLength(1);
    expect(refusedAssistantRows[0].id).toBe(`session-task-sensitive-step-${refusedRun.task.id}`);
    expect(refusedAssistantRows[0].content).toBe(`${refusedReceipt}\n\nThe full request is still unfinished.`);
    expect(refusedRun.card.content).toContain(refusedReceipt);
    expect(refusedRun.card.metadata?.backgroundTaskResult?.summary).toContain(refusedReceipt);

    // Second projection writes the exact same assistant row ID (idempotent).
    await projectTerminalResult(refusedRun.task, 'failed');
    const uniqueRefusedRowIds = new Set(
      projectionState.addMessage.mock.calls
        .map((call) => call[1] as Message)
        .filter((message) => message.role === 'assistant')
        .map((message) => message.id),
    );
    expect([...uniqueRefusedRowIds]).toEqual([`session-task-sensitive-step-${refusedRun.task.id}`]);

    // Accepted replay: settles completed, full receipt in assistant row and card, no wake.
    projectionState.addMessage.mockReset();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    const acceptedReceipt = 'You completed the password step yourself. Neo did not perform it. Neo then pressed Return once to submit. The window then showed “Checked in”.';
    const acceptedRun = await runProjectedTask(runMessages({
      calls: [
        { id: 'a1', name: 'mcp__cua-driver__get_window_state', arguments: target, success: true, ...snap('Waiting for passphrase') },
        { id: 'a2', name: 'mcp__cua-driver__click', arguments: { ...target, element_index: 1 }, success: true, output: handback.result, metadata: { ...handback.metadata, executionStarted: false } },
        { id: 'a3', name: 'mcp__cua-driver__press_key', arguments: { ...target, key: 'return' }, success: true },
        { id: 'a4', name: 'mcp__cua-driver__get_window_state', arguments: target, success: true, ...snap('Checked in', '••••••') },
      ],
      conclusion: '__NEO_TASK_OUTCOME__{"status":"done"}\nChecked in',
    }), 'completed', 'en');

    expect(acceptedRun.task.status).toBe('completed');
    expect(acceptedRun.wakeForegroundBrain).not.toHaveBeenCalled();
    const acceptedAssistantRows = projectionState.addMessage.mock.calls
      .map((call) => call[1] as Message)
      .filter((message) => message.role === 'assistant');
    expect(acceptedAssistantRows).toHaveLength(1);
    expect(acceptedAssistantRows[0].id).toBe(`session-task-sensitive-step-${acceptedRun.task.id}`);
    expect(acceptedAssistantRows[0].content).toBe(acceptedReceipt);
    expect(acceptedRun.card.content).toContain(acceptedReceipt);
    expect(acceptedRun.card.metadata?.backgroundTaskResult?.summary).toBe(acceptedReceipt);
    await projectTerminalResult(acceptedRun.task, 'completed');
    const ids = projectionState.addMessage.mock.calls.map(call => call[1] as Message)
      .filter(message => message.role === 'assistant').map(message => message.id);
    expect([...new Set(ids)]).toEqual([acceptedAssistantRows[0].id]);
  });
});
