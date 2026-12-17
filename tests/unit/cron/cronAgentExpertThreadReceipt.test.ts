import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobAction, CronJobDefinition, Message } from '../../../src/shared/contract';
import { isIncompleteCronResult, parseCronRunDigest } from '../../../src/shared/cronRunDigest';
import { parseUrgencyHeader } from '../../../src/shared/cronUrgency';
import { ProjectSourceTrustError } from '../../../src/host/services/project/projectSourceTrustError';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  expertThreadId: null as string | null,
  persistExpertMarker: true,
  assistantText: '今天巡检完成，重点结论是没有发现异常。',
  runError: null as Error | null,
  messages: null as Message[] | null,
  created: [] as Array<Record<string, unknown>>,
  receipts: [] as Array<{ sessionId: string; message: Message }>,
  broadcasts: [] as unknown[][],
}));

const sessionManager = vi.hoisted(() => ({
  getCurrentSessionId: vi.fn(() => 'foreground-session'),
  setCurrentSession: vi.fn(),
  getSession: vi.fn(async () => null),
  createSession: vi.fn(async (options: Record<string, unknown>) => {
    state.created.push(options);
    return {
      id: options.readOnly ? 'cron-session' : 'created-expert-thread',
      title: options.title as string,
      modelConfig: options.modelConfig,
      workingDirectory: options.workingDirectory,
      metadata: options.metadata,
      createdAt: 1,
      updatedAt: 1,
    };
  }),
  patchSessionMetadata: vi.fn(async () => {
    if (state.persistExpertMarker) state.expertThreadId = 'created-expert-thread';
    return state.persistExpertMarker;
  }),
  findLatestExpertThreadSession: vi.fn(async () => (
    state.expertThreadId ? { id: state.expertThreadId } : null
  )),
  addMessageToSession: vi.fn(async (sessionId: string, message: Message) => {
    state.receipts.push({ sessionId, message });
  }),
}));

const orchestrator = vi.hoisted(() => ({
  setExecutionTopology: vi.fn(),
  sendMessage: vi.fn(async () => {
    if (state.runError) throw state.runError;
    return { completed: true };
  }),
  getMessages: vi.fn((): Message[] => state.messages ?? [{
    id: 'assistant-final',
    role: 'assistant' as const,
    content: state.assistantText,
    timestamp: 1,
  }]),
}));

const taskManager = vi.hoisted(() => ({
  waitUntilReady: vi.fn(async () => true),
  getOrCreateCurrentOrchestrator: vi.fn(() => orchestrator),
  setWorkingDirectory: vi.fn(),
  whenAgentEventsSettled: async () => undefined,
  releaseSettledSession: vi.fn(),
  cleanup: vi.fn(),
  setCurrentSessionId: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => ({ model: { provider: 'openai', model: 'gpt-5.4' } }),
  }),
  getSessionManager: () => sessionManager,
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => sessionManager,
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => ({ model: { provider: 'openai', model: 'gpt-5.4' }, ui: { language: state.language } }),
    getApiKey: () => '',
  }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => null,
  }),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => taskManager,
}));

vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async (roleId?: string) => roleId
    ? { mode: 'normal', agentOverrideId: roleId, turnSystemContext: ['role context'] }
    : undefined,
}));

vi.mock('../../../src/host/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform')>(),
  broadcastToRenderer: (...args: unknown[]) => state.broadcasts.push(args),
}));

vi.mock('../../../src/host/services/surfaceExecution/UserBrowserLinkService', () => ({
  getUserBrowserLinkService: () => ({ end: vi.fn(async () => undefined) }),
}));

vi.mock('../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter', () => ({
  getManagedBrowserProviderAdapter: () => ({
    activateConversationResumeState: vi.fn(),
    clearConversationResumeState: vi.fn(async () => undefined),
  }),
}));

import { CronService } from '../../../src/host/cron/cronService';
import { appendCronAgentExpertThreadReceipt } from '../../../src/host/cron/cronAgentExpertThreadReceipt';

