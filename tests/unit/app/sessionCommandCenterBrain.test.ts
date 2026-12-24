// ============================================================================
// T3b: 会话指挥台前台 brain 的设计声明 + allowlist 组装
//
// 依据 2026-08-07-T3-工具坍缩排查报告 §7.4-2：SESSION_COMMAND_CENTER_BRAIN_CONTEXT
// 缺一句"这是流程设计，不是权限问题或环境故障"的说明，模型只能对用户编"环境受限"。
// 对称应用 skillBoundaryScope.ts 的 buildStrictToolsetNotice 同款声明。
//
// 桌面（agentAppService.ts）与 web（web/routes/agent.ts）两条装配路共用同一份
// brain 上下文清单：getSessionCommandCenterBrainContextForPrompt（桌面经
// withSessionCommandCenterBrain 拼进 turnSystemContext，web 展开进 config.systemPrompt），
// 改这一处即两路生效。
// ============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';

// 连接器 per-turn 进面（N-FG-CONNECTOR-TOOLS）的判据依赖 configService / connector
// registry，与 nativeConnectorPreload.test.ts 同款替身：enabledNative 用可控变量、
// registry 用真实单例（darwin 上 configure 注册，读就绪态）。
// importActual 透传 configService 其余导出，避免图内其他消费方（toolAvailability 等）被半截 mock 弄红。
const connectorMocks = vi.hoisted(() => ({
  enabledNative: [] as string[],
}));

vi.mock('../../../src/host/services/core/configService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/configService')>();
  // 原型委托：getSettings 换成受控版本（enabledNative 可变），其余方法（本文件图内
  // getCoreToolDefinitions 会用 getServiceApiKey）落到真实单例——真实构造函数零 IO。
  const testDouble = Object.create(actual.getConfigService());
  testDouble.getSettings = () => ({ connectors: { enabledNative: connectorMocks.enabledNative } });
  return { ...actual, getConfigService: () => testDouble };
});

import {
  getSessionCommandCenterBrainContextForPrompt,
  getSessionCommandCenterTurnRulesForPrompt,
  getTextForegroundToolNamesForPrompt,
  withSessionCommandCenterBrain,
  resolveForegroundBrainTurnBudget,
} from '../../../src/host/app/sessionCommandCenterBrain';
// 常量已不导出（防止装配路绕过单一真源直接拼常量），这里从共用函数取基块：
// 空白轮次不命中任何回合级规则，返回值唯一成员就是 brain 基块。
const SESSION_COMMAND_CENTER_BRAIN_CONTEXT = getSessionCommandCenterBrainContextForPrompt('')[0];
import {
  isSessionCommandCenterTurn,
  SESSION_COMMAND_CENTER_BRAIN_MAX_ITERATIONS,
} from '../../../src/shared/constants/sessionCommandCenter';
import {
  getProtocolRegistry,
  getTextForegroundToolNames,
} from '../../../src/host/tools/protocolRegistry';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { chatTranscriptEn, chatTranscriptZh } from '../../../src/renderer/i18n/chatTranscript';
import { detectTaskFeatures, getSystemReminders } from '../../../src/host/prompts/systemReminders';

describe('SESSION_COMMAND_CENTER_BRAIN_CONTEXT design notice', () => {
  it('keeps grouping IDs internal in progress, retry and timeout updates', () => {
    const [brain] = getSessionCommandCenterBrainContextForPrompt('Run both in the background.');
    expect(brain).toContain('Reuse lane_key for the same goal and submission_key for retries in the same turn');
    expect(brain).toContain('describe dependencies in confirmations');
    expect(brain).toMatch(/internal IDs.*never mention .*lane.*field names.*progress.*retry.*timeout/);
  });

  it('tells the model the tool narrowing is by design, not an environment fault', () => {
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('流程设计');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('不是权限问题或环境故障');
  });

  // ADR-056 首轮真机 FAIL 的机制：原文点名「Bash/Write/Edit/WebSearch/ToolSearch 一概没有」，
  // 并在同一句写「不要向用户说"环境禁用了"」。模型的拒绝原话把三个工具名和「禁用」一起还了
  // 回来（session_1786186241326_0bce358d：「Write、Edit、Bash 工具均被禁用」）。
  // 「不要说 X」和 X 写在同一句是经典失效形态——这道门钉住「只讲能做什么」，
  // 防止有人再把负向枚举加回来。
  it('does not hand the model the refusal vocabulary it echoed back', () => {
    for (const name of ['WebSearch', 'WebFetch', 'ToolSearch']) {
      expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toContain(name);
    }
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT.match(/\bBash\b/g)).toHaveLength(1);
    for (const word of ['禁用', '受限', '不能动', '不可用', '无法使用', '不能使用', '没有权限', '无权限', '权限不足']) {
      expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toContain(word);
    }
  });

  it('names every tool it actually has, so the model knows the boundary up front', () => {
    for (const name of getTextForegroundToolNames()) {
      expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain(name);
    }
  });

  // ADR-056：提示词必须和工具表一致。这条门存在的原因是原文逐字写着
  //「你本轮只看得到这 5 个工具，Read/Bash/Grep/ToolSearch 等其他工具都不在这里」——
  // 放开只读工具后不改它，模型会被自己的系统提示词说服自己没有 Read。
  it('does not tell the model it lacks the read tools it now has', () => {
    for (const name of ['Read', 'Grep', 'Glob', 'ListDirectory']) {
      expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toMatch(
        new RegExp(`${name}[^\\n]*(都不在这里|没有|不可用)`),
      );
    }
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toContain('只看得到这 5 个工具');
  });

  it('still routes commands, network, approvals and long generation to delegate_task', () => {
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('delegate_task');
    for (const intent of ['跑命令', '联网查证', '等待审批', '生成级长任务']) {
      expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain(intent);
    }
  });

  it.each([
    '请用浏览器打开 http://127.0.0.1:53362/board 并告诉我开放地点和入场核验码',
    'Click the login button on https://example.com',
    'Summarize our conversation.',
  ])('keeps web_fetch out of delegated URL instructions and tools: %s', (prompt) => {
    const brain = withSessionCommandCenterBrain(undefined, prompt);
    const blocks = getSessionCommandCenterBrainContextForPrompt(prompt);
    expect(brain.allowedToolNames).toContain('delegate_task');
    expect(brain.allowedToolNames).not.toContain('web_fetch');
    expect(brain.turnSystemContext).toEqual(blocks);
    expect(blocks.join(' ')).not.toContain('web_fetch');
    expect(blocks[0]).toContain('用户要打开或读取 URL、使用浏览器时，直接调用 delegate_task');
  });

  it('gives a direct public page read precedence over URL delegation for that turn', () => {
    const prompt = 'Could you please tell me the title of https://example.com?';
    const brain = withSessionCommandCenterBrain(undefined, prompt);
    const [standing, ...rules] = getSessionCommandCenterBrainContextForPrompt(prompt);
    expect(brain.allowedToolNames).toContain('web_fetch');
    expect(brain.turnSystemContext).toEqual([standing, ...rules]);
    expect(standing).not.toContain('web_fetch');
    expect(rules).toContainEqual(expect.stringMatching(
      /When web_fetch is available, call it once with the exact supplied URL\. For this page only, this direct read takes precedence over the general rule to delegate URLs to a background task/,
    ));
  });

  it('routes opening a URL or using the browser directly to delegate_task', () => {
    const [context] = getSessionCommandCenterBrainContextForPrompt('用浏览器打开 https://example.com');
    expect(context).toContain(
      '用户要打开或读取 URL、使用浏览器时，直接调用 delegate_task，不用 Read/Grep/Glob/ListDirectory 探查本地文件。'
      + '派活说明写清网址、要读取的页面内容和用户限制；读到所需内容后就回报，除非用户要求，不主动关闭页面。',
    );
    expect(context).toContain('只调用本轮工具表中的工具。');
  });

  it('routes an explicitly named command method to a background task with positive wording', () => {
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('用户明确点名 Bash、终端、命令行或脚本执行形式时');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('这条点名路由优先于 3a');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('把用户的命令意图完整写入 prompt');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('调用后用一句话说明它正在作为后台任务运行');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('再一句话说明它已经开始');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('3a. 本轮工具表里已有邮件、日历、提醒事项工具时');
  });

  it('covers direct foreground writes and contextual file references', () => {
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('直接读取并修改本地文件');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('解析成绝对路径');
  });

  it('tells the model not to ask a second time when slots are full and to pass queue_when_full: true only after user replies queue', () => {
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('后台任务已满时由 delegate_task 展示选择卡，不要再次询问');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('queue_when_full: true');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toContain('目标任务不唯一、并发槽已满或取消代价较高时，调用 AskUserQuestion');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toContain('目标任务不唯一、后台任务已满或取消代价较高时，调用 AskUserQuestion');
  });

  // FB-740：模型把这块里的「accepted/已接单/终态回流/并发槽/后台任务槽」原样转述给了用户。
  // 契约（派发成功 ≠ 完成、结果回来前只说已开始/已排队）保留，只换成日常说法。
  it('keeps the dispatched-is-not-done contract in plain words without slot or terminal-state jargon', () => {
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('delegate_task 派发成功只表示后台已收下');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('你可以告诉用户已经开始或排队，但不得声称完成');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).toContain('完成、失败和取消只以后台结果回来为准');
    expect(SESSION_COMMAND_CENTER_BRAIN_CONTEXT).not.toMatch(/accepted|已接单|终态|并发槽|后台任务槽/);
  });
});

