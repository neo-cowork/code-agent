import { describe, expect, it, vi } from 'vitest';
import type { ModelRouter } from '../../../src/host/model/modelRouter';
import { webFetchSchema } from '../../../src/host/tools/modules/network/webFetch.schema';
import { webSearchSchema } from '../../../src/host/tools/modules/network/webSearch.schema';
import type { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { ToolExecutionResult } from '../../../src/host/tools/types';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ models: { default: '', providers: {} } }),
    getApiKey: () => '',
    onSettingsUpdated: () => () => {},
  }),
}));

import { ResearchExecutor } from '../../../src/host/research/researchExecutor';
import { DeepResearchMode } from '../../../src/host/research/deepResearchMode';

const NO_SOURCES_NOTICE = '本次调研没有收集到可引用的来源，以下内容未经来源核实。';
const REPORT_PROMPT_HEAD = '请基于以下研究内容，生成一份完整的研究报告';
const BATTERY_COMPARISON_TOPIC = '对比磷酸铁锂和钠离子家用储能电池的安全、寿命和价格';
const CATL_URL = 'https://www.catl.com/en/news/sodium-ion-2026';
const NREL_URL = 'https://www.nrel.gov/docs/lfp-cycle-life.pdf';

/** 研究计划：一个搜索步骤 + 一个分析步骤（planner 的 JSON 契约）。 */
const FAILED_QUERY = 'sodium-ion battery safety';
const FAILURE_LINE = '搜索未成功 [sodium-ion battery safety]：这次没有拿到可用的搜索结果。';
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
      searchQueries: [FAILED_QUERY],
    },
    { id: 'step_2', title: '对比分析', description: '基于资料对比', stepType: 'analysis' },
  ],
  expectedOutput: '结构化综述',
};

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

const INTERNAL = /Unknown tool|web_search|WebSearch|\/Users\/|ECONNREFUSED|127\.0\.0\.1|internal_search_backend/;

async function runResearch(
  failure: 'returned' | 'throws' | 'empty' | 'rejected',
  partial: boolean,
  fetchPage: (url: unknown) => ToolExecutionResult = () => ({ success: false, error: 'fetch failed' }),
) {
  const reportPrompts: string[] = [];
  const analysisPrompts: string[] = [];
  const plan = structuredClone(PLAN_JSON);
  if (partial) plan.steps[0].searchQueries!.push('LFP cycle life');
  const chat = vi.fn(async ({ messages }: ChatRequest) => {
    const prompt = messages[0].content;
    if (prompt.includes(REPORT_PROMPT_HEAD)) {
      reportPrompts.push(prompt);
      // Echo the research section so leaks can also surface in the final report.
      const section = prompt.split('## 搜集两种电池的公开资料')[1]?.split('## 对比分析')[0];
      return { content: '# 调研\n\n' + section + (partial ? '\n依据 [src1] [src2]。' : '') };
    }
    if (prompt.includes('"clarifiedTopic"')) return { content: JSON.stringify(plan) };
    if (prompt.includes('You are a research quality evaluator')) {
      return { content: JSON.stringify({ is_sufficient: true, recommendation: 'proceed' }) };
    }
    if (prompt.includes('## 已收集信息')) analysisPrompts.push(prompt);
    return { content: '分析完成' };
  });
  const execute = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolExecutionResult> => {
    if (name === webFetchSchema.name) return fetchPage(args.url);
    const { query } = args;
    if (name !== webSearchSchema.name) return { success: false, error: 'unexpected tool' };
    if (query === 'LFP cycle life') return SEARCH_WITH_TWO_URLS;
    if (failure === 'throws') throw new Error('ECONNREFUSED 127.0.0.1:9 internal_search_backend');
    if (failure === 'empty') return { success: true, result: '' };
    return { success: false, error: 'Unknown tool: web_search at /Users/x/tmp/search.ts' };
  });
  const mode = new DeepResearchMode({
    modelRouter: { chat } as unknown as ModelRouter,
    toolExecutor: { execute } as unknown as ToolExecutor,
    onEvent: () => {},
  });
  const result = await mode.run(BATTERY_COMPARISON_TOPIC);
  expect(result.success).toBe(true);
  if (failure !== 'rejected') {
    expect(execute).toHaveBeenCalledWith(webSearchSchema.name, expect.objectContaining({ query: FAILED_QUERY }), {});
  }
  expect(reportPrompts.length).toBeGreaterThan(0);
  expect(analysisPrompts.length).toBeGreaterThan(0);
  for (const prompt of [...reportPrompts, ...analysisPrompts]) {
    expect(prompt).toContain(FAILURE_LINE);
    expect(prompt).not.toMatch(INTERNAL);
  }
  const report = result.report!;
  expect(report.content).toContain(FAILURE_LINE);
  expect(report.content).not.toMatch(INTERNAL);
  const fetchArgs = execute.mock.calls.filter(([name]) => name === webFetchSchema.name).map(([, args]) => args);
  return { report, reportPrompts, analysisPrompts, fetchArgs, step: result.plan!.steps[0].result! };
}

