import { getInferenceCache } from '../../../src/host/model/inferenceCache';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, MODEL_MAX_OUTPUT_TOKENS, MODEL_MAX_TOKENS } from '../../../src/shared/constants';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { sanitizeLogOutput } from '../../../src/host/security/secretRedaction';
import type { Connector } from '../../../src/host/connectors/base';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';
import { cronPreapprovalMetadata, cronRunPreapproval, getCronPreapprovalReview } from '../../../src/host/cron/cronPreapproval';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';

// cron.ipc.ts 的 CRON domain dispatch 特征测试（RQ-183 续作·CRON 刀迁表前先钉住现状）：
// 9 个 action 的委派与参数解析、缺参统一 CRON_ERROR 文案、generateFromPrompt 的
// INVALID_INPUT / PARSE_ERROR 分支与模型调用形状、未知 action 的 UNKNOWN_ACTION 契约、
// 抛错兜底 CRON_ERROR + 日志。迁表后本文件零改动全绿即行为不变证明。

const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, request: IPCRequest) => Promise<IPCResponse>>(),
  jobsChangedListeners: new Set<() => void>(),
  broadcastToRenderer: vi.fn(),
  getSession: vi.fn(async (_sessionId: string) => ({} as object | null)),
  logError: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn(),
  // router.chat 的真实返回形状（modelRouter.ts chat()）：{ content, finishReason }。
  chat: vi.fn(async (..._a: unknown[]): Promise<{ content: string | undefined; finishReason?: string }> => ({ content: '{"name":"日报"}' })),
  settings: {
    models: {
      default: '' as string,
      providers: {} as Record<string, { model?: string }>,
    },
  },
  service: {
    getJob: vi.fn<(jobId: string) => Pick<CronJobDefinition, 'action' | 'metadata'> | null>(() => null),
    getGroupListenCheck: vi.fn((..._a: unknown[]) => ({ status: 'waiting' })),
    listJobs: vi.fn((..._a: unknown[]) => ['job']),
    createJob: vi.fn(async (..._a: unknown[]) => ({ id: 'j1' })),
    updateJob: vi.fn(async (..._a: unknown[]) => ({ id: 'j1', updated: true })),
    grantLoginPassThrough: vi.fn(async (..._a: unknown[]) => ({ id: 'j1', granted: true })),
    resumeJob: vi.fn(async (..._a: unknown[]) => ({ id: 'j1', resumed: true })),
    deleteJob: vi.fn(async (..._a: unknown[]) => true),
    triggerJob: vi.fn(async (..._a: unknown[]) => ({ executionId: 'e1' })),
    getJobExecutions: vi.fn((..._a: unknown[]) => ['exec']),
    getRecentExecutions: vi.fn((..._a: unknown[]) => ['recent']),
    getStats: vi.fn(() => ({ total: 3 })),
    onJobsChanged: vi.fn((listener: () => void) => {
      h.jobsChangedListeners.add(listener);
      return () => { h.jobsChangedListeners.delete(listener); };
    }),
  },
}));

vi.mock('../../../src/host/platform', () => ({
  ipcHost: { handle: (ch: string, fn: (event: unknown, request: IPCRequest) => Promise<IPCResponse>) => h.handlers.set(ch, fn) },
}));
vi.mock('../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: (...args: unknown[]) => h.broadcastToRenderer(...args),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ getSession: h.getSession }) }));
vi.mock('../../../src/host/cron/cronService', () => ({ getCronService: () => h.service }));
vi.mock('../../../src/host/model/modelRouter', () => ({
  ModelRouter: class {
    chat(...a: unknown[]) {
      return h.chat(...a);
    }
  },
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => h.settings,
    getApiKey: () => '',
  }),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: h.logInfo, warn: h.logWarn, error: h.logError, debug: vi.fn() }),
}));

import { CRON_EVENT_TRIGGER } from '../../../src/shared/constants/cronEventTrigger';
import { clearScheduleDraftRequest, registerScheduleDraftRequest } from '../../../src/host/cron/scheduleDraftRequests';
import { registerCronHandlers } from '../../../src/host/ipc/cron.ipc';

const call = (action: string, payload?: unknown) =>
  h.handlers.get(IPC_DOMAINS.CRON)!(null, { action, payload } as IPCRequest);

beforeEach(() => {
  vi.clearAllMocks();
  h.handlers.clear();
  // mockReset 清掉上一条用例没消费完的 mockResolvedValueOnce 队列：一条用例失败不连坐后面的用例。
  h.chat.mockReset().mockImplementation(async () => ({ content: '{"name":"日报"}' }));
  h.settings.models.default = '';
  h.settings.models.providers = {};
  registerCronHandlers();
});

describe('attended schedule drafts through the cron IPC route', () => {
  const sessionId = 'schedule-draft-session';
  const input = { name: 'Inventory review' };
  function register() {
    const { request, result } = registerScheduleDraftRequest(sessionId, 'Review inventory every two minutes', new AbortController().signal);
    return { ref: { sessionId, requestId: request.requestId }, result };
  }

  afterEach(() => clearScheduleDraftRequest(sessionId));

  it('keeps the shown draft out of the job list until explicit confirmation and creates it only once', async () => {
    const { ref, result } = register();
    expect(await call('getScheduleDraftRequest', { sessionId })).toMatchObject({ success: true, data: { ...ref, state: 'requested' } });
    expect(await call('ackScheduleDraft', { ...ref, status: 'prepared', draft: input })).toEqual({ success: true, data: true });
    expect(await call('ackScheduleDraft', { ...ref, status: 'shown' })).toEqual({ success: true, data: true });
    expect(await result).toBe('shown');
    expect(h.service.createJob).not.toHaveBeenCalled();

    const confirmations = await Promise.all([
      call('createJob', { ...input, scheduleDraftRequest: ref }),
      call('createJob', { ...input, scheduleDraftRequest: ref }),
    ]);
    expect(confirmations.filter(({ success }) => success)).toHaveLength(1);
    expect(h.service.createJob).toHaveBeenCalledExactlyOnceWith(input, null);
    expect(await call('getScheduleDraftRequest', { sessionId })).toEqual({ success: true, data: null });
  });

  const metadata = { sourceSessionId: sessionId, handoffPrompt: 'X', nextStage: { prompt: 'X' } };

  it('strips both handoff fields from a tool draft at createJob', async () => {
    const { ref } = register();
    await call('ackScheduleDraft', { ...ref, status: 'prepared', draft: input });
    await call('ackScheduleDraft', { ...ref, status: 'shown' });
    h.service.createJob.mockImplementationOnce(async job => ({ id: 'j1', ...(job as object) }));
    const response = await call('createJob', { ...input, metadata, scheduleDraftRequest: ref });
    expect(response).toEqual({
      success: true, data: { id: 'j1', ...input, metadata: { sourceSessionId: sessionId } },
    });
  });

  it('preserves a composer handoff without a draft request', async () => {
    const job = { ...input, metadata: { sourceSessionId: sessionId, handoffPrompt: 'X', nextStage: { prompt: 'X' } } };
    expect(await call('createJob', job)).toMatchObject({ success: true });
    expect(h.service.createJob).toHaveBeenCalledExactlyOnceWith({ ...input, metadata });
  });

  it('rejects a missing or inaccessible session and invalidates a discarded draft', async () => {
    const { ref, result } = register();
    h.getSession.mockResolvedValueOnce(null);
    expect(await call('getScheduleDraftRequest', { sessionId })).toEqual({ success: true, data: null });
    h.getSession.mockResolvedValueOnce(null);
    expect(await call('ackScheduleDraft', { ...ref, status: 'prepared', draft: input })).toEqual({ success: true, data: false });
    expect(await call('ackScheduleDraft', { ...ref, status: 'discarded' })).toEqual({ success: true, data: true });
    expect(await result).toBe('discarded');
    expect(await call('createJob', { ...input, scheduleDraftRequest: ref })).toMatchObject({
      success: false, error: { code: 'SCHEDULE_DRAFT_UNAVAILABLE' },
    });
    expect(h.service.createJob).not.toHaveBeenCalled();
  });
});