describe('isSessionCommandCenterTurn', () => {
  it('斜杠命令不走指挥台', () => {
    expect(isSessionCommandCenterTurn({ prompt: '/commit', hasGoal: false })).toBe(false);
    // 前导空白不该让斜杠命令逃逸（两处实现都用 trimStart，这里钉住）
    expect(isSessionCommandCenterTurn({ prompt: '   /commit', hasGoal: false })).toBe(false);
  });

  it('带 goal 不走指挥台', () => {
    expect(isSessionCommandCenterTurn({ prompt: '随便说点什么', hasGoal: true })).toBe(false);
  });

  it('自然语言走指挥台', () => {
    expect(isSessionCommandCenterTurn({ prompt: '读一下 package.json', hasGoal: false })).toBe(true);
  });
});

describe('ADR-059 声明式文字前台边界', () => {
  it.each([
    'Rename the 6 photos in this folder by date and write a changelog.md, plan it step by step first, then do it',
    '把这个文件夹里的六张照片按日期重命名，并写一份 changelog.md，先分步计划再执行',
  ])('keeps task_create and task_update after foreground preload and run-policy narrowing: %s', async (prompt) => {
    const { getCoreToolDefinitions, getLoadedDeferredToolDefinitions } = await import('../../../src/host/tools/dispatch/toolDefinitions');
    const { resetToolSearchService } = await import('../../../src/host/services/toolSearch');
    const { preloadDeferredToolsForTurn } = await import('../../../src/host/agent/runtime/contextAssembly/deferredToolPreload');
    const { filterToolsByRunPolicy } = await import('../../../src/host/agent/runtime/toolRunPolicy');
    const { TurnState } = await import('../../../src/host/agent/runtime/turnState');
    type RuntimeContext = import('../../../src/host/agent/runtime/runtimeContext').RuntimeContext;

    resetToolSearchService();
    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt);
    const runtime = {
      allowedToolNames,
      foregroundToolFace: true,
      enableToolDeferredLoading: true,
      messages: [{ id: 'planning', role: 'user', content: prompt, timestamp: 1 }],
      turn: TurnState.forTest(),
    } as RuntimeContext;
    const loaded = preloadDeferredToolsForTurn(runtime);
    expect(loaded).toEqual(expect.arrayContaining(['task_create', 'task_update']));
    const surface = filterToolsByRunPolicy(
      [...getCoreToolDefinitions({}), ...getLoadedDeferredToolDefinitions()], runtime,
    ).map((tool) => tool.name);

    expect(allowedToolNames).toEqual(expect.arrayContaining(['task_create', 'task_update']));
    expect(surface).toEqual(expect.arrayContaining([
      'task_create', 'task_update', 'Read', 'Write', 'Edit', 'AskUserQuestion', 'delegate_task',
    ]));
    for (const name of ['task_list', 'TaskManager', 'ToolSearch', 'Bash', 'Append', 'WebSearch']) {
      expect(surface).not.toContain(name);
    }
  });

  it('带上只读工具（用户问文件内容不该被逼着派活）', () => {
    const names = getTextForegroundToolNames();
    for (const name of ['Read', 'Grep', 'Glob', 'ListDirectory']) {
      expect(names).toContain(name);
    }
  });

  // ADR-056 回归（2026-08-09）：ADR 明确允许前台**发起委派**，四元组却只登记了通用后台任务
  // 这一种入口，漏了角色委派 ⇒ 用户说「让溯真去调研 X」时模型手上只有 delegate_task，
  // 只能把角色名写进 prompt 让通用任务扮演，那个角色从未被真正调起（RoleWriteBack 零日志）。
  it('带上角色委派入口（否则前台永远调不起持久化角色）', () => {
    expect(getTextForegroundToolNames()).toContain('spawn_agent');
  });

  it('短小文件写工具由 schema 声明进入前台', () => {
    expect(getTextForegroundToolNames()).toEqual(expect.arrayContaining(['Write', 'Edit']));
  });

  it('生成、命令、联网和缺少同等级安全门的写工具仍留在后台', () => {
    for (const name of ['Append', 'notebook_edit', 'Bash', 'WebSearch', 'ToolSearch']) {
      expect(getTextForegroundToolNames()).not.toContain(name);
    }
  });

  it('前台可见性不降低写工具的权限与路径 authority', () => {
    const schemas = getProtocolRegistry().getSchemas();
    for (const name of ['Write', 'Edit']) {
      const schema = schemas.find((candidate) => candidate.name === name);
      expect(schema).toMatchObject({
        allowInTextForeground: true,
        permissionLevel: 'write',
        pathAuthority: [{ kind: 'path', pathParameter: 'file_path' }],
      });
      expect(schema?.requiresPermission).not.toBe(false);
    }
  });
});