describe('DeepResearchMode search failures', () => {
  it.each(['returned', 'throws', 'empty'] as const)('%s without sources', async failure => {
    const { report, step } = await runResearch(failure, false);
    expect(step).toBe(FAILURE_LINE);
    expect(report.content.startsWith(NO_SOURCES_NOTICE)).toBe(true);
    expect(report.sources).toEqual([]);
  });

  async function checkMixedSearch(failure: 'throws' | 'returned' | 'rejected') {
    const { report, reportPrompts, step } = await runResearch(failure, true);
    expect(step).toContain(FAILURE_LINE);
    expect(step).toContain('LFP home batteries reach about 6000 cycles.');
    for (const prompt of reportPrompts) {
      expect(prompt).toContain('LFP home batteries reach about 6000 cycles.');
      expect(prompt).toContain(`[src1] www.catl.com — ${CATL_URL}`);
      expect(prompt).toContain(`[src2] www.nrel.gov — ${NREL_URL}`);
    }
    expect(report.sources.map(source => source.url)).toEqual([CATL_URL, NREL_URL]);
    expect(report.content).toContain('LFP home batteries reach about 6000 cycles.');
    expect(report.content).toContain(`依据 [[1]](${CATL_URL}) [[2]](${NREL_URL})。`);
  }

  it.each(['throws', 'returned'] as const)('%s alongside a successful parallel query', checkMixedSearch);

  it('isolates a rejected query promise alongside a successful parallel query', async () => {
    // Ordinary tool errors are caught inside this method, before allSettled sees them.
    const executor = ResearchExecutor.prototype as unknown as {
      executeSearchWithFetch(query: string): Promise<string[]>;
    };
    const search = vi.spyOn(executor, 'executeSearchWithFetch')
      .mockRejectedValueOnce(new Error('Unknown tool: web_search at /Users/x/tmp/search.ts'));
    try {
      await checkMixedSearch('rejected');
      expect(search).toHaveBeenNthCalledWith(1, FAILED_QUERY);
      expect(search).toHaveBeenNthCalledWith(2, 'LFP cycle life');
    } finally {
      search.mockRestore();
    }
  });
});

describe('DeepResearchMode page fetches', () => {
  it('(a) supplies every required schema key and the originating query for each URL', async () => {
    const { fetchArgs } = await runResearch('returned', true);
    expect(fetchArgs.map(args => args.url)).toEqual([CATL_URL, NREL_URL]);
    for (const args of fetchArgs) {
      for (const key of webFetchSchema.inputSchema.required!) {
        expect(args).toHaveProperty(key);
      }
      expect(args.prompt).toEqual(expect.stringContaining('LFP cycle life'));
    }
  });

  it('(b) includes fetched page text under its source reference in the report prompt', async () => {
    const page = 'Full article only: the test used a 0.5C discharge rate.';
    const { reportPrompts } = await runResearch('returned', true, url => ({
      success: true, result: url === NREL_URL ? page : 'Other article',
    }));
    for (const prompt of reportPrompts) {
      expect(prompt).toContain(`### 来源: [src2]\n${page}`);
      expect(prompt).toContain(`[src2] www.nrel.gov — ${NREL_URL}`);
    }
  });

  it('(c) preserves snippets and citations when a fetch rejects without leaking its error', async () => {
    const { report, reportPrompts, analysisPrompts, fetchArgs } = await runResearch('returned', true, url => {
      if (url === CATL_URL) throw new Error('page request rejected');
      return { success: false, error: 'page request failed' };
    });
    expect(fetchArgs).toHaveLength(2);
    for (const text of [...reportPrompts, ...analysisPrompts, report.content]) {
      expect(text).toContain('Sodium-ion packs keep 90% capacity at -20°C.');
      expect(text).toContain('LFP home batteries reach about 6000 cycles.');
      expect(text).not.toMatch(/page request|web_fetch/);
    }
    expect(report.sources.map(source => source.url)).toEqual([CATL_URL, NREL_URL]);
    expect(report.content).toContain(`依据 [[1]](${CATL_URL}) [[2]](${NREL_URL})。`);
  });
});
