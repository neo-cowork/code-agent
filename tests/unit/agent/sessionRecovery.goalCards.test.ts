import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { SessionRecoveryService } from '../../../src/host/agent/sessionRecovery';

const dbMock = vi.hoisted(() => ({
  listSessions: vi.fn(),
  getMessages: vi.fn(),
}));

vi.mock('../../../src/host/services/core', () => ({
  getDatabase: () => dbMock,
}));

/**
 * N-FIX-GOAL-RECEIPT-NOT-PERSISTED：目标卡是只供展示的落库行（正文恒空）。目标跑完后
 * 回执行排在会话最后，跨会话恢复不能因此把「刚做完的目标」判成没做完，再给同目录的
 * 新会话注入恢复摘要——那段摘要会进模型请求。
 */

const NOW = Date.now();
const OPENING = 'u-goal';
const GOAL = '/goal 把项目周报.md整理成三条要点，写进 weekly-summary.md';

function row(id: string, role: Message['role'], content: string, extra: Partial<Message> = {}): Message {
  return { id, role, content, timestamp: NOW, ...extra };
}

const startCard = () => row(`goal-start:${OPENING}`, 'system', '', {
  timestamp: NOW - 1,
  metadata: { goalNotice: { kind: 'start', goal: GOAL } },
});

const receipt = () => row(`goal-end:${OPENING}`, 'system', '', {
  timestamp: NOW + 45_395,
  metadata: {
    goalNotice: {
      kind: 'met', goal: GOAL, turns: 5, tokensUsed: 31_076, durationMs: 45_395,
      verificationCard: { status: 'not_run', summary: 'No verification command was executed.', counts: { passed: 0, failed: 0, notRun: 1, total: 1 }, requiredStatus: 'not_run', commands: [], evidenceRefIds: ['evidence_1'], skippedChecks: [] },
    },
  },
});

describe('SessionRecoveryService 与目标卡片行', () => {
  const roots: string[] = [];

  afterEach(() => {
    dbMock.listSessions.mockReset();
    dbMock.getMessages.mockReset();
    while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  function service() {
    const checkpointRootDir = mkdtempSync(path.join(tmpdir(), 'session-recovery-goal-cards-'));
    roots.push(checkpointRootDir);
    dbMock.listSessions.mockReturnValue([
      { id: 'current-session', workingDirectory: '/repo', updatedAt: Date.now(), title: 'current' },
      { id: 'goal-session', workingDirectory: '/repo', updatedAt: Date.now(), title: '目标会话' },
    ]);
    return new SessionRecoveryService({ checkpointRootDir });
  }

  it('目标跑完的会话最后一条是回执行：仍按「已完成」算，不给同目录的新会话注入恢复摘要', async () => {
    dbMock.getMessages.mockReturnValue([
      startCard(),
      row(OPENING, 'user', GOAL),
      row('a-final', 'assistant', '已读取 项目周报.md，三条要点写进 weekly-summary.md。'),
      receipt(),
    ]);

    await expect(service().checkPreviousSession('current-session', '/repo')).resolves.toBeNull();
    expect(dbMock.getMessages).toHaveBeenCalledWith('goal-session');
  });

  it('目标中途断掉的会话（最后一条对话行还带着没跑完的工具调用）照常给出恢复摘要，卡片行与卡片里的内部字段不进摘要', async () => {
    dbMock.getMessages.mockReturnValue([
      startCard(),
      row(OPENING, 'user', GOAL),
      row('a-partial', 'assistant', '', {
        toolCalls: [{ id: 'tc-1', name: 'Write', arguments: { file_path: 'weekly-summary.md' } }],
      }),
    ]);

    const summary = await service().checkPreviousSession('current-session', '/repo');

    expect(summary).toContain('<session-recovery>');
    // 对话行两条（开启话 + 带工具调用的助手行），开始卡不计。
    expect(summary).toContain('该会话可能未完成（2 条消息）');
    expect(summary).not.toMatch(/goal-start|goal-end|evidence_|not_run|GOAL_ABORT/);
  });
});