describe('withSessionCommandCenterBrain', () => {
  it.each([
    ['How are you?', false, 'default', 8],
    ['Create a PPTX', false, 'deliverable', 30],
    ['按这个大纲出三张样张', false, 'default', 8],
    ['按这个大纲出三张样张', true, 'continuation', 30],
  ] as const)('logs the ordinary foreground rule for %s (previous stop=%s): %s', (prompt, stopped, rule, cap) => {
    const info = vi.fn();
    expect(resolveForegroundBrainTurnBudget(prompt, stopped, undefined, { info })).toBe(cap);
    expect(info).toHaveBeenCalledExactlyOnceWith(
      `Foreground brain budget rule=${rule} cap=${cap} maxIterations=${cap}`,
    );
  });

  it.each([
    ['', false, 30, 8],
    ['Create a PPTX', false, 30, 8],
    ['Continue', true, 30, 8],
    ['', false, 3, 3],
  ] as const)('uses the bg-return marker for %j (previous stop=%s), clamping %i to %i', (prompt, stopped, requested, expected) => {
    const info = vi.fn();
    expect(resolveForegroundBrainTurnBudget(prompt, stopped, requested, { info }, 'bg-return')).toBe(expected);
    expect(info).toHaveBeenCalledExactlyOnceWith(
      `Foreground brain budget rule=bg-return cap=8 maxIterations=${expected}`,
    );
  });

  it.each([
    ['做 PPTX', false, 30], ['做 PPT', false, 30], ['做 Excel 表格', false, 30],
    ['写 Word 文档', false, 30], ['导出 PDF', false, 30], ['制作 HTML 网页', false, 30],
    ['今天天气', false, 8], ['帮我查一下', false, 8], ['继续', false, 8],
    ['继续', true, 30], ['use the second one', true, 30],
  ])('foreground cap for %s (previous stop=%s) is %i', (prompt, stopped, cap) => {
    expect(withSessionCommandCenterBrain(undefined, prompt, undefined, stopped).maxIterations).toBe(cap);
  });

  it.each([false, true])('preserves a smaller explicit cap (previous stop=%s)', stopped => {
    expect(withSessionCommandCenterBrain({ maxIterations: 3 }, '生成 PPTX', undefined, stopped).maxIterations).toBe(3);
  });

  it('keeps the existing number guard for untyped run options', () => {
    expect(withSessionCommandCenterBrain({ maxIterations: 'invalid' }, '制作 PPTX').maxIterations).toBe(30);
  });

  it('keeps the deliverable cap within the ordinary execution budget', async () => {
    const { getBuiltinConfig } = await import('../../../src/host/services/cloud/builtinConfig');
    expect(withSessionCommandCenterBrain(undefined, '制作 PPTX').maxIterations)
      .toBeLessThanOrEqual(getBuiltinConfig().featureFlags.maxIterations);
  });

  it('sets the brain allowlist and appends the brain context (which carries the design notice)', () => {
    const options = withSessionCommandCenterBrain(undefined);

    expect(options.allowedToolNames).toEqual(getTextForegroundToolNames());
    // 这份名单只是前台 brain 自己的面，子代理不继承（N-SUBAGENT-WEBSEARCH-INHERIT）
    expect(options.foregroundToolFace).toBe(true);
    expect(options.allowedToolNames).not.toContain('wake_noop');
    expect(options.maxIterations).toBe(SESSION_COMMAND_CENTER_BRAIN_MAX_ITERATIONS);
    expect(options.turnSystemContext).toContain(SESSION_COMMAND_CENTER_BRAIN_CONTEXT);
  });

  it('preserves any existing turnSystemContext instead of replacing it', () => {
    const options = withSessionCommandCenterBrain({
      turnSystemContext: ['<existing_context>keep me</existing_context>'],
    });

    expect(options.turnSystemContext).toEqual([
      '<existing_context>keep me</existing_context>',
      SESSION_COMMAND_CENTER_BRAIN_CONTEXT,
    ]);
  });
});