describe('scheduled preapproval review for existing tasks', () => {
  const jobId = 'weekly-review';
  const action: AgentAction = { type: 'agent', agentType: 'default', prompt: 'Summarize the weekly brief.' };
  const rule = { behavior: 'preapprove' as const, rule: 'Read(reports/*.md)', phrases: ['weekly brief'] };
  const lookup = { jobId, prompt: action.prompt };

  beforeEach(resetPolicyEngine);
  afterEach(resetPolicyEngine);

  it('reviews a legacy task without editing its prompt and applies consent only after explicit confirmation', async () => {
    const job = { action };
    getPolicyEngine().loadUserRules({ nlRules: [rule] });
    h.service.getJob.mockReturnValueOnce(job);

    expect(cronRunPreapproval(action, undefined).initiatingUserText).toBeNull();
    const preview = (await call('getSchedulePreapproval', lookup)).data;
    expect(preview).toMatchObject({ confirmation: expect.any(String), rules: [expect.objectContaining({ rule: rule.rule, phrases: rule.phrases })] });
    expect(cronRunPreapproval(action, undefined).initiatingUserText).toBeNull();

    h.service.updateJob.mockImplementationOnce(async (_jobId, updates, confirmation) => {
      const proposed = updates as { action: AgentAction };
      const metadata = cronPreapprovalMetadata(proposed.action, undefined, job, confirmation as string);
      expect(cronRunPreapproval(action, metadata).initiatingUserText).toBe(action.prompt);
      h.service.getJob.mockReturnValueOnce({ ...proposed, metadata });
      return { id: jobId, updated: true };
    });
    expect(await call('updateJob', {
      jobId,
      updates: { action },
      preapprovalConfirmation: (preview as { confirmation: string }).confirmation,
    })).toMatchObject({ success: true });
    expect(h.service.updateJob).toHaveBeenCalledExactlyOnceWith(jobId, { action }, (preview as { confirmation: string }).confirmation);
    expect(await call('getSchedulePreapproval', lookup)).toEqual({ success: true, data: null });
  });

  it('reviews an unchanged prompt when a new matching rule has been added', async () => {
    getPolicyEngine().loadUserRules({ nlRules: [rule] });
    const { preview } = getCronPreapprovalReview(action);
    const metadata = cronPreapprovalMetadata(action, undefined, undefined, preview.confirmation);
    const addedRule = { ...rule, rule: 'Read(reports/summary.md)' };
    getPolicyEngine().loadUserRules({ nlRules: [rule, addedRule] });
    h.service.getJob.mockReturnValueOnce({ action, metadata });

    const addedRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === addedRule.rule)?.id;
    expect(addedRuleId).toBeDefined();
    const runPreapproval = cronRunPreapproval(action, metadata);
    expect(runPreapproval.initiatingUserText).toBeNull();
    expect(runPreapproval.cronPreapprovedRuleIds).not.toContain(addedRuleId);
    expect(runPreapproval.cronReviewedRuleIds).not.toContain(addedRuleId);
    expect(await call('getSchedulePreapproval', lookup)).toMatchObject({
      success: true,
      data: {
        checked: [0],
        rules: expect.arrayContaining([expect.objectContaining({ rule: addedRule.rule, phrases: addedRule.phrases })]),
      },
    });
  });

  it('forwards zero-checked, partial-checked, and raw null confirmations through createJob and updateJob', async () => {
    const secondRule = { behavior: 'preapprove' as const, rule: 'Write(reports/*.md)', phrases: ['weekly brief'] };
    getPolicyEngine().loadUserRules({ nlRules: [rule, secondRule] });
    const { preview } = getCronPreapprovalReview(action);
    const zeroChecked = `${preview.confirmation}:`;
    const firstOnly = `${preview.confirmation}:0`;

    const readRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === rule.rule)?.id;
    const writeRuleId = getPolicyEngine().getRules().find((item) => item.userNlRule?.rule === secondRule.rule)?.id;
    expect(readRuleId).toBeDefined();
    expect(writeRuleId).toBeDefined();
    const reviewedRuleIds = [readRuleId!, writeRuleId!].sort();

    h.service.createJob.mockImplementationOnce(async (input, confirmation) => {
      const created = input as { action: AgentAction };
      const metadata = cronPreapprovalMetadata(created.action, undefined, undefined, confirmation as string | null);
      return { id: 'zero-checked-job', action: created.action, metadata };
    });
    const zeroRes = await call('createJob', {
      name: 'Zero grant job',
      action,
      preapprovalConfirmation: zeroChecked,
    });
    expect(zeroRes).toMatchObject({
      success: true,
      data: {
        id: 'zero-checked-job',
        metadata: {
          preapprovedPrompt: {
            fingerprint: expect.any(String),
            rules: [],
            reviewedRuleIds,
          },
        },
      },
    });
    expect(h.service.createJob).toHaveBeenLastCalledWith({ name: 'Zero grant job', action }, zeroChecked);

    h.service.createJob.mockImplementationOnce(async (input, confirmation) => {
      const created = input as { action: AgentAction };
      const metadata = cronPreapprovalMetadata(created.action, undefined, undefined, confirmation as string | null);
      return { id: 'null-rejected-job', action: created.action, metadata };
    });
    expect(await call('createJob', {
      name: 'Null rejected job',
      action,
      preapprovalConfirmation: null,
    })).toEqual({
      success: false,
      error: { code: 'CRON_PREAPPROVAL_CHANGED', message: 'CRON_PREAPPROVAL_CHANGED' },
    });

    let updatedMetadata: Record<string, unknown> | undefined;
    h.service.updateJob.mockImplementationOnce(async (_id, updates, confirmation) => {
      const proposed = updates as { action: AgentAction };
      updatedMetadata = cronPreapprovalMetadata(proposed.action, undefined, { action }, confirmation as string | null);
      return { id: jobId, updated: true };
    });
    const partialRes = await call('updateJob', {
      jobId,
      updates: { action },
      preapprovalConfirmation: firstOnly,
    });
    expect(partialRes).toMatchObject({ success: true });
    expect(h.service.updateJob).toHaveBeenLastCalledWith(jobId, { action }, firstOnly);
    expect(cronRunPreapproval(action, updatedMetadata)).toEqual({
      cronPreapprovedRuleIds: [readRuleId],
      cronReviewedRuleIds: reviewedRuleIds,
      initiatingUserText: action.prompt,
    });

    // Adding a third matching rule invalidates initiatingUserText for the partial-checked job too.
    const thirdRule = { behavior: 'preapprove' as const, rule: 'Bash(npm publish *)', phrases: ['weekly brief'] };
    getPolicyEngine().loadUserRules({ nlRules: [rule, secondRule, thirdRule] });
    expect(getPolicyEngine().getRules().some((item) => item.userNlRule?.rule === thirdRule.rule)).toBe(true);
    expect(cronRunPreapproval(action, updatedMetadata)).toEqual({
      cronPreapprovedRuleIds: [readRuleId],
      cronReviewedRuleIds: reviewedRuleIds,
      initiatingUserText: null,
    });
  });
});