function agentJob(roleId?: string): CronJobDefinition {
  return {
    id: 'job-daily-review',
    name: '每日项目巡检',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'Asia/Shanghai' },
    action: {
      type: 'agent',
      agentType: 'default',
      prompt: '巡检项目并汇报结论',
      roleId,
    },
    enabled: true,
    runsOn: 'local',
    createdAt: 1,
    updatedAt: 1,
  };
}

async function executeAgentAction(definition: CronJobDefinition) {
  return (new CronService() as unknown as {
    executeAction: (
      definition: CronJobDefinition,
      action: CronJobAction,
      timeout?: number,
      executionId?: string,
    ) => Promise<unknown>;
  }).executeAction(definition, definition.action, undefined, 'execution-1');
}

beforeEach(() => {
  state.language = 'zh';
  state.expertThreadId = null;
  state.persistExpertMarker = true;
  state.assistantText = '今天巡检完成，重点结论是没有发现异常。';
  state.runError = null;
  state.messages = null;
  state.created = [];
  state.receipts = [];
  state.broadcasts = [];
  vi.clearAllMocks();
});

describe('named cron agent expert-thread receipt', () => {
  it('appends a successful receipt to the existing expert thread and points to the independent cron session', async () => {
    state.expertThreadId = 'existing-expert-thread';

    await expect(executeAgentAction(agentJob('牧之'))).resolves.toMatchObject({
      sessionId: 'cron-session',
    });

    expect(state.created).toHaveLength(1);
    expect(state.created[0]).toMatchObject({ readOnly: true, type: 'schedule' });
    expect(sessionManager.findLatestExpertThreadSession).toHaveBeenCalledOnce();
    expect(state.receipts).toHaveLength(1);
    expect(state.receipts[0]).toMatchObject({
      sessionId: 'existing-expert-thread',
      message: {
        id: 'cron-expert-receipt:execution-1',
        role: 'assistant',
        source: 'automation',
        content: expect.stringMatching(/每日项目巡检[\s\S]*结果：成功[\s\S]*没有发现异常[\s\S]*neo:\/\/thread\/cron-session/),
        metadata: {
          automation: {
            event: 'completed',
            resultSessionId: 'cron-session',
            sourceSessionId: 'existing-expert-thread',
          },
        },
      },
    });
    expect(state.broadcasts).toHaveLength(1);
  });

  it('creates one marked, non-activating expert thread when none exists, then writes the receipt there', async () => {
    await executeAgentAction(agentJob('牧之'));

    expect(state.created).toHaveLength(2);
    expect(state.created[1]).toMatchObject({
      title: '牧之',
      workingDirectory: undefined,
      useSettingsPermissionDefault: true,
    });
    expect(sessionManager.patchSessionMetadata).toHaveBeenCalledOnce();
    expect(sessionManager.patchSessionMetadata).toHaveBeenCalledWith('created-expert-thread', {
      expertThread: { roleId: '牧之', setAt: expect.any(Number) },
    });
    expect(sessionManager.findLatestExpertThreadSession).toHaveBeenCalledTimes(2);
    expect(state.receipts).toHaveLength(1);
    expect(state.receipts[0].sessionId).toBe('created-expert-thread');
    expect(sessionManager.setCurrentSession).not.toHaveBeenCalled();
    expect(taskManager.setCurrentSessionId).not.toHaveBeenCalled();
  });

  it('writes a failed receipt with the partial assistant conclusion, then preserves the cron failure', async () => {
    state.expertThreadId = 'existing-expert-thread';
    state.assistantText = '已经检查到第二步，发现依赖服务不可用。';
    state.runError = new Error('provider unavailable');

    await expect(executeAgentAction(agentJob('牧之'))).rejects.toThrow('provider unavailable');

    expect(state.receipts).toHaveLength(1);
    expect(state.receipts[0].message.content).toMatch(/结果：失败（provider unavailable）/);
    expect(state.receipts[0].message.content).toContain('发现依赖服务不可用');
    expect(state.receipts[0].message.metadata?.automation).toMatchObject({
      event: 'failed',
      status: 'failed',
      resultSessionId: 'cron-session',
    });
  });

  it('trust failure receipt names only the folder, never the English sentence or absolute path', async () => {
    state.expertThreadId = 'existing-expert-thread';
    state.assistantText = '';
    state.runError = new ProjectSourceTrustError('identity_changed', '/Users/someone/work/notes-proj');

    await expect(executeAgentAction(agentJob('牧之'))).rejects.toBeInstanceOf(ProjectSourceTrustError);

    const content = state.receipts[0].message.content;
    expect(content).toContain('结果：失败（项目文件夹“notes-proj”需要重新确认）。');
    expect(content).not.toContain('/Users/');
    expect(content).not.toContain('Project Source');
  });

  function receiptSummary(content: string): string {
    return content.split('这次的结论：\n')[1].split('\n\n[查看')[0];
  }

  async function writeReceipt(
    finalAssistantText: string,
    executionId: string,
    overrides: Partial<Parameters<typeof appendCronAgentExpertThreadReceipt>[0]> = {},
  ): Promise<string> {
    state.expertThreadId = 'existing-expert-thread';
    await appendCronAgentExpertThreadReceipt({
      definition: { id: 'job-daily-review', name: '每日项目巡检' },
      roleId: '牧之',
      cronSessionId: 'cron-session',
      executionId,
      startedAt: 1_700_000_000_000,
      succeeded: true,
      finalAssistantText,
      automationType: 'cron',
      ...overrides,
    });
    return state.receipts.at(-1)?.message.content ?? '';
  }

  describe('English UI', () => {
    const definition = { id: 'job-daily-review', name: 'Daily notes digest' };

    beforeEach(() => {
      state.language = 'en';
    });

    it.each([
      [true, undefined, 'Result: succeeded.'],
      [false, new Error('provider unavailable'), 'Result: failed (provider unavailable).'],
    ])('writes a Han-free receipt with English input (succeeded=%s)', async (succeeded, error, result) => {
      const conclusion = 'The notes are ready for review.';
      const content = await writeReceipt(conclusion, 'execution-en', { definition, succeeded, error });

      expect(content).not.toMatch(/\p{Script=Han}/u);
      expect(content).toBe([
        `Scheduled task “Daily notes digest” ran at ${new Date(1_700_000_000_000).toLocaleString('en-US')}.`,
        result,
        '',
        "This run's conclusion:",
        conclusion,
        '',
        '[See the full run](neo://thread/cron-session)',
      ].join('\n'));
    });

    it('preserves a Chinese task name and conclusion within the English shell', async () => {
      const name = '每日笔记摘要';
      const conclusion = '已经读完笔记。\n\n设计评审改到周五。';
      const content = await writeReceipt(conclusion, 'execution-en-zh', { definition: { ...definition, name } });
      const [firstLine, result, , heading, ...body] = content.split('\n');
      const link = body.at(-1);

      expect([firstLine.replace(name, ''), result, heading, link].join('\n')).not.toMatch(/\p{Script=Han}/u);
      expect(firstLine).toContain(`“${name}”`);
      expect(body.slice(0, -2).join('\n')).toBe(conclusion);
    });

    it('localizes the project trust failure and omits the path', async () => {
      const content = await writeReceipt('', 'execution-en-trust', {
        definition,
        succeeded: false,
        error: new ProjectSourceTrustError('identity_changed', '/workspace/notes-proj'),
      });

      expect(content).toContain('Result: failed (The project folder “notes-proj” needs to be re-confirmed).');
      expect(content).not.toContain('/workspace/');
      expect(content).toContain('This run failed before leaving a readable conclusion.');
    });

    it.each([
      [true, 'Result: succeeded.', 'This run produced no readable conclusion.'],
      [false, 'Result: failed.', 'This run failed before leaving a readable conclusion.'],
    ])('uses the English fallback for an empty conclusion (succeeded=%s)', async (succeeded, result, fallback) => {
      const content = await writeReceipt('', 'execution-en-empty', { definition, succeeded });

      expect(content.split('\n')[1]).toBe(result);
      expect(content.split('\n')[4]).toBe(fallback);
    });
  });

  it('appendCronAgentExpertThreadReceipt keeps a 3000-char conclusion', async () => {
    const conclusion = '结'.repeat(3_000);
    const content = await writeReceipt(conclusion, 'execution-3000');
    expect(receiptSummary(content)).toBe(conclusion);
    expect(content).toContain('[查看这次运行的全过程](neo://thread/cron-session)');
  });

  it('appendCronAgentExpertThreadReceipt cuts a 5000-char conclusion at 4000 and keeps the full-run link', async () => {
    const content = await writeReceipt(`${'结'.repeat(5_000)}尾部不应保留`, 'execution-5000');
    const summary = receiptSummary(content);
    expect(Array.from(summary)).toHaveLength(4_001);
    expect(summary).toMatch(/结…$/);
    expect(summary).not.toContain('尾部不应保留');
    expect(content).toContain('[查看这次运行的全过程](neo://thread/cron-session)');
  });

  it('saves only readable prose and a labelled run link while the raw reply still parses', async () => {
    const raw = [
      '巡检完成。',
      '<cron_summary>',
      'urgency: can_wait',
      '今天没有发现异常。',
      'artifact: reports/daily.md',
      '</cron_summary>',
    ].join('\n');
    const content = await writeReceipt(raw, 'execution-summary');
    expect(receiptSummary(content)).toBe('巡检完成。\n\n今天没有发现异常。');
    expect(content).toContain('[查看这次运行的全过程](neo://thread/cron-session)');
    expect(content.replace('neo://thread/cron-session', '')).not.toContain('cron-session');

    const digest = parseCronRunDigest(raw);
    expect(digest).toEqual({
      summary: 'urgency: can_wait\n今天没有发现异常。',
      artifacts: ['reports/daily.md'],
    });
    expect(parseUrgencyHeader(digest.summary ?? '')).toMatchObject({ urgency: 'can_wait' });
  });

  it('uses the existing fallback when the summary contains only machine metadata', async () => {
    const content = await writeReceipt('<cron_summary>\nurgency: can_wait\n</cron_summary>', 'execution-metadata');
    expect(receiptSummary(content)).toBe('这次运行没有生成可读结论。');
  });

  it('does not query, create, or write an expert thread for an agent cron without roleId', async () => {
    await executeAgentAction(agentJob());

    expect(state.created).toHaveLength(1);
    expect(sessionManager.findLatestExpertThreadSession).not.toHaveBeenCalled();
    expect(sessionManager.patchSessionMetadata).not.toHaveBeenCalled();
    expect(sessionManager.addMessageToSession).not.toHaveBeenCalled();
  });

  it('warns when a new thread marker is not queryable without losing the successful cron result', async () => {
    state.persistExpertMarker = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(executeAgentAction(agentJob('牧之'))).resolves.toMatchObject({
      sessionId: 'cron-session',
    });

    expect(state.receipts).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to append named-agent cron receipt; cron result preserved'),
      expect.any(Error),
    );
    warn.mockRestore();
  });
});