describe('晨报回复「存草稿 N」才打开 mail_draft', () => {
  const matches = [
    '存草稿 1',
    '存草稿1',
    '保存草稿 2',
    '存草稿第3',
    '存草稿 #4',
    '存草稿 ５',
    'save draft 6',
    'Save draft #7',
    '请存草稿 1',
    '麻烦帮我存草稿 8',
    'please save draft 2',
    '  存草稿 1',
    '您好，保存草稿第１',
  ];
  const misses = [
    '存草稿箱里有什么',
    '晨报末尾写着可以存草稿 1',
    '今天有什么安排',
    '存草稿',
    '保存一下草稿 1',
    '帮我看看草稿 1',
  ];

  it.each(matches)('命中「%s」：白名单多 mail_draft，并只在这时追加回合规则', (prompt) => {
    const names = getTextForegroundToolNamesForPrompt(prompt);
    expect(names).toContain('mail_draft');
    expect(names.filter((name) => name === 'mail_draft')).toHaveLength(1);
    const options = withSessionCommandCenterBrain(undefined, prompt);
    expect(options.allowedToolNames).toContain('mail_draft');
    const extra = (options.turnSystemContext ?? []).filter((block) => block !== SESSION_COMMAND_CENTER_BRAIN_CONTEXT);
    expect(extra).toHaveLength(1);
  });

  it.each(misses)('不命中「%s」：不加 mail_draft，也不追加回合规则', (prompt) => {
    expect(getTextForegroundToolNamesForPrompt(prompt)).not.toContain('mail_draft');
    const options = withSessionCommandCenterBrain({
      turnSystemContext: ['<existing_context>keep me</existing_context>'],
    }, prompt);
    expect(options.allowedToolNames).not.toContain('mail_draft');
    expect(options.turnSystemContext).toEqual([
      '<existing_context>keep me</existing_context>',
      SESSION_COMMAND_CENTER_BRAIN_CONTEXT,
    ]);
  });

  it('命中时保留已有上下文，规则块写明重复保存和没有邮件权限', () => {
    const options = withSessionCommandCenterBrain({
      turnSystemContext: ['<existing_context>keep me</existing_context>'],
    }, '存草稿 1');
    expect(options.turnSystemContext?.[0]).toBe('<existing_context>keep me</existing_context>');
    expect(options.turnSystemContext?.[1]).toBe(SESSION_COMMAND_CENTER_BRAIN_CONTEXT);
    const block = options.turnSystemContext?.[2] ?? '';
    expect(block).toContain('已经存过');
    expect(block).toContain('没有开邮件权限');
    expect(block).toContain('如果本轮工具表里有 mail_draft');
    // rework r1：条件钉成「还没有成功的 mail_draft 结果」——只有成功才挡重复调用，
    // 被拒/失败后用户再回「存草稿 N」仍允许重试（与第 5 条的「已经成功过」同一口径）。
    expect(block).toContain('且这封在本对话里还没有成功的 mail_draft 结果，你才调用它');
    expect(block).toContain('mail_draft');
    expect(block).toContain('delegate_task');
    expect(block).toContain('一共有几封草稿');
    expect(block).toContain('没有发送');
  });

  // rework r1：回合规则块的单一真源。桌面（withSessionCommandCenterBrain）和 web 主链
  // （routes/agent.ts systemPrompt）两条装配路都消费这一个函数——判据或内容改出第二份，
  // 就是「修了桌面漏了 web」的复发。
  it('getSessionCommandCenterBrainContextForPrompt 是两条装配路共用的块清单', () => {
    expect(getSessionCommandCenterBrainContextForPrompt('今天有什么安排'))
      .toEqual([SESSION_COMMAND_CENTER_BRAIN_CONTEXT]);
    const blocks = getSessionCommandCenterBrainContextForPrompt('存草稿 2');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toBe(SESSION_COMMAND_CENTER_BRAIN_CONTEXT);
    expect(blocks[1]).toContain('<morning_brief_save_draft>');
    // 与桌面装配路的产物同形：withSessionCommandCenterBrain 的尾部即这份清单
    const options = withSessionCommandCenterBrain(undefined, '存草稿 2');
    expect(options.turnSystemContext?.slice(-2)).toEqual(blocks);
  });

  // FU1：英文晨报的标记链。en 档晨间分诊的草稿块头是 "Draft N (not sent)"，
  // 规则块必须把中英两种块头与两种任务名都写明，英文回复才能在英文晨报里找到那封草稿。
  it('规则块同时点名中英两种草稿块头与两种任务名；英文回复 save draft N 也命中', () => {
    const blocks = getSessionCommandCenterBrainContextForPrompt('save draft 1');
    expect(blocks).toHaveLength(2);
    const block = blocks[1] ?? '';
    expect(block).toContain('<morning_brief_save_draft>');
    expect(block).toContain('「草稿 N（未发送）」');
    expect(block).toContain('"Draft N (not sent)"');
    expect(block).toContain('「晨间分诊」');
    expect(block).toContain('"Morning triage"');
  });
});

// ============================================================================
// 单轮 Office 文件交付的前台面扩展（N-HOME-STARTER-CARDS-FILES r2）
// 首屏卡点击的周报/表格轮必须把原生生成工具送进模型可见面，同时委派入口出局——
// 否则前台没有 Bash，模型只剩「写脚本 + delegate_task 派后台」，后台 terminal_write
// 撞审批卡死，整轮「运行失败」（r1 真机实录）。
// ============================================================================

describe('getTextForegroundToolNamesForPrompt — 文件交付扩展', () => {
  // 用首屏卡的完整正文，而不是截短样本。中文周报卡的示例素材含「供应商接口」，
  // isDocumentTask 会被代码语境否决；工具面必须仍按 .docx 把 docx_generate 送上轮。
  const weeklyZh = chatTranscriptZh.chat.suggestions.weeklyReport.prompt;
  const weeklyEn = chatTranscriptEn.chat.suggestions.weeklyReport.prompt;
  const sheetZh = chatTranscriptZh.chat.suggestions.sheetAnalysis.prompt;
  const sheetEn = chatTranscriptEn.chat.suggestions.sheetAnalysis.prompt;

  it.each([
    ['zh 周报卡', weeklyZh, ['docx_generate']],
    ['en 周报卡', weeklyEn, ['docx_generate']],
    ['zh 表格卡', sheetZh, ['excel_generate', 'DocEdit']],
    ['en 表格卡', sheetEn, ['excel_generate', 'DocEdit']],
  ])('%s：前台面按需纳入生成工具', (_label, prompt, expected) => {
    const names = getTextForegroundToolNamesForPrompt(prompt);
    for (const name of expected) {
      expect(names).toContain(name);
    }
    // 基础面前成员原样保留
    for (const name of ['Read', 'Write', 'Edit', 'AskUserQuestion']) {
      expect(names).toContain(name);
    }
  });

  it('表格阅读或改写轮把 ExcelAutomate 放进前台面，生成卡与普通轮不放', () => {
    const readPrompt = '工作区里有一份物业服务合同的 Excel，帮我说明一下这份合同讲了什么。';
    const revisePrompt = '把这份物业服务合同的 Excel 里的公式改写一下。';
    const readFace = getTextForegroundToolNamesForPrompt(readPrompt);
    const reviseFace = getTextForegroundToolNamesForPrompt(revisePrompt);
    expect(readFace).toContain('ExcelAutomate');
    expect(reviseFace).toContain('ExcelAutomate');
    expect(readFace).not.toContain('Bash');
    expect(reviseFace).not.toContain('Bash');
    expect(getTextForegroundToolNamesForPrompt(sheetZh)).not.toContain('ExcelAutomate');
    expect(getTextForegroundToolNamesForPrompt(sheetEn)).not.toContain('ExcelAutomate');
    expect(getTextForegroundToolNamesForPrompt('你好，帮我看看今天有什么安排'))
      .toEqual(getTextForegroundToolNames());
  });

  it('跑宏轮（.xlsm / 宏 / macro）把 ExcelAutomate 放进前台面，交接才带得上前台点名的那次调用', () => {
    for (const prompt of [
      'Please run the RefreshTotals macro in budget.xlsm so the totals are recalculated.',
      '帮我运行 budget.xlsm 里的 RefreshTotals 宏，把合计重新算一遍。',
      'Run the VBA macro in the Excel workbook so the totals update.',
    ]) {
      const face = getTextForegroundToolNamesForPrompt(prompt);
      expect(face, prompt).toContain('ExcelAutomate');
      expect(face, prompt).not.toContain('Bash');
    }
    // 只提 .xlsm 文件名、没有读/改/跑宏的意图：基础面不变。
    expect(getTextForegroundToolNamesForPrompt('budget.xlsm 在哪个文件夹？')).toEqual(getTextForegroundToolNames());
  });

  it('非交付轮的前台面保持基础面不变', () => {
    expect(getTextForegroundToolNamesForPrompt('你好，帮我看看今天有什么安排'))
      .toEqual(getTextForegroundToolNames());
    expect(getTextForegroundToolNamesForPrompt('打开 report.docx 看看结论'))
      .toEqual(getTextForegroundToolNames());
    // PR review 2026-10-15（rework r2）：对已有文件的转换/另存不是「从内容生成交付物」，
    // 生成器进面只会把模型引去重新生成一份 Word；这类轮保持基础面（委派后台可执行
    // 真实转换）。
    expect(getTextForegroundToolNamesForPrompt('把已有 report.docx 转成 PDF 发我'))
      .toEqual(getTextForegroundToolNames());
    expect(getTextForegroundToolNamesForPrompt('帮我把 report.docx 另存到桌面'))
      .toEqual(getTextForegroundToolNames());
    expect(getTextForegroundToolNamesForPrompt('convert report.docx to PDF and send it over'))
      .toEqual(getTextForegroundToolNames());
  });

  it('withSessionCommandCenterBrain 带 prompt 时把生成工具写进 allowlist', () => {
    const options = withSessionCommandCenterBrain(undefined, weeklyZh);
    expect(options.allowedToolNames).toContain('docx_generate');
    const base = withSessionCommandCenterBrain(undefined);
    expect(base.allowedToolNames).toEqual(getTextForegroundToolNames());
  });
});