describe('任务管理委派', () => {
  it('listJobs：只认布尔 enabled 与全字符串 tags；非对象 payload → 不传过滤', async () => {
    expect(await call('listJobs', { filter: { enabled: true, tags: ['a', 'b'], extra: 1 } })).toEqual({ success: true, data: ['job'] });
    expect(h.service.listJobs).toHaveBeenLastCalledWith({ enabled: true, tags: ['a', 'b'] });
    await call('listJobs', { filter: { enabled: 'yes', tags: ['a', 2] } });
    expect(h.service.listJobs).toHaveBeenLastCalledWith({});
    await call('listJobs');
    expect(h.service.listJobs).toHaveBeenLastCalledWith(undefined);
  });

  it('createJob：非对象 payload → CRON_ERROR；对象原样透传', async () => {
    expect(await call('createJob', 'nope')).toEqual({ success: false, error: { code: 'CRON_ERROR', message: 'Invalid cron job payload' } });
    expect(await call('createJob', { name: 'x' })).toEqual({ success: true, data: { id: 'j1' } });
    expect(h.service.createJob).toHaveBeenCalledWith({ name: 'x' });
  });

  it('updateJob：缺 jobId 或 updates 非对象 → CRON_ERROR；成功透传 (jobId, updates)', async () => {
    const invalid = { success: false, error: { code: 'CRON_ERROR', message: 'Invalid cron job update payload' } };
    expect(await call('updateJob', { updates: {} })).toEqual(invalid);
    expect(await call('updateJob', { jobId: 'j1', updates: 'x' })).toEqual(invalid);
    expect(await call('updateJob', { jobId: 'j1', updates: { enabled: false } })).toEqual({ success: true, data: { id: 'j1', updated: true } });
    expect(h.service.updateJob).toHaveBeenCalledWith('j1', { enabled: false });
  });

  it('grantLoginPassThrough：需要 jobId + siteOrigin，并走独立服务动作', async () => {
    expect(await call('grantLoginPassThrough', { jobId: 'j1' })).toEqual({
      success: false,
      error: { code: 'CRON_ERROR', message: 'Invalid cron login pass-through origin' },
    });
    expect(await call('grantLoginPassThrough', { siteOrigin: 'https://example.test' })).toEqual({
      success: false,
      error: { code: 'CRON_ERROR', message: 'Invalid cron job id' },
    });
    expect(await call('grantLoginPassThrough', { jobId: 'j1', siteOrigin: 'https://example.test/path' })).toEqual({
      success: true,
      data: { id: 'j1', granted: true },
    });
    expect(h.service.grantLoginPassThrough).toHaveBeenCalledWith('j1', 'https://example.test/path');
  });

  it('resumeJob：需要 jobId，并调用 cronService.resumeJob', async () => {
    expect(await call('resumeJob', {})).toEqual({
      success: false,
      error: { code: 'CRON_ERROR', message: 'Invalid cron job id' },
    });
    expect(await call('resumeJob', { jobId: 'j1' })).toEqual({
      success: true,
      data: { id: 'j1', resumed: true },
    });
    expect(h.service.resumeJob).toHaveBeenCalledWith('j1');
  });

  it.each(['deleteJob', 'triggerJob', 'getExecutions', 'getGroupListenCheck', 'startGroupListenCheck'])('%s：缺 jobId → CRON_ERROR Invalid cron job id', async (action) => {
    expect(await call(action, {})).toEqual({ success: false, error: { code: 'CRON_ERROR', message: 'Invalid cron job id' } });
  });

  it('deleteJob / triggerJob / getExecutions / getRecentExecutions / getStats：透传参数，limit 只认数字', async () => {
    expect(await call('deleteJob', { jobId: 'j1' })).toEqual({ success: true, data: true });
    expect(await call('triggerJob', { jobId: 'j1' })).toEqual({ success: true, data: { executionId: 'e1' } });
    expect(await call('getExecutions', { jobId: 'j1', limit: 5 })).toEqual({ success: true, data: ['exec'] });
    expect(h.service.getJobExecutions).toHaveBeenLastCalledWith('j1', 5);
    await call('getExecutions', { jobId: 'j1', limit: '5' });
    expect(h.service.getJobExecutions).toHaveBeenLastCalledWith('j1', undefined);
    expect(await call('getRecentExecutions', { limit: 20 })).toEqual({ success: true, data: ['recent'] });
    expect(h.service.getRecentExecutions).toHaveBeenLastCalledWith(20);
    expect(await call('getStats')).toEqual({ success: true, data: { total: 3 } });
  });
});

