import { UNATTENDED_TRUST_NOTICE } from '../../../src/shared/unattendedTrust';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentAction,
  CronExecutionTrigger,
  CronJobAction,
  CronJobDefinition,
} from '../../../src/shared/contract/cron';
import { CRON_AGENT_SNAPSHOT, EXTERNAL_WATCH } from '../../../src/shared/constants';
import { shouldDeliverAgentEvent } from '../../../src/host/protocol/events/eventFilter';
import { recordScopedCost } from '../../../src/host/services/core/scopedCostLimit';

const dbState = vi.hoisted(() => ({
  savedRows: [] as unknown[][],
}));

const automationState = vi.hoisted(() => ({
  upsert: vi.fn(),
}));

const agentState = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  getMessages: vi.fn(),
  setExecutionTopology: vi.fn(),
  setWorkingDirectory: vi.fn(),
  cleanup: vi.fn(),
  releaseSettledSession: vi.fn(),
  createSession: vi.fn(),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      prepare: () => ({
        run: (...args: unknown[]) => {
          dbState.savedRows.push(args);
          return { changes: 1, lastInsertRowid: 0 };
        },
      }),
    }),
  }),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => automationState,
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => ({
      model: {
        provider: 'openai',
        model: 'gpt-test',
        temperature: 0.2,
      },
    }),
  }),
  getSessionManager: () => ({
    getCurrentSessionId: () => null,
    getSession: vi.fn(async () => null),
    createSession: agentState.createSession,
  }),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => ({
      sendMessage: agentState.sendMessage,
      getMessages: agentState.getMessages,
      setExecutionTopology: agentState.setExecutionTopology,
    }),
    setWorkingDirectory: agentState.setWorkingDirectory,
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: agentState.releaseSettledSession,
    cleanup: agentState.cleanup,
  }),
}));

import { CronService } from '../../../src/host/cron/cronService';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { permissionDenialError } from '../../../src/host/tools/toolPermissionClassification';
import { AgentFailureCode } from '../../../src/shared/contract';
import {
  buildCronAgentPrompt,
  CRON_NO_WORKING_FOLDER_NOTICE,
  CRON_NO_WORKING_FOLDER_NOTICE_EN,
  CRON_WORKING_FOLDER_NOTICE,
  CRON_WORKING_FOLDER_NOTICE_EN,
} from '../../../src/host/cron/cronAgentPrompt';
import { isIncompleteCronResult } from '../../../src/shared/cronRunDigest';
import { stripCronPromptDecoration } from '../../../src/shared/cronRunMessage';

interface CronServiceHarness {
  jobs: Map<string, { definition: CronJobDefinition }>;
  executeAction(
    definition: CronJobDefinition,
    action: CronJobAction,
    timeout?: number,
    executionId?: string,
    eventPayloadBlock?: string,
    eventTrigger?: CronExecutionTrigger,
  ): Promise<unknown>;
}