describe('文件交付轮的模型可见工具面（组装末端形状）', () => {
  it.each([
    '把 sales-rr58.xlsx 做成 10 页 PPT',
    '请读取任务文件夹里的 sales-rr58.xlsx 这张销售表，做成一份 10 页的 PPT（.pptx），保存到任务文件夹，做完告诉我文件在哪。',
    '把 notes.docx 做成 10 页幻灯片',
  ])('保留演示稿后台交接：%s', async (prompt) => {
    const { getCoreToolDefinitions } = await import('../../../src/host/tools/dispatch/toolDefinitions');
    const { filterToolsByRunPolicyObserved } = await import('../../../src/host/agent/runtime/toolRunPolicy');
    expect(detectTaskFeatures(prompt)).toMatchObject({
      isOneTurnFileDeliverable: false, isExcelFileDeliverable: false,
      isWordFileDeliverable: false, isPPTTask: true,
    });
    const allowedToolNames = getTextForegroundToolNamesForPrompt(prompt);
    expect(allowedToolNames).toContain('delegate_task');
    expect(allowedToolNames).not.toContain('ToolSearch');
    const surface = filterToolsByRunPolicyObserved(getCoreToolDefinitions({}), {
      allowedToolNames, messages: [{ role: 'user', content: prompt }],
    } as Parameters<typeof filterToolsByRunPolicyObserved>[1]);
    expect(surface.map(tool => tool.name)).toContain('delegate_task');
  });

  it.each([
    '把 sales-rr58.xlsx 做成 10 页 PPT，保存到任务文件夹，做完告诉我文件在哪。',
    'Convert data.xlsx to PowerPoint',
  ])('将表格读取和演示稿生成一起派给后台：%s', (prompt) => {
    expect(getSessionCommandCenterTurnRulesForPrompt(prompt).join(' ')).toContain('call delegate_task first');
  });

  it.each([
    '不要在后台跑，把 data.xlsx 做成 PPT',
    '读取 data.xlsx 总结一下',
    '对比 data.xlsx 和 deck.pptx',
  ])('不为拒绝后台或非转换请求增加派发指令：%s', (prompt) => {
    expect(getSessionCommandCenterTurnRulesForPrompt(prompt).join(' ')).not.toContain('call delegate_task first');
  });

  it.each([[true, true], [false, false], [undefined, false]])('设计画布开着=%s：画布工具最终送到模型=%s', async (active, visible) => {
    const { DESIGN_CANVAS_TOOL_NAMES, getCoreToolDefinitions, withDesignCanvasTools } = await import('../../../src/host/tools/dispatch/toolDefinitions');
    const { filterToolsByRunPolicyObserved } = await import('../../../src/host/agent/runtime/toolRunPolicy');
    const prompt = '画一只在月球上喝咖啡的猫';
    // 桌面与 web 两条装配路必须给出同一份白名单
    const desktop = withSessionCommandCenterBrain({ executionIntent: { designCanvasActive: active } }, prompt).allowedToolNames;
    expect(desktop).toEqual(getTextForegroundToolNamesForPrompt(prompt, undefined, undefined, undefined, active));
    const surface = filterToolsByRunPolicyObserved(withDesignCanvasTools(getCoreToolDefinitions({}), active), {
      allowedToolNames: desktop, messages: [{ role: 'user', content: prompt }],
    } as Parameters<typeof filterToolsByRunPolicyObserved>[1]).map((tool) => tool.name);
    for (const name of DESIGN_CANVAS_TOOL_NAMES) expect(surface.includes(name), name).toBe(visible);
    expect(desktop?.includes('image_analyze') ?? false).toBe(visible);
    expect(surface).not.toContain('Bash');
  });

  it.each(['把 note.md 转成 .xlsx', '生成一份 budget.xlsx'])('保留单轮表格交付：%s', (prompt) => {
    expect(detectTaskFeatures(prompt).isOneTurnFileDeliverable).toBe(true);
  });

  it('周报卡：docx_generate 可见，delegate_task / spawn_agent 不可见', async () => {
    const { getCoreToolDefinitions, getLoadedDeferredToolDefinitions } = await import('../../../src/host/tools/dispatch/toolDefinitions');
    const { getToolSearchService } = await import('../../../src/host/services/toolSearch');
    const { filterToolsByRunPolicy } = await import('../../../src/host/agent/runtime/toolRunPolicy');

    const prompt = weeklyPromptForSurface();
    const allowed = getTextForegroundToolNamesForPrompt(prompt);
    // 与 deferredToolPreload 的白名单预载同语义：非 core 的白名单成员送上轮
    const service = getToolSearchService();
    for (const name of allowed) service.preloadTools([name], 'surface-test');
    const tools = [...getCoreToolDefinitions({}), ...getLoadedDeferredToolDefinitions()];
    const surface = filterToolsByRunPolicy(tools, {
      allowedToolNames: allowed,
      messages: [{ role: 'user', content: prompt }],
    } as any).map((definition) => definition.name);

    expect(surface).toContain('docx_generate');
    expect(surface).toContain('Write');
    expect(surface).not.toContain('delegate_task');
    expect(surface).not.toContain('spawn_agent');
    expect(surface).not.toContain('Bash');
    const reminders = getSystemReminders(prompt);
    expect(reminders.some((item) => item.includes('docx_generate'))).toBe(true);
    for (const absent of ['委派提醒', '并行派发提醒', '数据处理任务', '文档生成任务']) {
      expect(reminders.some((item) => item.includes(absent))).toBe(false);
    }
  });

  it('表格卡：excel_generate 与 DocEdit 可见，delegate_task 不可见', async () => {
    const { getCoreToolDefinitions, getLoadedDeferredToolDefinitions } = await import('../../../src/host/tools/dispatch/toolDefinitions');
    const { getToolSearchService } = await import('../../../src/host/services/toolSearch');
    const { filterToolsByRunPolicy } = await import('../../../src/host/agent/runtime/toolRunPolicy');

    const prompt = sheetPromptForSurface();
    const allowed = getTextForegroundToolNamesForPrompt(prompt);
    const service = getToolSearchService();
    for (const name of allowed) service.preloadTools([name], 'surface-test');
    const tools = [...getCoreToolDefinitions({}), ...getLoadedDeferredToolDefinitions()];
    const surface = filterToolsByRunPolicy(tools, {
      allowedToolNames: allowed,
      messages: [{ role: 'user', content: prompt }],
    } as any).map((definition) => definition.name);

    expect(surface).toContain('excel_generate');
    expect(surface).toContain('DocEdit');
    expect(surface).not.toContain('delegate_task');
    expect(surface).not.toContain('spawn_agent');
    expect(surface).not.toContain('Bash');
    const reminders = getSystemReminders(prompt);
    expect(reminders.some((item) => item.includes('excel_generate'))).toBe(true);
    for (const absent of ['委派提醒', '并行派发提醒', '数据处理任务']) {
      expect(reminders.some((item) => item.includes(absent))).toBe(false);
    }
  });
});