describe('generateFromPrompt', () => {
  it('空白/缺 prompt → INVALID_INPUT，不调模型', async () => {
    const invalid = { success: false, error: { code: 'INVALID_INPUT', message: '请输入任务描述' } };
    expect(await call('generateFromPrompt', { prompt: '   ' })).toEqual(invalid);
    expect(await call('generateFromPrompt', {})).toEqual(invalid);
    expect(h.chat).not.toHaveBeenCalled();
  });

  it('成功：用户配置的默认 provider/model、maxTokens MODEL_MAX_TOKENS.COMPACT、用户输入 trim、system 带当前时间锚点；从回复中抠出 JSON', async () => {
    h.settings.models.default = 'deepseek';
    h.settings.models.providers = { deepseek: { model: 'deepseek-chat' } };
    h.chat.mockResolvedValueOnce({ content: '好的：{"name":"每日简报","enabled":true} 以上' });
    expect(await call('generateFromPrompt', { prompt: '  每天早上八点给我简报  ' })).toEqual({ success: true, data: { name: '每日简报', enabled: true } });
    const req = h.chat.mock.calls[0][0] as { provider: string; model: string; maxTokens: number; messages: Array<{ role: string; content: string }> };
    expect(req.provider).toBe('deepseek');
    expect(req.model).toBe('deepseek-chat');
    expect(req.maxTokens).toBe(MODEL_MAX_TOKENS.COMPACT);
    expect(req.messages[1]).toEqual({ role: 'user', content: '每天早上八点给我简报' });
    expect(req.messages[0].role).toBe('system');
    expect(req.messages[0].content).toContain('【当前时间】');
    expect(req.messages[0].content).toContain('"restatement"');
  });

  it('language=en/zh 追加 restatement 语言指令；缺省或非法值不追加；提示词带「不写运行时间」规则', async () => {
    const system = async (payload: Record<string, unknown>) => {
      h.chat.mockClear();
      h.chat.mockResolvedValueOnce({ content: '{"name":"x"}' });
      await call('generateFromPrompt', { prompt: 'x', ...payload });
      return (h.chat.mock.calls[0][0] as { messages: Array<{ content: string }> }).messages[0].content;
    };
    const en = await system({ language: 'en' });
    expect(en).toContain('write restatement.what and restatement.notifyWhen in English');
    expect(en).toContain('不得提及任务多久运行一次或何时运行');
    expect(await system({ language: 'zh' })).toContain('in Chinese');
    expect(await system({})).not.toContain('Language:');
    expect(await system({ language: 'fr' })).not.toContain('Language:');
  });

  it('en 界面：首次回复复述含中文 → 同请求重试一次并返回英文结果；英文首答只调一次；无 language 不重试', async () => {
    const zhReply = '{"name":"x","restatement":{"what":"\u68c0\u67e5\u65b0\u5e16\u5b50","notifyWhen":"\u6709\u65b0\u5e16\u5b50\u65f6\u901a\u77e5"}}';
    const enReply = '{"name":"x","restatement":{"what":"Checks for new posts","notifyWhen":"A new post appears"}}';

    h.chat.mockClear();
    h.chat.mockResolvedValueOnce({ content: zhReply }).mockResolvedValueOnce({ content: enReply });
    const retried = await call('generateFromPrompt', { prompt: 'x', language: 'en' });
    expect(h.chat).toHaveBeenCalledTimes(2);
    // 重试请求必须换 InferenceCache key，否则进程内缓存会回放首次的中文结果
    const [first, second] = [h.chat.mock.calls[0][0], h.chat.mock.calls[1][0]] as Array<{ messages: never; provider: never; model: never; maxTokens: number }>;
    const cache = getInferenceCache();
    const keyOf = (r: typeof first) => cache.computeKey(r.messages, { provider: r.provider, model: r.model, maxTokens: r.maxTokens } as never, [], undefined);
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(retried).toEqual({ success: true, data: JSON.parse(enReply) });

    // 重试仍是中文：原样返回重试结果（不在 host 里改写 notifyWhen）
    h.chat.mockClear();
    h.chat.mockResolvedValueOnce({ content: zhReply }).mockResolvedValueOnce({ content: zhReply });
    expect(await call('generateFromPrompt', { prompt: 'x', language: 'en' })).toEqual({ success: true, data: JSON.parse(zhReply) });
    expect(h.chat).toHaveBeenCalledTimes(2);

    h.chat.mockClear();
    h.chat.mockResolvedValueOnce({ content: enReply });
    await call('generateFromPrompt', { prompt: 'x', language: 'en' });
    expect(h.chat).toHaveBeenCalledTimes(1);

    h.chat.mockClear();
    h.chat.mockResolvedValueOnce({ content: zhReply });
    await call('generateFromPrompt', { prompt: 'x' });
    expect(h.chat).toHaveBeenCalledTimes(1);

    h.chat.mockClear();
    h.chat.mockResolvedValueOnce({ content: zhReply });
    await call('generateFromPrompt', { prompt: 'x', language: 'zh' });
    expect(h.chat).toHaveBeenCalledTimes(1);
  });

  it('未配置默认模型时 generateFromPrompt 仍用出厂 provider/model', async () => {
    h.chat.mockResolvedValueOnce({ content: '{"name":"日报"}' });
    expect(await call('generateFromPrompt', { prompt: '每天' })).toEqual({ success: true, data: { name: '日报' } });
    const req = h.chat.mock.calls[0][0] as { provider: string; model: string };
    expect(req.provider).toBe(DEFAULT_PROVIDER);
    expect(req.model).toBe(DEFAULT_MODEL);
  });

  it('回复里没有 JSON → PARSE_ERROR 格式异常；JSON 解析失败 → PARSE_ERROR 解析失败；content 缺省按空串', async () => {
    h.chat.mockResolvedValueOnce({ content: '我没法生成' });
    expect(await call('generateFromPrompt', { prompt: 'x' })).toEqual({ success: false, error: { code: 'PARSE_ERROR', message: 'AI 返回格式异常，请重试或换个描述方式' } });
    h.chat.mockResolvedValueOnce({ content: '{name: 不是合法 JSON}' });
    expect(await call('generateFromPrompt', { prompt: 'x' })).toEqual({ success: false, error: { code: 'PARSE_ERROR', message: 'AI 返回的 JSON 解析失败，请重试' } });
    h.chat.mockResolvedValueOnce({ content: undefined });
    expect(await call('generateFromPrompt', { prompt: 'x' })).toEqual({ success: false, error: { code: 'PARSE_ERROR', message: 'AI 返回格式异常，请重试或换个描述方式' } });
  });

  it('模型调用抛错 → CRON_ERROR + 日志', async () => {
    h.chat.mockRejectedValueOnce(new Error('model down'));
    expect(await call('generateFromPrompt', { prompt: 'x' })).toEqual({ success: false, error: { code: 'CRON_ERROR', message: 'model down' } });
    expect(h.logError).toHaveBeenCalledWith('Cron IPC error:', expect.any(Error));
  });
});

