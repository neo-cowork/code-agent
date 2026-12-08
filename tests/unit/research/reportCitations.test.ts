// 深度调研报告的引用核对（FB-3577）：同一张有序来源表既写进报告提示词，也用于收尾核对
// 正文里的 [srcN] / [src:N] 标记——表里有的变成可点链接并进来源列表，表外的去掉；
// 表为空时提示词禁止写标记，报告开头如实说明没有可引用的来源。
// 只在边界放替身（ModelRouter.chat、ToolExecutor.execute），其余走真实的
// DeepResearchMode / SemanticResearchOrchestrator → ReportGenerator 链路。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelRouter } from '../../../src/host/model/modelRouter';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { webFetchSchema } from '../../../src/host/tools/modules/network/webFetch.schema';
import { webSearchSchema } from '../../../src/host/tools/modules/network/webSearch.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import type { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { ToolExecutionResult } from '../../../src/host/tools/types';
import type { AgentEvent } from '../../../src/shared/contract';
import type { ResearchPlan, ResearchReport } from '../../../src/host/research/types';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ models: { default: '', providers: {} } }),
    getApiKey: () => '',
    onSettingsUpdated: () => () => {},
  }),
}));

import { DeepResearchMode } from '../../../src/host/research/deepResearchMode';
import { ReportGenerator } from '../../../src/host/research/reportGenerator';
import { SemanticResearchOrchestrator } from '../../../src/host/research/semanticResearchOrchestrator';

const NO_SOURCES_NOTICE = '本次调研没有收集到可引用的来源，以下内容未经来源核实。';
const REPORT_PROMPT_HEAD = '请基于以下研究内容，生成一份完整的研究报告';
const BATTERY_COMPARISON_TOPIC = '对比磷酸铁锂和钠离子家用储能电池的安全、寿命和价格';
const CATL_URL = 'https://www.catl.com/en/news/sodium-ion-2026';
const NREL_URL = 'https://www.nrel.gov/docs/lfp-cycle-life.pdf';

/** 研究计划：一个搜索步骤 + 一个分析步骤（planner 的 JSON 契约）。 */
const PLAN_JSON = {
  clarifiedTopic: '2026 年家用储能电池怎么选：磷酸铁锂与钠离子的安全、寿命、价格',
  objectives: ['比较安全性', '比较循环寿命与价格'],
  steps: [
    {
      id: 'step_1',
      title: '搜集两种电池的公开资料',
      description: '网络搜索',
      stepType: 'research',
      needSearch: true,
      searchQueries: ['LFP vs sodium-ion home storage battery 2026'],
    },
    { id: 'step_2', title: '对比分析', description: '基于资料对比', stepType: 'analysis' },
  ],
  expectedOutput: '结构化综述',
};

const SEARCH_UNAVAILABLE: ToolExecutionResult = { success: false, error: 'Search unavailable' };

/** 两条结果的搜索输出（WebSearch 的 markdown 列表形状）。 */
const SEARCH_WITH_TWO_URLS: ToolExecutionResult = {
  success: true,
  result: [
    '1. **CATL sodium-ion cells for home storage** — ' + CATL_URL,
    '   Sodium-ion packs keep 90% capacity at -20°C.',
    '2. **NREL LFP cycle life study** — ' + NREL_URL,
    '   LFP home batteries reach about 6000 cycles.',
  ].join('\n'),
};

type ChatRequest = { messages: Array<{ role: string; content: string }> };

/** 按提示词类型应答的模型替身；报告提示词原样收集，供断言提示词里的来源表。 */
function modelStub(reportText: string) {
  const reportPrompts: string[] = [];
  const chat = vi.fn(async (request: ChatRequest) => {
    const prompt = request.messages[0]?.content ?? '';
    if (prompt.includes(REPORT_PROMPT_HEAD)) {
      reportPrompts.push(prompt);
      return { content: reportText, finishReason: 'stop' as const };
    }
    if (prompt.includes('You are a research quality evaluator')) {
      return { content: JSON.stringify({ is_sufficient: true, recommendation: 'proceed' }), finishReason: 'stop' as const };
    }
    if (prompt.includes('"clarifiedTopic"')) {
      return { content: JSON.stringify(PLAN_JSON), finishReason: 'stop' as const };
    }
    if (prompt.includes('为以下研究主题生成')) {
      return { content: '["LFP vs sodium-ion home battery 2026"]', finishReason: 'stop' as const };
    }
    if (prompt.includes('分析以下搜索结果')) {
      return { content: JSON.stringify({ facts: [], gaps: [], objectiveCoverage: {} }), finishReason: 'stop' as const };
    }
    return { content: '两种电池各有取舍：钠离子耐低温，磷酸铁锂循环寿命更长。', finishReason: 'stop' as const };
  });
  return { router: { chat } as unknown as ModelRouter, reportPrompts };
}