function weeklyPromptForSurface(): string {
  return chatTranscriptZh.chat.suggestions.weeklyReport.prompt;
}

function sheetPromptForSurface(): string {
  return chatTranscriptZh.chat.suggestions.sheetAnalysis.prompt;
}

// ============================================================================
// 连接器工具 per-turn 进面（N-FG-CONNECTOR-TOOLS，ADR-059 修订）
// 「发邮件/建日程/设提醒」命中意图 × 设置启用 × registry 就绪时，连接器读写工具
// 进文字前台 allowlist；无意图轮零新增（前缀缓存守卫）；权限与审批链路不动。
// registry 是真实单例：darwin 上 configure 才注册（Linux CI 整组跳过，
// 见 memory darwin-only 连接器注册表测试桥）。
// ============================================================================
const darwinForConnectors = process.platform === 'darwin';
const CONNECTOR_ALL = ['reminders', 'mail', 'calendar'];

describe.skipIf(!darwinForConnectors)('getTextForegroundToolNamesForPrompt — 连接器 per-turn 进面', () => {
  beforeEach(() => {
    connectorMocks.enabledNative = [];
    getConnectorRegistry().configure([]);
  });

  it('意图 × 启用 × 就绪（unchecked）：该连接器读写工具进前台 allowlist', () => {
    connectorMocks.enabledNative = CONNECTOR_ALL;
    getConnectorRegistry().configure(CONNECTOR_ALL);

    const mail = getTextForegroundToolNamesForPrompt('给 noreply@example.com 发封邮件，说明明天的会议改到下午3点');
    expect(mail).toEqual(expect.arrayContaining(['mail', 'mail_send', 'mail_draft']));
    const calendar = getTextForegroundToolNamesForPrompt('帮我在日历里建个日程，明天下午3点到4点团队周会');
    expect(calendar).toEqual(expect.arrayContaining(['calendar', 'calendar_create_event']));
    const reminders = getTextForegroundToolNamesForPrompt('提醒我明天早上9点核对发版清单');
    expect(reminders).toEqual(expect.arrayContaining(['reminders', 'reminders_create']));
    // 基础面前成员原样保留
    for (const name of ['Read', 'Write', 'Edit', 'AskUserQuestion']) {
      expect(mail).toContain(name);
    }
  });

  it.each([
    '提醒我明天早上九点给阳台的花浇水。',
    '帮我加个待办，明早九点给阳台的花浇水。',
    'Remind me tomorrow at 9 AM to water the balcony flowers.',
  ])('exposes direct reminder creation for %s', (prompt) => {
    connectorMocks.enabledNative = ['reminders'];
    getConnectorRegistry().configure(['reminders']);

    expect(getTextForegroundToolNamesForPrompt(prompt)).toContain('reminders_create');
  });

  it('withSessionCommandCenterBrain 带 prompt 时把连接器工具写进 allowlist（桌面路）', () => {
    connectorMocks.enabledNative = ['mail'];
    getConnectorRegistry().configure(['mail']);
    const options = withSessionCommandCenterBrain(undefined, '给 a@b.c 发封邮件说会议改期');
    expect(options.allowedToolNames).toContain('mail_send');
    // 单轮只带命中的连接器：未命中的 calendar/reminders 不进面
    expect(options.allowedToolNames).not.toContain('calendar_create_event');
    expect(options.allowedToolNames).not.toContain('reminders_create');
  });

  // #3448（connector off claims no events）：未启用时只放命中连接器的读工具，让模型拿到
  // 「未连接」的工具结果去转述，而不是零信号下答「没有」；写工具一律不进面。
  // 生产 registry 只按 enabledNative 配置，未启用连接器不在 registry，读工具执行即 NOT_INITIALIZED。
  it('未启用：只多出命中连接器的读工具，写工具不进面', () => {
    getConnectorRegistry().configure(CONNECTOR_ALL);
    expect(getTextForegroundToolNamesForPrompt('给 a@b.c 发封邮件说会议改期'))
      .toEqual([...getTextForegroundToolNames(), 'mail']);
  });

  // rework r1（PR #2808 ai-review）：手选/专家连接器收窄必须透传——范围外即使意图
  // 命中也不进 allowlist。否则 run policy 白名单放行范围外连接器写、deferred 预载却
  // 按收窄不送 schema，同一轮两个判决互相矛盾。
  it('手选/专家收窄连接器范围：范围外即使意图命中也不进面', () => {
    connectorMocks.enabledNative = CONNECTOR_ALL;
    getConnectorRegistry().configure(CONNECTOR_ALL);

    // 直接调用形态（web 路传 config.toolScope?.allowedConnectorIds）
    expect(getTextForegroundToolNamesForPrompt('给 a@b.c 发封邮件说会议改期', ['calendar']))
      .toEqual(getTextForegroundToolNames());

    // 桌面路形态：withSessionCommandCenterBrain 从 options.toolScope 透传
    // （withWorkbenchTurnSystemContext 已把手选/专家并进 options.toolScope）
    const options = withSessionCommandCenterBrain(
      { toolScope: { allowedConnectorIds: ['calendar'] } },
      '给 a@b.c 发封邮件说会议改期',
    );
    for (const absent of ['mail', 'mail_send', 'mail_draft']) {
      expect(options.allowedToolNames).not.toContain(absent);
    }

    // 双意图轮：范围内的 calendar 保留，范围外的 mail 剔除
    const dual = withSessionCommandCenterBrain(
      { toolScope: { allowedConnectorIds: ['calendar'] } },
      '给 a@b.c 发封邮件，再帮我建个日程',
    );
    expect(dual.allowedToolNames).toContain('calendar_create_event');
    expect(dual.allowedToolNames).not.toContain('mail_send');
    expect(dual.allowedToolNames).not.toContain('mail_draft');
  });

  it('就绪不可用（非 darwin）：不进面', () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      connectorMocks.enabledNative = CONNECTOR_ALL;
      getConnectorRegistry().configure(CONNECTOR_ALL);
      expect(getTextForegroundToolNamesForPrompt('给 a@b.c 发封邮件说会议改期'))
        .toEqual(getTextForegroundToolNames());
    } finally {
      Object.defineProperty(process, 'platform', original);
      getConnectorRegistry().configure([]);
    }
  });

  it('无连接器意图的轮次零新增（前缀缓存守卫）', () => {
    connectorMocks.enabledNative = CONNECTOR_ALL;
    getConnectorRegistry().configure(CONNECTOR_ALL);
    expect(getTextForegroundToolNamesForPrompt('explain this repo'))
      .toEqual(getTextForegroundToolNames());
    expect(getTextForegroundToolNamesForPrompt('你好，帮我看看今天有什么安排'))
      .toEqual(getTextForegroundToolNames());
  });

  it('存草稿轮与连接器扩展同轮命中时 mail_draft 不重复', () => {
    connectorMocks.enabledNative = ['mail'];
    getConnectorRegistry().configure(['mail']);
    const names = getTextForegroundToolNamesForPrompt('存草稿 1');
    expect(names.filter((name) => name === 'mail_draft')).toHaveLength(1);
  });

  it('前台进面不降低连接器写工具的审批链路：C1 确定性 ask 仍生效', async () => {
    const { connectorWriteAskClassification } = await import('../../../src/host/tools/connectorTokenWrite');
    const { mailSendSchema } = await import('../../../src/host/tools/modules/connectors/mailSend.schema');
    // schema 不做常驻前台声明：进面只靠 per-turn 判据（allowInTextForeground 仍是 false/缺省）
    expect(mailSendSchema.allowInTextForeground).not.toBe(true);
    expect(mailSendSchema.permissionLevel).toBe('write');
    const classification = connectorWriteAskClassification(
      mailSendSchema.name,
      { subject: '会议改期', to: ['noreply@example.com'] },
      mailSendSchema.permissionLevel!,
      Date.now(),
    );
    expect(classification?.decision).toBe('ask');
    expect(classification?.trustBoundary).toBe(true);
    expect(classification?.reason).toContain('需要你确认');
  });

  it('语音窄工具面不受影响：不含任何连接器写工具（ADR-059 语音通道不变）', async () => {
    const { VOICE_TOOL_DEFINITIONS } = await import('../../../src/host/services/voice/voiceTools');
    const names = VOICE_TOOL_DEFINITIONS.map((definition) => definition.name);
    for (const absent of ['mail', 'mail_send', 'mail_draft', 'calendar', 'calendar_create_event', 'reminders', 'reminders_create']) {
      expect(names).not.toContain(absent);
    }
  });

  it('brain 提示词讲明连接器工具直调 + 审批卡在聊天内确认', () => {
    const block = getSessionCommandCenterBrainContextForPrompt('给 a@b.c 发封邮件')[0];
    expect(block).toContain('不派 delegate_task');
    expect(block).toContain('确认卡片');
    expect(block).toContain('只在工具返回成功后才说已发送或已创建');
  });
});