// N-FIX-SCHEDULE-CMD-SWALLOWED-ON-TRUNCATION：realrun143 实测 neohorse-1.5-flash-preview 在旧的 1024 上限下
// 两次 finishReason "length"（contentLength 629 / 369），半截 JSON 落进 PARSE_ERROR，日志零痕迹。
describe('generateFromPrompt：回复撞 max_tokens 截断', () => {
  type ChatRequest = { maxTokens: number; messages: Array<{ role: string; content: string }> };
  const request = (index: number) => h.chat.mock.calls[index][0] as ChatRequest;
  const warnsOf = (message: string) => h.logWarn.mock.calls.filter(([logged]) => logged === message);
  const truncatedWarns = () => warnsOf('Schedule draft reply truncated');
  const prompt = '每周一上午9点把上周未读邮件汇总成周报';
  // 截断夹具照 router.chat 的真实返回形状：半截 JSON + finishReason "length"。
  const truncated = {
    content: '{"name":"每周邮件周报","description":"每周一上午 9 点汇总上周未读邮件","enabled":true,"scheduleType":"cron","schedule":{"type":"cron","expression":"0 9 * * 1","timezone":"Asia/Sh',
    finishReason: 'length',
  };
  const completeDraft = { name: '每周邮件周报', enabled: true, scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * 1', timezone: 'Asia/Shanghai' } };
  const complete = { content: JSON.stringify(completeDraft), finishReason: 'stop' };

  it('(a) 首答截断 → 上限放大到 MODEL_MAX_TOKENS.DEFAULT、system 追加截断说明重试一次；重试完整 → 返回草案', async () => {
    h.chat.mockResolvedValueOnce(truncated).mockResolvedValueOnce(complete);
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: true, data: completeDraft });
    expect(h.chat).toHaveBeenCalledTimes(2);
    expect(request(0).maxTokens).toBe(MODEL_MAX_TOKENS.COMPACT);
    expect(request(1).maxTokens).toBe(MODEL_MAX_TOKENS.DEFAULT);
    expect(request(1).messages[0].content).not.toBe(request(0).messages[0].content);
    expect(request(1).messages[0].content.startsWith(request(0).messages[0].content)).toBe(true);
    expect(request(1).messages[1]).toEqual(request(0).messages[1]);
    // 上限相同时只靠 system 的改动也要换 InferenceCache key（逐字相同的请求会回放被截断的首答）
    const cache = getInferenceCache();
    const keyOf = (r: ChatRequest) => cache.computeKey(r.messages as never, { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL, maxTokens: MODEL_MAX_TOKENS.DEFAULT } as never, [], undefined);
    expect(keyOf(request(1))).not.toBe(keyOf(request(0)));
    expect(truncatedWarns()).toEqual([[
      'Schedule draft reply truncated',
      { reason: 'truncated', attempt: 1, provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL, outputCap: MODEL_MAX_TOKENS.COMPACT, contentLength: truncated.content.length, jsonComplete: false },
    ]]);
    // 日志只带长度，不带用户原话或回复原文；真实日志脱敏也不能吞掉字段（键名含 token 会被打成 ***REDACTED***）
    expect(JSON.stringify(h.logWarn.mock.calls)).not.toContain('未读邮件');
    expect(sanitizeLogOutput(truncatedWarns()[0][1])).toEqual(truncatedWarns()[0][1]);
  });

  it.each(['length', 'max_tokens'])('(b) 重试仍截断（finishReason %s）→ TRUNCATED_RESPONSE，不落成 PARSE_ERROR；整次调用只重试一次', async (finishReason) => {
    h.chat.mockResolvedValueOnce({ ...truncated, finishReason }).mockResolvedValueOnce({ ...truncated, finishReason });
    expect(await call('generateFromPrompt', { prompt })).toEqual({
      success: false,
      error: { code: 'TRUNCATED_RESPONSE', message: 'The model reply was cut off before the schedule draft was complete' },
    });
    expect(h.chat).toHaveBeenCalledTimes(2);
    expect(truncatedWarns().map(([, data]) => [data.reason, data.attempt, data.outputCap])).toEqual([
      ['truncated', 1, MODEL_MAX_TOKENS.COMPACT],
      ['truncated', 2, MODEL_MAX_TOKENS.DEFAULT],
    ]);
    expect(warnsOf('Schedule draft reply unparsable')).toEqual([]);
  });

  it('撞上限但 JSON 对象已经完整（只截掉后面的多余文字）→ 直接用这份草案，不重试；warn 记 jsonComplete', async () => {
    h.chat.mockResolvedValueOnce({ content: `${complete.content}\n\n以上配置会在每周一上午九点`, finishReason: 'length' });
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: true, data: completeDraft });
    expect(h.chat).toHaveBeenCalledTimes(1);
    expect(truncatedWarns().map(([, data]) => [data.attempt, data.jsonComplete])).toEqual([[1, true]]);
  });

  it('(c) 完整回复但没写 JSON / JSON 不合法 / at 时间换算失败 → PARSE_ERROR 不重试，warn 记 parse_failed 并分开 detail', async () => {
    h.chat.mockResolvedValueOnce({ content: '好的，我会每周一提醒你。', finishReason: 'stop' });
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: false, error: { code: 'PARSE_ERROR', message: 'AI 返回格式异常，请重试或换个描述方式' } });
    h.chat.mockResolvedValueOnce({ content: '{name: 每周周报}', finishReason: 'stop' });
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: false, error: { code: 'PARSE_ERROR', message: 'AI 返回的 JSON 解析失败，请重试' } });
    h.chat.mockResolvedValueOnce({ content: '{"name":"x","schedule":{"type":"at","datetime":"next monday"}}', finishReason: 'stop' });
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: false, error: { code: 'PARSE_ERROR', message: 'AI 返回的 JSON 解析失败，请重试' } });
    expect(h.chat).toHaveBeenCalledTimes(3);
    expect(warnsOf('Schedule draft reply unparsable').map(([, data]) => [data.reason, data.detail])).toEqual([
      ['parse_failed', 'no_json'],
      ['parse_failed', 'invalid_json'],
      ['parse_failed', 'invalid_datetime'],
    ]);
    expect(truncatedWarns()).toEqual([]);
  });

  it('英文复述重试也查截断：重试撞上限 → 放大一次；首答已放大过、复述重试又截断 → TRUNCATED_RESPONSE 不再放大', async () => {
    const zhReply = { content: JSON.stringify({ ...completeDraft, restatement: { what: '检查上周未读邮件', notifyWhen: '有需要回复的邮件时' } }), finishReason: 'stop' };
    const enDraft = { ...completeDraft, restatement: { what: 'Checks last week unread mail', notifyWhen: 'A mail needs a reply' } };
    h.chat.mockResolvedValueOnce(zhReply).mockResolvedValueOnce(truncated).mockResolvedValueOnce({ content: JSON.stringify(enDraft), finishReason: 'stop' });
    expect(await call('generateFromPrompt', { prompt, language: 'en' })).toEqual({ success: true, data: enDraft });
    expect([0, 1, 2].map((index) => request(index).maxTokens)).toEqual([MODEL_MAX_TOKENS.COMPACT, MODEL_MAX_TOKENS.COMPACT, MODEL_MAX_TOKENS.DEFAULT]);
    expect(request(2).messages[0].content).toContain('Rewrite both sentences in English only.');
    expect(request(2).messages[0].content).not.toBe(request(1).messages[0].content);

    h.chat.mockClear();
    h.logWarn.mockClear();
    h.chat.mockResolvedValueOnce(truncated).mockResolvedValueOnce(zhReply).mockResolvedValueOnce(truncated);
    expect(await call('generateFromPrompt', { prompt, language: 'en' })).toMatchObject({ success: false, error: { code: 'TRUNCATED_RESPONSE' } });
    expect([0, 1, 2].map((index) => request(index).maxTokens)).toEqual([MODEL_MAX_TOKENS.COMPACT, MODEL_MAX_TOKENS.DEFAULT, MODEL_MAX_TOKENS.DEFAULT]);
    expect(h.chat).toHaveBeenCalledTimes(3);
    expect(truncatedWarns().map(([, data]) => data.attempt)).toEqual([1, 3]);
  });

  it('放大后的上限不超过当前模型的输出上限（deepseek-chat 8K < DEFAULT）', async () => {
    h.settings.models.default = 'deepseek';
    h.settings.models.providers = { deepseek: { model: 'deepseek-chat' } };
    expect(MODEL_MAX_OUTPUT_TOKENS['deepseek-chat']).toBeLessThan(MODEL_MAX_TOKENS.DEFAULT);
    h.chat.mockResolvedValueOnce(truncated).mockResolvedValueOnce(complete);
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: true, data: completeDraft });
    expect(request(1).maxTokens).toBe(MODEL_MAX_OUTPUT_TOKENS['deepseek-chat']);
  });
});

