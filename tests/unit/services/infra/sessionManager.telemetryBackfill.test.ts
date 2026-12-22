import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import { guardSensitiveText } from '../../../../src/host/security/sensitiveDataGuard';

const telemetryRows: Array<{ id: string; user_prompt: string; start_time: number }> = [];
const existingRows: Array<{ content: string; timestamp?: number }> = [];
const insertedMessages: Array<{ sessionId: string; message: Record<string, unknown> }> = [];

const rawDb = {
  prepare: vi.fn((sql: string) => ({
    all: vi.fn(() => sql.includes('FROM telemetry_turns') ? telemetryRows : existingRows),
  })),
};

const dbMock = {
  getDb: vi.fn(() => rawDb),
  addMessage: vi.fn((sessionId: string, message: Record<string, unknown>) => {
    insertedMessages.push({ sessionId, message });
  }),
  reconcileMessageProjectionOrder: vi.fn(),
};

vi.mock('../../../../src/host/platform', () => ({
  AppWindow: { getAllWindows: () => [] },
}));

vi.mock('../../../../src/host/services/core', () => ({
  getDatabase: () => dbMock,
}));

vi.mock('../../../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({ clearSession: vi.fn() }),
}));

vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

vi.mock('../../../../src/host/services/infra/supabaseService', () => ({
  isSupabaseInitialized: () => false,
  getSupabase: () => null,
}));

async function backfill(
  sessionId = 'session-url-normalization',
  authoritativeMessages?: Array<Record<string, unknown>>,
): Promise<number> {
  const { SessionManager } = await import('../../../../src/host/services/infra/sessionManager');
  const manager = new SessionManager();
  return (manager as unknown as {
    backfillMissingTelemetryUserPrompts(id: string, messages?: Array<Record<string, unknown>>): number;
  }).backfillMissingTelemetryUserPrompts(sessionId, authoritativeMessages);
}