// N-FIX-ATTACH-IMAGE-ANALYZE-GLOB-WASTE-FU1：看不见图的模型带图片附件时，前台白名单补 image_analyze。
describe('带图片附件的前台文字轮', () => {
  const image = {
    id: 'a1', type: 'image' as const, category: 'image' as const, name: 'receipt.png',
    size: 10, mimeType: 'image/png', path: '/tmp/receipt.png',
  };
  const textOnly = { provider: 'zhipu', model: 'glm-5' };
  const vision = { provider: 'claude', model: 'claude-sonnet-4-6' };
  const prompt = '这张报销单总额是多少？';

  it('文本模型 + 图片：末尾追加 image_analyze，其余与无图轮逐字相同', () => {
    const base = getTextForegroundToolNamesForPrompt(prompt);
    const names = getTextForegroundToolNamesForPrompt(prompt, undefined, { attachments: [image], model: textOnly });
    expect(names).toEqual([...base, 'image_analyze']);
  });

  it('无图片 / 视觉模型 / 无路径图片 / 非图片附件：与今天逐字相同', () => {
    const base = getTextForegroundToolNamesForPrompt(prompt);
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, { attachments: [], model: textOnly })).toEqual(base);
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, { attachments: [image], model: vision })).toEqual(base);
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, { attachments: [{ ...image, path: undefined }], model: textOnly })).toEqual(base);
    expect(getTextForegroundToolNamesForPrompt(prompt, undefined, {
      attachments: [{ ...image, type: 'file', category: 'pdf' as never }], model: textOnly,
    })).toEqual(base);
  });

  it('桌面入口 withSessionCommandCenterBrain 与 web 同判；无图轮不变', () => {
    const withImage = withSessionCommandCenterBrain(undefined, prompt, { attachments: [image], model: textOnly });
    expect(withImage.allowedToolNames).toContain('image_analyze');
    const noImage = withSessionCommandCenterBrain(undefined, prompt);
    expect(noImage.allowedToolNames).toEqual(getTextForegroundToolNamesForPrompt(prompt));
    expect(noImage.allowedToolNames).not.toContain('image_analyze');
    expect(withSessionCommandCenterBrain(undefined, prompt, { attachments: [image], model: vision }).allowedToolNames)
      .toEqual(noImage.allowedToolNames);
  });
});

