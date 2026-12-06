import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '../../../src/shared/contract';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

const infoSpy = vi.fn();
vi.mock(import('../../../src/host/services/infra/logger'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createLogger: (...args: Parameters<typeof actual.createLogger>) => Object.assign(actual.createLogger(...args), {
      info: infoSpy,
      debug: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
  };
});
vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));

const {
  canHandOffToBackground,
  filterToolsByRunPolicy,
  filterToolsByRunPolicyObserved,
  isToolDeniedForRun,
  deniedToolRetryGuidance,
  deniedToolFinalReply,
} = await import('../../../src/host/agent/runtime/toolRunPolicy');
const { backgroundPreferenceOf } = await import('../../../src/host/prompts/systemReminders');
const {
  BACKGROUND_REFUSED_GUIDANCE,
  BACKGROUND_REFUSED_REPLY,
  BACKGROUND_REFUSED_REPLY_EN,
} = await import('../../../src/host/services/commandCenter/delegationGuidance');
const { buildGuestChannelAccessNote } = await import('../../../src/host/channels/channelGuestToolPolicy');
const { CHANNEL_REPLY_STYLE_INSTRUCTION } = await import('../../../src/host/channels/channelReplyBrevity');
const { wrapWithTurnSystemContext } = await import('../../../src/shared/utils/turnScaffold');

const tool = (name: string): ToolDefinition => ({
  name,
  description: name,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {},
  },
  requiresPermission: false,
  permissionLevel: 'read',
});

