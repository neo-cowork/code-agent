import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/tools/protocolRegistry', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/tools/protocolRegistry')>(
    '../../../src/host/tools/protocolRegistry',
  );
    return {
      ...actual,
      isProtocolToolName: (name: string) =>
        name === 'Browser'
        || name === 'computer_use'
        || name === 'workflow'
        || name === 'workflow_orchestrate'
        || name === 'MCPUnified'
        || actual.isProtocolToolName(name),
    };
  });

import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ToolModule, ToolSchema } from '../../../src/host/protocol/tools';
import {
  getDeferredToolsToPreloadForTurn,
  preloadDeferredToolsForTurn,
} from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { needsArtifactTaskBrief } from '../../../src/host/prompts/builder';
import { interpolate } from '../../../src/renderer/i18n/interpolate';
import { expertEn, expertZh } from '../../../src/renderer/i18n/expert';
import { getToolSearchService, resetToolSearchService } from '../../../src/host/services/toolSearch';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getLoadedDeferredToolDefinitions } from '../../../src/host/tools/dispatch/toolDefinitions';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { getTextForegroundToolNames } from '../../../src/host/tools/protocolRegistry';
import { getSessionCommandCenterTurnRulesForPrompt, getTextForegroundToolNamesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { isToolDeniedByRunPolicy } from '../../../src/host/tools/runToolPolicy';

const preloadLogger = vi.hoisted(() => ({ warn: vi.fn(), debug: vi.fn() }));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: preloadLogger.debug,
    info: vi.fn(),
    warn: preloadLogger.warn,
    error: vi.fn(),
  }),
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

function runtime(
  overrides: Partial<Pick<RuntimeContext, 'enableToolDeferredLoading' | 'executionIntent' | 'messages' | 'turn' | 'deniedToolNames' | 'allowedToolNames' | 'toolScope'>>,
): Pick<RuntimeContext, 'enableToolDeferredLoading' | 'executionIntent' | 'messages' | 'turn' | 'deniedToolNames' | 'allowedToolNames' | 'toolScope'> {
  return {
    enableToolDeferredLoading: true,
    executionIntent: undefined,
    messages: [],
    turn: TurnState.forTest(),
    ...overrides,
  };
}

function registerProtocolToolForPreload(name: 'Browser' | 'computer_use' | 'workflow' | 'workflow_orchestrate' | 'MCPUnified'): void {
  const schema: ToolSchema = {
    name,
    description: `${name} test schema`,
    outputSchema: { type: 'string' },
    inputSchema: {
      type: 'object',
      properties: {},
    },
    category: name === 'workflow' || name === 'workflow_orchestrate'
      ? 'multiagent'
      : name === 'MCPUnified'
        ? 'mcp'
        : 'vision',
    permissionLevel: 'execute',
    readOnly: false,
  };
  const module: ToolModule = {
    schema,
    createHandler: () => ({
      schema,
      async execute() {
        return { ok: true, output: null };
      },
    }),
  };
  getProtocolRegistry().register(schema, async () => module);
}