describe('自由文本跨时区定时任务路由（N-FIX-CRON-FREE-TEXT-SCHEDULE-ROUTING）', () => {
  it.each([
    '每天北京时间晚上 9 点提醒我整理周报',
    '每晚北京时间 9 点提醒我整理周报',
    'every night at 9pm Beijing time remind me to organize my weekly report',
  ])('直达 schedule_task 并收起 delegate_task，同时预载与回合规则同步：%s', async (prompt) => {
    const { getDeferredToolsToPreloadForTurn } = await import('../../../src/host/agent/runtime/contextAssembly/deferredToolPreload');
    const { TurnState } = await import('../../../src/host/agent/runtime/turnState');

    const face = getTextForegroundToolNamesForPrompt(prompt);
    expect(face).toContain('schedule_task');
    expect(face).not.toContain('delegate_task');
    expect(face).not.toContain('Bash');
    expect(face).not.toContain('ToolSearch');

    const desktop = withSessionCommandCenterBrain(undefined, prompt);
    expect(desktop.allowedToolNames).toEqual(face);

    const preloaded = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      messages: [{ id: 'u', role: 'user', content: prompt, timestamp: 1 }],
      turn: TurnState.forTest(),
    });
    expect(preloaded).toContain('schedule_task');

    const rules = getSessionCommandCenterTurnRulesForPrompt(prompt).join('\n');
    expect(rules).toContain('<schedule_task_draft>');
    expect(rules).toContain('北京时间');
    expect(rules).toContain('纽约时间');
    expect(rules).toContain('周期提醒');
  });

  it('非新建类请求与明确点名 CLI/代码/故障排查时保留 delegate_task', () => {
    for (const prompt of [
      'how do I create a scheduled task in Neo?',
      'the daily auto backup failed, check the log',
      '查看每天的提醒事项',
      'remind me tomorrow 3pm to call Mr Wang',
      '用 Bash 每天定时运行 backup.sh',
    ]) {
      expect(getTextForegroundToolNamesForPrompt(prompt), prompt).toContain('delegate_task');
    }
  });
});

describe('NEO-005/006/064/072/068 creative task routing and standalone execution', () => {
  it('NEO-006/NEO-064: opens local execution tools when user explicitly asks to work without other agents while keeping delegation stripped by run policy', async () => {
    const { filterToolsByRunPolicy } = await import('../../../src/host/agent/runtime/toolRunPolicy');
    const { TurnState } = await import('../../../src/host/agent/runtime/turnState');
    const prompt = '制作 moon.png、moon.mp4 和 game.html，不要再委派其他代理。';
    const face = getTextForegroundToolNamesForPrompt(prompt);
    expect(face).toEqual(expect.arrayContaining(['Bash', 'image_generate', 'image_analyze', 'Browser']));

    const turn = TurnState.forTest();
    turn.beginRun(prompt);
    const filtered = filterToolsByRunPolicy(
      face.map((name) => ({
        name,
        description: name,
        inputSchema: { type: 'object' as const, properties: {} },
        outputSchema: { type: 'object' as const, properties: {} },
        requiresPermission: false,
        permissionLevel: 'read' as const,
      })),
      {
        allowedToolNames: face,
        foregroundToolFace: true,
        messages: [{ id: 'u-alone', role: 'user', content: prompt, timestamp: 1 }],
        turn,
      } as never,
    ).map((tool) => tool.name);

    expect(filtered).toContain('Bash');
    expect(filtered).not.toContain('delegate_task');
    expect(filtered).not.toContain('spawn_agent');

    // Web routes + AgentOrchestrator both pass foregroundFace through resolveRoleChatToolFace.
    // When sessionAsksToWorkAlone is true (both on the initial turn and continuation turns),
    // Bash/Browser must remain available while ordinary foreground turns still strip them.
    const { resolveRoleChatToolFace } = await import('../../../src/host/app/morningBriefSaveDraftTools');
    const { sessionAsksToWorkAlone } = await import('../../../src/host/app/sessionCommandCenterBrain');
    expect(sessionAsksToWorkAlone(prompt)).toBe(true);
    const afterRoleFace = resolveRoleChatToolFace(prompt, face, undefined, undefined, true);
    expect(afterRoleFace).toContain('Bash');
    expect(afterRoleFace).toContain('Browser');

    const { getDeferredToolsToPreloadForTurn } = await import('../../../src/host/agent/runtime/contextAssembly/deferredToolPreload');
    const preloaded = getDeferredToolsToPreloadForTurn({
      enableToolDeferredLoading: true,
      memoryMode: 'off',
      executionIntent: undefined,
      messages: [{ id: 'u-alone', role: 'user', content: prompt, timestamp: 1 }],
      goalMode: false,
      turn: { runUserPrompt: prompt, skillToolBoundary: undefined } as never,
      deniedToolNames: [],
      allowedToolNames: afterRoleFace,
      toolScope: undefined,
      foregroundToolFace: true,
      agentId: undefined,
      unattendedTurn: false,
    });
    expect(preloaded).toContain('Browser');

    const followUp = '继续，请立刻运行已写好的本地脚本完成剩余缺失作品并核验落盘。';
    const history = [{ id: 'u-1', role: 'user' as const, content: prompt, timestamp: 1 }];
    expect(sessionAsksToWorkAlone(followUp, history)).toBe(true);
    const followUpFace = getTextForegroundToolNamesForPrompt(followUp, undefined, undefined, history);
    const followUpAfterRoleFace = resolveRoleChatToolFace(
      followUp, followUpFace, undefined, undefined, true, undefined, history,
    );
    expect(followUpAfterRoleFace).toContain('Bash');

    const normalPrompt = '帮我写一份计划，先用 Bash 看看目录。';
    expect(sessionAsksToWorkAlone(normalPrompt)).toBe(false);
    const normalAfterRoleFace = resolveRoleChatToolFace(
      normalPrompt, getTextForegroundToolNamesForPrompt(normalPrompt), undefined, undefined, true,
    );
    expect(normalAfterRoleFace).not.toContain('Bash');

    const rules = getSessionCommandCenterTurnRulesForPrompt(prompt).join('\n');
    expect(rules).toContain('never tell the user to run scripts or build the deliverables themselves');
  });

  it('NEO-072/NEO-068: guides cohesive end-to-end delegation and non-blocking checklist decline on creative deliverables', () => {
    const prompt = '请做一页 16:9 的中文投屏页 reading.pptx。';
    const rules = getSessionCommandCenterTurnRulesForPrompt(prompt).join('\n');
    expect(rules).toContain('delegate the full end-to-end production');
    expect(rules).toContain('if the user declines a checklist operation, do not retry checklist tools and do not stop the task');
  });

  it('routes single self-contained HTML/SVG files to foreground Read/Edit/Write without unnecessary delegate_task', () => {
    for (const prompt of [
      '把 coffee_landing.html 的主色改成暖棕色并保存。',
      '做一个单文件离线网页 landing.html，展示咖啡品牌故事。',
      '做一个单文件矢量海报 poster.svg，包含中文标题和图标。',
    ]) {
      const rules = getSessionCommandCenterTurnRulesForPrompt(prompt).join('\n');
      expect(rules, prompt).toContain('Produce or update the file directly in the foreground using Read/Edit/Write without calling delegate_task');
      expect(rules, prompt).not.toContain('delegate the full end-to-end production');
    }

    for (const delegated of [
      '做一个单文件网页 index.html，并用浏览器打开截图验收。',
      '根据 workshops.csv 同时生成 brief.pptx 和 report.html。',
      '用 Bash 脚本批量重命名文件并生成 index.html。',
    ]) {
      const rules = getSessionCommandCenterTurnRulesForPrompt(delegated).join('\n');
      expect(rules, delegated).toContain('delegate the full end-to-end production');
    }
  });
});