function toolStub(search: ToolExecutionResult, fetchPage: (url: string) => ToolExecutionResult) {
  const execute = vi.fn(async (toolName: string, params: Record<string, unknown>): Promise<ToolExecutionResult> => {
    if (toolName === webSearchSchema.name) return search;
    if (toolName === webFetchSchema.name) return fetchPage(String(params.url));
    return { success: false, error: `Unknown tool: ${toolName}` };
  });
  return { execute, toolExecutor: { execute } as unknown as ToolExecutor };
}

const NO_PAGE: (url: string) => ToolExecutionResult = () => ({ success: false, error: 'fetch failed' });

async function runDeepResearch(search: ToolExecutionResult, reportText: string) {
  const model = modelStub(reportText);
  const events: AgentEvent[] = [];
  const mode = new DeepResearchMode({
    modelRouter: model.router,
    toolExecutor: toolStub(search, NO_PAGE).toolExecutor,
    onEvent: event => events.push(event),
  });
  const result = await mode.run('2026 年家用储能电池怎么选（磷酸铁锂 vs 钠离子）');
  return { result, reportPrompts: model.reportPrompts, events };
}

function completedPlan(): ResearchPlan {
  return {
    topic: 't',
    clarifiedTopic: '家用储能电池选型',
    objectives: ['比较安全性'],
    steps: [{
      id: 'step_1',
      title: '资料',
      description: '',
      stepType: 'research',
      status: 'completed',
      result: '钠离子耐低温 [src1]；磷酸铁锂约 6000 次循环 [src2]。',
    }],
    expectedOutput: '',
    createdAt: 1,
  };
}

const TWO_SOURCES: ResearchReport['sources'] = [
  { title: 'CATL 钠离子发布', url: CATL_URL },
  { title: 'NREL 循环寿命研究', url: NREL_URL },
];

async function generate(reportText: string, sources: ResearchReport['sources']) {
  const model = modelStub(reportText);
  const report = await new ReportGenerator(model.router).generate(completedPlan(), 'default', {}, sources);
  return { report, prompt: model.reportPrompts[0] ?? '' };
}

function citationMarkers(content: string): string[] {
  return content.match(/[[【]\s*src[^\]】]*[\]】]/gi) ?? [];
}