describe('toolRunPolicy', () => {
  it.each([
    { list: 'empty', allowedToolNames: [] },
    { list: 'absent', allowedToolNames: undefined },
  ])('keeps the guest list exact when it is $list', async ({ allowedToolNames }) => {
    const { AgentLoop } = await import('../../../src/host/agent/agentLoop');
    const loop = new AgentLoop({
      modelConfig: { provider: 'openai', model: 'test-model', apiKey: 'test' },
      toolExecutor: {} as RuntimeContext['toolExecutor'],
      messages: [], onEvent: vi.fn(), sessionId: 'guest-tool-policy',
      workingDirectory: '/tmp', memoryMode: 'off', enableHooks: false, persistLongTermMemory: false,
      allowedToolNames,
      channelGuest: { senderId: 'guest', trustVia: 'pairing' },
      toolScope: { allowedConnectorIds: ['tmeet'] },
    });
    const guest = (loop as unknown as { ctx: RuntimeContext }).ctx;
    const trusted = { ...guest, channelGuest: undefined };
    const tools = [tool('Read'), tool('ToolSearch'), tool('tmeetMeetingList')];

    expect(filterToolsByRunPolicy(tools, guest)).toEqual([]);
    expect(isToolDeniedForRun(guest, 'Read')).toBe(true);
    expect(isToolDeniedForRun(guest, 'tmeetMeetingList')).toBe(true);
    expect(filterToolsByRunPolicy(tools, trusted)).toEqual(tools);
    expect(isToolDeniedForRun(trusted, 'Read')).toBe(false);
  });

  it('filters denied tools case-insensitively for a run', () => {
    const ctx = {
      deniedToolNames: ['ask_user_question', 'AskUserQuestion'],
    } as any;

    expect(isToolDeniedForRun(ctx, 'ASK_USER_QUESTION')).toBe(true);
    expect(isToolDeniedForRun(ctx, 'AskUserQuestion')).toBe(true);
    expect(isToolDeniedForRun(ctx, 'bash')).toBe(false);

    expect(filterToolsByRunPolicy([
      tool('AskUserQuestion'),
      tool('bash'),
      tool('ask_user_question'),
    ], ctx).map((item) => item.name)).toEqual(['bash']);
  });

  it('enforces a strict allowlist before a foreground brain can call tools', () => {
    const ctx = {
      allowedToolNames: ['delegate_task', 'task_status', 'AskUserQuestion'],
      deniedToolNames: ['task_status'],
    } as any;

    expect(filterToolsByRunPolicy([
      tool('delegate_task'),
      tool('task_status'),
      tool('AskUserQuestion'),
      tool('bash'),
    ], ctx).map((item) => item.name)).toEqual(['delegate_task', 'AskUserQuestion']);
    expect(isToolDeniedForRun(ctx, 'bash')).toBe(true);
    expect(isToolDeniedForRun(ctx, 'task_status')).toBe(true);
    expect(isToolDeniedForRun(ctx, 'delegate_task')).toBe(false);
  });

  it('adds selected connector tools to the run allowlist without weakening explicit denies', () => {
    const ctx = {
      allowedToolNames: ['Read'],
      deniedToolNames: ['tmeetMeetingCreate'],
      toolScope: { allowedConnectorIds: ['tmeet'] },
    } as any;

    expect(filterToolsByRunPolicy([
      tool('Read'),
      tool('Bash'),
      tool('tmeetMeetingList'),
      tool('tmeetMeetingCreate'),
    ], ctx).map((item) => item.name)).toEqual(['Read', 'tmeetMeetingList']);
    expect(isToolDeniedForRun(ctx, 'tmeetMeetingList')).toBe(false);
    expect(isToolDeniedForRun(ctx, 'tmeetMeetingCreate')).toBe(true);
  });

  it('adds tools from selected MCP servers to the run allowlist', () => {
    const ctx = {
      allowedToolNames: ['Read'],
      toolScope: { allowedMcpServerIds: ['github'] },
    } as any;

    expect(filterToolsByRunPolicy([
      tool('Read'),
      tool('mcp__github__search_issues'),
      tool('mcp__slack__search'),
    ], ctx).map((item) => item.name)).toEqual(['Read', 'mcp__github__search_issues']);
  });

  // N-HOME-STARTER-CARDS-FILES r2：前台没有 Bash，文件交付轮看得见 delegate_task 时
  // 模型只会「写脚本 + 派后台」，后台 terminal_write 撞审批卡死，整轮「运行失败」。
  // 收掉委派入口后，工具面上的原生生成工具（docx_generate/excel_generate）成为最短路。
  describe('单轮 Office 文件交付轮的委派面收口', () => {
    const weeklyPrompt = '帮我把这周的工作要点写成一份周报（Word .docx）。请写入一个 .docx 文件，并在回复中说明生成的文件名。不要问我任何问题。';
    const sheetPrompt = 'Analyze this monthly sales dataset and generate an Excel workbook (.xlsx): include a raw-data worksheet and a summary table. Write the workbook to a .xlsx file and state the generated filename in your reply, without asking me any questions.';

    it.each([
      ['zh 周报卡', weeklyPrompt],
      ['en 表格卡', sheetPrompt],
    ])('%s：委派工具被移出，原生生成工具与读写工具保留', (_label, prompt) => {
      const ctx = { messages: [{ role: 'user', content: prompt }] } as any;

      const kept = filterToolsByRunPolicy([
        tool('delegate_task'),
        tool('spawn_agent'),
        tool('workflow'),
        tool('docx_generate'),
        tool('excel_generate'),
        tool('DocEdit'),
        tool('Read'),
        tool('Write'),
      ], ctx).map((item) => item.name);

      expect(kept).toContain('docx_generate');
      expect(kept).toContain('excel_generate');
      expect(kept).toContain('DocEdit');
      expect(kept).toContain('Read');
      expect(kept).toContain('Write');
      expect(kept).not.toContain('delegate_task');
      expect(kept).not.toContain('spawn_agent');
      expect(kept).not.toContain('workflow');
    });

    it('用户明确要后台任务：delegate_task 留在工具面；无后台字样的同类请求仍被移出', () => {
      const names = (prompt: string) => filterToolsByRunPolicy([
        tool('delegate_task'), tool('excel_generate'), tool('Read'),
      ], { messages: [{ role: 'user', content: prompt }] } as any).map((item) => item.name);

      expect(names('Start a background task: export signups.csv as an Excel file (.xlsx) and notify me when done')).toContain('delegate_task');
      expect(names('开一个后台任务，把 signups.csv 导出成 Excel 文件 .xlsx，完成后通知我')).toContain('delegate_task');
      expect(names('Export signups.csv as an Excel file (.xlsx)')).not.toContain('delegate_task');
      expect(names('不要在后台跑，直接把 signups.csv 导出成 Excel 文件 .xlsx')).not.toContain('delegate_task');
      expect(names('把商家后台导出的 orders.csv 整理成 Excel 文件 .xlsx 导出')).not.toContain('delegate_task');
    });

    // 后台通道的「通知能力」：Neo 没有独立的 notify 工具——后台任务用 Bash（osascript）发系统通知，
    // 完成横幅由宿主在任务结束时发出。所以「通知没被收窄」= 委派 + 任务生命周期工具 + Bash 都留在工具面。
    it('用户明确要后台任务 + 系统通知：委派、任务生命周期与通知所用的 Bash 都不被运行策略收窄', () => {
      const all = ['delegate_task', 'task_status', 'steer_task', 'cancel_task', 'Bash', 'excel_generate', 'Read'];
      const kept = (prompt: string) => filterToolsByRunPolicy(
        all.map(tool), { messages: [{ role: 'user', content: prompt }] } as any,
      ).map((item) => item.name);

      for (const prompt of [
        'Start a background task: export signups.csv as an Excel file (.xlsx) and notify me with a system notification when done',
        '开一个后台任务：把 signups.csv 导出成 Excel 文件（.xlsx），做完后用系统通知提醒我',
      ]) {
        expect(kept(prompt)).toEqual(all);
      }
      expect(kept('Export signups.csv as an Excel file (.xlsx)')).not.toContain('delegate_task');
    });

    it('前台白名单 + 文件交付：生成工具进面，委派工具出局（组装末端形状）', () => {
      const ctx = {
        allowedToolNames: [
          'Read', 'Write', 'Edit', 'Glob', 'Grep', 'ListDirectory', 'AskUserQuestion',
          'delegate_task', 'task_status', 'steer_task', 'cancel_task', 'spawn_agent',
          'docx_generate',
        ],
        messages: [{ role: 'user', content: weeklyPrompt }],
      } as any;

      const kept = filterToolsByRunPolicy([
        tool('Read'), tool('Write'), tool('Edit'), tool('AskUserQuestion'),
        tool('delegate_task'), tool('task_status'), tool('steer_task'), tool('cancel_task'),
        tool('spawn_agent'), tool('docx_generate'), tool('Bash'),
      ], ctx).map((item) => item.name);

      expect(kept).toContain('docx_generate');
      expect(kept).toContain('Write');
      expect(kept).not.toContain('delegate_task');
      expect(kept).not.toContain('spawn_agent');
      expect(kept).not.toContain('Bash');
    });

    it.each([
      ['读取已有 docx（无生成动词）保留委派入口', '打开 report.docx 看看结论'],
      ['复杂大型交付保留委派入口', '全面深入地研究这个行业，生成一份完整报告 .docx'],
      ['闲聊保留委派入口', '你好'],
      ['zh 转换已有 docx 保留委派入口（PR review 2026-10-15）', '把已有 report.docx 转成 PDF 发我'],
      ['zh 保存到桌面保留委派入口', '帮我把 report.docx 保存到桌面'],
      ['en convert docx to PDF 保留委派入口', 'convert report.docx to PDF and send it over'],
    ])('%s', (_label, prompt) => {
      const ctx = { messages: [{ role: 'user', content: prompt }] } as any;

      expect(filterToolsByRunPolicy([
        tool('delegate_task'),
        tool('Read'),
      ], ctx).map((item) => item.name)).toEqual(['delegate_task', 'Read']);
    });
  });

  // PR review 2026-10-15（rework r2）：竞品简报卡是「少量实体 + 单轮交付」的小范围
  // 对比，host 触发策略必须收掉委派面——留在面上时委派倾向模型（glm-5.3 类）会把
  // 首轮改道进 spawn_agent/swarm，用户点卡得到「已派后台」而非对比表（2026-10-11
  // 缺陷复现路径）。大型多维任务的委派面不受影响（见上下各用例）。
  describe('小范围单轮对比轮的委派面收口', () => {
    const competitorZh = '写一份竞品简报（示例场景）：市场以「团队协作工具」为例，只对比 Notion、飞书、钉钉 3 家，各按 5 个维度整理，先用一张对比表收拢，再给 3 条简短结论。现在就开始写，一轮内交付完整简报，不要问我任何问题。';
    const competitorEn = 'Write a competitor brief: compare exactly Notion, Lark, and DingTalk across 5 dimensions. Start writing now and deliver the full brief in one turn, without asking me any questions.';

    it.each([
      ['zh 竞品卡形', competitorZh],
      ['en 竞品卡形', competitorEn],
    ])('%s：委派工具被移出，读写工具保留', (_label, prompt) => {
      const ctx = { messages: [{ role: 'user', content: prompt }] } as any;

      expect(filterToolsByRunPolicy([
        tool('spawn_agent'),
        tool('AgentSpawn'),
        tool('delegate_task'),
        tool('workflow_orchestrate'),
        tool('Read'),
      ], ctx).map((item) => item.name)).toEqual(['Read']);
    });

    it('大型多维任务的委派面不受影响（无回归）', () => {
      const ctx = {
        messages: [{
          role: 'user',
          content: 'Perform a comprehensive security, performance, quality, frontend, backend, database, and API audit across the entire codebase with independent findings and a complete report.',
        }],
      } as any;

      expect(filterToolsByRunPolicy([
        tool('spawn_agent'),
        tool('delegate_task'),
        tool('Read'),
      ], ctx).map((item) => item.name)).toEqual(['spawn_agent', 'delegate_task', 'Read']);
    });

    // rework r3（PR review 2026-10-15）：收口判定按「本轮 prompt」判，不按全会话
    // 历史扫——扫全量 user 消息会让一次竞品卡轮把同会话**之后所有轮**的委派面
    // 永久收掉（文字前台没有终端，「跑测试/装依赖/并行调研」再也派不了后台）。
    describe('收口只作用于当前轮，不跨轮粘住', () => {
      it('竞品卡轮之后的普通轮：delegate_task 与 spawn_agent 回到工具面', () => {
        const ctx = {
          messages: [
            { role: 'user', content: competitorZh },
            { role: 'assistant', content: '竞品简报已交付（对比表 + 3 条结论）。' },
            { role: 'user', content: '帮我跑一下单元测试并修复失败' },
          ],
        } as any;

        const kept = filterToolsByRunPolicy([
          tool('delegate_task'),
          tool('spawn_agent'),
          tool('task'),
          tool('Read'),
        ], ctx).map((item) => item.name);

        expect(kept).toContain('delegate_task');
        expect(kept).toContain('spawn_agent');
        expect(kept).toContain('task');
        expect(kept).toContain('Read');
      });

      it('同轮内注入的 user 角色消息不解除收口：判定只认 run 起始 prompt', async () => {
        const { TurnState } = await import('../../../src/host/agent/runtime/turnState');
        const turn = new TurnState();
        turn.beginRun(competitorZh);
        const ctx = {
          turn,
          messages: [
            { role: 'user', content: competitorZh },
            { role: 'assistant', content: '开始整理对比表' },
            // 轮内注入的 user 角色消息（autoApprovePlan 合成确认 / runtimeSteer 同形）：
            // 它不是本轮开跑的 prompt，不许因为它而漏判 bounded 收口。
            { role: 'user', content: '确认执行，请按计划开始实现。' },
          ],
        } as any;

        expect(filterToolsByRunPolicy([
          tool('spawn_agent'),
          tool('delegate_task'),
          tool('Read'),
        ], ctx).map((item) => item.name)).toEqual(['Read']);
      });
    });
  });

  // FB-327：create-role 种子轮（/create-role 前导）不是指挥台轮，propose_role 可见；
  // 用户的访谈应答是普通文本轮 → 撞上前台 brain 白名单 → propose_role/list_experts 被
  // 「Run policy toolset: 6 -> 4」静默裁掉 → 模型只能念稿停摆。strict 流程面工具必须
  // 穿过前台白名单（deny 语义不变）。
  describe('strict skill 流程面 vs 前台白名单（FB-327）', () => {
    const foregroundFace = ['AskUserQuestion', 'Glob', 'Grep', 'Read'];
    const strictBoundary = {
      skillName: 'create-role',
      allowedTools: ['propose_role', 'exit_role_flow', 'list_experts', 'ask_user_question', 'read_file', 'glob', 'grep'],
      strict: true,
    };

    it('跟进轮：边界工具（propose_role/list_experts/exit_role_flow）不被白名单裁掉', () => {
      const ctx = {
        allowedToolNames: foregroundFace,
        turn: { skillToolBoundary: strictBoundary },
      } as any;

      const kept = filterToolsByRunPolicy([
        tool('AskUserQuestion'),
        tool('Glob'),
        tool('Grep'),
        tool('Read'),
        tool('propose_role'),
        tool('list_experts'),
        tool('exit_role_flow'),
        tool('Bash'),
      ], ctx).map((item) => item.name);

      expect(kept).toContain('propose_role');
      expect(kept).toContain('list_experts');
      expect(kept).toContain('exit_role_flow');
      expect(kept).not.toContain('Bash');
    });

    it('allowedTools 里的别名（ask_user_question/read_file）归一后同样豁免', () => {
      const ctx = {
        allowedToolNames: foregroundFace,
        turn: { skillToolBoundary: strictBoundary },
      } as any;
      expect(filterToolsByRunPolicy([
        tool('AskUserQuestion'),
        tool('Read'),
      ], ctx).map((item) => item.name)).toEqual(['AskUserQuestion', 'Read']);
    });

    it('无 strict 边界时白名单语义不变（回归钉）', () => {
      const ctx = { allowedToolNames: foregroundFace } as any;
      expect(filterToolsByRunPolicy([
        tool('propose_role'),
        tool('Read'),
      ], ctx).map((item) => item.name)).toEqual(['Read']);
    });

    it('显式 deny 仍然一票否决边界工具', () => {
      const ctx = {
        allowedToolNames: foregroundFace,
        deniedToolNames: ['propose_role'],
        turn: { skillToolBoundary: strictBoundary },
      } as any;
      expect(isToolDeniedForRun(ctx, 'propose_role')).toBe(true);
    });
  });

  // 2026-08-09 委派入口歧义单：收窄日志只打数量时，「24 -> 9 砍掉了谁」在日志里查不到，
  // 只能翻真库反推。这三条钉住「名字必须打出来」，别再退回纯数量。
  describe('收窄可观测性', () => {
    it('把被剔除的工具名打进日志——数量之外还要点名', () => {
      infoSpy.mockClear();
      const ctx = { allowedToolNames: ['delegate_task', 'Read'] } as any;

      const kept = filterToolsByRunPolicyObserved([
        tool('delegate_task'),
        tool('Read'),
        tool('spawn_agent'),
        tool('workflow_orchestrate'),
      ], ctx);

      expect(kept.map((item) => item.name)).toEqual(['delegate_task', 'Read']);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      // 先钉「日志带了第二个载荷参数」，退回纯数量日志时失败信息直指原因，不是 TypeError。
      expect(infoSpy.mock.calls[0]).toHaveLength(2);
      const [message, payload] = infoSpy.mock.calls[0];
      expect(message).toContain('narrowed 4 -> 2');
      // 承重断言：真机那次真正需要看到的就是这个名字在 removed 里。
      expect(payload.removed).toEqual(['spawn_agent', 'workflow_orchestrate']);
      expect(payload.removedOverflow).toBeUndefined();
    });

    it('剔除数超过上限时截断并报告溢出条数，不静默丢弃', () => {
      infoSpy.mockClear();
      const ctx = { allowedToolNames: ['Read'] } as any;
      const tools = [tool('Read'), ...Array.from({ length: 25 }, (_, i) => tool(`t${i}`))];

      filterToolsByRunPolicyObserved(tools, ctx);

      const payload = infoSpy.mock.calls[0][1];
      expect(payload.removed).toHaveLength(20);
      expect(payload.removed[0]).toBe('t0');
      expect(payload.removedOverflow).toBe(5);
    });

    it('没有收窄时完全静音', () => {
      infoSpy.mockClear();
      filterToolsByRunPolicyObserved([tool('Read')], {} as any);
      expect(infoSpy).not.toHaveBeenCalled();
    });
  });

  // issue #1994：headless/管道跑批里 AskUserQuestion 无人应答，白等一轮还触发
  // 问句未答冻结，整轮作废。无人值守轮必须把它收出工具面；有人值守原样保留。
  describe('无人值守轮 AskUserQuestion 收口', () => {
    it('unattendedTurn=true 时两个名字等价形都移出工具面', () => {
      const ctx = { unattendedTurn: true } as any;

      expect(filterToolsByRunPolicy([
        tool('AskUserQuestion'),
        tool('ask_user_question'),
        tool('Read'),
        tool('Bash'),
      ], ctx).map((item) => item.name)).toEqual(['Read', 'Bash']);
    });

    it('无人值守 + 显式白名单也不许把 AskUserQuestion 捞回来', () => {
      const ctx = { unattendedTurn: true, allowedToolNames: ['AskUserQuestion', 'Read'] } as any;

      expect(filterToolsByRunPolicy([
        tool('AskUserQuestion'),
        tool('Read'),
      ], ctx).map((item) => item.name)).toEqual(['Read']);
    });

    it('有人值守轮（unattendedTurn 缺省/false）保留 AskUserQuestion，交互行为不变', () => {
      for (const ctx of [{} as any, { unattendedTurn: false } as any]) {
        expect(filterToolsByRunPolicy([
          tool('AskUserQuestion'),
          tool('Read'),
        ], ctx).map((item) => item.name)).toEqual(['AskUserQuestion', 'Read']);
      }
    });

    it('无人值守收窄也走可观测性日志（点名 removed）', () => {
      infoSpy.mockClear();
      const ctx = { unattendedTurn: true } as any;

      const kept = filterToolsByRunPolicyObserved([
        tool('AskUserQuestion'),
        tool('Read'),
      ], ctx);

      expect(kept.map((item) => item.name)).toEqual(['Read']);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      const [message, payload] = infoSpy.mock.calls[0];
      expect(message).toContain('narrowed 2 -> 1');
      expect(payload.removed).toEqual(['AskUserQuestion']);
    });

    // ai-review PR#2009：无人值守时重试指引不许再把模型引回已移除的 AskUserQuestion。
    it('无人值守时 deniedToolRetryGuidance 不再声称 AskUserQuestion 可用', () => {
      expect(deniedToolRetryGuidance({ unattendedTurn: true } as any))
        .toContain('state the missing input in your final text');
      expect(deniedToolRetryGuidance({ unattendedTurn: true } as any))
        .not.toContain('AskUserQuestion remains available');
      // 有人值守且无显式 deny：指引保持旧行为。
      expect(deniedToolRetryGuidance({} as any))
        .toContain('AskUserQuestion remains available');
    });
  });

  // 重试用尽后发给用户的那一句：说原因 + 下一步，中英同步；通道访客另说访客身份、谁能放开、在哪放开。
  describe('deniedToolFinalReply', () => {
    const TELEGRAM_GUEST = { senderId: '7654321', trustVia: 'allowlist' as const };
    // 与生产同形：访客说明（英文）+ IM 回复纪律（中文）拼在 <user_request> 前面。
    const channelPrompt = (userText: string, guest?: { senderId: string; trustVia: 'allowlist' | 'pairing' }) =>
      wrapWithTurnSystemContext([
        ...(guest ? [buildGuestChannelAccessNote(['Read', 'calendar'], guest, userText, 'zh-CN')] : []),
        CHANNEL_REPLY_STYLE_INSTRUCTION,
      ], userText);
    const ctxFor = (prompt: string, extra: Record<string, unknown> = {}) =>
      ({ turn: { runUserPrompt: prompt }, allowedToolNames: ['Read', 'calendar'], unattendedTurn: true, ...extra }) as any;

    it('Telegram 访客（中文）：访客身份、电脑主人、设置 → 通道、白名单用户 ID 和他自己的用户 ID', () => {
      const reply = deniedToolFinalReply(ctxFor(channelPrompt('帮我查一下今天 AI 圈最重要的 3 条新闻', TELEGRAM_GUEST), { channelGuest: TELEGRAM_GUEST }));
      expect(reply).toBe('你现在是访客身份，这件事要用的功能没有对访客开放，所以没有做。想用的话，请这台电脑的主人在 Neo「设置 → 通道」里编辑这个通道，把你的用户 ID 7654321 加进「白名单用户 ID」，然后再发一次。');
    });

    it('Telegram 访客（英文）：同一句英文版，语言按用户原话判，不被前置的中文 IM 纪律带偏', () => {
      const reply = deniedToolFinalReply(ctxFor(channelPrompt('Find the top 5 AI news items this week', TELEGRAM_GUEST), { channelGuest: TELEGRAM_GUEST }));
      expect(reply).toBe('You are chatting as a guest, and what this request needs is not open to guests, so it was not done. If you need it, ask the owner of this computer to open Neo Settings → Channels, edit this channel, add your user ID 7654321 to Allowlisted user IDs, then send it again.');
    });

    it('飞书/Lark 访客：走私聊配对，不给飞书没有的设置项，也不报 open_id', () => {
      const guest = { senderId: 'ou_guest_open_id', trustVia: 'pairing' as const };
      const zh = deniedToolFinalReply(ctxFor(channelPrompt('帮我查一下今天的新闻', guest), { channelGuest: guest }));
      const en = deniedToolFinalReply(ctxFor(channelPrompt('Look up the news for today', guest), { channelGuest: guest }));
      expect(zh).toContain('你现在是访客身份');
      expect(zh).toContain('私聊这个机器人拿到配对码');
      expect(zh).toContain('「自动化 → 待过目」');
      expect(en).toContain('send this bot a direct message to get a pairing code');
      expect(en).toContain('Automations → Review inbox');
      for (const reply of [zh, en]) {
        expect(reply).not.toContain('ou_guest_open_id');
        expect(reply).not.toMatch(/白名单用户 ID|Allowlisted user IDs/);
      }
    });

    it('非访客：不再只说「超出范围」，带原因和下一步，中英同步', () => {
      const zh = deniedToolFinalReply(ctxFor(channelPrompt('帮我查一下今天的新闻')));
      const en = deniedToolFinalReply(ctxFor(channelPrompt('Look up the news for today')));
      expect(zh).toBe('这件事要用的功能在这次对话里没有开放，所以没有做。你可以换个说法告诉我想要的结果，我用这里能用的办法再试一次。');
      expect(en).toBe('What this request needs is not available in this conversation, so I did not do it. Tell me the result you want in other words and I will try again with what I can use here.');
      for (const reply of [zh, en]) expect(reply).not.toMatch(/访客|guest|7654321/i);
    });

    it('访客不会拿到「交给后台任务」那句：访客没有后台任务可交', () => {
      const reply = deniedToolFinalReply(ctxFor(channelPrompt('帮我整理一下文件夹', TELEGRAM_GUEST), {
        channelGuest: TELEGRAM_GUEST, foregroundToolFace: true, unattendedTurn: false, allowedToolNames: ['Read', 'delegate_task'],
      }));
      expect(reply).toContain('你现在是访客身份');
      expect(reply).not.toContain('后台任务');
    });

    it('用户拒绝后台时返回专用解释与下一步，且「交给后台做」能把偏好翻回 requested', () => {
      expect(backgroundPreferenceOf('交给后台做')).toBe('requested');
      expect(backgroundPreferenceOf('run it in the background')).toBe('requested');
      expect(backgroundPreferenceOf('分别在后台跑')).toBe('requested');
      expect(backgroundPreferenceOf('特别说明：请在后台任务里做')).toBe('requested');
      expect(backgroundPreferenceOf('就在这里做个确认，主体交给后台做')).toBe('requested');

      expect(backgroundPreferenceOf('别交给后台')).toBe('refused');
      expect(backgroundPreferenceOf('这份报告别交给后台')).toBe('refused');
      expect(backgroundPreferenceOf('不要放后台')).toBe('refused');
      expect(backgroundPreferenceOf('就在这里做')).toBe('refused');
      expect(backgroundPreferenceOf('就在这儿做')).toBe('refused');
      expect(backgroundPreferenceOf('直接在这个对话里做')).toBe('refused');
      expect(backgroundPreferenceOf('就在这个对话里做')).toBe('refused');
      expect(backgroundPreferenceOf("don't run it in the background")).toBe('refused');
      expect(backgroundPreferenceOf('do it right here in this chat')).toBe('refused');
      expect(backgroundPreferenceOf('handle it in this conversation')).toBe('refused');

      expect(backgroundPreferenceOf('帮我查一下今天的新闻')).toBeNull();
      expect(backgroundPreferenceOf('导出管理后台数据，不要交给后台管理员')).toBeNull();
      expect(backgroundPreferenceOf('Summarize what we have done so far in this conversation.')).toBeNull();
      expect(backgroundPreferenceOf('list the images in this conversation')).toBeNull();
      expect(backgroundPreferenceOf('把之前在这个对话里做的表格发我')).toBeNull();
      expect(backgroundPreferenceOf('不要在当前会话里处理')).toBeNull();
      expect(backgroundPreferenceOf("don't do it in this conversation")).toBeNull();

      const fgZh = {
        foregroundToolFace: true,
        unattendedTurn: false,
        allowedToolNames: ['Read', 'delegate_task'],
        turn: { runUserPrompt: '帮我在计算器窗口里算一下 128 加 375，你直接在这个对话里做，别交给后台。' },
      } as any;
      expect(canHandOffToBackground(fgZh)).toBe(false);
      expect(deniedToolRetryGuidance(fgZh)).toBe(BACKGROUND_REFUSED_GUIDANCE);
      expect(deniedToolFinalReply(fgZh)).toBe(BACKGROUND_REFUSED_REPLY);

      // Non-foreground turns keep generic inability guidance even when prompt mentions refusal.
      expect(deniedToolRetryGuidance({ ...fgZh, foregroundToolFace: false })).not.toBe(BACKGROUND_REFUSED_GUIDANCE);
      expect(deniedToolFinalReply({ ...fgZh, foregroundToolFace: false })).not.toBe(BACKGROUND_REFUSED_REPLY);

      const fgEn = {
        ...fgZh,
        turn: { runUserPrompt: "Click Calculator and compute 128 + 375, don't hand it to the background." },
      } as any;
      expect(canHandOffToBackground(fgEn)).toBe(false);
      expect(deniedToolFinalReply(fgEn)).toBe(BACKGROUND_REFUSED_REPLY_EN);

      // Rewound and meta user messages must not trigger refusal.
      const withMetaAndRewound = {
        foregroundToolFace: true,
        unattendedTurn: false,
        allowedToolNames: ['Read', 'delegate_task'],
        turn: { runUserPrompt: '帮我在计算器窗口里算一下 128 加 375' },
        messages: [
          { id: 'm1', role: 'user', content: '别交给后台', isMeta: true },
          { id: 'm2', role: 'user', content: '别交给后台', visibility: 'rewound' },
          { id: 'm3', role: 'user', content: '帮我在计算器窗口里算一下 128 加 375' },
        ],
      } as any;
      expect(canHandOffToBackground(withMetaAndRewound)).toBe(true);
    });
  });
});