// FB-5396：五次 429 后 sendMessage 正常返回、正文为空，运行仍记完成并弹「任务完成」。
describe('a run that ends with no reply and no change', () => {
  const user: Message = { id: 'u', role: 'user', content: '巡检项目并汇报结论', timestamp: 1 };
  const reply = (content: string, metadata?: Message['metadata']): Message =>
    ({ id: `a-${content.length}-${metadata ? 'card' : ''}`, role: 'assistant', content, timestamp: 4, ...(metadata ? { metadata } : {}) });
  const step = (name: string, success = true, metadata?: Record<string, unknown>): Message[] => [
    { id: `call-${name}`, role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: name, name, arguments: {} }] },
    { id: `result-${name}`, role: 'tool', content: '', timestamp: 3, toolResults: [{ toolCallId: name, success, ...(success ? { output: 'ok' } : { error: 'disk full' }), ...(metadata ? { metadata } : {}) }] },
  ];
  const card = reply('', { envAssist: { id: 'calendar' } } as unknown as Message['metadata']);

  it.each([
    ['the model only returned errors', [user, reply('')]],
    ['it stopped at an access card after reading', [user, ...step('reminders'), card]],
    ['its only write failed', [user, ...step('Write', false), reply('')]],
  ])('is not done when %s', async (_label, messages) => {
    state.expertThreadId = 'existing-expert-thread';
    state.messages = messages;

    const result = await executeAgentAction(agentJob('牧之'));

    expect(isIncompleteCronResult(result)).toBe(true);
    expect(state.receipts[0].message.content).toContain('结果：失败。');
    expect(state.receipts[0].message.metadata?.automation).toMatchObject({ event: 'failed', status: 'failed' });
    expect(orchestrator.sendMessage).toHaveBeenCalledOnce();
  });

  it.each([
    ['keeps', '', { at: expect.any(Number), reason: 'agent run ended without any reply or change' }],
    ['clears', '已刷新', undefined],
  ])('%s the failed mark of a standing refresh when the reply is "%s"', async (_label, content, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'cron-refresh-no-result-'));
    const path = join(dir, 'board.json');
    writeFileSync(path, '{}');
    const job = agentJob();
    job.metadata = { artifactRefresh: { path, instruction: 'refresh', cadence: 'daily', lastRefreshFailed: { at: 1, reason: 'old' } } };
    const updateJob = vi.spyOn(CronService.prototype, 'updateJob').mockResolvedValue(null as never);
    state.messages = [user, reply(content)];
    try {
      await executeAgentAction(job);
      const [, updates] = updateJob.mock.calls[0];
      expect((updates.metadata?.artifactRefresh as { lastRefreshFailed?: unknown }).lastRefreshFailed).toEqual(expected);
    } finally {
      updateJob.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['puts the file back when a command wrote it and then failed', step('Bash', false), '{"v":1}'],
    ['puts the file back when a command never reported back', step('Bash').slice(0, 1), '{"v":1}'],
    ['leaves an outside edit when the run only read', step('Read'), '{"v":2}'],
    ['leaves an outside edit when only a web lookup failed', step('WebFetch', false), '{"v":2}'],
    ['leaves an outside edit when only reading a document failed', step('ReadDocument', false), '{"v":2}'],
    ['leaves an outside edit when the only command was not approved', step('Bash', false, { failureCode: 'permission-denied' }), '{"v":2}'],
  ])('after an empty standing refresh %s', async (_label, steps, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'cron-refresh-no-result-'));
    const path = join(dir, 'board.json');
    writeFileSync(path, '{"v":1}');
    const job = agentJob();
    job.metadata = { artifactRefresh: { path, instruction: 'refresh', cadence: 'daily' } };
    const updateJob = vi.spyOn(CronService.prototype, 'updateJob').mockResolvedValue(null as never);
    state.messages = [user, ...steps, reply('')];
    orchestrator.sendMessage.mockImplementationOnce(async () => { writeFileSync(path, '{"v":2}'); });
    try {
      await executeAgentAction(job);
      expect(readFileSync(path, 'utf-8')).toBe(expected);
    } finally {
      updateJob.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['it replied', [user, reply('没有更新')]],
    ['it replied and an access card followed', [user, reply('今天没有冲突'), card]],
    ['it made a change without a closing line', [user, ...step('Write'), reply('')]],
    ['a write failed but the reply explains it', [user, ...step('Write', false), reply('文件早已存在，内容正确')]],
  ])('keeps its verdict when %s', async (_label, messages) => {
    state.expertThreadId = 'existing-expert-thread';
    state.messages = messages;

    expect(isIncompleteCronResult(await executeAgentAction(agentJob('牧之')))).toBe(false);
    expect(state.receipts[0].message.content).toContain('结果：成功');
  });
});