describe('deep research report citations reconcile against the source table', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('zero sources: no [src markers survive and the report opens with the no-sources notice', async () => {
    const { result, reportPrompts, events } = await runDeepResearch(
      SEARCH_UNAVAILABLE,
      // 真跑里 dogfood 模型的报告以两个换行开头（证据档 ②）
      '\n\n# 家用储能电池选型\n\n## 摘要\n\n钠离子电池更耐低温 [src:1]，磷酸铁锂循环寿命约 6000 次 [src:1][src:2]。\n\n## 结论\n\n按气候选择 [src:6]。',
    );

    expect(result.success).toBe(true);
    const report = result.report!;
    expect(report.content).not.toMatch(/\[src/i);
    expect(report.content.startsWith(`${NO_SOURCES_NOTICE}\n\n# 家用储能电池选型`)).toBe(true);
    expect(report.content).toContain('钠离子电池更耐低温，磷酸铁锂循环寿命约 6000 次。');
    expect(report.content).not.toContain('## Sources');
    expect(report.sources).toEqual([]);

    expect(reportPrompts).toHaveLength(1);
    expect(reportPrompts[0]).toContain('本次调研没有收集到任何可引用的来源');
    expect(reportPrompts[0]).toContain('正文中不要写任何引用标记');
    expect(reportPrompts[0]).not.toMatch(/^\[src\d+\] /m);

    const complete = events.find(event => event.type === 'research_complete');
    expect(complete?.data).toMatchObject({ success: true, report: { content: report.content, sources: [] } });
  });

  it('table of 2: [src:1] resolves to a listed link, [src:5] is removed', async () => {
    const { result, reportPrompts } = await runDeepResearch(
      SEARCH_WITH_TWO_URLS,
      '# 家用储能电池选型\n\n钠离子电池更耐低温 [src:1]。磷酸铁锂循环寿命最长 [src:5]。\n\n## 结论\n\n寒冷地区优先钠离子 [src:1, src:5]。',
    );

    const report = result.report!;
    expect(citationMarkers(report.content)).toEqual([]);
    expect(report.content).not.toContain('[src:5]');
    expect(report.content).toContain(`钠离子电池更耐低温 [[1]](${CATL_URL})。`);
    expect(report.content).toContain('磷酸铁锂循环寿命最长。');
    expect(report.content).toContain(`寒冷地区优先钠离子 [[1]](${CATL_URL})。`);
    // 压缩器条目只有域名作标题：列表行直接写 URL，不重复域名
    expect(report.content).toContain(`## Sources\n\n- [1] ${CATL_URL}`);
    expect(report.content).not.toContain(NREL_URL);
    expect(report.sources).toEqual([{ title: 'www.catl.com', url: CATL_URL }]);

    // 提示词里的来源表与 report.sources 是同一张表
    expect(reportPrompts[0]).toContain(`[src1] www.catl.com — ${CATL_URL}`);
    expect(reportPrompts[0]).toContain(`[src2] www.nrel.gov — ${NREL_URL}`);
    expect(reportPrompts[0]).not.toContain('[src3]');
    expect(reportPrompts[0]).toContain('只能引用上表中的来源');
  });
});

describe('ReportGenerator.generate builds the prompt from the same table it checks against', () => {
  it('empty table: prompt forbids markers, report carries the notice and no sources', async () => {
    const { report, prompt } = await generate('# 选型\n\n结论 [src:1]。依据 [src2]、[src:N]、[src:1-3]。', []);

    expect(prompt).toContain('本次调研没有收集到任何可引用的来源');
    expect(prompt).toContain('正文中不要写任何引用标记（如 [src1]、[src:1]）');
    expect(prompt).not.toContain('## 可引用来源');
    expect(prompt).toContain('5. 不要添加参考来源列表');
    expect(report.content).toBe(`${NO_SOURCES_NOTICE}\n\n# 选型\n\n结论。依据、、。`);
    expect(report.sources).toEqual([]);
  });

  it('non-empty table: prompt lists [srcN] title — url for every entry of the table that becomes report.sources', async () => {
    const { report, prompt } = await generate(
      '# 选型\n\n钠离子耐低温 [src1]，循环寿命 [src:2]；未收集的说法 [src:3]。',
      TWO_SOURCES,
    );

    expect(prompt).toContain('## 可引用来源');
    expect(prompt).toContain(`[src1] CATL 钠离子发布 — ${CATL_URL}\n[src2] NREL 循环寿命研究 — ${NREL_URL}`);
    expect(report.sources).toEqual(TWO_SOURCES);
    expect(report.content).toBe(
      `# 选型\n\n钠离子耐低温 [[1]](${CATL_URL})，循环寿命 [[2]](${NREL_URL})；未收集的说法。\n\n`
      + `## Sources\n\n- [1] CATL 钠离子发布 — ${CATL_URL}\n- [2] NREL 循环寿命研究 — ${NREL_URL}`,
    );
  });

  it('no marker cited but the table is non-empty: every entry is listed (today\'s fallback)', async () => {
    const { report } = await generate('# 选型\n\n两种电池各有取舍。', TWO_SOURCES);

    expect(report.sources).toEqual(TWO_SOURCES);
    expect(report.content).toContain(`- [1] CATL 钠离子发布 — ${CATL_URL}\n- [2] NREL 循环寿命研究 — ${NREL_URL}`);
  });

  it('cited sources are renumbered 1..k in order of first citation, inline and in the list alike', async () => {
    const { report } = await generate('# 选型\n\n循环寿命 [src:2]；低温表现 [src1]；再次提到寿命 [src2]。', TWO_SOURCES);

    expect(report.content).toBe(
      `# 选型\n\n循环寿命 [[1]](${NREL_URL})；低温表现 [[2]](${CATL_URL})；再次提到寿命 [[1]](${NREL_URL})。\n\n`
      + `## Sources\n\n- [1] NREL 循环寿命研究 — ${NREL_URL}\n- [2] CATL 钠离子发布 — ${CATL_URL}`,
    );
    expect(report.sources).toEqual([TWO_SOURCES[1], TWO_SOURCES[0]]);
  });

  it('a table URL written out in the text counts as cited; a longer URL sharing its prefix does not', async () => {
    const { report } = await generate(`# 选型\n\n详见 ${NREL_URL}，另见 ${CATL_URL}/archive 。`, TWO_SOURCES);

    expect(report.sources).toEqual([TWO_SOURCES[1]]);
    expect(citationMarkers(report.content)).toEqual([]);
  });
});

