import { describe, expect, it } from 'vitest';
import { providerRefusal } from '../../../scripts/e2e-core/db';
import { buildAttempt, buildFlowResult, buildResult, exitCodeFor } from '../../../scripts/e2e-core/result';
import type { DbSnapshot } from '../../../scripts/e2e-core/types';

function makeSnapshot(messages: Array<Record<string, unknown>>): DbSnapshot {
  return {
    sessions: [
      { id: 'sess-attempt-1', parent_session_id: null, status: 'idle' },
      { id: 'sess-other-2', parent_session_id: null, status: 'idle' },
    ],
    messages,
    toolEvents: [],
    pendingApprovals: [],
    permissionDecisions: [],
    cronJobs: [],
    cronExecutions: [],
  };
}

function makeAssistantErrorRow(
  sessionId: string,
  agentError: { code: string; category: string; httpStatus?: number; rawMessage: string },
): Record<string, unknown> {
  return {
    id: `msg-${sessionId}-1`,
    session_id: sessionId,
    role: 'assistant',
    content: '',
    metadata: JSON.stringify({ agentError }),
  };
}

const meta = { startedAt: '2026-11-28T00:00:00.000Z', commit: 'abc1234', model: 'xiaomi/test' };

describe('e2e-core providerRefusal', () => {
  it('(a) detects a 402 insufficient_balance row in an attempt session and buildAttempt marks skip without 模型分支', () => {
    const snap = makeSnapshot([
      { id: 'msg-user-1', session_id: 'sess-attempt-1', role: 'user', content: 'run curl', metadata: null },
      makeAssistantErrorRow('sess-attempt-1', {
        code: 'RUN_FAILED',
        category: 'insufficient_balance',
        httpStatus: 402,
        rawMessage: 'account balance exhausted',
      }),
    ]);

    const refusal = providerRefusal(snap, ['sess-attempt-1']);
    expect(refusal).toEqual({
      category: 'insufficient_balance',
      httpStatus: 402,
      sessionId: 'sess-attempt-1',
    });

    const notes = ['回合收尾了也没出现审批卡：模型换了不需要审批的做法（模型分支）'];
    const thrown = '回合收尾了，没有出现审批卡 permission-card';
    const keptNotes = notes.filter((n) => !n.includes('模型分支'));
    const reason = [
      `model service refused the request (${refusal!.category}, HTTP ${refusal!.httpStatus}); this attempt did not evaluate the flow`,
      thrown,
      ...keptNotes,
    ].filter(Boolean).join('；');

    const attempt = buildAttempt({
      n: 1,
      infra: true,
      failedStep: { n: 1, text: '让 Neo 执行一个需审批的命令。' },
      durationMs: 1200,
      screenshot: 'shots/F05-a1-fail.png',
      sse: 'F05-a1.sse',
      db: 'db-1.json',
      reason,
    });

    expect(attempt.status).toBe('skip');
    expect(attempt.reason).toMatch(
      /^model service refused the request \(insufficient_balance, HTTP 402\); this attempt did not evaluate the flow/,
    );
    expect(attempt.reason).toContain(thrown);
    expect(attempt.reason).not.toContain('模型分支');
  });

  it('also classifies usage_limit, auth, and forbidden as provider refusals', () => {
    for (const [category, httpStatus] of [
      ['usage_limit', 429],
      ['auth', 401],
      ['forbidden', 403],
    ] as const) {
      const snap = makeSnapshot([
        makeAssistantErrorRow('sess-attempt-1', {
          code: 'RUN_FAILED',
          category,
          httpStatus,
          rawMessage: `${category} error`,
        }),
      ]);
      expect(providerRefusal(snap, ['sess-attempt-1'])).toEqual({
        category,
        httpStatus,
        sessionId: 'sess-attempt-1',
      });
    }
  });

  it('(b) returns null when the refusal row belongs to a session not in sessionIds', () => {
    const snap = makeSnapshot([
      makeAssistantErrorRow('sess-other-2', {
        code: 'RUN_FAILED',
        category: 'insufficient_balance',
        httpStatus: 402,
        rawMessage: 'account balance exhausted',
      }),
    ]);

    expect(providerRefusal(snap, ['sess-attempt-1'])).toBeNull();
  });

  it('(c) returns null for bad_request, model_not_found, and generic categories', () => {
    for (const [category, httpStatus] of [
      ['bad_request', 400],
      ['model_not_found', 404],
      ['generic', 500],
    ] as const) {
      const snap = makeSnapshot([
        makeAssistantErrorRow('sess-attempt-1', {
          code: 'RUN_FAILED',
          category,
          httpStatus,
          rawMessage: `${category} failure`,
        }),
      ]);
      expect(providerRefusal(snap, ['sess-attempt-1'])).toBeNull();
    }
  });

  it('(d) returns null for a normal assistant row without agentError', () => {
    const snap = makeSnapshot([
      {
        id: 'msg-asst-ok',
        session_id: 'sess-attempt-1',
        role: 'assistant',
        content: '已经为你抓取完成。',
        metadata: JSON.stringify({ modelId: 'test-model' }),
      },
      {
        id: 'msg-asst-plain',
        session_id: 'sess-attempt-1',
        role: 'assistant',
        content: '完成。',
        metadata: null,
      },
    ]);

    expect(providerRefusal(snap, ['sess-attempt-1'])).toBeNull();
  });

  it('(e) exitCodeFor returns 1 when the only attempts in a result are skip', () => {
    const skipAttempt = buildAttempt({
      n: 1,
      infra: true,
      failedStep: { n: 1, text: '让 Neo 执行一个需审批的命令。' },
      durationMs: 900,
      screenshot: 'shots/F05-a1-fail.png',
      sse: 'F05-a1.sse',
      db: 'db-1.json',
      reason: 'model service refused the request (insufficient_balance, HTTP 402); this attempt did not evaluate the flow；回合收尾了，没有出现审批卡 permission-card',
    });
    const result = buildResult(meta, [buildFlowResult('F05', '审批卡：允许一次', [skipAttempt])]);

    expect(result.summary).toEqual({ pass: 0, fail: 0, skip: 1, stable3: 0 });
    expect(exitCodeFor(result)).toBe(1);
  });
});
