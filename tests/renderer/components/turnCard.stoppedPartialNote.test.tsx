// @vitest-environment jsdom
// N-FIX-STOPPED-PARTIAL-NO-NOTE-AFTER-ABANDON：用户停掉的半截回答，输入框上方通知消失后
// 正文下方要有且只有一行「你停止了这次执行」。全部从落库行走 projectTurns → TurnCard。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { ROLE_PROACTIVITY } from '../../../src/shared/constants';
import { BACKGROUND_TASK_PREANNOUNCE } from '../../../src/shared/constants/backgroundTaskPreannounce';
import { CronRunSessionStatusBar } from '../../../src/renderer/components/features/chat/CronRunSessionStatusBar';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { outcomeWordsEn, outcomeWordsZh } from '../../../src/renderer/i18n/outcomeWords';
import { sessionAutomationClient } from '../../../src/renderer/services/sessionAutomationClient';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const SESSION_ID = 'stopped-partial-session';
const PARTIAL = 'Good minutes start before the meeting. Collect the agenda first.';
const STOPPED = outcomeWordsEn.outcomeWords['cancelled-by-user'].timeline.reason;
const CANCELLED_PLACEHOLDER = '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]';

const ask: Message = { id: 'u', role: 'user', content: 'Write a guide', timestamp: 1_000 };
const row = (id: string, content: string, timestamp: number, extra: Partial<Message> = {}): Message => (
  { id, role: 'assistant', content, timestamp, ...extra }
);
const partialRow = (extra: Partial<Message> = {}) => row('partial', `${PARTIAL}\n\n[cancelled]`, 9_000, extra);
const bareStop = (id: string, timestamp: number) => row(id, '[cancelled]', timestamp);
const readCall = (id: string): ToolCall => ({
  id, name: 'Read', arguments: { file_path: '/work/notes.md' }, result: { toolCallId: id, success: true, output: 'ok' },
});
/** 三步已跑完的工具：加上提问和半截正文，标准档够折叠的节点数。 */
const earlierSteps = [2_000, 3_000, 4_000].map((timestamp, index) => (
  row(`step-${index}`, '', timestamp, { toolCalls: [readCall(`read-${index}`)] })
));

const session = (extra: Partial<SessionWithMeta> = {}) => ({
  id: SESSION_ID, title: 'Minutes', createdAt: 1, updatedAt: 1, messageCount: 2, turnCount: 1, ...extra,
}) as SessionWithMeta;
const pendingUserStop = session({
  durableResume: {
    runId: 'run-1', mode: 'continue', interruptCause: 'user_stop', autoResumeCount: 0, maxAutoResumeCount: 3, canContinue: true,
  },
} as Partial<SessionWithMeta>);

function show(messages: Message[], props: Partial<React.ComponentProps<typeof TurnCard>> = {}, processing = false) {
  const turns = projectTurns(messages, SESSION_ID, processing).turns;
  return render(<>{turns.map((turn, index) => (
    <TurnCard key={turn.turnId} turn={turn} sessionId={SESSION_ID} isLastTurn={index === turns.length - 1} {...props} />
  ))}</>);
}
const notes = () => screen.queryAllByTestId('stopped-partial-note').map((note) => note.textContent);
const bareNotes = () => screen.queryAllByTestId('bare-interruption-note').map((note) => note.textContent);
const pageText = () => document.body.textContent ?? '';
const timesStopped = () => pageText().split(STOPPED).length - 1;
/** 折叠态整块工具组消失，只剩提问和最终正文。 */
const isFolded = () => screen.queryByTestId('tool-group-head-label') === null;

beforeEach(() => {
  useAppStore.setState({ disclosureLevel: 'standard', language: 'en', processingSessionIds: new Set() });
  useSessionStore.setState({ sessions: [session()], currentSessionId: SESSION_ID });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({ disclosureLevel: 'standard', language: 'zh', processingSessionIds: new Set() });
  useSessionStore.setState({ sessions: [], currentSessionId: null });
});

