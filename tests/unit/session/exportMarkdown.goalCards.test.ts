import { describe, expect, it } from 'vitest';
import { HostReasonCode } from '../../../src/shared/contract';
import type { CachedMessage } from '../../../src/host/session/localCache';
import { exportSessionToMarkdown } from '../../../src/host/session/exportMarkdown';

/**
 * N-FIX-GOAL-RECEIPT-NOT-PERSISTED：目标卡（开始 / 达成 / 中止）是只供界面展示的落库行，
 * 正文恒空。文本导出里不出空的「System」段，也不出卡片里的原因码。
 */

const GOAL = '把项目周报.md整理成三条要点，写进 weekly-summary.md';

const goalCards: CachedMessage[] = [
  {
    id: 'goal-start:u-1', role: 'system', content: '', timestamp: 9,
    metadata: { goalNotice: { kind: 'start', goal: GOAL } },
  },
  {
    id: 'goal-end:u-1', role: 'system', content: '', timestamp: 40,
    metadata: {
      goalNotice: {
        kind: 'met', goal: GOAL, turns: 5, tokensUsed: 31_076, durationMs: 45_395,
        verificationCard: { status: 'not_run', summary: 'No verification command was executed.', counts: { passed: 0, failed: 0, notRun: 1, total: 1 }, requiredStatus: 'not_run', commands: [], evidenceRefIds: ['evidence_568c5052'], skippedChecks: [] },
      },
    },
  },
  {
    id: 'goal-start:u-2', role: 'system', content: '', timestamp: 59,
    metadata: { goalNotice: { kind: 'start', goal: GOAL } },
  },
  {
    id: 'goal-end:u-2', role: 'system', content: '', timestamp: 90,
    metadata: { goalNotice: { kind: 'aborted', goal: '', reasonCode: HostReasonCode.GoalAbortTurnLimit } },
  },
  // 上一版（#5320）写在正文里的回执：卡片数据在 JSON 正文里。
  {
    id: 'goal-receipt:run-old', role: 'system', timestamp: 45,
    content: JSON.stringify({
      __goalNotice: {
        kind: 'met', goal: GOAL, turns: 2, verificationCard: { status: 'not_run', summary: 'No verification command was executed.' },
      },
    }),
  },
];

const conversation: CachedMessage[] = [
  { id: 'u-1', role: 'user', content: `/goal ${GOAL}`, timestamp: 10 },
  { id: 'a-1', role: 'assistant', content: '三条要点已写进 weekly-summary.md。', timestamp: 39 },
  { id: 'u-2', role: 'user', content: `/goal ${GOAL} --max-turns 1`, timestamp: 60 },
  { id: 'a-2', role: 'assistant', content: '这次没能做完。', timestamp: 89 },
];

describe('导出 Markdown 与目标卡片行', () => {
  it.each(['chat', 'minimal', 'document'] as const)('%s 风格：对话照常导出，卡片行不出空段，也不出卡片里的内部字段', (style) => {
    const result = exportSessionToMarkdown({
      sessionId: 'session-goal',
      startedAt: 1,
      lastActivityAt: 100,
      totalTokens: 0,
      metadata: { title: '项目周报' },
      messages: [
        goalCards[0], conversation[0], conversation[1], goalCards[1], goalCards[4], goalCards[2], conversation[2], conversation[3], goalCards[3],
      ],
    }, { style, includeMetadata: false, includeTimestamps: false });

    expect(result.success).toBe(true);
    expect(result.markdown).toContain('/goal 把项目周报.md整理成三条要点，写进 weekly-summary.md');
    expect(result.markdown).toContain('三条要点已写进 weekly-summary.md。');
    expect(result.markdown).toContain('这次没能做完。');
    expect(result.markdown).not.toContain('System');
    expect(result.markdown).not.toContain('system:');
    expect(result.markdown).not.toMatch(/goal-(?:start|end|receipt)|__goalNotice/);
    expect(result.markdown).not.toMatch(/GOAL_ABORT|evidence_|not_run|No verification command/);
  });

  it('只排除目标卡片行：其它 system 行照旧按「System」导出', () => {
    const result = exportSessionToMarkdown({
      sessionId: 'session-system',
      startedAt: 1,
      lastActivityAt: 3,
      totalTokens: 0,
      messages: [
        { id: 'u-1', role: 'user', content: '继续', timestamp: 1 },
        { id: 'sys-1', role: 'system', content: '上一段对话的摘要', timestamp: 2 },
        { id: 'a-1', role: 'assistant', content: '好的。', timestamp: 3 },
      ],
    }, { style: 'chat', includeMetadata: false, includeTimestamps: false });

    expect(result.success).toBe(true);
    expect(result.markdown).toContain('### System');
    expect(result.markdown).toContain('上一段对话的摘要');
  });
});