describe('dispatch 兜底', () => {
  it('未知 action → UNKNOWN_ACTION + Unknown cron action 文案', async () => {
    expect(await call('bogus')).toEqual({ success: false, error: { code: 'UNKNOWN_ACTION', message: 'Unknown cron action: bogus' } });
  });

  it('服务抛 Error → CRON_ERROR + message + 日志；非 Error → Unknown error', async () => {
    h.service.getStats.mockImplementationOnce(() => {
      throw new Error('db locked');
    });
    expect(await call('getStats')).toEqual({ success: false, error: { code: 'CRON_ERROR', message: 'db locked' } });
    expect(h.logError).toHaveBeenCalledWith('Cron IPC error:', expect.any(Error));
    h.service.getStats.mockImplementationOnce(() => {
      throw 'boom';
    });
    expect(await call('getStats')).toEqual({ success: false, error: { code: 'CRON_ERROR', message: 'Unknown error' } });
  });
});

it('routes receipt checks without executing the cron task', async () => {
  expect(await call('getGroupListenCheck', { jobId: 'j1' })).toEqual({ success: true, data: { status: 'waiting' } });
  expect(h.service.getGroupListenCheck).toHaveBeenLastCalledWith('j1');
  expect(await call('startGroupListenCheck', { jobId: 'j1' })).toEqual({ success: true, data: { status: 'waiting' } });
  expect(h.service.getGroupListenCheck).toHaveBeenLastCalledWith('j1', true);
  expect(h.service.triggerJob).not.toHaveBeenCalled();
});

