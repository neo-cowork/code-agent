// ============================================================================
// ConversationReview Truncation & Drop-Reason Tests
// Through reviewConversationForSkill + real memoryTask (stubbed fetch + config)
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_MODELS, SKILL_REVIEW } from '../../../src/shared/constants';

const { getConfigServiceMock, sharedLogger } = vi.hoisted(() => ({
  getConfigServiceMock: vi.fn(),
  sharedLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => getConfigServiceMock(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => sharedLogger,
}));

import { resetQuickModel } from '../../../src/host/model/quickModel';
import { reviewConversationForSkill } from '../../../src/host/lightMemory/conversationReview';

function mockConfig(opts: {
  memory?: { provider: string; model: string };
  fast?: { provider: string; model: string };
  code?: { provider: string; model: string };
  keys?: Record<string, string>;
  providers?: Record<string, { enabled: boolean; baseUrl?: string }>;
  zhipuOfficialKey?: string;
}) {
  const keys = opts.keys ?? {};
  getConfigServiceMock.mockReturnValue({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({
      models: {
        providers: opts.providers ?? {},
        routing: {
          ...(opts.memory ? { memory: opts.memory } : {}),
          fast: opts.fast ?? { provider: 'zhipu', model: DEFAULT_MODELS.quick },
          code: opts.code ?? { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
        },
      },
    }),
    getApiKey: (p: string) => keys[p],
    getZhipuOfficialKey: () => opts.zhipuOfficialKey ?? keys.zhipu,
  });
}

const LONG_REASONING_CONTENT =
  'Checking whether this multi-turn conversation captures a reusable class-level procedure rather than a one-off answer, and structuring applicability boundaries carefully before emitting JSON. '.repeat(
    6,
  );

function buildCompletionHttpResponse(opts: {
  content: string;
  reasoningContent?: string;
  finishReason?: 'length' | 'stop';
  completionTokens?: number;
  reasoningTokens?: number;
}) {
  const completionTokens = opts.completionTokens ?? 1024;
  const reasoningTokens = opts.reasoningTokens ?? 880;
  const payload = {
    id: 'chatcmpl-test-fixture',
    object: 'chat.completion',
    model: 'neohorse-1.5-flash-preview',
    choices: [
      {
        index: 0,
        finish_reason: opts.finishReason ?? 'length',
        message: {
          role: 'assistant',
          content: opts.content,
          reasoning_content: opts.reasoningContent ?? LONG_REASONING_CONTENT,
        },
      },
    ],
    usage: {
      prompt_tokens: 920,
      completion_tokens: completionTokens,
      total_tokens: 920 + completionTokens,
      completion_tokens_details: {
        reasoning_tokens: reasoningTokens,
      },
    },
  };
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(payload),
  };
}

const SAMPLE_TURNS = [
  '我每周五要给主管发一页周报，材料是三页会议纪要。周报应该怎么组织？',
  '记住：以后整理会议纪要做周报，都先合并三页要点，再压缩成三条结论加一条风险，最后给主管一句话摘要。',
];

const FULL_VALID_SKILL_JSON = JSON.stringify({
  shouldCreate: true,
  signal: 'remember_request',
  name: 'compiling-weekly-meeting-summary',
  description: '将多页会议纪要合并压缩为一页主管周报的标准步骤',
  applicability: {
    semantic: '当前任务需要把多页会议纪要整理成给主管的一页周报',
    requires_tools: [],
    platforms: [],
    required_env: [],
    requires_paths: [],
  },
  body: '## 何时使用\n需要将多页会议纪要提炼成周报时。\n\n## 步骤\n1. 合并多页要点\n2. 压缩成三条结论与一条风险\n3. 附上给主管的一句话摘要',
});

beforeEach(() => {
  resetQuickModel();
  getConfigServiceMock.mockReset();
  sharedLogger.info.mockReset();
  sharedLogger.warn.mockReset();
  sharedLogger.error.mockReset();
  sharedLogger.debug.mockReset();

  sharedLogger.warn.mockImplementation((message: string, meta?: unknown) => {
    console.warn(`[ConversationReview WARN] ${message} ${meta !== undefined ? JSON.stringify(meta) : ''}`.trim());
  });

  mockConfig({
    memory: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
    keys: { xiaomi: 'sk-test-dogfood-key' },
    providers: { xiaomi: { enabled: true, baseUrl: 'https://tokenrhythm.studio/v1' } },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reviewConversationForSkill truncation & drop-reason classification', () => {
  it('(a) attempt 1 content is JSON cut mid-string, attempt 2 returns full JSON -> skill returned with RETRY_MAX_TOKENS', async () => {
    const cutJson =
      '{"shouldCreate":true,"signal":"remember_request","name":"compiling-weekly-meeting-summary","description":"将多页会议纪要合并压缩为一页主管周报","applicability":{"semantic":"当前任务需要把多页会议纪要整理成给主管的一页周报","requires_tools":[],"platforms":[],"required_env":[],"requires_paths":[]},"body":"## 步骤\\n1. 合并三页要点\\n2. 压缩成三条结';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: cutJson, finishReason: 'length' }))
      .mockResolvedValueOnce(
        buildCompletionHttpResponse({
          content: FULL_VALID_SKILL_JSON,
          finishReason: 'stop',
          completionTokens: 1380,
          reasoningTokens: 860,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const skill = await reviewConversationForSkill({
      userMessages: SAMPLE_TURNS,
      lastAssistant: '好的，我已记住这套周报整理规范。',
    });

    expect(skill).not.toBeNull();
    expect(skill?.name).toBe('compiling-weekly-meeting-summary');
    expect(skill?.signal).toBe('remember_request');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstReqBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const secondReqBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(firstReqBody.max_tokens).toBe(SKILL_REVIEW.MAX_TOKENS);
    expect(secondReqBody.max_tokens).toBe(SKILL_REVIEW.RETRY_MAX_TOKENS);
    expect(String(secondReqBody.messages?.[0]?.content).length).toBeGreaterThan(
      String(firstReqBody.messages?.[0]?.content).length,
    );

    expect(sharedLogger.warn).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenCalledWith('skill review dropped', {
      reason: 'truncated_json',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: cutJson.length,
      truncated: true,
    });
  });

  it('(b) empty content twice -> null, warn empty_response for attempt 1 and 2', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: '', finishReason: 'length', reasoningTokens: 1024 }))
      .mockResolvedValueOnce(
        buildCompletionHttpResponse({
          content: '',
          finishReason: 'length',
          completionTokens: 6144,
          reasoningTokens: 6144,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const skill = await reviewConversationForSkill({ userMessages: SAMPLE_TURNS });

    expect(skill).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sharedLogger.warn).toHaveBeenCalledTimes(2);
    expect(sharedLogger.warn).toHaveBeenNthCalledWith(
      1,
      'skill review dropped',
      expect.objectContaining({
        reason: 'empty_response',
        attempt: 1,
        maxTokens: SKILL_REVIEW.MAX_TOKENS,
        rawLength: 0,
        truncated: false,
      }),
    );
    expect(sharedLogger.warn).toHaveBeenNthCalledWith(
      2,
      'skill review dropped',
      expect.objectContaining({
        reason: 'empty_response',
        attempt: 2,
        maxTokens: SKILL_REVIEW.RETRY_MAX_TOKENS,
        rawLength: 0,
        truncated: false,
      }),
    );
  });

  it('(c) body missing -> warn missing_fields, no second request', async () => {
    const missingBodyJson = JSON.stringify({
      shouldCreate: true,
      signal: 'remember_request',
      name: 'compiling-weekly-meeting-summary',
      description: '将多页会议纪要合并压缩为一页主管周报',
      applicability: {
        semantic: '当前任务需要把多页会议纪要整理成给主管的一页周报',
        requires_tools: [],
        platforms: [],
        required_env: [],
        requires_paths: [],
      },
      body: '   ',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: missingBodyJson, finishReason: 'length' }));
    vi.stubGlobal('fetch', fetchMock);

    const skill = await reviewConversationForSkill({ userMessages: SAMPLE_TURNS });

    expect(skill).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenCalledWith('skill review dropped', {
      reason: 'missing_fields',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: missingBodyJson.length,
      truncated: false,
      missingFields: ['body'],
    });
  });

  it('(d) name bash-grep-read -> warn low_value_name', async () => {
    const lowValueNameJson = JSON.stringify({
      shouldCreate: true,
      signal: 'reusable_workflow',
      name: 'bash-grep-read',
      description: '先 grep 再 read 文件的排查步骤',
      applicability: {
        semantic: '当前任务需要在代码库里检索并阅读文件',
        requires_tools: ['Bash'],
        platforms: [],
        required_env: [],
        requires_paths: [],
      },
      body: '## 步骤\n1. 先检索符号\n2. 再按行号读取目标文件片段',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: lowValueNameJson, finishReason: 'length' }));
    vi.stubGlobal('fetch', fetchMock);

    const skill = await reviewConversationForSkill({ userMessages: SAMPLE_TURNS });

    expect(skill).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenCalledWith('skill review dropped', {
      reason: 'low_value_name',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: lowValueNameJson.length,
      truncated: false,
    });
  });

  it('(e) shouldCreate: false -> no warn', async () => {
    const declinedJson = JSON.stringify({
      shouldCreate: false,
      signal: 'none',
      name: '',
      description: '',
      applicability: {
        semantic: '',
        requires_tools: [],
        platforms: [],
        required_env: [],
        requires_paths: [],
      },
      body: '',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: declinedJson, finishReason: 'length' }));
    vi.stubGlobal('fetch', fetchMock);

    const skill = await reviewConversationForSkill({ userMessages: SAMPLE_TURNS });

    expect(skill).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).not.toHaveBeenCalled();
    expect(sharedLogger.info).toHaveBeenCalledWith('skill review declined', {
      reason: 'declined',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: declinedJson.length,
    });
  });

  it('(f) unique sentence from fixture body appears in none of the logged arguments (truncated_json twice)', async () => {
    const uniqueBodySentence = 'UNIQUE_SENTINEL_FIXTURE_BODY_DO_NOT_LOG_73915';
    const uniqueUserSentence = 'UNIQUE_SENTINEL_USER_MESSAGE_DO_NOT_LOG_88412';
    const truncatedWithSecret1 =
      `{"shouldCreate":true,"signal":"remember_request","name":"compiling-weekly-meeting-summary","description":"周报整理步骤","applicability":{"semantic":"需要整理周报"},"body":"## 步骤\\n1. ${uniqueBodySentence}\\n2. 未闭合的正文片段`;
    const truncatedWithSecret2 =
      `{"shouldCreate":true,"signal":"remember_request","name":"compiling-weekly-meeting-summary","description":"周报整理步骤","applicability":{"semantic":"需要整理周报"},"body":"## 精简步骤\\n1. ${uniqueBodySentence}\\n2. 仍被截断`;

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        buildCompletionHttpResponse({
          content: truncatedWithSecret1,
          reasoningContent: `${LONG_REASONING_CONTENT} ${uniqueBodySentence}`,
          finishReason: 'length',
        }),
      )
      .mockResolvedValueOnce(
        buildCompletionHttpResponse({
          content: truncatedWithSecret2,
          reasoningContent: `${LONG_REASONING_CONTENT} ${uniqueBodySentence}`,
          finishReason: 'length',
          completionTokens: 6144,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const skill = await reviewConversationForSkill({
      userMessages: [SAMPLE_TURNS[0], `${SAMPLE_TURNS[1]} ${uniqueUserSentence}`],
      lastAssistant: `助手回复里也带了 ${uniqueBodySentence}`,
    });

    expect(skill).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sharedLogger.warn).toHaveBeenCalledTimes(2);
    expect(sharedLogger.warn).toHaveBeenNthCalledWith(1, 'skill review dropped', {
      reason: 'truncated_json',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: truncatedWithSecret1.length,
      truncated: true,
    });
    expect(sharedLogger.warn).toHaveBeenNthCalledWith(2, 'skill review dropped', {
      reason: 'truncated_json',
      attempt: 2,
      maxTokens: SKILL_REVIEW.RETRY_MAX_TOKENS,
      rawLength: truncatedWithSecret2.length,
      truncated: true,
    });

    const allLoggedCalls = [
      ...sharedLogger.info.mock.calls,
      ...sharedLogger.warn.mock.calls,
      ...sharedLogger.error.mock.calls,
      ...sharedLogger.debug.mock.calls,
    ];
    const serializedLogs = JSON.stringify(allLoggedCalls);
    expect(serializedLogs).not.toContain(uniqueBodySentence);
    expect(serializedLogs).not.toContain(uniqueUserSentence);
  });

  it('(g) classifies no_json, invalid_json, and model_unavailable without retrying', async () => {
    const fetchNoJson = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: 'No structured output available.', finishReason: 'stop' }));
    vi.stubGlobal('fetch', fetchNoJson);
    expect(await reviewConversationForSkill({ userMessages: SAMPLE_TURNS })).toBeNull();
    expect(fetchNoJson).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenLastCalledWith('skill review dropped', {
      reason: 'no_json',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: 'No structured output available.'.length,
      truncated: false,
    });

    const fetchInvalidJson = vi
      .fn()
      .mockResolvedValueOnce(buildCompletionHttpResponse({ content: '{ invalid_key: }', finishReason: 'stop' }));
    vi.stubGlobal('fetch', fetchInvalidJson);
    expect(await reviewConversationForSkill({ userMessages: SAMPLE_TURNS })).toBeNull();
    expect(fetchInvalidJson).toHaveBeenCalledTimes(1);
    expect(sharedLogger.warn).toHaveBeenLastCalledWith('skill review dropped', {
      reason: 'invalid_json',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: '{ invalid_key: }'.length,
      truncated: false,
    });

    mockConfig({ keys: {} });
    resetQuickModel();
    expect(await reviewConversationForSkill({ userMessages: SAMPLE_TURNS })).toBeNull();
    expect(sharedLogger.warn).toHaveBeenLastCalledWith('skill review dropped', {
      reason: 'model_unavailable',
      attempt: 1,
      maxTokens: SKILL_REVIEW.MAX_TOKENS,
      rawLength: 0,
      truncated: false,
      failureReason: 'not_configured',
    });
  });
});