describe('SemanticResearchOrchestrator reports with state.sources as the table', () => {
  it('resolves [src:2] to the second fetched page and drops [src:9]', async () => {
    const model = modelStub('# 选型\n\n寿命数据来自实验室 [src:2]，价格趋势 [src:9]。');
    const pages: Record<string, string> = {
      [CATL_URL]: '# CATL sodium-ion launch\n钠离子电池 -20°C 保持 90% 容量。',
      [NREL_URL]: '# NREL LFP cycle life\n磷酸铁锂约 6000 次循环。',
    };
    const orchestrator = new SemanticResearchOrchestrator({
      modelRouter: model.router,
      toolExecutor: toolStub(SEARCH_WITH_TWO_URLS, url => ({ success: true, result: pages[url] })).toolExecutor,
      onEvent: () => {},
    });

    const result = await orchestrator.run(BATTERY_COMPARISON_TOPIC, true);

    expect(result.success).toBe(true);
    expect(result.state?.sources.map(source => [source.title, source.url])).toEqual([
      ['CATL sodium-ion launch', CATL_URL],
      ['NREL LFP cycle life', NREL_URL],
    ]);
    const report = result.report!;
    expect(model.reportPrompts[0]).toContain(`[src1] CATL sodium-ion launch — ${CATL_URL}\n[src2] NREL LFP cycle life — ${NREL_URL}`);
    expect(citationMarkers(report.content)).toEqual([]);
    // 表里第 2 项是唯一被引用的来源：正文与列表都连续编号为 [1]
    expect(report.content).toContain(`寿命数据来自实验室 [[1]](${NREL_URL})，价格趋势。`);
    expect(report.content).toContain(`## Sources\n\n- [1] NREL LFP cycle life — ${NREL_URL}`);
    expect(report.sources).toEqual([{ title: 'NREL LFP cycle life', url: NREL_URL }]);
  });
});

describe('research tool names resolve in the production registry', () => {
  beforeEach(() => {
    getProtocolRegistry();
  });

  it.each([
    ['DeepResearchMode', (modelRouter: ModelRouter, toolExecutor: ToolExecutor, topic: string) =>
      new DeepResearchMode({ modelRouter, toolExecutor, onEvent: () => {} }).run(topic)],
    ['SemanticResearchOrchestrator', (modelRouter: ModelRouter, toolExecutor: ToolExecutor, topic: string) =>
      new SemanticResearchOrchestrator({ modelRouter, toolExecutor, onEvent: () => {} }).run(topic, true)],
  ] as const)('%s dispatches registered search and fetch tools', async (_entry, run) => {
    const { router } = modelStub('# Home battery comparison');
    const { execute, toolExecutor } = toolStub(SEARCH_WITH_TWO_URLS, () => ({
      success: true,
      result: '# Home batteries\nLFP and sodium-ion cycle life.',
    }));

    await run(router, toolExecutor, BATTERY_COMPARISON_TOPIC);

    const names = execute.mock.calls.map(([name]) => name);
    const resolver = getToolResolver();
    for (const name of names) {
      expect(resolver.getDefinition(name), `Unregistered research tool: ${name}`).toBeDefined();
    }
    expect(names).toContain(webSearchSchema.name);
    expect(names).toContain(webFetchSchema.name);
  });
});
