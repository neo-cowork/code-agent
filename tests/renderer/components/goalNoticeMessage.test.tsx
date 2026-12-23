// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GoalNoticeMessage } from '../../../src/renderer/components/features/chat/MessageBubble/GoalNoticeMessage';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { languages } from '../../../src/renderer/i18n';
import { HostReasonCode } from '../../../src/shared/contract';
import type { GoalNoticeMetadata } from '../../../src/shared/contract/message';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

describe('GoalNoticeMessage', () => {
  const originalLanguage = useAppStore.getState().language;
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: originalLanguage });
  });

  /** A receipt as the previous build stored it: the card data sits in the row's own text, with counters, an English summary and evidence ids. */
  const historical = '{"__goalNotice":{"kind":"met","goal":"Weekly report","turns":2,"tokensUsed":1234,"verificationCard":{"status":"not_run","summary":"No verification command was executed.","counts":{"passed":0,"failed":0,"notRun":1,"total":1},"requiredStatus":"not_run","commands":[],"evidenceRefIds":["evidence_568c5052"],"skippedChecks":[]}}}';

  /** An older payload that still carries the whole card. The host now stores only the status. */
  const unchecked: GoalNoticeMetadata = {
    kind: 'met',
    goal: 'Weekly report',
    turns: 2,
    tokensUsed: 1234,
    verificationCard: {
      status: 'not_run',
      summary: 'No verification command was executed.',
      counts: { passed: 0, failed: 0, notRun: 1, total: 1 },
      requiredStatus: 'not_run',
      commands: [],
      evidenceRefIds: ['evidence_568c5052'],
      skippedChecks: [],
    },
  };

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

    it('reads a stored unchecked receipt as unchecked in the current language', () => {
      expect(new Set([copy.checkPassed, copy.checkFailed, copy.checkNotRun]).size).toBe(3);
      expect(unchecked.verificationCard?.evidenceRefIds).toEqual(['evidence_568c5052']);
      expect(receipt(unchecked, copy.checkNotRun).querySelector('.lucide-shield')).toBeTruthy();
    });

    it('shows a receipt stored by the previous build (card data in the row text) the same way, and only once', () => {
      // 上一版把回执写在正文里（isMeta 的 system 行）。同一行被送达两次、连同一段正文的用户行，只投一张卡。
      const row = { id: 'goal-receipt:run-1', role: 'system', isMeta: true, content: historical, timestamp: 123 } as const;
      const { turns } = projectTurns(
        [row, row, { ...row, id: 'user-row', role: 'user', isMeta: false }],
        'reopened-session',
        false,
      );
      const notices = turns.flatMap(({ nodes }) => nodes).filter(({ subtype }) => subtype === 'goal_notice');
      expect(notices).toHaveLength(1);
      expect(notices[0].id).toBe('goal-receipt:run-1');
      expect(notices[0].metadata?.goalNotice).toMatchObject({
        kind: 'met', goal: 'Weekly report', turns: 2, tokensUsed: 1234, verificationCard: { status: 'not_run' },
      });
      expect(receipt(notices[0].metadata!.goalNotice as GoalNoticeMetadata, copy.checkNotRun).querySelector('.lucide-shield')).toBeTruthy();
    });

    it('hides the failed command in both the summary and the degradation reason', () => {
      const summary = 'test: npm test exited 1.';
      const card = receipt({
        kind: 'met', goal: 'Weekly report', degraded: true, degradedReason: 'Repair limit: ' + summary,
        verificationCard: {
          status: 'failed', failureType: 'test', summary,
          counts: { passed: 1, failed: 1, notRun: 1, total: 3 },
          requiredStatus: 'failed', commands: [],
          evidenceRefIds: ['evidence_a', 'evidence_b', 'evidence_c', 'evidence_d'], skippedChecks: [],
        },
      }, copy.checkFailed);
      expect(card.querySelector('.lucide-shield-alert')).toBeTruthy();
      expect(card.textContent).toContain(copy.degradedBadge);
      expect(card.textContent).not.toMatch(/npm test|exited|Repair limit/);
    });

    it('hides process output when the command could not start', () => {
      const card = receipt({
        ...unchecked, degraded: true, degradedReason: 'spawn missing-tool ENOENT',
        verificationCard: {
          ...unchecked.verificationCard!,
          commands: [
            { id: 'check', command: 'missing-tool', kind: 'test', reason: 'verify', required: true, pass: false },
          ],
        },
      }, copy.checkNotRun);
      expect(card.textContent).toContain(copy.degradedBadge);
      expect(card.textContent).not.toMatch(/spawn|missing-tool|ENOENT/);
    });

    it('keeps the reviewer reason after a successful check', () => {
      const card = receipt({
        ...unchecked, degraded: true, degradedReason: 'Missing dates',
        verificationCard: {
          ...unchecked.verificationCard!, status: 'passed', requiredStatus: 'passed',
          counts: { passed: 1, failed: 0, notRun: 0, total: 1 }, summary: 'Command exited 0.',
        },
      }, copy.checkPassed);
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

    it('shows unchecked for an older receipt without a verification card', () => {
      const card = receipt({ kind: 'met', goal: 'Weekly report' }, copy.checkNotRun);
      expect(card.querySelector('.lucide-shield-check')).toBeNull();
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