function makeDefinition(context?: Record<string, unknown>): CronJobDefinition {
  const action: AgentAction = {
    type: 'agent',
    agentType: 'default',
    prompt: '检查网页',
    ...(context ? { context } : {}),
  };
  return {
    id: 'job-agent-snapshot',
    runsOn: 'local',
    name: '网页更新提醒',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 1, unit: 'days' },
    action,
    enabled: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

function assistantMessage(content: string) {
  return {
    id: 'assistant-final',
    role: 'assistant' as const,
    content,
    timestamp: 2,
  };
}

async function runAgentAction(
  context: Record<string, unknown> | undefined,
  finalAssistantText: string,
) {
  const service = new CronService();
  const definition = makeDefinition(context);
  const harness = service as unknown as CronServiceHarness;
  harness.jobs.set(definition.id, { definition });
  agentState.getMessages.mockReturnValue([assistantMessage(finalAssistantText)]);
  const updateJob = vi.spyOn(service, 'updateJob');

  const result = await harness.executeAction(definition, definition.action, undefined, 'execution-1');

  return { service, definition, updateJob, result };
}

beforeEach(() => {
  vi.clearAllMocks();
  dbState.savedRows = [];
  agentState.sendMessage.mockResolvedValue('agent-result');
  agentState.getMessages.mockReturnValue([]);
  agentState.createSession.mockResolvedValue({
    id: 'cron-session-1',
    workingDirectory: undefined,
  });
});

describe('CronService task working folder instructions', () => {
  const folder = '/tmp/project-notes';

  it.each([
    { prompt: '汇总项目笔记', notice: CRON_WORKING_FOLDER_NOTICE, summary: '已汇总项目笔记。', notDone: false },
    { prompt: 'Summarize the project notes', notice: CRON_WORKING_FOLDER_NOTICE_EN, summary: 'Summarized the notes.', notDone: false },
    { prompt: '核对项目清单', notice: CRON_WORKING_FOLDER_NOTICE, summary: '缺少必要的清单。\noutcome: not_done', notDone: true },
  ])('keeps the task and outcome with the selected folder notice for $prompt', async ({ prompt, notice, summary, notDone }) => {
    const harness = new CronService() as unknown as CronServiceHarness;
    const definition = makeDefinition();
    if (definition.action.type !== 'agent') throw new Error('Expected agent');
    definition.action.prompt = prompt;
    definition.metadata = { workingDirectory: folder };
    agentState.createSession.mockResolvedValue({ id: 'cron-session-1', workingDirectory: folder });
    agentState.getMessages.mockReturnValue([assistantMessage(`<cron_summary>\n${summary}\n</cron_summary>`)]);

    const result = await harness.executeAction(definition, definition.action);
    const [sentPrompt, , options] = agentState.sendMessage.mock.calls[0];
    expect(options.systemInstructions).toEqual([UNATTENDED_TRUST_NOTICE, notice]);
    expect(stripCronPromptDecoration(sentPrompt)).toBe(prompt);
    expect(result).toMatchObject({ sessionId: 'cron-session-1', digest: { summary: summary.split('\n')[0] } });
    expect(isIncompleteCronResult(result)).toBe(notDone);
  });

  it.each([
    { kind: 'no folder', task: undefined, session: undefined },
    { kind: 'inherited folder', task: undefined, session: folder },
    { kind: 'empty folder', task: '', session: '' },
    { kind: 'mismatched folder', task: folder, session: '/tmp/other' },
    { kind: 'heartbeat', task: folder, session: folder },
    { kind: 'mail forward', task: folder, session: folder },
  ])('omits the selected folder notice for $kind', async ({ kind, task, session }) => {
    const harness = new CronService() as unknown as CronServiceHarness;
    const definition = makeDefinition(kind === 'heartbeat' ? { heartbeatTask: true } : undefined);
    if (task !== undefined) definition.metadata = { workingDirectory: task };
    agentState.createSession.mockResolvedValue({ id: 'cron-session-1', workingDirectory: session });
    const trigger: CronExecutionTrigger | undefined = kind === 'mail forward'
      ? { kind: 'event', source: 'connector', connector: 'mailbox', mailForward: { title: 'Notes', workingDirectory: folder } }
      : undefined;

    await harness.executeAction(definition, definition.action, undefined, undefined, undefined, trigger);
    expect(agentState.sendMessage.mock.calls[0][2].systemInstructions).toEqual(
      session ? [UNATTENDED_TRUST_NOTICE] : [UNATTENDED_TRUST_NOTICE, CRON_NO_WORKING_FOLDER_NOTICE],
    );
  });
});

describe('CronService agent run snapshot wiring', () => {
  it('layers the per-job run budget over the unattended pool and reports an English error', async () => {
    const service = new CronService();
    const definition = { ...makeDefinition(), maxRunBudget: 0.01 };
    const harness = service as unknown as CronServiceHarness;
    harness.jobs.set(definition.id, { definition });
    agentState.sendMessage.mockImplementation(async () => {
      recordScopedCost(0.02);
      return 'unreachable';
    });

    await expect(
      harness.executeAction(definition, definition.action, undefined, 'execution-budget'),
    ).rejects.toThrow('Cron job run exceeded its $0.01 budget limit (spent $0.0200).');
    expect(agentState.releaseSettledSession).toHaveBeenCalledWith('cron-session-1');
  });

  it('passes task personal opt-ins into runtime scope and removes the default personal-source denial', async () => {
    const service = new CronService();
    const harness = service as unknown as CronServiceHarness;
    const definition = makeDefinition();
    if (definition.action.type !== 'agent') throw new Error('Expected agent');
    definition.action.allowedPersonalSkillIds = [' wechat-local-query ', 'wechat-local-query'];
    await harness.executeAction(definition, definition.action);
    expect(agentState.sendMessage.mock.calls[0][2].toolScope).toEqual({ optInPersonalSkillIds: ['wechat-local-query'] });
    expect(agentState.sendMessage.mock.calls[0][0]).not.toContain('默认不读个人聊天记录');
    expect(agentState.sendMessage.mock.calls[0][2].systemInstructions).toContain(UNATTENDED_TRUST_NOTICE);
  });

  it('运行会话没有工作文件夹时追加「未选择工作文件夹」系统提示；有文件夹则不追加', async () => {
    const service = new CronService();
    const harness = service as unknown as CronServiceHarness;
    const definition = makeDefinition();
    if (definition.action.type !== 'agent') throw new Error('Expected agent');
    await harness.executeAction(definition, definition.action);
    expect(agentState.sendMessage.mock.calls[0][2].systemInstructions).toContain(CRON_NO_WORKING_FOLDER_NOTICE);

    agentState.sendMessage.mockClear();
    agentState.createSession.mockResolvedValue({ id: 'cron-session-2', workingDirectory: '/Users/me/notes' });
    await harness.executeAction(definition, definition.action);
    expect(agentState.sendMessage.mock.calls[0][2].systemInstructions).toEqual([UNATTENDED_TRUST_NOTICE]);
  });

  it('an English task without a working folder gets the English notice that names the reply language', async () => {
    const service = new CronService();
    const harness = service as unknown as CronServiceHarness;
    const definition = makeDefinition();
    if (definition.action.type !== 'agent') throw new Error('Expected agent');
    definition.action.prompt = 'Every Friday evening, turn the to-dos I noted this week into a weekly report and save it as out/weekly-report.md.';
    await harness.executeAction(definition, definition.action);
    const [sentPrompt, , options] = agentState.sendMessage.mock.calls[0];
    expect(options.systemInstructions).toEqual([UNATTENDED_TRUST_NOTICE, CRON_NO_WORKING_FOLDER_NOTICE_EN]);
    expect(CRON_NO_WORKING_FOLDER_NOTICE_EN).toContain('Reply in English');
    expect(CRON_NO_WORKING_FOLDER_NOTICE_EN).not.toMatch(/[一-鿿]/);
    expect(sentPrompt).toContain('Write the summary, including any reason the task was not done, in English.');
  });

  it('subscribes unattended cron and heartbeat runs without streaming deltas', async () => {
    await runAgentAction({ heartbeatTask: true }, 'heartbeat done');

    const [, , options] = agentState.sendMessage.mock.calls[0] as [string, unknown, {
      eventFilter?: import('../../../src/host/protocol/events/eventFilter').AgentEventFilter;
    }];
    expect(shouldDeliverAgentEvent('message_delta', options.eventFilter)).toBe(false);
    expect(shouldDeliverAgentEvent('stream_chunk', options.eventFilter)).toBe(false);
    expect(shouldDeliverAgentEvent('permission_request', options.eventFilter)).toBe(true);
  });

  it('没开变化追踪的任务：不注入快照对比要求，但仍带当前时间锚点，也不落任何快照', async () => {
    const { service, definition, updateJob } = await runAgentAction(
      { heartbeatTask: true },
      '本次结果\n<cron_snapshot>就算吐了标记也不该被存</cron_snapshot>',
    );

    expect(agentState.sendMessage.mock.calls[0][2].systemInstructions).toContain(UNATTENDED_TRUST_NOTICE);
    expect(agentState.sendMessage.mock.calls[0][2].systemInstructions.join('\n')).toContain('不可逆动作必须走审批并停车等待');
    const [sentPrompt] = agentState.sendMessage.mock.calls[0] as [string, unknown, unknown];
    expect(sentPrompt).toContain('检查网页');
    expect(sentPrompt).toContain('【当前时间】'); // 时间锚点对所有 cron agent 任务都注入
    // P1b-v2：直接给算好的当天 epoch（10 位 Unix 秒），不让模型自己换算年份（dogfood 证明它算错）
    expect(sentPrompt).toContain('Unix 秒');
    expect(sentPrompt).toMatch(/今天本地 00:00 = \d{10}/);
    expect(sentPrompt).not.toContain('回复末尾请用 <cron_snapshot>'); // 未开追踪不要求吐快照
    expect(sentPrompt).not.toContain('<previous_snapshot>');
    expect(updateJob).not.toHaveBeenCalled();
    expect(service.getJob(definition.id)?.action).toMatchObject({
      type: 'agent',
      context: { heartbeatTask: true },
    });
  });

  it('开了追踪但还没有旧快照：首次也必须带上输出标记的要求和时间锚点', async () => {
    // 首次不给这句，模型不知道要吐标记，第一次必然拿不到快照，
    // 变化追踪就永远起不来（或被迫拿整段回答顶替）。
    await runAgentAction({ [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true }, '本次结果');

    const [sentPrompt] = agentState.sendMessage.mock.calls[0] as [string, unknown, unknown];
    expect(sentPrompt).toContain('检查网页');
    expect(sentPrompt).toContain('【当前时间】');
    expect(sentPrompt).toContain('回复末尾请用 <cron_snapshot>...</cron_snapshot> 包住本次需要记住的简短快照，供下次对比。');
    expect(sentPrompt).not.toContain('<previous_snapshot>'); // 首次无旧快照
  });

  it('N-UI-CRON-RUN-RECORD-CLEAR：模型收到的 prompt 逐字节等于 buildCronAgentPrompt 的产出；气泡只在渲染层切尾段', async () => {
    // 气泡「只显示任务」的实现是渲染层 stripCronPromptDecoration，host 侧发送内容
    // 必须一字不动。这里字节级钉住：从发出的 prompt 里取回它自己的时间锚点 Date，
    // 用同一个 now 重建期望值，逐字节相等（锚点 ms 精度随发送时刻，不能另取 now）。
    await runAgentAction(
      {
        [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
        [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '标题 A\n状态：开放',
      },
      '本次结果',
    );

    const [sentPrompt] = agentState.sendMessage.mock.calls[0] as [string, unknown, unknown];
    const anchorIso = /【当前时间】([^（]+)（UTC）/.exec(String(sentPrompt))?.[1];
    expect(anchorIso).toBeTruthy();
    const expected = buildCronAgentPrompt(
      '检查网页',
      '标题 A\n状态：开放',
      true,
      new Date(anchorIso!),
    );
    expect(sentPrompt).toBe(expected);
    // 展示层切完只剩任务原文——切掉的就是机器尾段整体。
    expect(stripCronPromptDecoration(String(sentPrompt))).toBe('检查网页');
  });

  it('开了追踪但模型没吐标记：不拿整段回答顶替', async () => {
    const { service, definition, updateJob } = await runAgentAction(
      { [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true },
      '我看了一下，页面内容大致是这样的……（一大段叙述）',
    );

    expect(updateJob).not.toHaveBeenCalled();
    const action = service.getJob(definition.id)?.action as AgentAction;
    expect(action.context?.[CRON_AGENT_SNAPSHOT.CONTEXT_KEY]).toBeUndefined();
  });

  it('有上次快照时才注入对比要求和快照标记格式', async () => {
    await runAgentAction(
      {
        [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
        [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '标题 A\n状态：开放',
      },
      '本次结果',
    );

    const [sentPrompt] = agentState.sendMessage.mock.calls[0] as [string, unknown, unknown];
    expect(sentPrompt).toContain('检查网页');
    expect(sentPrompt).toContain('【当前时间】');
    expect(sentPrompt).toContain('上次运行看到的快照：');
    expect(sentPrompt).toContain('<previous_snapshot>\n标题 A\n状态：开放\n</previous_snapshot>');
    expect(sentPrompt).toContain('请把上面的快照和本次看到的内容对比，这次只需要说明变化。');
    expect(sentPrompt).toContain('回复末尾请用 <cron_snapshot>...</cron_snapshot> 包住本次需要记住的简短快照，供下次对比。');
  });

  it('从最后一条 assistant 消息提取快照，经 updateJob 写回并在 releaseSettledSession 前完成', async () => {
    const { service, definition, updateJob } = await runAgentAction(
      { [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true },
      '标题从 A 改成 B。\n<cron_snapshot>\n标题 B\n状态：开放\n</cron_snapshot>',
    );

    expect(updateJob).toHaveBeenCalledWith(definition.id, {
      action: expect.objectContaining({
        type: 'agent',
        context: {
          [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
          [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '标题 B\n状态：开放',
        },
      }),
    });
    expect(service.getJob(definition.id)?.action).toMatchObject({
      type: 'agent',
      context: {
        [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '标题 B\n状态：开放',
      },
    });
    const persistedAction = JSON.parse(String(dbState.savedRows.at(-1)?.[5]));
    expect(persistedAction.context).toEqual({
      [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
      [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '标题 B\n状态：开放',
    });
    expect(updateJob.mock.invocationCallOrder[0]).toBeLessThan(
      agentState.releaseSettledSession.mock.invocationCallOrder[0],
    );
  });

  it('写回快照时保留 context 里的 heartbeat 和其他键', async () => {
    const { service, definition, updateJob } = await runAgentAction(
      { [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true, heartbeatTask: true, owner: 'ops' },
      '<cron_snapshot>页面版本 2</cron_snapshot>',
    );

    const expectedContext = {
      [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
      heartbeatTask: true,
      owner: 'ops',
      [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '页面版本 2',
    };
    expect(updateJob).toHaveBeenCalledWith(definition.id, {
      action: expect.objectContaining({ context: expectedContext }),
    });
    expect(service.getJob(definition.id)?.action).toMatchObject({
      type: 'agent',
      context: expectedContext,
    });
  });

  it('最终输出没有快照标记时保留上一次快照且不调用 updateJob', async () => {
    const previousContext = {
      [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
      heartbeatTask: true,
      [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '页面版本 1',
    };
    const { service, definition, updateJob } = await runAgentAction(
      previousContext,
      '页面没有变化。',
    );

    expect(updateJob).not.toHaveBeenCalled();
    expect(service.getJob(definition.id)?.action).toMatchObject({
      type: 'agent',
      context: previousContext,
    });
    expect(dbState.savedRows).toHaveLength(0);
  });

  it('超长快照按 UTF-8 字节安全截断到上限内并记录日志', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const oversizedSnapshot = '中'.repeat(CRON_AGENT_SNAPSHOT.MAX_BYTES);
    const { service, definition } = await runAgentAction(
      { [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true },
      `<cron_snapshot>${oversizedSnapshot}</cron_snapshot>`,
    );

    const action = service.getJob(definition.id)?.action as AgentAction;
    const storedSnapshot = action.context?.[CRON_AGENT_SNAPSHOT.CONTEXT_KEY];
    expect(typeof storedSnapshot).toBe('string');
    expect(Buffer.byteLength(storedSnapshot as string, 'utf8'))
      .toBeLessThanOrEqual(CRON_AGENT_SNAPSHOT.MAX_BYTES);
    expect(oversizedSnapshot.startsWith(storedSnapshot as string)).toBe(true);
    expect(storedSnapshot).not.toContain('\uFFFD');
    expect(warn).toHaveBeenCalledWith(
      `[CronService] Agent snapshot exceeded ${CRON_AGENT_SNAPSHOT.MAX_BYTES} UTF-8 bytes; truncated`,
    );
  });
});

describe('CronService external_event 无变化则安静门', () => {
  const watchContext = {
    [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
    [EXTERNAL_WATCH.CONTEXT_KEY]: { source: EXTERNAL_WATCH.SOURCE_CALENDAR, calendarId: 'cal-1' },
  };

  async function runAndGetResult(
    context: Record<string, unknown> | undefined,
    finalAssistantText: string,
  ): Promise<Record<string, unknown>> {
    const service = new CronService();
    const definition = makeDefinition(context);
    const harness = service as unknown as CronServiceHarness;
    harness.jobs.set(definition.id, { definition });
    agentState.getMessages.mockReturnValue([assistantMessage(finalAssistantText)]);
    const result = await harness.executeAction(definition, definition.action, undefined, 'exec-watch');
    return result as Record<string, unknown>;
  }

  it('监听任务无 <cron_alert>：结果整成 skipped，供 isSkippedResult 门挡住收件箱', async () => {
    const result = await runAndGetResult(
      watchContext,
      '本次无新增冲突。\n<cron_snapshot>冲突对：无</cron_snapshot>',
    );
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('no_new_event');
  });

  it('监听任务有 <cron_alert>：不 skipped，正常进待过目', async () => {
    const result = await runAndGetResult(
      watchContext,
      '<cron_alert>周会 15:00-16:00 与 评审 15:30-16:30 时间冲突</cron_alert>\n<cron_snapshot>冲突对：周会×评审</cron_snapshot>',
    );
    expect(result.skipped).toBeUndefined();
  });

  it('同时包含 snapshot、alert、summary 时保留原有 snapshot/alert 判据并附 digest', async () => {
    const { service, definition, result } = await runAgentAction(
      watchContext,
      '<cron_snapshot>冲突对：周会×评审</cron_snapshot>\n'
      + '<cron_alert>新增冲突：周会与评审</cron_alert>\n'
      + '<cron_summary>已完成检查。\nartifact: /tmp/report.md</cron_summary>',
    );

    expect((result as Record<string, unknown>).skipped).toBeUndefined();
    expect((result as Record<string, unknown>).digest).toEqual({
      summary: '已完成检查。',
      artifacts: ['/tmp/report.md'],
    });
    expect(service.getJob(definition.id)?.action).toMatchObject({
      type: 'agent',
      context: { [CRON_AGENT_SNAPSHOT.CONTEXT_KEY]: '冲突对：周会×评审' },
    });
  });

  it('普通 agent 任务即使无 alert 标记也永不被静音', async () => {
    const result = await runAndGetResult(
      { heartbeatTask: true },
      '这只是一次普通心跳，没有任何标记。',
    );
    expect(result.skipped).toBeUndefined();
  });
});


describe('executeCronAgentAction — declined scheduled step', () => {
  it.each([false, true])('includes the denial attribution sentence in agent prompts (snapshot=%s)', async (snapshot) => {
    const definition = makeDefinition(snapshot ? { [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true } : undefined);
    const host = { loadJob: () => definition, updateJob: vi.fn(), deliverCronResult: vi.fn(), recordSessionId: vi.fn() };
    await executeCronAgentAction(host, definition, definition.action as AgentAction, 'denied-run');
    const prompt = agentState.sendMessage.mock.calls[0][0];
    expect(prompt).toContain('the user clicked Deny on the approval card');
    expect(prompt).toContain('a timeout is an automatic denial');
    expect(prompt).toContain('never say nobody can confirm');
    expect(prompt).toContain('name the declined step');
    expect(prompt).toContain('explicitly say "you declined <step>" for a user denial');
    expect(prompt).toContain('nothing was done if no productive action succeeded');
  });

  it.each(['ListDirectory', 'Write'])('settles user denial followed by successful %s through the production entry', async (name) => {
    const definition = makeDefinition();
    const final = assistantMessage('<cron_summary>urgency: must_today\nYou declined moving downloaded files; nothing was moved.</cron_summary>');
    agentState.getMessages.mockReturnValue([
      { role: 'assistant', toolCalls: [{ id: 'denied', name: 'Bash', arguments: { command: 'mv Downloads/notes.txt Documents/' } }] },
      { role: 'tool', toolResults: [{ toolCallId: 'denied', success: false, metadata: {
        failureCode: AgentFailureCode.PermissionDenied, hostReason: permissionDenialError('Bash', 'user'),
      } }] },
      { role: 'assistant', toolCalls: [{ id: 'fallback', name, arguments: { path: 'Downloads' } }] },
      { role: 'tool', toolResults: [{ toolCallId: 'fallback', success: true, output: 'notes.txt' }] }, final,
    ]);
    const host = { loadJob: () => definition, updateJob: vi.fn(), deliverCronResult: vi.fn(), recordSessionId: vi.fn() };
    const result = await executeCronAgentAction(host, definition, definition.action as AgentAction, 'denied-run') as {
      permissionDenied?: { steps: Array<{ reason: string }> }; urgency: string;
    };
    if (name === 'ListDirectory') {
      expect(result.permissionDenied?.steps[0].reason).toBe('user');
      expect(result.urgency).toBe('fyi');
    } else {
      expect(result.permissionDenied).toBeUndefined();
      expect(result.urgency).toBe('must_today');
    }
    expect(agentState.releaseSettledSession).toHaveBeenCalledWith('cron-session-1');
  });
});