describe('deferred tool preload', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    preloadLogger.warn.mockClear();
    preloadLogger.debug.mockClear();
    resetProtocolRegistry();
    registerProtocolToolForPreload('Browser');
    registerProtocolToolForPreload('computer_use');
    registerProtocolToolForPreload('workflow');
    registerProtocolToolForPreload('workflow_orchestrate');
    registerProtocolToolForPreload('MCPUnified');
    resetToolSearchService();
  });

  it('warns once per turn for an allowlisted preload failure and keeps retrying', () => {
    const error = new Error('tool registry unavailable');
    const select = vi.spyOn(getToolSearchService(), 'selectTool').mockImplementation(() => { throw error; });
    const ctx = runtime({ allowedToolNames: ['Browser'] });
    preloadLogger.debug.mockClear();

    expect(preloadDeferredToolsForTurn(ctx)).toEqual([]);
    expect(preloadDeferredToolsForTurn(ctx)).toEqual([]);
    expect(select).toHaveBeenCalledTimes(2);
    expect(preloadLogger.warn).toHaveBeenCalledExactlyOnceWith(
      '[ContextAssembly] Allowlisted deferred tool preload failed',
      { toolName: 'Browser', cause: 'select_tool_failed', error: 'tool registry unavailable' },
    );
    expect(preloadLogger.debug).not.toHaveBeenCalled();

    ctx.turn.beginTurn('next-turn', 'iteration');
    preloadDeferredToolsForTurn(ctx);
    expect(preloadLogger.warn).toHaveBeenCalledTimes(2);
    ctx.turn.beginRun('next question');
    preloadDeferredToolsForTurn(ctx);
    expect(preloadLogger.warn).toHaveBeenCalledTimes(3);
  });

  it('keeps opportunistic preload failures at debug', () => {
    vi.spyOn(getToolSearchService(), 'selectTool').mockImplementation(() => { throw new Error('tool registry unavailable'); });
    expect(preloadDeferredToolsForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: 'Use browser automation', timestamp: 1 }],
    }))).toEqual([]);
    expect(preloadLogger.warn).not.toHaveBeenCalled();
    expect(preloadLogger.debug).toHaveBeenCalledWith(
      '[ContextAssembly] Deferred tool preload skipped',
      { toolName: 'Browser', cause: 'select_tool_failed', error: 'tool registry unavailable' },
    );
  });

  it('attributes a preloaded tool to the runtime session so that session can evict it', () => {
    const loaded = preloadDeferredToolsForTurn({
      ...runtime({
        messages: [{
          id: 'm1',
          role: 'user',
          content: '通过 computer use 打开记事本，记录会议内容',
          timestamp: 1,
        }],
      }),
      sessionId: 'session-preload',
    });

    expect(loaded).toEqual(['computer_use']);
    const service = getToolSearchService();
    for (let round = 0; round < 3; round += 1) service.beginRound('session-preload');
    expect(service.evictIdleDeferredToolsAtCompactionBoundary(3, 'session-preload')).toEqual(['computer_use']);
  });

  it('preloads computer_use for explicit computer use requests', () => {
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '通过 computer use 打开记事本，记录会议内容',
        timestamp: 1,
      }],
    }));

    expect(loaded).toEqual(['computer_use']);
    expect(getToolSearchService().isToolLoaded('computer_use')).toBe(true);
  });

  it.each([
    '帮我记录当前腾讯会议的内容',
    '请整理会议内容',
    '帮我记录当前会议',
  ])('preloads computer_use for desktop meeting context keywords: %s', (content) => {
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content,
        timestamp: 1,
      }],
    }));

    expect(loaded).toEqual(['computer_use']);
    expect(getToolSearchService().isToolLoaded('computer_use')).toBe(true);
  });

  it('preloads computer_use for English screenshot requests', () => {
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: 'Take a screenshot of the current screen and inspect it',
        timestamp: 1,
      }],
    }));

    expect(loaded).toEqual(['computer_use']);
    expect(getToolSearchService().isToolLoaded('computer_use')).toBe(true);
  });

  it('preloads Computer when Desktop workbench is selected', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      executionIntent: { browserSessionMode: 'desktop' },
      messages: [{
        id: 'm1',
        role: 'user',
        content: '帮我记录当前会议内容',
        timestamp: 1,
      }],
    }))).toEqual(['computer_use']);
  });

  it('preloads Browser and Computer for Managed workbench automation', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      executionIntent: { browserSessionMode: 'managed' },
      messages: [{
        id: 'm1',
        role: 'user',
        content: '打开网页并填写表单',
        timestamp: 1,
      }],
    }))).toEqual(['Browser', 'computer_use']);
  });

  it('keeps plain URL reading on the lightweight path', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '帮我总结这个 URL：https://example.com/article，提取主要链接',
        timestamp: 1,
      }],
    }))).toEqual([]);
  });

  it('preloads Browser for interactive web flows', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '打开这个网站，登录后填写表单并提交',
        timestamp: 1,
      }],
    }))).toEqual(['Browser']);
  });

  it('preloads workflow_orchestrate for explicit workflow tool requests', () => {
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '必须使用 workflow_orchestrate 派一个只读 reviewer 子阶段检查实现',
        timestamp: 1,
      }],
    }));

    expect(loaded).toEqual(['workflow_orchestrate']);
    expect(getToolSearchService().isToolLoaded('workflow_orchestrate')).toBe(true);
  });

  it.each([
    '以后每天只跟我说一次，别报天气',
    '少烦我',
    '别打扰我',
    '晚上十点后别打扰我',
    '不要打扰我',
    '你别来打扰我',
    '晚上别吵我',
    '十点以后不要打扰我',
    '不用再来打搅我',
    '请勿打扰我',
    '别打扰我休息',
    '别打扰我！',
    '看完“会议安排”后，晚上别打扰我。',
    '别打扰我，我在开会。',
    '提醒你：今晚别打扰我',
    '请翻译成英文：你好。晚上十点后别打扰我。',
    '请把下面两句话翻译成英文：早安。再见。晚上别打扰我。',
    '帮我写张便签，内容是：请敲门。晚上别打扰我。',
    '帮我写张便签：请敲门。晚上别打扰我。',
    '请把下面三句话翻译成英文：你好。我在开会。再见。晚上别打扰我。',
    '请把下面三句话分别翻译成英文：你好。我在开会。再见。晚上别打扰我。',
    '晚上十点到早上八点之间别打扰我。',
    'Please change this role proactivity to daily',
    'From now on only message me once a day and never bring up weather',
    'One message a day is enough',
    'Please send a new confirmation card to schedule one wake per day at 09:00 for the daily brief. Keep my other settings unchanged.',
    "Don't mention the weather again",
    'Stop bothering me so much',
    'Stop reaching out to me on your own',
  ])('preloads set_role_proactivity for role proactivity chat intent: %s', (content) => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
    }))).toContain('set_role_proactivity');
    expect(getTextForegroundToolNamesForPrompt(content)).toContain('set_role_proactivity');
  });

  it.each([
    '每天早上我都会看天气',
    '这份报告别打扰到客户',
    '别打扰我妈休息',
    '请把“别打扰我！”翻译成英文',
    '请把“别打扰我，我在开会。”翻译成英文',
    '请翻译成英文：别打扰我！',
    '请把下面两句话翻译成英文：我在开会。别打扰我。',
    '帮我写张便签，内容是：别打扰我。',
    '帮我写张便签：别打扰我。',
    '请把下面三句话翻译成英文：你好。我在开会。别打扰我。',
    '请把下面三句话分别翻译成英文：你好。我在开会。别打扰我。',
    '请翻译以下4句话: 早安！你好。我在开会。别吵我。',
    '写张纸条: 不要打搅我。',
    '帮我翻译一下 别打扰我',
    '帮我翻译下面这句话\n晚上十点后别打扰我。',
    '把下面这句话翻译成英文：晚上十点后别打扰我。',
    '请译成英语: 不要来打搅我',
    '把「晚上别吵我，我在睡觉」写进便签',
    '给我写张便签，提醒大家别打扰我室友休息',
    '翻译「别打扰我休息。」',
    '不要打搅我邻居',
    '这份报告别打扰我们的客户',
    '请把“别打扰我”翻译成英文',
    '翻译一下「不要来打搅我」',
    '「晚上十点后别打扰我」用英语怎么说？',
    '我在开会，等会儿再说',
    '打扰一下，帮我看个文件',
  ])('does not preload set_role_proactivity for unrelated daily conversation: %s', (content) => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
    }))).not.toContain('set_role_proactivity');
    expect(getTextForegroundToolNamesForPrompt(content))
      .not.toContain('set_role_proactivity');
  });

  it.each([
    ['晚上十点后别打扰我', '免打扰到几点结束？', '到早上七点。', true],
    ['晚上十点后别打扰我', '免打扰到几点结束？', '07:30', true],
    ['晚上十点后别打扰我', '免打扰到几点结束？', '到早上七点吧。', true],
    ['晚上十点后别打扰我', '免打扰到几点结束？', '明早七点', true],
    ['翻译“别打扰我，我在开会。”', '免打扰到几点结束？', '明早七点', false],
    ['晚上十点后别打扰我', '免打扰到几点结束？', '早上七点有会', false],
    ['晚上十点后别打扰我', '明早几点开会？', '早上七点', false],
    ['帮我整理日程', '免打扰到几点结束？', '早上七点', false],
  ] as const)('scopes quiet-hours follow-up to the pending question: %s / %s / %s', (request, question, content, expected) => {
    const history = [
      { id: 'm1', role: 'user' as const, content: request, timestamp: 1 },
      { id: 'm2', role: 'assistant' as const, content: question, timestamp: 2 },
    ];
    const messages = [...history, { id: 'm3', role: 'user' as const, content, timestamp: 3 }];
    const preload = getDeferredToolsToPreloadForTurn({ ...runtime({ messages }), foregroundToolFace: true });
    const foreground = getTextForegroundToolNamesForPrompt(content, undefined, undefined, history);
    expect(preload.includes('set_role_proactivity')).toBe(expected);
    expect(foreground.includes('set_role_proactivity')).toBe(expected);
  });

  it.each([
    ['zh', `过去 7 天有 4 次空转唤醒（主要来源：定时唤醒）\n\n${expertZh.expert.roleDetail.idleWake.prompt}\n${expertZh.expert.roleDetail.idleWake.approval}`],
    ['zh', `过去 7 天有 4 次空转唤醒（主要来源：定时唤醒）\n\n${interpolate(expertZh.expert.roleDetail.idleWake.scheduledReview, { count: 8 })}\n${expertZh.expert.roleDetail.idleWake.approval}`],
    ['en', `4 idle wakes in the last 7 days (primary source: schedule)\n\n${expertEn.expert.roleDetail.idleWake.prompt}\n${expertEn.expert.roleDetail.idleWake.approval}`],
    ['en', `4 idle wakes in the last 7 days (primary source: schedule)\n\n${interpolate(expertEn.expert.roleDetail.idleWake.scheduledReview, { count: 8 })}\n${expertEn.expert.roleDetail.idleWake.approval}`],
  ] as const)('preloads set_role_proactivity for plain-language idle-wake cadence handoff (%s)', (_lang, content) => {
    expect(content).not.toContain('set_role_proactivity');
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
    }))).toContain('set_role_proactivity');
    expect(getTextForegroundToolNamesForPrompt(content)).toContain('set_role_proactivity');
  });

  it.each([
    [
      '过去 7 天有 4 次空转唤醒（主要来源：定时唤醒）\n\n请根据这些空转唤醒记录评估你的主动唤醒频率。',
      '过去一周定时检查大多没有变化，建议改成每天一次的每日简报或先调成静默，你更倾向哪种？',
      '按你的建议，改成每日简报吧。',
      true,
    ],
    [
      '4 idle wakes in the last 7 days (primary source: schedule)\n\nReview these idle wakes and assess your proactive wake cadence.',
      'Scheduled checks found no changes four times this week. Would you prefer switching to a daily brief or pausing proactive wakes?',
      'Yes, switch to daily brief.',
      true,
    ],
    [
      '4 idle wakes in the last 7 days (primary source: schedule)',
      "No changes were made — Suzhen's settings stay as they are.",
      'Please send a new confirmation card to schedule one wake per day at 09:00 for the daily brief. Keep my other settings unchanged.',
      true,
    ],
    [
      '帮我总结会议纪要',
      '好的，要按主题还是按行动项整理？',
      '按行动项整理吧。',
      false,
    ],
  ] as const)('keeps set_role_proactivity available on direct follow-up to idle-wake cadence review: %s', (request, question, reply, expected) => {
    const history = [
      { id: 'm1', role: 'user' as const, content: request, timestamp: 1 },
      { id: 'm2', role: 'assistant' as const, content: question, timestamp: 2 },
    ];
    const messages = [...history, { id: 'm3', role: 'user' as const, content: reply, timestamp: 3 }];
    const preload = getDeferredToolsToPreloadForTurn({ ...runtime({ messages }), foregroundToolFace: true });
    const foreground = getTextForegroundToolNamesForPrompt(reply, undefined, undefined, history);
    expect(preload.includes('set_role_proactivity')).toBe(expected);
    expect(foreground.includes('set_role_proactivity')).toBe(expected);
  });

  it('does not preload set_role_proactivity for unrelated English weather or daily talk', () => {
    for (const content of [
      'Every morning I check the weather',
      'What is the weather like today?',
      'What is my wake up schedule for the flight tomorrow?',
      'I noticed one wake per day in the baby monitor history.',
    ]) {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
      }))).not.toContain('set_role_proactivity');
      expect(getTextForegroundToolNamesForPrompt(content)).not.toContain('set_role_proactivity');
    }
  });

  it.each([
    '换成深色模式', '字太小了', '把字号调大一点', '新建会话的快捷键改成 Option+J', '默认模型换成 kimi',
    '通话的时候说话慢一点', '看看你的设置', '改回去', '撤销刚才的', 'Switch to dark mode', 'What keyboard shortcuts do you have?',
    'The text is too small', 'undo that', '把权限模式改成完全访问', '帮我换一个 API Key',
    '默认生图模型换成 CogView', '默认图片模型是哪个', 'Change the default video model',
  ])('设置相关的话带上设置工具，且前台白名单同样放行：%s', (content) => {
    const tools = ['view_settings', 'change_setting'];
    expect(getDeferredToolsToPreloadForTurn(runtime({ messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }] })))
      .toEqual(expect.arrayContaining(tools));
    expect(getTextForegroundToolNamesForPrompt(content)).toEqual(expect.arrayContaining(tools));
  });

  it.each([
    '做一份深色主题的 PPT', '帮我写一封邮件', '把第三段撤销之前的修改，然后重新写一版更正式的开头', '搜一下今天的新闻', 'Build a landing page with a dark theme',
  ])('不相关的话不带设置工具：%s', (content) => {
    expect(getDeferredToolsToPreloadForTurn(runtime({ messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }] })))
      .not.toContain('change_setting');
    expect(getTextForegroundToolNamesForPrompt(content)).not.toContain('change_setting');
  });

  it('preloads dynamic workflow for /workflow and script workflow requests', () => {
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '/workflow 分批派 agent 梳理架构债并汇总',
        timestamp: 1,
      }],
    }));

    expect(loaded).toEqual(['workflow']);
    expect(getToolSearchService().isToolLoaded('workflow')).toBe(true);

    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{
        id: 'm2',
        role: 'user',
        content: 'Use a dynamic workflow with parallel agents',
        timestamp: 2,
      }],
    }))).toEqual(['workflow']);
  });

  it('preloads workflow_orchestrate for cowork and multi-agent requests', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '用 cowork 方式跑一个多 agent 协作审查任务',
        timestamp: 1,
      }],
    }))).toEqual(['workflow_orchestrate']);
  });

  // Keep the server fixture distinct from the real registered jira tool name.
  it('preloads MCPUnified for explicit MCP management requests', () => {
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{
        id: 'm1',
        role: 'user',
        content: '帮我配置一个 planning-mcp 的 http-streamable MCP server',
        timestamp: 1,
      }],
    }));

    expect(loaded).toEqual(['MCPUnified']);
    expect(getToolSearchService().isToolLoaded('MCPUnified')).toBe(true);
  });

  it('用户字面点名 spawn_agent 时预载该工具', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: '第一步调用 spawn_agent 起团队', timestamp: 1 }],
    }))).toContain('spawn_agent');
  });

  it('run denylist 中的延迟工具即使被点名也不预载', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: '第一步调用 spawn_agent 起团队', timestamp: 1 }],
      deniedToolNames: ['spawn_agent'],
    }))).not.toContain('spawn_agent');
  });

  it('问过去的会 / 会议页「交给 Neo」首句：预载 meeting_records（否则模型拿会议名去 Grep 文件）', () => {
    for (const content of [
      '10 月 30 号礼品中心那场会，最后定了哪些事？',
      '会议「转写_林晨的快速会议」（10月30日 15:06）上的一条行动项，请帮我推进：修改原型\n可用 meeting_records 查这场会（meeting_id: meeting-tmeet-2116064201123786753）。',
    ]) {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
      }))).toContain('meeting_records');
    }
  });

  it('和会议无关的请求不预载 meeting_records', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: '帮我改下这个函数', timestamp: 1 }],
    }))).not.toContain('meeting_records');
  });

  it('普通请求不预载 spawn_agent', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: '帮我改下这个函数', timestamp: 1 }],
    }))).not.toContain('spawn_agent');
  });

  it('preloads every deferred tool declared by a selected CLI connector', () => {
    expect(getDeferredToolsToPreloadForTurn(runtime({
      toolScope: { allowedConnectorIds: ['tmeet'] },
    }))).toEqual(['tmeetMeetingList', 'tmeetMeetingCreate', 'tmeetMeetingSearch', 'tmeetRecordList', 'tmeetRecordRead']);
  });

  it('preloads deferred MCP tools from selected servers only', () => {
    getToolSearchService().registerMCPTools([
      {
        name: 'mcp__github__search_code',
        shortDescription: 'Search code',
        tags: ['mcp'],
        aliases: [],
        source: 'mcp',
        mcpServer: 'github',
      },
      {
        name: 'mcp__slack__search',
        shortDescription: 'Search Slack',
        tags: ['mcp'],
        aliases: [],
        source: 'mcp',
        mcpServer: 'slack',
      },
    ]);

    expect(getDeferredToolsToPreloadForTurn(runtime({
      toolScope: { allowedMcpServerIds: ['github'] },
    }))).toEqual(['mcp__github__search_code']);
  });

  // role-edit-flow 根因 #2 回归护栏：active skill 的 allowedTools 里的非 core 工具
  // （如 propose_role）必须本轮预加载，否则 deferred-loading 下模型看不见它，会退用 Edit 绕过流程。
  it('preloads a skill boundary\'s non-core allowedTools (propose_role)，core 工具被过滤', () => {
    const preload = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      executionIntent: undefined,
      messages: [{ id: 'm1', role: 'user', content: '/edit-role 研究员', timestamp: 1 }],
      turn: TurnState.forTest({
        skillToolBoundary: {
          skillName: 'edit-role',
          // read_file/glob/grep/ask_user_question 都会归一到 core，应被过滤
          allowedTools: ['propose_role', 'read_file', 'ask_user_question', 'glob', 'grep'],
        },
      }),
    } as never);
    expect(preload).toEqual(['propose_role']);
  });

  // issue #322：意图正则不能把"常见文件名词"误判成工具意图（\b 对 . / - 等
  // 非单词字符也成立，所以 "notes.md" 能穿过 \bnotes\b；同类还有裸词缺 \b 导致
  // 的子串误命中，如 "express" 含 "press"、"git checkout" 含 "checkout"）。
  // 误触后果 = 工具表突变 → provider 前缀缓存整体失配（PR#321 审计附录实测归因）。
  describe('intent regex filename/substring false positives (issue #322)', () => {
    it.each([
      '在工作目录新建 notes.md，把结论写进去',           // issue 原始复现
      'append the summary to release-notes.txt',
      'update release_notes.txt with the changelog',   // _ 是 \w，本就不命中，守住边界行为
      'please summarize meeting notes.md',              // MEETING_DESKTOP_CONTEXT_RE 的 meeting\s+notes?
      'attach screenshot.png to the report',            // \bscreenshot\b 中文件名
      'take notes on this article and save them',       // 泛化动词短语，非桌面 app 意图
    ])('does not preload Computer for: %s', (content) => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
      }))).toEqual([]);
    });

    it.each([
      'run git checkout main then rebuild',   // 裸 checkout 误中 git checkout
      'deploy the express server to prod',    // 裸 press 误中 express
      'query the clickhouse table',           // 裸 click 误中 clickhouse
      'update my blog index page',            // 裸 log[\s-]?in 误中 "blog index"
    ])('does not preload Browser for: %s', (content) => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
      }))).toEqual([]);
    });

    // "design" 是 needsArtifactTaskBrief 的真动词，所以这条只钉 Browser 不因
    // "design in" 误中 sign-in；Append 由产物预加载规则单独进来。
    it('does not preload Browser for the design-in sign-in false positive', () => {
      const content = 'refine the design in figma';
      expect(needsArtifactTaskBrief(content)).toBe(true);
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
      }))).toEqual(['Append']);
    });

    it('does not preload workflow_orchestrate for dag filenames', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: 'fix the import error in dag.py', timestamp: 1 }],
      }))).toEqual([]);
    });

    // 收窄后真意图必须保留
    it('still preloads computer_use for explicit Notes app intent', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: 'open the Notes app and jot this down', timestamp: 1 }],
      }))).toEqual(['computer_use']);
    });

    it.each([
      'go to the checkout page and complete the payment',
      'sign in to the dashboard and export the report',
    ])('still preloads Browser for real interactive intent: %s', (content) => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content, timestamp: 1 }],
      }))).toEqual(['Browser']);
    });

    it('still preloads computer_use for live meeting notes intent', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: 'capture the current meeting notes for me', timestamp: 1 }],
      }))).toEqual(['computer_use']);
    });
  });

  // ADR-056 回归（2026-08-09 定因）：spawn_agent 的预加载触发条件是 /\bspawn_agent\b/i，
  // 即**用户得逐字打出工具名**。真实用户说「让溯真去调研 X」不命中 ⇒ 它进不了本轮工具表 ⇒
  // 前台角色委派入口不可达（真库 10 份 tool_schema_snapshot 里 spawn_agent 一次没出现过）。
  // 光把它加进 allowlist 救不了：allowlist 只做减法，它从来不参与预加载。
  describe('显式 allowlist 参与预加载', () => {
    const NATURAL = '让溯真去调研一下竞品的定价';

    it('自然语句 + 指挥台 allowlist ⇒ spawn_agent 进得来', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: NATURAL, timestamp: 1 }],
        allowedToolNames: getTextForegroundToolNames(),
      }))).toContain('spawn_agent');
    });

    it('同一句话没有 allowlist 时进不来——钉住这条门真正承重的是 allowlist 而不是句子本身', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: NATURAL, timestamp: 1 }],
      }))).not.toContain('spawn_agent');
    });

    it('常驻 core 工具不塞进预加载清单（与 skill boundary 那条对称）', () => {
      const preloaded = getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: NATURAL, timestamp: 1 }],
        allowedToolNames: getTextForegroundToolNames(),
      }));
      for (const core of ['Read', 'Grep', 'Glob', 'ListDirectory']) {
        expect(preloaded).not.toContain(core);
      }
    });

    // 契约是「任何显式 allowlist」，不是给指挥台开的特例——RuntimeContext.allowedToolNames
    // 的消费方还有 CLI（cli/bootstrap.ts:536）。用一个与指挥台无关的工具钉住通用性。
    // 注意影响面只到这里：subagentExecutor.ts:353 那个 allowedToolNames 喂的是
    // createSubagentToolRuntime → ToolExecutor，不是 RuntimeContext，子代理不走本路径。
    it('任何显式 allowlist 都算数，不只是指挥台那一份', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: '随便聊两句', timestamp: 1 }],
        allowedToolNames: ['workflow_orchestrate'],
      }))).toContain('workflow_orchestrate');
    });

    it('denylist 仍然压过 allowlist（后台槽的防递归不能被这条绕开）', () => {
      expect(getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: NATURAL, timestamp: 1 }],
        allowedToolNames: getTextForegroundToolNames(),
        deniedToolNames: ['spawn_agent'],
      }))).not.toContain('spawn_agent');
    });
  });

  // 大产物轮跳过 <deferred-tools> 名字索引，却仍要求 Write 之后用 Append 分块。
  // 短语必须先被 needsArtifactTaskBrief 真命中，再谈预加载。
  const ARTIFACT_TURN = 'build a complete single-file HTML game with all assets';

  it('preloads Append when the latest user text needs an artifact brief', () => {
    expect(needsArtifactTaskBrief(ARTIFACT_TURN)).toBe(true);
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: ARTIFACT_TURN, timestamp: 1 }],
    }))).toContain('Append');
  });

  it('does not preload Append for an ordinary question', () => {
    expect(needsArtifactTaskBrief('what time is it')).toBe(false);
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: 'what time is it', timestamp: 1 }],
    }))).not.toContain('Append');
  });

  it('does not preload Append when the run denies it', () => {
    expect(needsArtifactTaskBrief(ARTIFACT_TURN)).toBe(true);
    expect(getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: ARTIFACT_TURN, timestamp: 1 }],
      deniedToolNames: ['Append'],
    }))).not.toContain('Append');
  });

  it('loads the real Append definition after preloadDeferredToolsForTurn', () => {
    expect(needsArtifactTaskBrief(ARTIFACT_TURN)).toBe(true);
    const loaded = preloadDeferredToolsForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: ARTIFACT_TURN, timestamp: 1 }],
    }));
    expect(loaded).toContain('Append');
    expect(getToolSearchService().isToolLoaded('Append')).toBe(true);
    const names = getLoadedDeferredToolDefinitions().map((definition) => definition.name);
    expect(names).toContain('Append');
  });

  it('reserves the extra declaration rule and tool for explicit English deliverables', () => {
    for (const prompt of ['write it up as a report', 'Turn the notes into a memo']) {
      expect(getSessionCommandCenterTurnRulesForPrompt(prompt).join(' ')).toContain('declare_deliverables');
      expect(getTextForegroundToolNamesForPrompt(prompt)).toContain('declare_deliverables');
    }
    for (const prompt of ['帮我写个上传接口', 'write a function', 'How do I turn notes into a report?']) {
      expect(getSessionCommandCenterTurnRulesForPrompt(prompt).join(' ')).not.toContain('declare_deliverables');
      expect(getTextForegroundToolNamesForPrompt(prompt)).not.toContain('declare_deliverables');
    }
  });

  it('nested PDF routing preloads the reader for foreground and delegated turns only within policy', () => {
    const absolutePath = '/uploads/batch/合同/合同.PDF';
    const attachments = [{
      id: 'folder', type: 'file' as const, category: 'folder' as const, name: '合同',
      mimeType: 'inode/directory', size: 42, data: '', files: [{ path: '合同/合同.PDF', size: 42, absolutePath }],
    }];
    const prompt = '这份合同讲什么';
    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt, undefined, { attachments });
    expect(allowedToolNames).toContain('ReadDocument');
    expect(allowedToolNames).not.toContain('Bash');
    expect(getDeferredToolsToPreloadForTurn({ ...runtime({ allowedToolNames }), foregroundToolFace: true }))
      .toContain('ReadDocument');
    for (const message of [{ content: prompt, attachments }, { content: `Read ${absolutePath}` }]) {
      const child = runtime({ messages: [{ id: 'child', role: 'user', timestamp: 1, ...message }] });
      expect(getDeferredToolsToPreloadForTurn(child)).toContain('ReadDocument');
      expect(getDeferredToolsToPreloadForTurn({ ...child, deniedToolNames: ['ReadDocument'] }))
        .not.toContain('ReadDocument');
    }
    attachments[0].files[0].absolutePath = '合同/合同.PDF';
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, { attachments })).not.toContain('ReadDocument');
  });

  it('preloads artifact tools for structured English report requests and skips short English Q&A', () => {
    const englishReportTurn = "Summarize this week's sales numbers from the files in this folder into a short status report";
    expect(needsArtifactTaskBrief(englishReportTurn)).toBe(true);
    expect(needsArtifactTaskBrief('write it up as a report')).toBe(true);
    const foregroundAllowed = getTextForegroundToolNamesForPrompt(englishReportTurn);
    expect(foregroundAllowed).toContain('declare_deliverables');
    const preloaded = getDeferredToolsToPreloadForTurn(runtime({
      messages: [{ id: 'm1', role: 'user', content: englishReportTurn, timestamp: 1 }],
      allowedToolNames: foregroundAllowed,
    }));
    expect(preloaded).toContain('Append');
    expect(preloaded).toContain('declare_deliverables');

    for (const qaPrompt of [
      'summarize this paragraph',
      'what does this report say?',
      'explain the report',
    ]) {
      expect(needsArtifactTaskBrief(qaPrompt)).toBe(false);
      const qaAllowed = getTextForegroundToolNamesForPrompt(qaPrompt);
      expect(qaAllowed).not.toContain('declare_deliverables');
      const qaPreloaded = getDeferredToolsToPreloadForTurn(runtime({
        messages: [{ id: 'm1', role: 'user', content: qaPrompt, timestamp: 1 }],
        allowedToolNames: qaAllowed,
      }));
      expect(qaPreloaded).not.toContain('Append');
      expect(qaPreloaded).not.toContain('declare_deliverables');
    }
  });

  it('存草稿回复的前台白名单让 mail_draft 被预载，run policy 不再拒绝它', () => {
    const allowed = getTextForegroundToolNamesForPrompt('存草稿 1');
    expect(allowed).toContain('mail_draft');
    expect(getDeferredToolsToPreloadForTurn(runtime({
      allowedToolNames: allowed,
    }))).toContain('mail_draft');
    expect(isToolDeniedByRunPolicy({ allowedToolNames: allowed }, 'mail_draft')).toBe(false);

    const plain = getTextForegroundToolNamesForPrompt('存草稿箱里有什么');
    expect(plain).not.toContain('mail_draft');
    expect(getDeferredToolsToPreloadForTurn(runtime({
      allowedToolNames: plain,
    }))).not.toContain('mail_draft');
    expect(isToolDeniedByRunPolicy({ allowedToolNames: plain }, 'mail_draft')).toBe(true);
  });

  it('actually loads propose_role through the skill boundary path', () => {
    registerProtocolToolForPreload('propose_role' as never);
    resetToolSearchService();
    const loaded = preloadDeferredToolsForTurn({
      enableToolDeferredLoading: true,
      executionIntent: undefined,
      messages: [{ id: 'm1', role: 'user', content: '/edit-role 研究员', timestamp: 1 }],
      turn: TurnState.forTest({ skillToolBoundary: { skillName: 'edit-role', allowedTools: ['propose_role', 'read_file'] } }),
    } as never);
    expect(loaded).toEqual(['propose_role']);
    expect(getToolSearchService().isToolLoaded('propose_role')).toBe(true);
  });

  // FB-327 同面补登记：exit_role_flow 在两个 strict skill 的 allowedTools 里都被声明，
  // 漏登记 DEFERRED_TOOLS_META 时 selectTool 查不到 → 永不进工具表 → 收窄说明里
  // 「调用 exit_role_flow 退出流程」是一句模型做不到的话。
  it('actually loads exit_role_flow through the skill boundary path', () => {
    registerProtocolToolForPreload('exit_role_flow' as never);
    resetToolSearchService();
    const loaded = preloadDeferredToolsForTurn({
      enableToolDeferredLoading: true,
      executionIntent: undefined,
      messages: [{ id: 'm1', role: 'user', content: '/create-role 研究员', timestamp: 1 }],
      turn: TurnState.forTest({ skillToolBoundary: { skillName: 'create-role', allowedTools: ['exit_role_flow', 'read_file'] } }),
    } as never);
    expect(loaded).toContain('exit_role_flow');
    expect(getToolSearchService().isToolLoaded('exit_role_flow')).toBe(true);
  });
});