describe('SessionManager telemetry user prompt backfill', () => {
  beforeEach(() => {
    telemetryRows.length = 0;
    existingRows.length = 0;
    insertedMessages.length = 0;
    vi.clearAllMocks();
  });

  it('keeps one user message when telemetry normalized the same URL with a trailing slash', async () => {
    existingRows.push({ content: '检查 https://example.com 的页面' });
    telemetryRows.push({
      id: 'turn-url-slash',
      user_prompt: '检查 https://example.com/ 的页面',
      start_time: 1_785_600_000_000,
    });

    await expect(backfill()).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(existingRows).toHaveLength(1);
    expect(insertedMessages).toHaveLength(0);
  });

  it('uses the same URL canonicalization for unicode and punycode hosts', async () => {
    existingRows.push({ content: '打开 https://例子.测试/path' });
    telemetryRows.push({
      id: 'turn-url-punycode',
      user_prompt: '打开 https://xn--fsqu00a.xn--0zwm56d/path',
      start_time: 1_785_600_000_100,
    });

    await expect(backfill()).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(0);
  });

  it('still backfills a genuinely different URL prompt', async () => {
    existingRows.push({ content: '检查 https://example.com/' });
    telemetryRows.push({
      id: 'turn-url-different',
      user_prompt: '检查 https://example.org/',
      start_time: 1_785_600_000_200,
    });

    await expect(backfill()).resolves.toBe(1);

    expect(insertedMessages).toEqual([{
      sessionId: 'session-url-normalization',
      message: expect.objectContaining({
        id: 'telemetry-user-turn-url-different',
        role: 'user',
        content: '检查 https://example.org/',
        metadata: { telemetryRecovered: true },
      }),
    }]);
    expect(dbMock.reconcileMessageProjectionOrder).toHaveBeenCalledWith(
      'session-url-normalization',
      'SessionManager telemetry backfill chronological reconciliation',
    );
  });

  it('uses ledger-derived messages instead of an empty projection cache during restore', async () => {
    telemetryRows.push({
      id: 'ledger-existing-prompt',
      user_prompt: 'already in immutable history',
      start_time: 1_785_600_000_250,
    });

    await expect(backfill('ledger-session', [{
      id: 'u-ledger',
      role: 'user',
      content: 'already in immutable history',
      timestamp: 1_785_600_000_250,
    }])).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(dbMock.reconcileMessageProjectionOrder).not.toHaveBeenCalled();
  });

  it('does not backfill an auxiliary meta prompt whose home path was expanded during persistence', async () => {
    existingRows.push({
      content: `调研 React 19.2 并写入 ${homedir()}/react-19.2-summary.md`,
    });
    telemetryRows.push({
      id: 'auxiliary-home-path',
      user_prompt: '调研 React 19.2 并写入 ~/react-19.2-summary.md',
      start_time: 1_785_600_000_300,
    });

    await expect(backfill()).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(0);
  });

  it('does not turn a guarded telemetry copy into a second user message after restart', async () => {
    const originalPrompt =
      '请写到 /Users/linchen/nresppair-cancel-1787549971332.txt。';
    const guardedPrompt = guardSensitiveText(originalPrompt, {
      surface: 'telemetry',
      mode: 'diagnostic',
    });

    expect(guardedPrompt).toBe('请写到 ~/nresppair-cancel-[credit card hidden].txt。');

    existingRows.push({
      content: originalPrompt,
      timestamp: 1_787_550_000_000,
    });
    telemetryRows.push({
      id: 'turn-guarded-copy',
      user_prompt: guardedPrompt,
      start_time: 1_787_550_002_000,
    });

    await expect(backfill('session-guarded-copy')).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(0);
  });

  it('marks a guarded telemetry recovery as reconstructed instead of user verbatim', async () => {
    const originalPrompt =
      '请写到 /Users/linchen/nresppair-cancel-1787549971332.txt，并使用卡号 4242 4242 4242 4242。';
    const guardedPrompt = guardSensitiveText(originalPrompt, {
      surface: 'telemetry',
      mode: 'diagnostic',
    });

    expect(guardedPrompt).toBe(
      '请写到 ~/nresppair-cancel-[credit card hidden].txt，并使用卡号 [credit card hidden]。',
    );
    telemetryRows.push({
      id: 'turn-guarded-recovery',
      user_prompt: guardedPrompt,
      start_time: 1_787_550_000_000,
    });

    await expect(backfill('session-guarded-recovery')).resolves.toBe(1);

    expect(insertedMessages).toEqual([{
      sessionId: 'session-guarded-recovery',
      message: expect.objectContaining({
        id: 'telemetry-user-turn-guarded-recovery',
        role: 'user',
        content: guardedPrompt,
        metadata: { telemetryRecovered: true },
      }),
    }]);
  });

  // 正文只存重建内容，免责声明由模型上下文装配补回（metadata.telemetryRecovered 标记）
  it('still recovers a prompt when the only user row is outside the same-turn window', async () => {
    existingRows.push({
      content: '一条更早的用户消息',
      timestamp: 1_787_549_939_999,
    });
    telemetryRows.push({
      id: 'turn-missing-prompt',
      user_prompt: '真正缺失的用户消息',
      start_time: 1_787_550_000_000,
    });

    await expect(backfill('session-missing-prompt')).resolves.toBe(1);

    expect(insertedMessages).toEqual([{
      sessionId: 'session-missing-prompt',
      message: expect.objectContaining({
        id: 'telemetry-user-turn-missing-prompt',
        role: 'user',
        content: '真正缺失的用户消息',
        metadata: { telemetryRecovered: true },
      }),
    }]);
  });

  it('does not backfill a resumed telemetry prompt that repeats the one already matched user message', async () => {
    const prompt = '把上次停下的改动继续做完';
    const firstStart = 1_787_550_000_000;
    existingRows.push({
      content: prompt,
      timestamp: firstStart,
    });
    telemetryRows.push(
      {
        id: 'turn-original',
        user_prompt: prompt,
        start_time: firstStart + 1_000,
      },
      {
        id: 'turn-resume',
        user_prompt: prompt,
        start_time: firstStart + 5 * 60_000,
      },
    );

    await expect(backfill('session-resume-repeat')).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(0);
  });

  it('still backfills a genuinely absent prompt when an unrelated prompt is repeated', async () => {
    const repeated = '已经落库的用户消息';
    const absent = '数据库里没有的另一条用户消息';
    const firstStart = 1_787_560_000_000;
    existingRows.push({
      content: repeated,
      timestamp: firstStart,
    });
    telemetryRows.push(
      {
        id: 'turn-repeated-original',
        user_prompt: repeated,
        start_time: firstStart + 1_000,
      },
      {
        id: 'turn-repeated-resume',
        user_prompt: repeated,
        start_time: firstStart + 5 * 60_000,
      },
      {
        id: 'turn-absent',
        user_prompt: absent,
        start_time: firstStart + 6 * 60_000,
      },
    );

    await expect(backfill('session-absent-beside-repeat')).resolves.toBe(1);

    expect(dbMock.addMessage).toHaveBeenCalledTimes(1);
    expect(insertedMessages).toEqual([{
      sessionId: 'session-absent-beside-repeat',
      message: expect.objectContaining({
        id: 'telemetry-user-turn-absent',
        role: 'user',
        content: '数据库里没有的另一条用户消息',
        metadata: { telemetryRecovered: true },
      }),
    }]);
  });

  it('NEO-087: never backfills delegated-task or background-wake internal prompts into user bubbles', async () => {
    const delegatedPrompt =
      '请在 /Users/tester/Downloads/work/MIX-06 完成原创「珊瑚快递」试玩包，包含 Playwright 录屏与文件校验。';
    const telemetryScrubbedPrompt =
      '请在 ~/Downloads/work/MIX-06 完成原创「珊瑚快递」试玩包，包含 Playwright 录屏与文件校验。';
    const metaRow = {
      content: delegatedPrompt,
      timestamp: 1_797_930_211_175,
      is_meta: 1,
      metadata: JSON.stringify({ relayedInput: { source: 'delegated-task', taskId: 'task-1' } }),
    };
    existingRows.push(metaRow as unknown as { content: string; timestamp?: number });
    telemetryRows.push(
      {
        id: 'turn-delegated-isolated-home',
        user_prompt: telemetryScrubbedPrompt,
        // >60s gap between relayed meta persistence and delegated turn start (real MIX-06 was 70.5s)
        start_time: 1_797_930_281_662,
      },
      {
        id: 'turn-delegated-wrapped',
        user_prompt: '<drafted_task_plan>\nBuild demo.mp4\n</drafted_task_plan>',
        start_time: 1_797_930_290_000,
      },
      {
        id: 'turn-background-wake',
        user_prompt: '后台任务 珊瑚快递 已完成，结果摘要：尚未生成任何文件。',
        start_time: 1_797_930_298_842,
      },
      {
        id: 'turn-explicit-delegation-source',
        user_prompt: '一段带 turn_source=delegation 的内部委派提示词',
        start_time: 1_797_930_305_000,
        turn_source: 'delegation',
      } as unknown as { id: string; user_prompt: string; start_time: number },
    );

    // Even when authoritativeMessages from ledger omits is_meta rows, DB is_meta rows still block backfill
    await expect(backfill('session-mix-06', [{
      id: 'u-visible',
      role: 'user',
      content: '给海洋科普日做一套原创「珊瑚快递」试玩包。',
      timestamp: 1_797_930_155_145,
    }])).resolves.toBe(0);

    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(0);
  });
});