// ============================================================================
// listMailSources（N-TRIGGER-MAIL-CREATE-ENTRY-K1）：mail 触发源的账号/邮箱目录。
// 失败分类与 createDefaultMailReader 同构，四个 reason 可区分且每个非 ok 分支
// 都带 reason 记 warn 日志（降级留痕）；ok 分支记一条带 accountCount 的 info
//（N-FIX-LISTMAILSOURCES-SUCCESS-LOG-AND-COPY：外层 IPC 对 ok:false 也报
// success:true，原生复验靠这条确认真的读到了账号）。
// ============================================================================
describe('listMailSources', () => {
  const registry = getConnectorRegistry();
  const SUCCESS_LOG = ['listMailSources succeeded', { accountCount: 2 }];

  function registerMailConnector(connector: Partial<Connector> & Pick<Connector, 'execute'>): void {
    registry.register({
      id: 'mail',
      label: 'Mail',
      capabilities: ['list_accounts', 'list_mailboxes'],
      getCachedStatus: () => ({ connected: false, readiness: 'unchecked', capabilities: [] }),
      getStatus: async () => ({ connected: false, readiness: 'unchecked', capabilities: [] }),
      ...connector,
    });
  }

  afterEach(() => {
    registry.unregister('mail');
  });

  it('未注册（设置里没启用）→ ok:false connector-not-enabled，日志带 reason', async () => {
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: { ok: false, reason: 'connector-not-enabled' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('connector-not-enabled'))).toBe(true);
  });

  it('readiness unavailable（非 macOS）→ ok:false unsupported-platform，日志带 reason', async () => {
    registerMailConnector({
      execute: async () => { throw new Error('unreachable'); },
      getCachedStatus: () => ({ connected: false, readiness: 'unavailable', capabilities: [] }),
      getStatus: async () => ({ connected: false, readiness: 'unavailable', capabilities: [] }),
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: { ok: false, reason: 'unsupported-platform' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('unsupported-platform'))).toBe(true);
  });

  it('非 ready 且探测不过 → ok:false not-authorized（带原始 detail），日志带 reason', async () => {
    registerMailConnector({
      execute: async () => { throw new Error('authorization denied'); },
    });
    const response = await call('listMailSources');
    expect(response).toEqual({
      success: true,
      data: { ok: false, reason: 'not-authorized', detail: 'authorization denied' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('not-authorized'))).toBe(true);
    // 被拒不记成功：外层响应虽是 success:true，账号并没有读到。
    expect(h.logInfo).not.toHaveBeenCalled();
  });

  it('list_accounts 抛错 → ok:false read-error（带 detail），日志带 reason', async () => {
    registerMailConnector({
      getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      execute: async (action: string) => {
        if (action === 'list_accounts') throw new Error('osascript exploded');
        return { data: [] };
      },
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: { ok: false, reason: 'read-error', detail: 'osascript exploded' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('read-error'))).toBe(true);
  });

  it('缓存已 ready 时 list_accounts 抛 -1743 → ok:false not-authorized（FB-541：probe 不再跑，按错误内容分类）', async () => {
    registerMailConnector({
      getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      execute: async (action: string) => {
        if (action === 'list_accounts') throw new Error('Not authorized to send Apple events to Mail. (-1743)');
        return { data: [] };
      },
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: { ok: false, reason: 'not-authorized', detail: 'Not authorized to send Apple events to Mail. (-1743)' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('not-authorized'))).toBe(true);
    expect(h.logInfo).not.toHaveBeenCalled();
  });

  it('list_mailboxes 抛 -1743 → rethrow 后整体 not-authorized，不是该账户降级空列表', async () => {
    registerMailConnector({
      getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      execute: async (action: string) => {
        if (action === 'list_accounts') return { data: [{ name: 'icloud' }] };
        if (action === 'list_mailboxes') throw new Error('Not authorized to send Apple events to Mail. (-1743)');
        return { data: [] };
      },
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: { ok: false, reason: 'not-authorized', detail: 'Not authorized to send Apple events to Mail. (-1743)' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('not-authorized'))).toBe(true);
    expect(h.logInfo).not.toHaveBeenCalled();
  });

  it('错误只含 "authorized" 措辞、无 Apple-events/-1743 特征 → 仍 read-error', async () => {
    registerMailConnector({
      getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      execute: async (action: string) => {
        if (action === 'list_accounts') throw new Error('mail account not authorized');
        return { data: [] };
      },
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: { ok: false, reason: 'read-error', detail: 'mail account not authorized' },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('read-error'))).toBe(true);
  });

  it('ready → 账号与各账号邮箱目录；unchecked 先补探测；形状异常项被过滤', async () => {
    const probed: string[] = [];
    registerMailConnector({
      execute: async (action: string, payload: Record<string, unknown>) => {
        if (action === 'probe_access') {
          probed.push('probe');
          return { data: { connected: true, readiness: 'ready' } };
        }
        if (action === 'list_accounts') {
          return { data: [{ name: '_icloud' }, { name: '  ' }, 'not-an-object', { noName: 1 }, { name: 'gmail' }] };
        }
        if (action === 'list_mailboxes') {
          if (payload.account === '_icloud') {
            return { data: [{ account: '_icloud', name: 'INBOX' }, { account: '_icloud', name: '归档' }, { account: 'gmail', name: '别人家的' }] };
          }
          if (payload.account === 'gmail') {
            return { data: [{ account: 'gmail', name: 'INBOX' }] };
          }
          return { data: [] };
        }
        return { data: {} };
      },
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: {
        ok: true,
        accounts: [{ name: '_icloud' }, { name: 'gmail' }],
        // list_mailboxes 混入其它账户的邮箱按 account 字段收窄；未请求的账户不出现。
        mailboxesByAccount: { _icloud: ['INBOX', '归档'], gmail: ['INBOX'] },
      },
    });
    // unchecked → 先补探测（重启后不逼用户去设置再点一次授权）。
    expect(probed).toEqual(['probe']);
    // 成功日志恰一条：accountCount 是过滤后的账号数（list_accounts 给 5 项，2 项有效）；
    // 整参逐字相等 = 元数据只有 accountCount，账号名/邮箱名不进日志。
    expect(h.logInfo.mock.calls).toEqual([SUCCESS_LOG]);
    expect(JSON.stringify(h.logInfo.mock.calls)).not.toMatch(/_icloud|gmail|INBOX|归档/);
  });

  it('成功但零账号 → 同样记一条 accountCount: 0 的成功日志', async () => {
    registerMailConnector({
      getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      execute: async (action: string) => ({ data: action === 'list_accounts' ? [] : {} }),
    });
    expect(await call('listMailSources')).toEqual({ success: true, data: { ok: true, accounts: [], mailboxesByAccount: {} } });
    expect(h.logInfo.mock.calls).toEqual([['listMailSources succeeded', { accountCount: 0 }]]);
  });

  it('单账户邮箱列举失败 → 该账户降级空数组（其余照常），失败记日志可区分', async () => {
    registerMailConnector({
      getCachedStatus: () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      getStatus: async () => ({ connected: true, readiness: 'ready', capabilities: [] }),
      execute: async (action: string, payload: Record<string, unknown>) => {
        if (action === 'list_accounts') return { data: [{ name: '_icloud' }, { name: 'gmail' }] };
        if (action === 'list_mailboxes' && payload.account === '_icloud') throw new Error('mailbox listing failed');
        if (action === 'list_mailboxes') return { data: [{ account: 'gmail', name: 'INBOX' }] };
        return { data: {} };
      },
    });
    expect(await call('listMailSources')).toEqual({
      success: true,
      data: {
        ok: true,
        accounts: [{ name: '_icloud' }, { name: 'gmail' }],
        mailboxesByAccount: { _icloud: [], gmail: ['INBOX'] },
      },
    });
    expect(h.logWarn.mock.calls.some((args) => String(args[0]).includes('listing failed for account _icloud'))).toBe(true);
    // 可恢复的邮箱降级不改变「成功」：仍恰一条 accountCount: 2 的成功日志（降级本身另有上面的 warn）。
    expect(h.logInfo.mock.calls).toEqual([SUCCESS_LOG]);
  });
});

describe('generateFromPrompt local wall clock', () => {
  const nativeResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  const zones = [
    { zone: 'Asia/Shanghai', now: '2026-11-07T16:17:00Z', midnightNow: '2026-11-08T15:58:00Z', offset: '+08:00' },
    { zone: 'America/Los_Angeles', now: '2026-11-08T08:17:00Z', midnightNow: '2026-11-09T07:58:00Z', offset: '-08:00' },
  ];
  const times = [
    { label: 'today am on the hour', prompt: '今天早上9点给我行业简报', wall: '2026-11-08T09:00' },
    { label: 'tomorrow pm on the hour', prompt: '明天下午3点提醒我发送周报', wall: '2026-11-09T15:00' },
    { label: 'day after half hour', prompt: '后天晚上8点半提醒我整理会议纪要', wall: '2026-11-10T20:30' },
    { label: 'today 12am', prompt: '今天凌晨12点半提醒我整理会议纪要', wall: '2026-11-08T00:30' },
    { label: 'today 12pm', prompt: '今天中午12点提醒我发送周报', wall: '2026-11-08T12:00' },
    { label: 'near midnight tomorrow', prompt: '明天下午3点提醒我发送周报', wall: '2026-11-09T15:00', midnight: true },
  ];
  const rows = zones.flatMap(zone => times.flatMap(time => ['', 'Z', '+08:00'].map(suffix => ({
    ...zone, ...time, suffix, now: time.midnight ? zone.midnightNow : zone.now,
    anchorClock: time.midnight ? '23:58' : '00:17',
  }))));

  function setClock(now: string, zone: string): void {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...nativeResolvedOptions.call(this), timeZone: zone };
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(rows)('$zone $label suffix="$suffix" → intended local instant and local anchor', async row => {
    setClock(row.now, row.zone);
    h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule: { type: 'at', datetime: row.wall + row.suffix } }) });
    expect(await call('generateFromPrompt', { prompt: row.prompt })).toEqual({
      success: true, data: { schedule: { type: 'at', datetime: Date.parse(row.wall + row.offset) } },
    });
    const req = h.chat.mock.calls[0][0] as { messages: Array<{ content: string }> };
    const system = req.messages[0].content;
    expect(system).toContain(`【当前时间】2026-11-08 ${row.anchorClock}（本地时间，IANA 时区 ${row.zone}）`);
    expect(system).toContain('2026-11-08（星期日）');
    expect(system).not.toContain(row.now);
    expect(system).not.toContain('（UTC，默认时区');
    expect(system).toContain('YYYY-MM-DDTHH:mm，不要加 Z 或时区偏移');
    expect(system).toContain('禁止错峰或改动分钟');
    expect(system).toContain('错峰只适用于没有指定具体钟点的请求');
    expect(system).not.toContain('除非用户明确要求整点');
  });

  it.each([
    ['spring transition after gap', '2026-03-08T03:30', '2026-03-08T10:30:00Z'],
    ['fall transition after fold', '2026-11-01T03:30', '2026-11-01T11:30:00Z'],
    ['fall overlap earlier occurrence', '2026-11-01T01:30', '2026-11-01T08:30:00Z'],
    ['future summer uses target offset', '2026-07-08T15:00', '2026-07-08T22:00:00Z'],
  ].flatMap(([label, wall, expected]) => ['', 'Z', '+08:00'].map(suffix => ({ label, wall, expected, suffix }))))(
    'DST $label suffix="$suffix"', async ({ wall, expected, suffix }) => {
      setClock('2026-01-01T08:17:00Z', 'America/Los_Angeles');
      h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule: { type: 'at', datetime: wall + suffix } }) });
      expect(await call('generateFromPrompt', { prompt: '请按指定日期下午提醒我发送周报' })).toEqual({
        success: true, data: { schedule: { type: 'at', datetime: Date.parse(expected) } },
      });
    },
  );

  it.each(['2026-03-08T02:30', '2026-02-30T15:00', '2026-11-08T24:00', '2026-11-08T09:60', 'not a date', '', null])(
    'rejects nonexistent or malformed local time %s', async datetime => {
      setClock('2026-01-01T08:17:00Z', 'America/Los_Angeles');
      h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule: { type: 'at', datetime } }) });
      expect(await call('generateFromPrompt', { prompt: '提醒我发送周报' })).toMatchObject({
        success: false, error: { code: 'PARSE_ERROR' },
      });
    },
  );

  it.each([
    { prompt: '每天早上9点给我简报', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'Asia/Shanghai' } },
    { prompt: 'every day 3pm send me a briefing', schedule: { type: 'cron', expression: '0 15 * * *' } },
    { prompt: '每天9:30给我简报', schedule: { type: 'cron', expression: '30 9 * * *' } },
    { prompt: '每天早晨给我简报', schedule: { type: 'cron', expression: '17 8 * * *' } },
    { prompt: '每3小时给我简报', schedule: { type: 'every', interval: 3, unit: 'hours' } },
    { prompt: '提醒我发送周报', schedule: { type: 'at', datetime: 1_800_000_000_000 } },
  ])('preserves interval/cron/numeric draft: $prompt', async ({ prompt, schedule }) => {
    setClock('2026-11-07T16:17:00Z', 'Asia/Shanghai');
    h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule }) });
    const expectedSchedule = schedule.type === 'cron' ? { timezone: 'Asia/Shanghai', ...schedule } : schedule;
    expect(await call('generateFromPrompt', { prompt })).toEqual({ success: true, data: { schedule: expectedSchedule } });
    const req = h.chat.mock.calls[0][0] as { messages: Array<{ content: string }> };
    expect(req.messages[0].content).toContain('9am → 0 9 * * *');
    expect(req.messages[0].content).toContain('今晚8点半 → 20:30');
    expect(req.messages[0].content).toContain('错峰只适用于没有指定具体钟点的请求');
    expect(req.messages[0].content).toContain('"every" 间隔类型不受影响');
    expect(req.messages[0].content).not.toContain('除非用户明确要求整点');
  });
});


