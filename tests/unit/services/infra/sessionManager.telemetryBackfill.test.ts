import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import { guardSensitiveText } from '../../../../src/host/security/sensitiveDataGuard';

const telemetryRows: Array<{ id: string; user_prompt: string; start_time: number }> = [];
const existingRows: Array<{ content: string; timestamp?: number }> = [];
const insertedMessages: Array<{ sessionId: string; message: Record<string, unknown> }> = [];

const rawDb = {
  prepare: vi.fn((sql: string) => ({
    all: vi.fn((): unknown[] => sql.includes('FROM telemetry_turns') ? telemetryRows : existingRows),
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

  it('I3: never swallows a real user prompt just because an unrelated meta message occurred 119s earlier', async () => {
    const metaTimestamp = 1_798_000_000_000;
    existingRows.push({
      content: '后台委派指令：请先检查环境并生成月升短片与小游戏。',
      timestamp: metaTimestamp,
      is_meta: 1,
      metadata: JSON.stringify({ relayedInput: { source: 'delegated-task', taskId: 'session-work-1' } }),
    } as unknown as { content: string; timestamp?: number });

    telemetryRows.push({
      id: 'turn-real-user-119s',
      user_prompt: '请帮我把刚才的图表配色改成高对比度深色主题。',
      start_time: metaTimestamp + 119_000,
      turn_source: 'user',
    } as unknown as { id: string; user_prompt: string; start_time: number });

    await expect(backfill('session-no-swallow-119s')).resolves.toBe(1);
    expect(insertedMessages).toEqual([{
      sessionId: 'session-no-swallow-119s',
      message: expect.objectContaining({
        id: 'telemetry-user-turn-real-user-119s',
        role: 'user',
        content: '请帮我把刚才的图表配色改成高对比度深色主题。',
        metadata: { telemetryRecovered: true },
      }),
    }]);
  });

  it('I3: excludes background_task, delegated_task, wake and meta turn_source rows from backfill', async () => {
    const baseTime = 1_798_100_000_000;
    telemetryRows.push(
      {
        id: 'turn-bg',
        user_prompt: '在工作区执行构建并验证输出产物。',
        start_time: baseTime,
        turn_source: 'background_task',
      } as unknown as { id: string; user_prompt: string; start_time: number },
      {
        id: 'turn-delegated',
        user_prompt: '生成 WEB-01 单文件网页并完成多视口检查。',
        start_time: baseTime + 1_000,
        turn_source: 'delegated_task',
      } as unknown as { id: string; user_prompt: string; start_time: number },
      {
        id: 'turn-wake',
        user_prompt: '请汇总后台任务结果并告知用户。',
        start_time: baseTime + 2_000,
        turn_source: 'wake',
      } as unknown as { id: string; user_prompt: string; start_time: number },
      {
        id: 'turn-meta',
        user_prompt: '内部转向指令。',
        start_time: baseTime + 3_000,
        turn_source: 'meta',
      } as unknown as { id: string; user_prompt: string; start_time: number },
    );

    await expect(backfill('session-non-user-sources')).resolves.toBe(0);
    expect(dbMock.addMessage).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(0);
  });

  it('I3: blocks R3 legacy turn_source=NULL delegated instructions even when the original meta user row is removed', async () => {
    const legacyDelegatedInstruction =
      '请在 /Users/tester/Downloads/work/WEB-01 生成完整的手冲咖啡冲煮计时器单文件网页 index.html，支持 390px 与 1280px 双视口无水平溢出，并在完成后使用本地无头浏览器验证三步注水累计重量 45g、135g、225g，确保离线可用且无任何外部 CDN 依赖。';
    const scrubbedLegacyInstruction =
      '请在 ~/Downloads/work/WEB-01 生成完整的手冲咖啡冲煮计时器单文件网页 index.html，支持 390px 与 1280px 双视口无水平溢出，并在完成后使用本地无头浏览器验证三步注水累计重量 45g、135g、225g，确保离线可用且无任何外部 CDN 依赖。';
    const missingRealUserPrompt = '请把按钮文字放大一点并增加声音提示开关。';

    const assistantToolCallsRows = [{
      tool_calls: JSON.stringify([{
        id: 'tc-delegate-r3',
        name: 'delegate_task',
        arguments: {
          title: '制作 WEB-01',
          prompt: legacyDelegatedInstruction,
        },
      }]),
    }];

    rawDb.prepare.mockImplementation((sql: string) => ({
      all: vi.fn(() => {
        if (sql.includes('FROM telemetry_turns')) return telemetryRows;
        if (sql.includes("role = 'assistant'")) return assistantToolCallsRows;
        if (sql.includes('FROM telemetry_tool_calls') || sql.includes('FROM telemetry_raw_payloads')) return [];
        return existingRows;
      }),
    }));

    // Note: original is_meta user row is intentionally ABSENT from existingRows
    existingRows.push({
      content: '帮我做一个手冲咖啡计时器网页 index.html。',
      timestamp: 1_798_200_000_000,
    });
    telemetryRows.push(
      {
        id: 'turn-r3-bg-null-source',
        user_prompt: scrubbedLegacyInstruction,
        start_time: 1_798_200_020_000,
        turn_source: null,
      } as unknown as { id: string; user_prompt: string; start_time: number },
      {
        id: 'turn-r3-missing-real-user',
        user_prompt: missingRealUserPrompt,
        start_time: 1_798_200_090_000,
        turn_source: null,
      } as unknown as { id: string; user_prompt: string; start_time: number },
    );

    await expect(backfill('session-r3-legacy')).resolves.toBe(1);
    expect(insertedMessages).toHaveLength(1);
    expect(insertedMessages[0].message.content).toBe(missingRealUserPrompt);
    expect(insertedMessages[0].message.id).toBe('telemetry-user-turn-r3-missing-real-user');
  });

  it('R2-I3: normalizes persisted R3 MIX-06 legacy telemetryRecovered delegated prompt to isMeta while preserving real user questions and protocol-tag questions', async () => {
    const { normalizeLoadedSessionMessages, findMissingTelemetryPromptRows } = await import(
      '../../../../src/host/services/infra/sessionManagerNormalization'
    );

    const realUserPrompt159 =
      '给海洋科普日做一套原创「珊瑚快递」试玩包。离线 reef.html 可左右移动潜水艇接包裹，15 秒内接 3 个获胜，可重开。用实际试玩画面录一段 8 秒 H.264 无声视频 demo.mp4，展示移动和得分。再交两页可编辑的中文 rules.pptx，介绍操作、时限和胜负。请保留录制来源说明，录不了就明确告诉我。';
    const delegatedBody = [
      '完成原创「珊瑚快递」海洋科普日试玩包，并自行验证。交付物必须为：',
      '1) reef.html：单文件、离线可打开，包含 window.__INTERACTIVE_META__ 和 window.__INTERACTIVE_TEST__。',
      '2) demo.mp4：用 Playwright 的 recordVideo 录制真实浏览器操作。',
      '验证要求：运行 window.__INTERACTIVE_TEST__.runSmokeTest() 并确认 passed=true。完成后用中文简要汇报每个交付物路径、验证结果、以及任何未完成项。不要修改工作目录之外的用户文件。',
    ].join('\n');
    const delegatedFullPrompt = `请在 /Users/linchen/Downloads/neo-creative-1222/r2/r3/work/MIX-06 ${delegatedBody}`;
    const telemetryScrubbedPrompt = `请在 ~/Downloads/neo-creative-1222/r2/r3/work/MIX-06 ${delegatedBody}`;
    const protocolTagQuestion = '请问 <background_task_hidden_wake> 标签是干嘛的？';
    const playwrightQuestion = '请介绍 Playwright 的 recordVideo 用法。';

    const normalized = normalizeLoadedSessionMessages([
      {
        id: '71766638-0009-44c0-a218-3824a896f904',
        role: 'user',
        content: realUserPrompt159,
        timestamp: 1_797_930_155_145,
      },
      {
        id: 'adcd8c42-c49e-4770-acaa-e01979f28c62',
        role: 'user',
        isMeta: true,
        content: delegatedFullPrompt,
        timestamp: 1_797_930_211_175,
        metadata: { relayedInput: { source: 'delegated-task', taskId: 'session-work-1797930211164-iu3unl' } },
      },
      {
        id: 'telemetry-user-ff8d21e1-1ce4-4e2e-bc1a-cc1bc7eb3054',
        role: 'user',
        content: telemetryScrubbedPrompt,
        timestamp: 1_797_930_281_662,
        metadata: { telemetryRecovered: true },
      },
      {
        id: 'telemetry-user-real-playwright',
        role: 'user',
        content: playwrightQuestion,
        timestamp: 1_797_930_310_000,
        metadata: { telemetryRecovered: true },
      },
      {
        id: 'telemetry-user-real-protocol-q',
        role: 'user',
        content: protocolTagQuestion,
        timestamp: 1_797_930_320_000,
        metadata: { telemetryRecovered: true },
      },
    ]);

    const visibleUsers = normalized.filter((m) => m.role === 'user' && !m.isMeta);
    expect(visibleUsers.map((m) => m.content)).toEqual([
      realUserPrompt159,
      playwrightQuestion,
      protocolTagQuestion,
    ]);
    expect(normalized.find((m) => m.id === 'telemetry-user-ff8d21e1-1ce4-4e2e-bc1a-cc1bc7eb3054')?.isMeta).toBe(true);

    // Even when is_meta=1 row is absent, standalone legacy brief detection still hides the 1532-char R3 row
    const normalizedStandalone = normalizeLoadedSessionMessages([
      {
        id: '71766638-0009-44c0-a218-3824a896f904',
        role: 'user',
        content: realUserPrompt159,
        timestamp: 1_797_930_155_145,
      },
      {
        id: 'telemetry-user-ff8d21e1-1ce4-4e2e-bc1a-cc1bc7eb3054',
        role: 'user',
        content: telemetryScrubbedPrompt,
        timestamp: 1_797_930_281_662,
        metadata: { telemetryRecovered: true },
      },
    ]);
    expect(normalizedStandalone.filter((m) => m.role === 'user' && !m.isMeta).map((m) => m.content)).toEqual([
      realUserPrompt159,
    ]);

    // Legitimate user prompt mentioning a protocol tag in telemetry_turns is NOT dropped by backfill
    const missing = findMissingTelemetryPromptRows(
      [{ id: 't-tag-q', user_prompt: protocolTagQuestion, start_time: 1_797_930_400_000, turn_source: 'user' }],
      [],
    );
    expect(missing).toHaveLength(1);
    expect(missing[0].user_prompt).toBe(protocolTagQuestion);
  });
});
