import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAKE_CREATE_ROLE_PREFIX } from '../../../../src/shared/contract/roleAssets';
import type { ParsedSkill } from '../../../../src/shared/contract/agentSkill';
import {
  buildSkillInvocationContext,
  getSkillInvocationAliases,
  resolveSkillInvocation,
  resolveSkillInvocationFromSkills,
  retainSkillInvocationForTurn,
} from '../../../../src/host/services/skills/skillInvocationResolver';
import {
  registerSkillExecutor,
  runRegisteredSkillExecutor,
  unregisterSkillExecutor,
} from '../../../../src/host/services/skills/skillExecutorRegistry';
import {
  DISTILL_SKILL_NAME,
  executeDistillRun,
  registerDistillSkillExecutor,
} from '../../../../src/host/services/skills/distillExecutor';
import * as databaseService from '../../../../src/host/services/core/databaseService';
import { chatTranscriptEn, chatTranscriptZh } from '../../../../src/renderer/i18n/chatTranscript';
import { BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinSkills';

function skill(overrides: Partial<ParsedSkill> & Pick<ParsedSkill, 'name' | 'description'>): ParsedSkill {
  return {
    promptContent: '',
    basePath: `/tmp/${overrides.name}`,
    allowedTools: [],
    disableModelInvocation: false,
    userInvocable: true,
    executionContext: 'inline',
    source: 'user',
    ...overrides,
  };
}

describe('skillInvocationResolver', () => {
  it('建团队和建改角色都可查询权威专家名册', () => {
    for (const name of ['create-team', 'create-role', 'edit-role']) {
      expect(BUILTIN_SKILLS.find((skill) => skill.name === name)?.allowedTools).toContain('list_experts');
    }
  });

  it('只允许带官方段标记的 skill 在 END 之后自修补', async () => {
    const resolved = resolveSkillInvocationFromSkills('/official-notes', [skill({
      name: 'official-notes',
      description: 'official notes',
      loaded: true,
      promptContent: [
        '<!-- NEO:OFFICIAL-SKILL:BEGIN -->',
        'shipped instruction',
        '<!-- NEO:OFFICIAL-SKILL:END -->',
        'durable note',
      ].join('\n'),
    })]);

    const context = await buildSkillInvocationContext(resolved!, '/repo');
    expect(context.block).toContain('BEGIN 与 END 标记之间的官方内容只读');
    expect(context.block).toContain('END 标记之后的经验段');
  });

  // role-edit-flow 回归护栏：对话式改角色的种子 `/edit-role <roleId>` 必须确定性命中
  // edit-role 内置 skill（否则模型不进上下文 → propose_role 不可见 → 无确认卡，正是验收暴露的根因）。
  it('对话式改角色种子 /edit-role <roleId> 确定性命中 edit-role 内置 skill 并透传 roleId', () => {
    const editRole = BUILTIN_SKILLS.find((s) => s.name === 'edit-role');
    expect(editRole, 'edit-role 内置 skill 应存在').toBeTruthy();
    expect(editRole!.allowedTools).toContain('propose_role');
    expect(editRole!.userInvocable).toBe(true);

    // 与 startEditRoleChat.buildEditRoleSeed 的产物保持一致：`/edit-role <roleId>`
    const resolved = resolveSkillInvocationFromSkills('/edit-role 研究员', [editRole!]);
    expect(resolved).toMatchObject({
      matchKind: 'slash',
      args: '研究员',
      confidence: 1,
    });
    expect(resolved?.skill.name).toBe('edit-role');
  });

  it('routes a wake proposal seed into confirmation-only create-role instructions', async () => {
    const draft = '{"name":"Vendor Liaison","responsibilities":"Track vendor quotes","initialRoutine":"Review open quotes weekly"}';
    const resolved = resolveSkillInvocationFromSkills(WAKE_CREATE_ROLE_PREFIX + draft, BUILTIN_SKILLS);
    expect(resolved?.skill.name).toBe('create-role');
    expect(resolved?.matchKind).toBe('slash');
    const context = await buildSkillInvocationContext(resolved!, '/repo');
    expect(context.contextModifier.preApprovedTools).toContain('propose_role');
    expect(context.block).toContain(draft);
    expect(context.block).toContain('The user must confirm creation on the confirmation card.');
    // The skill text is Chinese, and half of the accepted English drafts came back in Chinese without this.
    expect(context.block).toContain('Write description, userExpectation and systemPrompt in the language of the draft');
  });

  it('/dream 确定性命中 dream 内置 skill，并收缩到 History + Memory 工具', async () => {
    const dream = BUILTIN_SKILLS.find((s) => s.name === 'dream');
    expect(dream, 'dream 内置 skill 应存在').toBeTruthy();
    expect(dream!.userInvocable).toBe(true);
    expect(dream!.agent).toBe('dream');
    expect(dream!.allowedTools).toEqual(expect.arrayContaining(['History', 'MemoryRead', 'MemoryWrite']));

    const resolved = resolveSkillInvocationFromSkills('/dream --auto', [dream!]);
    expect(resolved).toMatchObject({
      matchKind: 'slash',
      args: '--auto',
      confidence: 1,
    });
    expect(resolved?.skill.name).toBe('dream');

    const context = await buildSkillInvocationContext(resolved!, '/repo');
    expect(context.contextModifier.toolBoundary?.skillName).toBe('dream');
    expect(context.contextModifier.toolBoundary?.allowedTools).toEqual(expect.arrayContaining(['History', 'MemoryRead', 'MemoryWrite']));
    expect(context.block).toContain('轨迹库为权威');
    expect(context.block).toContain('不要直接查询 SQLite');
  });

  it('/distill 确定性命中 distill 内置 skill，并把 turn 收缩到只读呈现工具', async () => {
    const distill = BUILTIN_SKILLS.find((s) => s.name === 'distill');
    expect(distill, 'distill 内置 skill 应存在').toBeTruthy();
    expect(distill!.userInvocable).toBe(true);
    expect(distill!.agent).toBe('distill');
    expect(distill!.strictToolset).toBe(true);
    // 落盘发生在 service 层 executor，turn 内模型不需要任何写工具
    expect(distill!.allowedTools).not.toContain('Write');
    expect(distill!.allowedTools).not.toContain('SkillCreate');
    expect(distill!.allowedTools).not.toContain('Bash');

    const resolved = resolveSkillInvocationFromSkills('/distill --auto', [distill!]);
    expect(resolved).toMatchObject({
      matchKind: 'slash',
      args: '--auto',
      confidence: 1,
    });
    expect(resolved?.skill.name).toBe('distill');

    const context = await buildSkillInvocationContext(resolved!, '/repo');
    expect(context.contextModifier.toolBoundary?.skillName).toBe('distill');
    expect(context.contextModifier.toolBoundary?.strict).toBe(true);
  });

  describe('executor 注册表桥（buildSkillInvocationContext 的执行副作用）', () => {
    const EXEC_SKILL = 'exec-bridge-test';

    function execSkill(): ParsedSkill {
      return skill({ name: EXEC_SKILL, description: 'executor bridge test skill', promptContent: 'present the report', loaded: true });
    }

    it('注册了 executor 的 skill 显式触发 → 运行报告注入上下文块', async () => {
      const { registerSkillExecutor, unregisterSkillExecutor } = await import(
        '../../../../src/host/services/skills/skillExecutorRegistry'
      );
      registerSkillExecutor(EXEC_SKILL, async (req) => `EXECUTED with args=${req.args ?? ''}`);
      try {
        const resolved = resolveSkillInvocationFromSkills(`/${EXEC_SKILL} --auto`, [execSkill()]);
        const context = await buildSkillInvocationContext(resolved!, '/repo');
        expect(context.block).toContain('<skill-execution-report status="completed">');
        expect(context.block).toContain('EXECUTED with args=--auto');
      } finally {
        unregisterSkillExecutor(EXEC_SKILL);
      }
    });

    it('executor 抛错 → 降级为失败说明块，不打断上下文构建', async () => {
      const { registerSkillExecutor, unregisterSkillExecutor } = await import(
        '../../../../src/host/services/skills/skillExecutorRegistry'
      );
      registerSkillExecutor(EXEC_SKILL, async () => {
        throw new Error('service down');
      });
      try {
        const resolved = resolveSkillInvocationFromSkills(`/${EXEC_SKILL}`, [execSkill()]);
        const context = await buildSkillInvocationContext(resolved!, '/repo');
        expect(context.block).toContain('<skill-execution-report status="failed">');
        expect(context.block).toContain('service down');
      } finally {
        unregisterSkillExecutor(EXEC_SKILL);
      }
    });

    it('alias 模糊匹配不执行 executor，块中无执行报告', async () => {
      const { registerSkillExecutor, unregisterSkillExecutor } = await import(
        '../../../../src/host/services/skills/skillExecutorRegistry'
      );
      const executor = vi.fn(async () => 'should not run');
      registerSkillExecutor(EXEC_SKILL, executor);
      try {
        const resolved = resolveSkillInvocationFromSkills(`/${EXEC_SKILL}`, [execSkill()]);
        const aliasInvocation = { ...resolved!, matchKind: 'alias' as const };
        const context = await buildSkillInvocationContext(aliasInvocation, '/repo');
        expect(executor).not.toHaveBeenCalled();
        expect(context.block).not.toContain('skill-execution-report');
      } finally {
        unregisterSkillExecutor(EXEC_SKILL);
      }
    });

    it('未注册 executor 的 skill 行为不变（无执行报告块）', async () => {
      const plain = skill({ name: 'plain-skill', description: 'no executor', promptContent: 'plain', loaded: true });
      const resolved = resolveSkillInvocationFromSkills('/plain-skill', [plain]);
      const context = await buildSkillInvocationContext(resolved!, '/repo');
      expect(context.block).not.toContain('skill-execution-report');
    });
  });

  it('resolves a leading slash command before model intent classification', () => {
    const lobster = skill({
      name: 'lobster',
      description: '龙虾(OpenClaw VPS)：当用户提到龙虾、lobster、VPS、OpenClaw 时使用。',
      disableModelInvocation: true,
    });

    const resolved = resolveSkillInvocationFromSkills('/lobster 升级到最新版本', [lobster]);

    expect(resolved).toMatchObject({
      skill: lobster,
      matchKind: 'slash',
      args: '升级到最新版本',
      confidence: 1,
    });
  });

  it('resolves slash mentions embedded in correction text', () => {
    const lobster = skill({
      name: 'lobster',
      description: '龙虾(OpenClaw VPS)：当用户提到龙虾、lobster、VPS、OpenClaw 时使用。',
    });

    const resolved = resolveSkillInvocationFromSkills('就是/lobster啊', [lobster]);

    expect(resolved?.skill.name).toBe('lobster');
    expect(resolved?.matchKind).toBe('inline-slash');
  });

  // 2026-12-16 真机：任务书和结果摘要里的工作目录 …/Neo-dev/… 被当成用户敲了 /neo，27 次。
  it('a path segment is not an inline slash command, a typed one still is', () => {
    const neo = skill({ name: 'neo', description: 'Neo project helper.' });
    for (const path of [
      '在当前工作目录 /Users/me/Neo-dev/任务_1216_写一份示例周报 下完成两件事',
      '目录（/Users/me/Neo-dev/a）', '打开 /tmp/neo 看看', '读 ./neo', '看 ~/neo', '读 ${HOME}/neo',
      'cat /neo/readme', 'cat /neo.md', '跑 /neo-2',
    ]) expect(resolveSkillInvocationFromSkills(path, [neo]), path).toBeNull();
    for (const typed of ['用 /neo 看一下', '就是/neo啊', '先跑（/neo）', '请用：/neo。', '看 /tmp/a.txt 然后 /Neo',
      '读一下 /tmp/a.xlsx，用/neo 整理', '读一下/tmp/销售.xlsx，用/neo整理', '看 docs/a.md，再/neo', '收入/支出，用/neo 做表', '收入/支出用/neo 做表',
    ]) {
      expect(resolveSkillInvocationFromSkills(typed, [neo])?.matchKind, typed).toBe('inline-slash');
    }
  });

  it('uses metadata and frontmatter aliases without hardcoded product names', async () => {
    const deploy = skill({
      name: 'deploy-box',
      description: 'Deploy helper.',
      aliases: ['小盒子'],
      metadata: { aliases: 'box deploy,盒子部署' },
      loaded: true,
    });

    for (const [message, matchedText, source] of [
      ['把小盒子发一下', '小盒子', 'frontmatter'],
      ['盒子部署走一下', '盒子部署', 'metadata'],
    ]) {
      const resolved = resolveSkillInvocationFromSkills(message, [...BUILTIN_SKILLS, deploy]);
      expect(resolved).toMatchObject({ skill: deploy, matchKind: 'alias', matchedText, reason: `${source} alias matched` });
      const { block } = await buildSkillInvocationContext(resolved!, '/repo');
      expect(block).toContain([
        'The user message mentioned words related to this skill (see matched text below). The user did not type a slash command for this skill. Whether to use it is your call.',
        `Matched text: ${matchedText}`,
        'Skill path: /tmp/deploy-box/SKILL.md',
        `User message: ${message}`,
      ].join('\n'));
      expect(block).not.toContain('explicitly invoked');
      expect(block).not.toContain('User arguments:');
    }
  });

  it('extracts conservative trigger aliases from descriptions', async () => {
    const lobster = skill({
      name: 'lobster',
      description: '龙虾(OpenClaw VPS)：当用户提到龙虾、lobster、VPS、OpenClaw 时使用。',
      loaded: true,
    });

    const aliases = getSkillInvocationAliases(lobster).map((alias) => alias.value);

    expect(aliases).toContain('龙虾');
    expect(aliases).toContain('lobster');
    expect(resolveSkillInvocationFromSkills('将我的龙虾升级到最新版本', [lobster])?.skill.name).toBe('lobster');
    const resolved = resolveSkillInvocationFromSkills('upgrade my lobster', [lobster]);
    expect(resolved).toMatchObject({ skill: lobster, matchKind: 'alias', reason: 'description alias matched' });
    const { block } = await buildSkillInvocationContext(resolved!, '/repo');
    expect(block).toContain('Whether to use it is your call.');
    expect(block).toContain('User message: upgrade my lobster');
    expect(block).not.toContain('explicitly invoked');
  });

  // skill-alias 词边界回归：description 里的否定声明（"不要因为用户提到 page 等关键词就
  // 自动触发"）不应被解析成正面触发别名，且拉丁别名不应子串命中标识符（page_size）。
  it('does not treat a design-brief-style negated keyword list as trigger aliases', () => {
    const designBrief = skill({
      name: 'design-brief',
      description:
        '生成结构化设计简报。【仅手动触发】仅在用户明确说 `/design-brief`、"写设计简报" 时调用。' +
        '不要因为用户提到 plan/feature/page/landing/UI direction 等关键词就自动触发。',
    });

    const aliases = getSkillInvocationAliases(designBrief).map((alias) => alias.value);
    expect(aliases).not.toContain('page');
    expect(aliases).not.toContain('plan');
    expect(aliases).not.toContain('feature');
    expect(aliases).not.toContain('landing');

    expect(resolveSkillInvocationFromSkills('把 page_size 参数改成 50', [designBrief])).toBeNull();
  });

  it('/design-brief 仍确定性命中 design-brief skill', () => {
    const designBrief = skill({
      name: 'design-brief',
      description:
        '生成结构化设计简报。【仅手动触发】仅在用户明确说 `/design-brief`、"写设计简报" 时调用。' +
        '不要因为用户提到 plan/feature/page/landing/UI direction 等关键词就自动触发。',
    });

    expect(resolveSkillInvocationFromSkills('/design-brief 做个 onboarding 流程', [designBrief])?.skill.name).toBe(
      'design-brief',
    );
  });

  // 隔离验证否定回看：只测 alias 提取本身，不牵涉词边界匹配。
  // 用 "/" 分隔的关键词列表（与 design-brief 真实描述同构），确保 zzzcanary
  // 会被拆分成独立 token，而不是和后面的中文尾巴粘成一个长 alias。
  it('negation lookbehind alone strips triggers from a negated description clause', () => {
    const negated = skill({
      name: 'negation-only-tool',
      description: '一些说明。不要因为用户提到 abc/zzzcanary/def 等关键词就自动触发。',
    });

    const aliases = getSkillInvocationAliases(negated).map((alias) => alias.value);
    expect(aliases).not.toContain('zzzcanary');
  });

  // 隔离验证词边界：alias 来自 metadata（不经过否定回看），单独测子串误伤。
  it('word boundary alone prevents a short latin alias from matching inside an identifier', () => {
    const shortAlias = skill({
      name: 'short-alias-tool',
      description: 'no trigger words here.',
      metadata: { aliases: 'page' },
    });

    expect(resolveSkillInvocationFromSkills('把 page_size 参数改成 50', [shortAlias])).toBeNull();
    expect(resolveSkillInvocationFromSkills('把 page 参数改一下', [shortAlias])?.skill.name).toBe(
      'short-alias-tool',
    );
  });

  // 11-17 真机：日程标题「neo-drive 测试」把用户的 neo 技能整段注入，模型把「查完删掉」做成了「再建一条」。
  it('an authored Latin alias respects hyphenated word boundaries even when equal to the skill name', () => {
    const neo = skill({ name: 'neo', description: 'switch to the neo project.', aliases: ['neo'] });

    expect(resolveSkillInvocationFromSkills('删除日程「neo-drive 测试 123」', [neo])).toBeNull();
    expect(resolveSkillInvocationFromSkills('看一下 agent-neo 的进度', [neo])).toBeNull();
    expect(resolveSkillInvocationFromSkills('切到 neo 项目', [neo])?.reason).toBe('frontmatter alias matched');
    expect(resolveSkillInvocationFromSkills('切到 neo-项目', [neo])?.skill.name).toBe('neo');
  });

  it.each([
    'Please list the files in the workspace and review them',
    '帮我 review 一下这个方案',
    'What did this commit change?',
    '帮我看一下这个 commit 改了什么',
    'Find out when the test started',
    '帮我看看这个 test 的结果',
    'Can you explain what happened?',
    '能 explain 一下这个结论吗',
    'Show me the debug output',
    '帮我找一下 debug 日志',
    'Please open the research monitor notes',
  ])('does not resolve a builtin skill name in ordinary prose: %s', (message) => {
    expect(resolveSkillInvocationFromSkills(message, BUILTIN_SKILLS)).toBeNull();
  });

  it.each([
    ['/review x', 'slash', 'x'],
    ['see /review x', 'inline-slash', 'see /review x'],
  ])('preserves the builtin review invocation and exact context for %s', async (message, matchKind, args) => {
    const resolved = resolveSkillInvocationFromSkills(message, BUILTIN_SKILLS);
    expect(resolved).toMatchObject({ skill: { name: 'review' }, matchKind, args });
    const { block } = await buildSkillInvocationContext(resolved!, '/repo');
    expect(block).toBe([
      `<required-skill-invocation name="review" match="${matchKind}" source="builtin">`,
      'The user explicitly invoked or clearly targeted this user-invocable skill. Treat these skill instructions as required for this turn, even if the skill has disable-model-invocation enabled.',
      'Matched text: /review',
      'Skill source: builtin inline skill',
      `User arguments: ${args}`,
      '<skill-instructions>',
      resolved!.skill.promptContent,
      '</skill-instructions>',
      '</required-skill-invocation>',
    ].join('\n'));
  });

  // 常设刷新真跑：prompt 里的目标路径 status.docx 被当成名为 docx 的 skill 别名。
  // 命中后 allowed-tools 边界把 DocEdit 挡成人工审批，无人值守停车 24h，版本不落盘。
  it('a file extension is not a latin alias match', () => {
    const docx = skill({
      name: 'docx',
      description: 'Generate and manipulate Word documents. Use when the user asks to generate docx.',
      aliases: ['docx'],
    });
    const prompt = 'Write the updated result back to the SAME file at "/tmp/workspace/status.docx", overwriting it in place.';

    expect(resolveSkillInvocationFromSkills(prompt, [docx])).toBeNull();
    expect(resolveSkillInvocationFromSkills('请用 docx 生成一份项目状态报告', [docx])?.skill.name).toBe('docx');
    expect(resolveSkillInvocationFromSkills('/docx /tmp/workspace/status.docx', [docx])?.matchKind).toBe('slash');
  });

  it('does not resolve docx from its name in ordinary prose', () => {
    const docx = skill({ name: 'docx', description: 'Generate and manipulate Word documents.' });
    expect(resolveSkillInvocationFromSkills('请用 docx 生成一份项目状态报告', [...BUILTIN_SKILLS, docx])).toBeNull();
  });

  // N-HOME-STARTER-CARDS-FILES-FU2：单轮 Office 文件交付轮丢弃作者定义别名注入。
  it('drops a frontmatter alias on one-turn file delivery but keeps it on other turns and retains /docx', () => {
    const docx = skill({
      name: 'docx',
      description: 'Word 文档 AI 助手 — 读取、编辑、生成、审阅 DOCX 文件',
      aliases: ['周报排版'],
      allowedTools: ['Bash', 'Read', 'docx_generate'],
    });
    const xlsx = skill({
      name: 'xlsx',
      description: 'Excel AI 助手 — 读取、清洗、分析、生成 Excel 数据',
      allowedTools: ['Bash', 'Read', 'excel_generate'],
    });

    // 起始卡片真实提示词：只含扩展名点出的交付物，main 上本来就不命中。
    expect(resolveSkillInvocationFromSkills(
      chatTranscriptZh.chat.suggestions.weeklyReport.prompt,
      [docx],
    )).toBeNull();
    expect(resolveSkillInvocationFromSkills(
      chatTranscriptEn.chat.suggestions.sheetAnalysis.prompt,
      [xlsx],
    )).toBeNull();

    // (a) 作者定义别名命中 + 文件交付轮 → 围栏丢弃
    const alias = resolveSkillInvocationFromSkills(
      '请帮我做周报排版，交付 .docx 文件',
      [docx],
    );
    expect(alias?.matchKind).toBe('alias');
    expect(alias?.skill.name).toBe('docx');
    expect(retainSkillInvocationForTurn(alias, true)).toBeNull();

    // (b) 同一命中 + 非交付轮 → 保留
    expect(retainSkillInvocationForTurn(alias, false)?.skill.name).toBe('docx');

    // (c) 显式 /docx 斜杠调用 → 文件交付轮也保留
    const slash = resolveSkillInvocationFromSkills('/docx 生成一份周报', [docx]);
    expect(slash?.matchKind).toBe('slash');
    expect(retainSkillInvocationForTurn(slash, true)?.skill.name).toBe('docx');

    expect(retainSkillInvocationForTurn(null, true)).toBeNull();
  });

  // N-L8-ATT10 回归护栏：真机语音派活说「读取…」时命中了用户级 skill lark-markdown，
  // 整份 SKILL.md（1226 token）以 <required-skill-invocation match="alias"> 进系统提示，
  // 每轮都付且正文要求改用 lark-cli（指令跑偏）。根因是「当用户需要 X」这种场景描述句式
  // 被当成触发词表解析，X 是日常动作动词而不是用户会打出来的名字。
  it('场景描述句式（当用户需要…）里的日常动词不再当触发别名', () => {
    const larkMarkdown = skill({
      name: 'lark-markdown',
      description:
        '飞书 Markdown：查看、创建、上传、编辑和比较 Markdown 文件。当用户需要创建或编辑 Markdown 文件、'
        + '读取、修改、局部 patch 或比较差异时使用。不负责将 Markdown 导入为飞书在线文档。',
    });

    const aliases = getSkillInvocationAliases(larkMarkdown).map((alias) => alias.value);
    expect(aliases).not.toContain('读取');
    expect(aliases).not.toContain('修改');

    expect(resolveSkillInvocationFromSkills('读取一下这份会议纪要，帮我总结要点', [larkMarkdown])).toBeNull();
    expect(resolveSkillInvocationFromSkills('读取', [larkMarkdown])).toBeNull();

    // 显式调用不受影响
    expect(resolveSkillInvocationFromSkills('/lark-markdown 上传这份文件', [larkMarkdown])?.skill.name)
      .toBe('lark-markdown');
  });

  // 同上一条的正例：「当用户提到 X」声明的是用户会原话说出来的名字，必须继续命中。
  it('原话句式（当用户提到/说…）里的名字仍然是触发别名', () => {
    const lobster = skill({
      name: 'lobster',
      description: '龙虾(OpenClaw VPS)：当用户提到龙虾、lobster、VPS、OpenClaw 时使用。',
    });
    const shipSkill = skill({
      name: 'ship',
      description: '任务收口一条龙。当用户说"收口"、"合并上线"、"落地这批改动"时触发。',
    });

    expect(resolveSkillInvocationFromSkills('将我的龙虾升级到最新版本', [lobster])?.skill.name).toBe('lobster');
    expect(resolveSkillInvocationFromSkills('这批改动收口一下', [shipSkill])?.skill.name).toBe('ship');
  });

  it('does not bind ambiguous aliases to an arbitrary skill', () => {
    const first = skill({ name: 'first-tool', description: '用于共享入口。', aliases: ['共享'] });
    const second = skill({ name: 'second-tool', description: '用于共享入口。', aliases: ['共享'] });

    expect(resolveSkillInvocationFromSkills('处理共享', [first, second])).toBeNull();
  });

  it('ignores skills that are not user invocable', () => {
    const hidden = skill({
      name: 'hidden-tool',
      description: 'Hidden helper.',
      aliases: ['隐藏工具'],
      userInvocable: false,
    });

    expect(resolveSkillInvocationFromSkills('/hidden-tool run', [hidden])).toBeNull();
    expect(resolveSkillInvocationFromSkills('隐藏工具 run', [hidden])).toBeNull();
  });

  it('renders inline skill locations without a fake SKILL.md path', async () => {
    const inline = skill({
      name: 'inline-tool',
      description: 'Inline helper.',
      promptContent: 'Inline instructions',
      basePath: '',
      source: 'builtin',
      loaded: true,
    });

    const context = await buildSkillInvocationContext({
      skill: inline,
      matchedText: '/inline-tool',
      matchKind: 'slash',
      args: '',
      confidence: 1,
      aliases: [],
      reason: 'explicit slash command',
    }, '/tmp/work');

    expect(context.block).toContain('Skill source: builtin inline skill');
    expect(context.block).not.toContain('/SKILL.md');
  });

  it('does not pre-approve tools from cloud skills', async () => {
    const cloud = skill({
      name: 'cloud-tool',
      description: 'Cloud helper.',
      promptContent: 'Cloud instructions',
      basePath: '',
      source: 'cloud',
      loaded: true,
      allowedTools: ['Bash(git:*)'],
    });

    const context = await buildSkillInvocationContext({
      skill: cloud,
      matchedText: '/cloud-tool',
      matchKind: 'slash',
      args: '',
      confidence: 1,
      aliases: [],
      reason: 'explicit slash command',
    }, '/tmp/work');

    expect(context.contextModifier.preApprovedTools).toBeUndefined();
    expect(context.block).toContain('source="cloud"');
    expect(context.block).toContain('Skill source: cloud inline skill');
  });

  // role-edit-flow：strictToolset 必须流进 toolBoundary.strict，inference 才会硬收缩可见工具集
  it('strictToolset 透传到 contextModifier.toolBoundary.strict', async () => {
    const editRole = skill({
      name: 'edit-role',
      description: 'edit a role',
      promptContent: 'edit role instructions',
      basePath: '',
      source: 'builtin',
      loaded: true,
      allowedTools: ['propose_role', 'read_file'],
      strictToolset: true,
    });
    const context = await buildSkillInvocationContext({
      skill: editRole,
      matchedText: '/edit-role',
      matchKind: 'slash',
      args: '研究员',
      confidence: 1,
      aliases: [],
      reason: 'explicit slash command',
    }, '/tmp/work');
    expect(context.contextModifier.toolBoundary?.strict).toBe(true);
    expect(context.contextModifier.toolBoundary?.allowedTools).toEqual(['propose_role', 'read_file']);
    expect(context.block.match(/User arguments: 研究员/g)).toHaveLength(1);
    expect(context.block).not.toContain('User provided arguments: 研究员');
  });

  it('未设 strictToolset 的 skill → toolBoundary.strict 为 false（软边界不变）', async () => {
    const soft = skill({
      name: 'soft-skill',
      description: 'soft',
      promptContent: 'x',
      basePath: '',
      source: 'builtin',
      loaded: true,
      allowedTools: ['Read'],
    });
    const context = await buildSkillInvocationContext({
      skill: soft,
      matchedText: '/soft-skill',
      matchKind: 'slash',
      args: '',
      confidence: 1,
      aliases: [],
      reason: 'explicit slash command',
    }, '/tmp/work');
    expect(context.contextModifier.toolBoundary?.strict).toBe(false);
  });

  describe('skill chip 显式选择（resolveSkillInvocation + distill executor）', () => {
    const emptyDistillDb = {
      listSessions: () => [],
      getRecentMessages: () => [],
      searchTranscript: () => [],
    };

    afterEach(() => {
      unregisterSkillExecutor(DISTILL_SKILL_NAME);
      vi.restoreAllMocks();
    });

    it('仅挂载 distill chip（无 /distill 文本）经 resolveSkillInvocation → matchKind=chip 且运行 distill executor 注入诚实指引', async () => {
      vi.spyOn(databaseService, 'getDatabase').mockReturnValue(emptyDistillDb as never);
      registerDistillSkillExecutor();

      const body = '每周把供应商对账单 CSV 和发货单合并成差异表';
      const resolved = await resolveSkillInvocation(body, '/tmp/distill-chip-test', {
        toolScope: { allowedSkillIds: ['distill'] },
      });
      expect(resolved).not.toBeNull();
      expect(resolved).toMatchObject({
        matchKind: 'chip',
        matchedText: 'distill',
        args: body,
        confidence: 1,
      });
      expect(resolved!.skill.name).toBe('distill');
      expect(retainSkillInvocationForTurn(resolved, true)).toBe(resolved);

      const context = await buildSkillInvocationContext(resolved!, '/tmp/distill-chip-test');
      expect(context.contextModifier.toolBoundary?.skillName).toBe('distill');
      expect(context.contextModifier.toolBoundary?.strict).toBe(true);
      expect(context.block).toContain('<required-skill-invocation name="distill" match="chip"');
      expect(context.block).toContain(
        'The user explicitly invoked or clearly targeted this user-invocable skill.',
      );
      expect(context.block).toContain('<skill-execution-report status="completed">');
      expect(context.block).toContain('## What to tell the user');
      expect(context.block).toContain('There was nothing to package this time, so no draft was created.');
    });

    it('selectedSkillIds 直接传参且消息为空白时 args 为 undefined，仍按 chip 显式触发', async () => {
      vi.spyOn(databaseService, 'getDatabase').mockReturnValue(emptyDistillDb as never);
      registerDistillSkillExecutor();

      const resolved = await resolveSkillInvocation('   ', '/tmp/distill-chip-test', {
        selectedSkillIds: ['distill'],
      });
      expect(resolved).toMatchObject({
        matchKind: 'chip',
        matchedText: 'distill',
        args: undefined,
        confidence: 1,
      });
    });

    it('/distill slash 与 inline-slash 路径保持不变且同样注入诚实指引', async () => {
      registerSkillExecutor(DISTILL_SKILL_NAME, (req) =>
        executeDistillRun(req, {
          db: emptyDistillDb as never,
          inventory: async () => ({ commands: [], skills: [], agents: [], rejectedNames: [] }),
        }),
      );

      const slashResolved = await resolveSkillInvocation('/distill', '/tmp/distill-chip-test');
      expect(slashResolved?.matchKind).toBe('slash');
      const slashCtx = await buildSkillInvocationContext(slashResolved!, '/tmp/distill-chip-test');
      expect(slashCtx.block).toContain('<skill-execution-report status="completed">');
      expect(slashCtx.block).toContain('## What to tell the user');

      const inlineResolved = await resolveSkillInvocation('帮我跑一次 /distill 检查', '/tmp/distill-chip-test');
      expect(inlineResolved?.matchKind).toBe('inline-slash');
      const inlineCtx = await buildSkillInvocationContext(inlineResolved!, '/tmp/distill-chip-test');
      expect(inlineCtx.block).toContain('<skill-execution-report status="completed">');
      expect(inlineCtx.block).toContain('## What to tell the user');
    });

    it('非 executor 技能 chip 不升级为强制调用；混合选中时跳过非 executor 技能命中首个已注册 executor 技能', async () => {
      registerSkillExecutor(DISTILL_SKILL_NAME, (req) =>
        executeDistillRun(req, {
          db: emptyDistillDb as never,
          inventory: async () => ({ commands: [], skills: [], agents: [], rejectedNames: [] }),
        }),
      );
      const distill = BUILTIN_SKILLS.find((s) => s.name === 'distill')!;
      const plain = skill({ name: 'plain-hint', description: 'hint only', promptContent: 'hint', loaded: true });

      expect(
        resolveSkillInvocationFromSkills('帮我整理这份对账表', [plain, distill], {
          selectedSkillIds: ['plain-hint'],
        }),
      ).toBeNull();

      const mixed = resolveSkillInvocationFromSkills('帮我整理这份对账表', [plain, distill], {
        selectedSkillIds: ['plain-hint', 'distill'],
      });
      expect(mixed?.matchKind).toBe('chip');
      expect(mixed?.skill.name).toBe('distill');
    });

    it('alias 模糊匹配仍返回 skipped-not-explicit 且不注入 skill-execution-report', async () => {
      const executor = vi.fn(async (req) =>
        executeDistillRun(req, {
          db: emptyDistillDb as never,
          inventory: async () => ({ commands: [], skills: [], agents: [], rejectedNames: [] }),
        }),
      );
      registerSkillExecutor(DISTILL_SKILL_NAME, executor);

      const distill = BUILTIN_SKILLS.find((s) => s.name === 'distill')!;
      const directOutcome = await runRegisteredSkillExecutor({
        skillName: DISTILL_SKILL_NAME,
        args: '帮我做一次沉淀',
        workingDirectory: '/tmp/distill-chip-test',
        matchKind: 'alias',
      });
      expect(directOutcome?.status).toBe('skipped-not-explicit');

      const aliasCtx = await buildSkillInvocationContext(
        {
          skill: distill,
          matchKind: 'alias',
          matchedText: '沉淀',
          args: '帮我做一次沉淀',
          confidence: 0.85,
          aliases: ['distill'],
          reason: 'description alias matched',
        },
        '/tmp/distill-chip-test',
      );
      expect(executor).not.toHaveBeenCalled();
      expect(aliasCtx.block).not.toContain('<skill-execution-report status=');
      expect(aliasCtx.block).not.toContain('## What to tell the user');
    });
  });
});