describe('generateFromPrompt recurring machine timezone', () => {
  afterEach(() => vi.unstubAllEnvs());

  describe.each(['America/Los_Angeles', 'Asia/Shanghai'])('host %s', (hostZone) => {
    beforeEach(() => vi.stubEnv('TZ', hostZone));

    it.each([undefined, '', '   ', 'Mars/Olympus', 123, null])('repairs invalid or omitted cron timezone %s', async (timezone) => {
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(hostZone);
      h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule: { type: 'cron', expression: '0 9 * * *', timezone } }) });
      expect(await call('generateFromPrompt', { prompt: 'every day at 9am summarize my unread mail into a short note' })).toEqual({
        success: true, data: { schedule: { type: 'cron', expression: '0 9 * * *', timezone: hostZone } },
      });
    });

    it.each(['Asia/Shanghai', 'America/New_York'])('preserves an explicitly named valid zone %s', async (timezone) => {
      const schedule = { type: 'cron', expression: '0 21 * * *', timezone };
      h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule }) });
      expect(await call('generateFromPrompt', { prompt: '每天北京时间晚上9点提醒我备份照片' })).toEqual({ success: true, data: { schedule } });
    });

    it('the model prompt defaults to the same host anchor, with no Shanghai pin', async () => {
      await call('generateFromPrompt', { prompt: '每周一早上9点把上周的销售表整理成周报' });
      const req = h.chat.mock.calls[0][0] as { messages: Array<{ content: string }> };
      const system = req.messages[0].content;
      expect(system).toContain(hostZone);
      expect(system.split('【当前时间】')[0]).not.toContain('Asia/Shanghai');
      expect(system).toContain('timezone 默认使用当前时间锚点中的 IANA 时区');
      expect(system).toContain('只有用户明确指定其他时区');
    });

    it.each([
      { type: 'every', interval: 1, unit: 'days' },
      { type: 'event', source: 'channel', eventName: 'message' },
    ])('leaves $type schedules unchanged', async (schedule) => {
      h.chat.mockResolvedValueOnce({ content: JSON.stringify({ schedule }) });
      expect(await call('generateFromPrompt', { prompt: '整理邮件' })).toEqual({ success: true, data: { schedule } });
    });
  });
});

describe('generateFromPrompt event limits in the generation prompt', () => {
  it('channel and mail bullets teach prefilter + maxRunsPerHour with the constants range', async () => {
    h.chat.mockResolvedValueOnce({ content: '{"name":"x"}' });
    await call('generateFromPrompt', { prompt: '盯着发布群，只处理催款的，每小时最多 10 次' });
    const system = (h.chat.mock.calls.at(-1)?.[0] as { messages: Array<{ content: string }> }).messages[0].content;
    const channel = system.split('\n').find((line) => line.startsWith('- 事件监听'))!;
    const mail = system.split('\n').find((line) => line.startsWith('- 邮件监听'))!;
    for (const line of [channel, mail]) {
      expect(line).toContain('"prefilter"');
      expect(line).toContain('"maxRunsPerHour"');
      expect(line).toContain(`${CRON_EVENT_TRIGGER.MIN_MAX_RUNS_PER_HOUR}-${CRON_EVENT_TRIGGER.MAX_MAX_RUNS_PER_HOUR}`);
      expect(line).toContain(String(CRON_EVENT_TRIGGER.MAX_PREFILTER_CHARS));
    }
  });
});

describe('registerCronHandlers job catalog change broadcast (R3)', () => {
  it('forwards CronService.onJobsChanged to CRON_JOBS_CHANGED without duplicate subscriptions across re-registration', () => {
    expect(h.jobsChangedListeners.size).toBe(1);
    h.broadcastToRenderer.mockClear();

    for (const listener of h.jobsChangedListeners) listener();
    expect(h.broadcastToRenderer).toHaveBeenCalledTimes(1);
    expect(h.broadcastToRenderer).toHaveBeenCalledWith(IPC_CHANNELS.CRON_JOBS_CHANGED, undefined);

    // Re-registering cleans up the previous listener so catalog changes broadcast once.
    registerCronHandlers();
    expect(h.jobsChangedListeners.size).toBe(1);
    h.broadcastToRenderer.mockClear();
    for (const listener of h.jobsChangedListeners) listener();
    expect(h.broadcastToRenderer).toHaveBeenCalledTimes(1);
  });
});