describe('stopped partial note after the composer notice is gone', () => {
  it.each([
    ['en', STOPPED],
    ['zh', outcomeWordsZh.outcomeWords['cancelled-by-user'].timeline.reason],
  ] as const)('shows one stop line under a stored partial (%s)', (language, wording) => {
    useAppStore.setState({ language });
    show([ask, partialRow()]);
    expect(notes()).toEqual([wording]);
    expect(bareNotes()).toEqual([]);
    expect(pageText()).toContain(PARTIAL);
    expect(pageText()).not.toContain('[cancelled]');
    const answer = screen.getByText(PARTIAL);
    expect(answer.compareDocumentPosition(screen.getByTestId('stopped-partial-note')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the stop line in the folded final-answer slot of a turn with earlier tool steps', () => {
    show([ask, ...earlierSteps, partialRow()], { defaultExpanded: false, isLastTurn: false });
    expect(isFolded()).toBe(true);
    expect(pageText()).toContain(PARTIAL);
    expect(notes()).toEqual([STOPPED]);
  });

  it.each([
    ['normal position', [ask, partialRow()], {}],
    ['final-answer slot', [ask, ...earlierSteps, partialRow()], { defaultExpanded: false }],
  ] as const)('leaves the stop to the composer notice while it is pending (%s)', (_place, messages, props) => {
    // 简洁档连末轮也折叠，半截正文走最终正文槽。
    useAppStore.setState({ disclosureLevel: 'simple' });
    useSessionStore.setState({ sessions: [pendingUserStop] });
    const { unmount } = show([...messages], props);
    expect(isFolded()).toBe(true);
    expect(pageText()).toContain(PARTIAL);
    expect(notes()).toEqual([]);
    unmount();
    // 放弃后同一份消息：通知没了，这一行接上。
    useSessionStore.setState({ sessions: [session()] });
    show([...messages], props);
    expect(notes()).toEqual([STOPPED]);
  });

  it('keeps an earlier stopped turn labelled while a later stop is pending', () => {
    useSessionStore.setState({ sessions: [pendingUserStop] });
    show([ask, partialRow(), { ...ask, id: 'u2', timestamp: 10_000 }, row('p2', 'Second draft.\n\n[cancelled]', 11_000)]);
    expect(notes()).toEqual([STOPPED]);
    expect(pageText()).toContain('Second draft.');
  });

  it('does not copy the stop line with the reply', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(window.navigator), { clipboard: { writeText } }));
    try {
      show([ask, partialRow()]);
      fireEvent.click(screen.getAllByRole('button').find((button) => /copy/i.test(button.getAttribute('aria-label') ?? button.title))!);
      await waitFor(() => expect(writeText).toHaveBeenCalled());
      expect(writeText.mock.calls[0][0]).toContain(PARTIAL);
      expect(writeText.mock.calls[0][0]).not.toContain(STOPPED);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('labels only the last text of a stopped reply split around a finished tool', () => {
    show([ask, partialRow({
      content: `First part.\n\n${PARTIAL}\n\n[cancelled]`,
      toolCalls: [readCall('read')],
      contentParts: [
        { type: 'text', text: 'First part.' },
        { type: 'tool_call', toolCallId: 'read' },
        { type: 'text', text: `${PARTIAL}\n\n[cancelled]` },
      ],
    })]);
    expect(pageText()).toContain('First part.');
    // 已跑完的工具同样带着停止原因，不能当成「已取消的工具行」把这行挡掉。
    expect(notes()).toEqual([STOPPED]);
    expect(timesStopped()).toBe(1);
  });
});

describe('stopped partial note around Continue', () => {
  it.each([
    ['projection already streaming', true],
    ['only the session store knows it is running', false],
  ] as const)('keeps the partial without a stop line until the rerun writes text (%s)', (_state, streaming) => {
    useAppStore.setState({ processingSessionIds: new Set([SESSION_ID]) });
    show([ask, partialRow()], {}, streaming);
    expect(pageText()).toContain(PARTIAL);
    expect(notes()).toEqual([]);
  });

  it('drops the partial and its stop line once the rerun has text', () => {
    show([ask, partialRow(), row('rerun', 'The complete guide.', 12_000)]);
    expect(pageText()).toContain('The complete guide.');
    expect(pageText()).not.toContain(PARTIAL);
    expect(pageText()).not.toContain(STOPPED);
  });

  it.each([['expanded', true], ['folded', false]] as const)(
    'says it once after stop, continue, stop before any text, abandon (%s)', (_view, defaultExpanded) => {
      show([ask, ...earlierSteps, partialRow(), bareStop('second-stop', 12_000)], { defaultExpanded, isLastTurn: false });
      expect(isFolded()).toBe(!defaultExpanded);
      expect(pageText()).toContain(PARTIAL);
      expect(timesStopped()).toBe(1);
      // 展开时由裸停止行说；折叠把它藏起来，改由正文自己说。
      expect(notes()).toHaveLength(defaultExpanded ? 0 : 1);
      expect(bareNotes()).toHaveLength(defaultExpanded ? 1 : 0);
    },
  );

  it('labels the partial of the second stop when the first stop had no text', () => {
    show([ask, bareStop('first-stop', 5_000), partialRow()]);
    expect(bareNotes()).toEqual([STOPPED]);
    expect(notes()).toEqual([STOPPED]);
  });
});

describe('stopped partial note stays out of other endings', () => {
  it('adds no second stop line beside a cancelled tool row', () => {
    show([ask, partialRow({
      toolCalls: [{ id: 'bash', name: 'Bash', arguments: { command: 'ls' }, result: { toolCallId: 'bash', success: false, error: CANCELLED_PLACEHOLDER } }],
    })]);
    expect(screen.getByTestId('tool-call-row-Bash').textContent)
      .toContain(outcomeWordsEn.outcomeWords['cancelled-by-user'].timeline.label);
    expect(pageText()).toContain(PARTIAL);
    expect(notes()).toEqual([]);
  });

  it('shows nothing for a handoff sentence that was withdrawn to blank', () => {
    const preannounce = BACKGROUND_TASK_PREANNOUNCE.en.generic;
    const correlation = { turnId: 't' };
    const messages = [ask, row('sealed', preannounce, 3_000, {
      metadata: { correlation, backgroundTaskPreannounce: { text: preannounce, toolCallId: 'call' } },
      toolCalls: [{ id: 'call', name: 'delegate_task', arguments: { title: 'Minutes' }, result: { toolCallId: 'call', success: false, error: CANCELLED_PLACEHOLDER } }],
    }), row('stop', `${preannounce}\n\n[cancelled]`, 4_000, { metadata: { correlation }, reasoning: 'Plan the handoff.' })];
    // 正文收回后，带思考内容的空节点仍留在轮里。
    const blank = projectTurns(messages, SESSION_ID, false).turns[0].nodes.filter((node) => node.messageId === 'stop');
    expect(blank.map((node) => [node.content, node.stoppedPartialReason])).toEqual([['', undefined]]);
    show(messages);
    expect(pageText()).not.toContain(preannounce);
    expect(notes()).toEqual([]);
  });

  it('keeps a stop without any text on its bare line only', () => {
    show([ask, bareStop('stop', 5_000)]);
    expect(bareNotes()).toEqual([STOPPED]);
    expect(notes()).toEqual([]);
  });

  it.each([
    ['stream break', '[连接中断 — 部分回答已保留]'],
    ['session switch', '[未完成 — 切换会话中断]'],
    ['withdrawn approval', '[approval-withdrawn]'],
  ])('adds no stop line after a %s', (_cause, marker) => {
    show([ask, row('partial', `${PARTIAL}\n\n${marker}`, 9_000)]);
    expect(notes()).toEqual([]);
    expect(pageText()).not.toContain(STOPPED);
    expect(pageText()).not.toContain(marker);
  });

  it.each(['idle_reaped', 'client_disconnect'] as const)('does not blame the user for %s', (reason) => {
    const metadata = { workbench: { runCancellation: { reason } } } as Message['metadata'];
    show([{ ...ask, metadata }, partialRow()]);
    expect(notes()).toEqual([]);
    cleanup();
    show([ask, partialRow({ metadata })]);
    expect(pageText()).toContain(PARTIAL);
    expect(notes()).toEqual([]);
    expect(pageText()).not.toContain(STOPPED);
  });

  it('keeps the file change card on a stopped turn', () => {
    show([ask, row('write', '', 2_000, { toolCalls: [{
      id: 'w', name: 'Write', arguments: { file_path: '/work/minutes.md', content: 'Agenda\n' },
      result: { toolCallId: 'w', success: true, output: 'Created file: /work/minutes.md' },
    }] }), partialRow()]);
    expect(pageText()).toContain('Edited 1 file');
    expect(notes()).toEqual([STOPPED]);
  });

  it.each([['expanded', true], ['folded', false]] as const)(
    'describes a wake cut off by a restart as a restart, not a user stop (%s)', async (_view, expanded) => {
      vi.spyOn(sessionAutomationClient, 'getRoleWakeRun').mockResolvedValue({
        run: {
          id: 'wake', type: 'role_wake', status: 'failed', sourceSessionId: null, title: 'Digest',
          createdAt: 1, updatedAt: 5, config: { interruptedByRestart: true },
        },
        approvalTimedOut: false,
      });
      vi.spyOn(sessionAutomationClient, 'listParkedApprovals').mockResolvedValue([]);
      useSessionStore.setState({
        sessions: [session({
          readOnly: true,
          origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'digest', trigger: 'cadence' } },
        } as Partial<SessionWithMeta>)],
      });
      show([ask, ...earlierSteps, partialRow()], {
        forceExpanded: expanded, isLastTurn: false, afterUserMessage: <CronRunSessionStatusBar sessionId={SESSION_ID} />,
      });
      await waitFor(() => expect(notes()).toEqual(['Interrupted when the app restarted']));
      expect(isFolded()).toBe(!expanded);
      expect(pageText()).toContain(PARTIAL);
      expect(pageText()).not.toContain(STOPPED);
    },
  );
});
