// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoalNoticeMessage } from '../../../src/renderer/components/features/chat/MessageBubble/GoalNoticeMessage';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { languages } from '../../../src/renderer/i18n';
import { HostReasonCode, type GoalGateVerificationCard, type Message } from '../../../src/shared/contract';
import type { GoalNoticeMetadata } from '../../../src/shared/contract/message';
import { GoalNoticeJournal } from '../../../src/host/agent/runtime/goalNoticeJournal';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

describe('GoalNoticeMessage', () => {
  const originalLanguage = useAppStore.getState().language;
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: originalLanguage });
  });

  /** What the gate reports when no verification command ran: counters, an English summary and evidence ids. */
  const unchecked: GoalGateVerificationCard = {
    status: 'not_run',
    summary: 'No verification command was executed.',
    counts: { passed: 0, failed: 0, notRun: 1, total: 1 },
    requiredStatus: 'not_run',
    commands: [],
    evidenceRefIds: ['evidence_568c5052'],
    skippedChecks: [],
  };

  /** The receipt row the host stores for this gate card and outcome, written by the production journal. */
  async function storedReceipt(card?: GoalGateVerificationCard, degradedReason?: string): Promise<Message> {
    const goal = 'Weekly report';
    const written: Message[] = [];
    const journal = new GoalNoticeJournal({
      goal,
      visible: true,
      resumed: false,
      resumedElapsedMs: undefined,
      messages: [{ id: 'u-goal', role: 'user', content: goal, timestamp: 100 }],
      persist: async (message) => { written.push(message); },
      emit: () => {},
    });
    await journal.open(goal);
    if (card) {
      journal.observe({ type: 'goal_gate', data: { gate: 1, pass: card.status === 'passed', verificationCard: card } });
    }
    journal.observe({
      type: 'goal_complete',
      data: { status: 'met', turns: 2, tokensUsed: 1234, ...(degradedReason ? { degraded: true, degradedReason } : {}) },
    });
    await journal.settle();
    return written.find(({ metadata }) => metadata?.goalNotice?.kind === 'met')!;
  }

  describe.each(['zh', 'en'] as const)('%s completion receipts', (language) => {
    const copy = languages[language].goalNotice;

    function receipt(notice: GoalNoticeMetadata, expected: string) {
      useAppStore.setState({ language });
      const { container } = render(<GoalNoticeMessage notice={notice} />);
      expect(container.textContent).toContain(expected);
      expect(container.textContent).not.toMatch(/pass \d|fail \d|not_run|required|refs|evidence_|No verification command was executed/);
      expect(Boolean(container.querySelector('.lucide-shield-check'))).toBe(expected === copy.checkPassed);
      return container;
    }

    it('reads a reopened receipt as unchecked in the current language, and only once', async () => {
      expect(new Set([copy.checkPassed, copy.checkFailed, copy.checkNotRun]).size).toBe(3);
      const row = await storedReceipt(unchecked);
      expect(JSON.stringify(row)).not.toMatch(/evidence_|required|No verification command was executed/);
      const { turns } = projectTurns([row, row, { ...row, id: 'user-row', role: 'user' }], 'reopened-session', false);
      const notices = turns.flatMap(({ nodes }) => nodes).filter(({ subtype }) => subtype === 'goal_notice');
      expect(notices).toHaveLength(1);
      expect(notices[0].metadata?.goalNotice).toMatchObject({ kind: 'met', goal: 'Weekly report', turns: 2, tokensUsed: 1234 });
      expect(receipt(notices[0].metadata!.goalNotice as GoalNoticeMetadata, copy.checkNotRun).querySelector('.lucide-shield')).toBeTruthy();
    });

    it('shows unchecked when the goal ended without any gate card', async () => {
      const row = await storedReceipt();
      expect(row.metadata!.goalNotice!.verificationCard).toBeUndefined();
      receipt(row.metadata!.goalNotice!, copy.checkNotRun);
    });

    it('hides the failed command in both the summary and the degradation reason', async () => {
      const summary = 'test: npm test exited 1.';
      const row = await storedReceipt({
        status: 'failed', failureType: 'test', summary,
        counts: { passed: 1, failed: 1, notRun: 1, total: 3 },
        requiredStatus: 'failed', commands: [],
        evidenceRefIds: ['evidence_a', 'evidence_b', 'evidence_c', 'evidence_d'], skippedChecks: [],
      }, 'Repair limit: ' + summary);
      const card = receipt(row.metadata!.goalNotice!, copy.checkFailed);
      expect(card.querySelector('.lucide-shield-alert')).toBeTruthy();
      expect(card.textContent).toContain(copy.degradedBadge);
      expect(card.textContent).not.toMatch(/npm test|exited|Repair limit/);
    });

    it('hides process output when the command could not start', async () => {
      const row = await storedReceipt({
        ...unchecked,
        commands: [
          { id: 'check', command: 'missing-tool', kind: 'test', reason: 'verify', required: true, pass: false },
        ],
      }, 'spawn missing-tool ENOENT');
      const card = receipt(row.metadata!.goalNotice!, copy.checkNotRun);
      expect(card.textContent).toContain(copy.degradedBadge);
      expect(card.textContent).not.toMatch(/spawn|missing-tool|ENOENT/);
    });

    it('keeps the reviewer reason after a successful check', async () => {
      const row = await storedReceipt({
        ...unchecked, status: 'passed', requiredStatus: 'passed',
        counts: { passed: 1, failed: 0, notRun: 0, total: 1 }, summary: 'Command exited 0.',
      }, 'Missing dates');
      const card = receipt(row.metadata!.goalNotice!, copy.checkPassed);
      expect(card.textContent).toContain(copy.degradedReasonPrefix + 'Missing dates');
      expect(card.textContent).not.toContain('Command exited');
    });

    it.each([undefined, 'unknown', 'not_run'])('handles status %s without commands', (status) => {
      const card = receipt({
        kind: 'met', goal: 'Weekly report', degraded: true, degradedReason: 'Missing dates',
        verificationCard: { status } as GoalNoticeMetadata['verificationCard'],
      }, copy.checkNotRun);
      expect(card.textContent).toContain('Missing dates');
    });

    it('translates a stored abort reason and suggestion in the current language', () => {
      useAppStore.setState({ language });
      const { container } = render(
        <GoalNoticeMessage notice={{ kind: 'aborted', goal: '', reasonCode: HostReasonCode.GoalAbortTurnLimit }} messageId="goal-end:u1" />,
      );
      const hostReasons = languages[language].agentError.hostReasons[HostReasonCode.GoalAbortTurnLimit];
      expect(container.textContent).toContain(hostReasons.summary);
      expect(container.textContent).toContain(hostReasons.detail!);
      expect(container.textContent).toContain(languages[language].agentError.actions.retry);
      expect(container.textContent).not.toMatch(/token|modelText|GOAL_ABORT/);
    });

    it('falls back to the generic copy when a stored abort carries no reason code', () => {
      useAppStore.setState({ language });
      const generic = languages[language].agentError.categories.generic;
      const { container } = render(<GoalNoticeMessage notice={{ kind: 'aborted', goal: '' }} />);
      expect(container.textContent).toContain(generic.title);
      expect(container.textContent).toContain(generic.suggestion);
    });
  });

  describe('retry on an aborted card', () => {
    const goal: Message = { id: 'u-goal', role: 'user', content: 'Turn the weekly report into three bullet points', timestamp: 10 };
    const supplement: Message = {
      id: 'u-more', role: 'user', content: 'Keep the dates', timestamp: 20, metadata: { workbench: { runtimeInputMode: 'supplement' } },
    };
    const unrelated: Message = { id: 'u-old', role: 'user', content: 'Rename the photos', timestamp: 1 };
    const reply: Message = { id: 'a-final', role: 'assistant', content: 'I stopped here.', timestamp: 30 };
    const aborted: Message = {
      id: 'goal-end:u-goal', role: 'system', content: '', timestamp: 31,
      metadata: { goalNotice: { kind: 'aborted', goal: '', reasonCode: HostReasonCode.GoalAbortTurnLimit } },
    };

    /** The card in a session that holds these messages, wired to the real message actions. */
    function retryButton(messages: Message[], card = aborted) {
      const send = vi.fn();
      useAppStore.setState({ language: 'en' });
      useSessionStore.setState({ messages });
      useMessageActionStore.getState().register(send, () => messages);
      render(<GoalNoticeMessage notice={card.metadata!.goalNotice!} messageId={card.id} />);
      return { send, button: screen.getByRole('button', { name: languages.en.agentError.actions.retry }) as HTMLButtonElement };
    }

    afterEach(() => {
      useMessageActionStore.getState().unregister();
      useSessionStore.setState({ messages: [] });
    });

    it('sends the request that opened the goal, not what was added while it ran', () => {
      const { send, button } = retryButton([unrelated, goal, supplement, reply, aborted]);
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
      expect(send.mock.calls).toEqual([[goal.content]]);
    });

    it('stays off in a forked session, where the copied card no longer names its request', () => {
      const copied: Message = { ...aborted, id: 'msg_fork_1700000000000_4_abcdef01' };
      const { send, button } = retryButton([unrelated, goal, supplement, reply, copied], copied);
      fireEvent.click(button);
      expect(send).not.toHaveBeenCalled();
      expect(button.disabled).toBe(true);
    });

    it('never sends an earlier request once compaction removed the one that opened the goal', () => {
      const { send, button } = retryButton([unrelated, reply, aborted]);
      fireEvent.click(button);
      expect(send).not.toHaveBeenCalled();
      expect(button.disabled).toBe(true);
    });
  });

  it('renders an actionable abort card without round/token diagnostics', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoalNoticeMessage, {
        notice: { kind: 'aborted', goal: '', reasonCode: HostReasonCode.GoalAbortTurnLimit },
        messageId: 'goal-end:goal-abort-1',
      }),
    );

    expect(html).toContain('目标还没完成，已停止继续执行');
    expect(html).toContain('重试');
    expect(html).toContain('新开会话');
    expect(html).not.toContain('token');
    expect(html).not.toContain(' 轮');
  });
});
