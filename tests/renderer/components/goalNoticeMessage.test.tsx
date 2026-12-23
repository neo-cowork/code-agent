// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GoalNoticeMessage } from '../../../src/renderer/components/features/chat/MessageBubble/GoalNoticeMessage';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { languages } from '../../../src/renderer/i18n';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { encodeGoalNotice, parseGoalNotice } from '../../../src/shared/contract/goalNotice';

describe('GoalNoticeMessage', () => {
  const originalLanguage = useAppStore.getState().language;
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: originalLanguage });
  });

  const historical = '{"__goalNotice":{"kind":"met","goal":"Weekly report","turns":2,"tokensUsed":1234,"verificationCard":{"status":"not_run","summary":"No verification command was executed.","counts":{"passed":0,"failed":0,"notRun":1,"total":1},"requiredStatus":"not_run","commands":[],"evidenceRefIds":["evidence_568c5052"],"skippedChecks":[]}}}';

  describe.each(['zh', 'en'] as const)('%s completion receipts', (language) => {
    const copy = languages[language].goalNotice;

    function receipt(content: string, expected: string) {
      useAppStore.setState({ language });
      const { container } = render(<GoalNoticeMessage content={content} />);
      expect(container.textContent).toContain(expected);
      expect(container.textContent).not.toMatch(/pass \d|fail \d|not_run|required|refs|evidence_|No verification command was executed/);
      expect(Boolean(container.querySelector('.lucide-shield-check'))).toBe(expected === copy.checkPassed);
      return container;
    }

    it('reads a historical receipt as unchecked in the current language', () => {
      expect(new Set([copy.checkPassed, copy.checkFailed, copy.checkNotRun]).size).toBe(3);
      expect(parseGoalNotice(historical)?.verificationCard?.evidenceRefIds).toEqual(['evidence_568c5052']);
      const row = { id: 'stored-receipt', role: 'system', isMeta: true, content: historical, timestamp: 123 } as const;
      const { turns } = projectTurns([row, row, { ...row, id: 'user-row', role: 'user' }], 'reopened-session', false);
      const notices = turns.flatMap(({ nodes }) => nodes).filter(({ subtype }) => subtype === 'goal_notice');
      expect(notices).toHaveLength(1);
      expect(receipt(notices[0].content!, copy.checkNotRun).querySelector('.lucide-shield')).toBeTruthy();
    });

    it('shows unchecked for an older receipt without a verification card', () => {
      receipt(encodeGoalNotice({ kind: 'met', goal: 'Weekly report' }), copy.checkNotRun);
    });

    it('hides the failed command in both the summary and the degradation reason', () => {
      const summary = 'test: npm test exited 1.';
      const card = receipt(encodeGoalNotice({
        kind: 'met', goal: 'Weekly report', degraded: true, degradedReason: 'Repair limit: ' + summary,
        verificationCard: {
          status: 'failed', failureType: 'test', summary,
          counts: { passed: 1, failed: 1, notRun: 1, total: 3 },
          requiredStatus: 'failed', commands: [],
          evidenceRefIds: ['evidence_a', 'evidence_b', 'evidence_c', 'evidence_d'], skippedChecks: [],
        },
      }), copy.checkFailed);
      expect(card.querySelector('.lucide-shield-alert')).toBeTruthy();
      expect(card.textContent).toContain(copy.degradedBadge);
      expect(card.textContent).not.toMatch(/npm test|exited|Repair limit/);
    });

    it('hides process output when the command could not start', () => {
      const notice = parseGoalNotice(historical)!;
      notice.verificationCard!.commands = [
        { id: 'check', command: 'missing-tool', kind: 'test', reason: 'verify', required: true, pass: false },
      ];
      const card = receipt(encodeGoalNotice({
        ...notice, degraded: true, degradedReason: 'spawn missing-tool ENOENT',
      }), copy.checkNotRun);
      expect(card.textContent).toContain(copy.degradedBadge);
      expect(card.textContent).not.toMatch(/spawn|missing-tool|ENOENT/);
    });

    it('keeps the reviewer reason after a successful check', () => {
      const notice = parseGoalNotice(historical)!;
      const card = receipt(encodeGoalNotice({
        ...notice, degraded: true, degradedReason: 'Missing dates',
        verificationCard: {
          ...notice.verificationCard!, status: 'passed', requiredStatus: 'passed',
          counts: { passed: 1, failed: 0, notRun: 0, total: 1 }, summary: 'Command exited 0.',
        },
      }), copy.checkPassed);
      expect(card.textContent).toContain(copy.degradedReasonPrefix + 'Missing dates');
      expect(card.textContent).not.toContain('Command exited');
    });

    it.each([undefined, 'unknown', 'not_run'])('handles status %s without commands', (status) => {
      const content = JSON.stringify({ __goalNotice: {
        kind: 'met', goal: 'Weekly report', degraded: true, degradedReason: 'Missing dates',
        verificationCard: { status },
      } });
      expect(receipt(content, copy.checkNotRun).textContent).toContain('Missing dates');
    });
  });

  it('renders an actionable abort card without round/token diagnostics', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoalNoticeMessage, {
        content: encodeGoalNotice({
          kind: 'aborted',
          goal: '',
          reason: '目标还没完成，已停止继续执行',
          suggestion: '你可以重试，或新开会话继续。',
        }),
        messageId: 'goal-abort-1',
      }),
    );

    expect(html).toContain('目标还没完成，已停止继续执行');
    expect(html).toContain('重试');
    expect(html).toContain('新开会话');
    expect(html).not.toContain('token');
    expect(html).not.toContain(' 轮');
  });
});
