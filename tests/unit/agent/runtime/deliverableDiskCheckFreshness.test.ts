import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Message } from '../../../../src/shared/contract';
import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';

const request = '请根据本周的销售数据生成一份新周报，保存为 `周报.md`。';
const reply = '已生成 `周报.md`，本周销售额为 18 万元。';
const old = '# 上周销售周报\n销售额为 12 万元。';
const start = Date.now() - 10_000;
let workingDirectory: string;
let report: string;

beforeEach(() => {
  workingDirectory = mkdtempSync(join(tmpdir(), 'weekly-report-'));
  report = join(workingDirectory, '周报.md');
  writeFileSync(report, old);
  const lastWeek = new Date(start - 7 * 86_400_000);
  utimesSync(report, lastWeek, lastWeek);
});

afterEach(() => rmSync(workingDirectory, { recursive: true, force: true }));

function gate({
  prompt = request, finalText = reply, repairsUsed = 0, output = '周报.md', command = 'ls',
  declared = false, changedFiles = [] as string[], tracked = [] as string[],
} = {}) {
  const messages: Message[] = [{ id: 'request', role: 'user', content: prompt, timestamp: start }];
  if (output) messages.push({
    id: 'tool', role: 'assistant', content: '', timestamp: start + 1,
    toolCalls: [{ id: 'script', name: 'Bash', arguments: { command } }],
    toolResults: [{ toolCallId: 'script', success: true, output, metadata: { changedFiles } }],
  });
  return runDeliverableDiskCheckGate({
    messages, workingDirectory, finalText, repairsUsed,
    nudgeManager: { getModifiedFilesSince: () => tracked },
    declaredDeliverables: declared ? { finalArtifacts: ['周报.md'], declaredAtMs: start + 1 } : undefined,
  });
}

it('requests repair when a command merely lists last week’s report', async () => {
  const result = await gate();
  expect(result.action).toBe('repair');
  expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  expect(result.check.evidenceRefs).toEqual([]);
});

it('withdraws the new sales claim if the report is still unchanged after repair', async () => {
  const result = await gate({ repairsUsed: 1 });
  if (result.action !== 'pass') throw new Error('expected settled delivery');
  expect(readFileSync(report, 'utf8')).toBe(old);
  expect(result.content).toContain('交付尚未完成。');
  expect(result.content).toContain('文件没有生成');
  expect(result.content).not.toContain('18 万元');
});

it('checks a current declaration even without a filename in the reply', async () => {
  expect((await gate({ declared: true, finalText: '完成了。' })).action).toBe('repair');
});

it('checks an explicit creation claim even when no tool ran', async () => {
  expect((await gate({ output: '' })).action).toBe('repair');
});

it.each(['上次生成的周报在哪？', '请把已生成的周报再发我一次', 'Where is the report you created?'])('allows reuse for %s', async (prompt) => {
  const result = await gate({ prompt, finalText: '已生成 `周报.md`。' });
  expect(result.check.claims).toMatchObject([{ claimed: '周报.md' }]);
  expect(result.missing).toEqual([]);
  expect(result.action).toBe('pass');
});

it('accepts a script overwriting the report without outputPath', async () => {
  writeFileSync(join(workingDirectory, 'weekly.cjs'), "require('node:fs').writeFileSync('周报.md', '# 本周销售周报：18 万元')");
  execFileSync(process.execPath, ['weekly.cjs'], { cwd: workingDirectory });
  const result = await gate({ command: 'node weekly.cjs', output: 'done' });
  expect(result.action).toBe('pass');
  expect(result.check.evidenceRefs).toHaveLength(1);
  expect(result.missing).toEqual([]);
});

it('checks every new report separately, excluding its source and a historical reference', async () => {
  writeFileSync(join(workingDirectory, '本周.md'), '本周销售额 18 万元');
  const result = await gate({
    finalText: '根据 `周报.md` 已生成 `本周.md`。上次已生成 `周报.md`。',
  });
  expect(result.action).toBe('pass');
  expect(result.missing).toEqual([]);
  const english = await gate({ finalText: 'Created `本周.md` from `周报.md`.' });
  expect(english.missing).toEqual([]);
  const mixed = await gate({ finalText: '已生成 `本周.md` 和 `周报.md`。' });
  expect(mixed.action).toBe('repair');
  expect(mixed.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
});

it('rejects a recent old file even inside the command discovery clock tolerance', async () => {
  const earlier = new Date(start - 190);
  utimesSync(report, earlier, earlier);
  const result = await gate({ prompt: 'Create a new weekly sales report.', finalText: 'Created `周报.md`.' });
  expect(result.action).toBe('repair');
});

it.each([true, false])('keeps affirmative intent after declining another format, declared=%s', async (declared) => {
  const prompt = '不要生成 PDF，请生成本周新周报，保存为 周报.md';
  expect((await gate({ prompt, declared })).action).toBe('repair');
  const settled = await gate({ prompt, declared, repairsUsed: 1 });
  if (settled.action !== 'pass') throw new Error('expected settled delivery');
  expect(settled.content).toContain('交付尚未完成。');
  expect(settled.content).not.toContain('18 万元');
});

it.each(['这段代码做了什么？', '请解释这段代码的输出', '不要生成周报，只看旧文件'])('does not infer a new file for %s', async (prompt) => {
  const result = await gate({ prompt, output: '', finalText: '它把配置保存到 `config.json`。' });
  expect(result.check.claims).toEqual([]);
  expect(result.action).toBe('pass');
});

it('recognizes 已将 as a completed save', async () => {
  expect((await gate({ finalText: '已将周报保存到 `周报.md`。' })).action).toBe('repair');
});

it('accepts a tracked script write that preserves mtime, but not an unrelated change', async () => {
  const command = 'node copy.cjs';
  writeFileSync(join(workingDirectory, 'copy.cjs'), [
    "const fs = require('node:fs')",
    "const { mtime } = fs.statSync('周报.md')",
    "fs.writeFileSync('周报.md', '# 本周销售周报：18 万元')",
    "fs.utimesSync('周报.md', mtime, mtime)",
  ].join('\n'));
  execFileSync(process.execPath, ['copy.cjs'], { cwd: workingDirectory });
  const result = await gate({ command, changedFiles: ['周报.md'] });
  expect(result.action).toBe('pass');
  expect(result.missing).toEqual([]);
  expect((await gate({ command, tracked: [report] })).action).toBe('pass');
  expect((await gate({ command, changedFiles: ['其他.md'] })).action).toBe('repair');
});

it.each([true, false])('requires the output of a combined analysis and save request, declared=%s', async (declared) => {
  const prompt = '请分析本周销售数据并生成一份新周报保存为 周报.md';
  expect((await gate({ prompt, declared })).action).toBe('repair');
  const settled = await gate({ prompt, declared, repairsUsed: 1 });
  if (settled.action !== 'pass') throw new Error('expected settled delivery');
  expect(settled.content).toContain('交付尚未完成。');
  expect(settled.content).not.toContain('18 万元');
});

it.each([
  '已将 `周报.md` 汇总并保存到 `摘要.md`。',
  '把 `周报.md` 转换后保存到 `摘要.md`。',
  'Read `周报.md` and created `摘要.md`.',
])('does not require rewriting an input before the creation verb: %s', async (finalText) => {
  writeFileSync(join(workingDirectory, '摘要.md'), '本周销售摘要');
  const result = await gate({ prompt: '请根据周报生成一份摘要', finalText });
  expect(result.action).toBe('pass');
  expect(result.missing).toEqual([]);
});

it.each(['我已经将周报保存到 `周报.md`。', '会议纪要保存到 `周报.md`。', '`周报.md` 已生成。'])(
  'checks an old output in %s',
  async (finalText) => {
    expect((await gate({ finalText })).action).toBe('repair');
  },
);

it.each([true, false])('rejects an unchanged report requested after analysis, declared=%s', async (declared) => {
  const prompt = '请分析本周销售数据后生成一份新周报保存为 周报.md';
  const first = await gate({ prompt, declared });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  const settled = await gate({ prompt, declared, repairsUsed: 1 });
  if (settled.action !== 'pass') throw new Error('expected settled delivery');
  expect(settled.content).toContain('交付尚未完成。');
  expect(settled.content).not.toContain('18 万元');
  expect(readFileSync(report, 'utf8')).toBe(old);
});

it.each([
  '请分析上次生成的 周报.md',
  '请分析本周销售数据不需要再生成一份新周报',
  '请分析本周销售数据后不要生成一份新周报',
  '请分析本周销售数据不要再生成一份周报',
])('keeps analysis read-only for %s', async (prompt) => {
  const result = await gate({ prompt });
  expect(result.action).toBe('pass');
  expect(result.missing).toEqual([]);
  expect(result.check.claims).toMatchObject([{ claimed: '周报.md' }]);
});

it.each([true, false])('keeps production intent across modifiers after analysis, declared=%s', async (declared) => {
  const prompt = '请分析本周销售数据后为我生成一份新周报保存为 周报.md';
  expect((await gate({ prompt, declared })).action).toBe('repair');
  const settled = await gate({ prompt, declared, repairsUsed: 1 });
  if (settled.action !== 'pass') throw new Error('expected settled delivery');
  expect(settled.content).toContain('交付尚未完成。');
  expect(settled.content).not.toContain('18 万元');
});

it.each([
  '已生成 `周报.md`（数据来源：`sales.csv`）',
  'Created `周报.md` based on `sales.csv`.',
  'Created `周报.md` from sales.csv',
  '`周报.md` 已生成（来源：`sales.csv`）',
])('checks the report but allows an older source in %s', async (finalText) => {
  const source = join(workingDirectory, 'sales.csv');
  writeFileSync(source, 'sales\n180000');
  const earlier = new Date(start - 60_000);
  utimesSync(source, earlier, earlier);
  const first = await gate({ finalText });
  expect(first.missing).toMatchObject([{ claim: { claimed: '周报.md' }, kind: 'none_produced' }]);
  writeFileSync(report, '# 本周销售周报：18 万元');
  const result = await gate({ finalText });
  expect(result.action).toBe('pass');
  expect(result.missing).toEqual([]);
});

it.each([true, false])('separates the analysis question from the output instruction, declared=%s', async (declared) => {
  const prompt = '请分析本周销售额为何下滑再生成一份新周报保存为 周报.md';
  expect((await gate({ prompt, declared })).action).toBe('repair');
  const settled = await gate({ prompt, declared, repairsUsed: 1 });
  if (settled.action !== 'pass') throw new Error('expected settled delivery');
  expect(settled.content).toContain('交付尚未完成。');
  expect(settled.content).not.toContain('18 万元');
});

it.each([
  '请分析后台生成一份周报的流程',
  '请分析如何生成一份新周报保存为 周报.md',
  '请分析本周销售额为何下滑再分析如何生成一份新周报保存为 周报.md',
])('does not let analysis or question words cancel the production verb in %s', async (prompt) => {
  const result = await gate({ prompt });
  expect(result.action).toBe('repair');
  expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
});

it('measures a background wake turn from the user request, not from the wake message', async () => {
  const wake = (mtime: number) => {
    utimesSync(report, new Date(mtime), new Date(mtime));
    return runDeliverableDiskCheckGate({
      workingDirectory, finalText: reply, repairsUsed: 0,
      nudgeManager: { getModifiedFilesSince: () => [] },
      messages: [
        { id: 'request', role: 'user', content: request, timestamp: start },
        { id: 'ack', role: 'assistant', content: '已在后台开始整理。', timestamp: start + 1 },
        { id: 'wake', role: 'user', content: '后台任务 周报整理 已完成，结果摘要：周报已写好。', timestamp: start + 5_000 },
      ],
    });
  };
  // The background task wrote the report after the request and before the host-injected wake message.
  expect((await wake(start + 2_000)).action).toBe('pass');
  const stale = await wake(start - 7 * 86_400_000);
  expect(stale.action).toBe('repair');
  expect(stale.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
});

it('does not treat an explanation of what the code saves as a delivery claim', async () => {
  const prompt = '这段代码怎么保存配置？';
  const finalText = '它把配置保存到 `config.json`。';
  const idle = await gate({ prompt, output: '', finalText });
  expect(idle.check.claims).toEqual([]);
  expect(idle.action).toBe('pass');
  const config = join(workingDirectory, 'config.json');
  writeFileSync(config, '{"theme":"dark"}');
  const earlier = new Date(start - 60_000);
  utimesSync(config, earlier, earlier);
  const inspected = await gate({ prompt, command: 'cat app.js', output: 'saveConfig()', finalText });
  expect(inspected.action).toBe('pass');
  expect(inspected.missing).toEqual([]);
});

it.each([
  '本周周报已经保存到 `周报.md`。',
  '本周周报已经生成：`周报.md`。',
  '已为你生成 `周报.md`。',
  '新周报保存到 `周报.md`。',
  'The report has been saved to `周报.md`.',
])('flags the old report when the request names no file and the reply says %s', async (finalText) => {
  const prompt = '请根据本周销售数据生成一份新周报';
  const first = await gate({ prompt, finalText });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  const settled = await gate({ prompt, finalText, repairsUsed: 1 });
  if (settled.action !== 'pass') throw new Error('expected settled delivery');
  expect(settled.content).toContain('交付尚未完成。');
  expect(readFileSync(report, 'utf8')).toBe(old);
});

it.each([
  ['这段脚本会生成什么文件？', '成功时会显示：已生成 `report.md`。'],
  ['怎么用 pandoc 生成 PDF？', '成功时会显示：已生成 `report.md`。'],
  ['这个脚本如何导出报告？', '它把结果写到 `report.md`。'],
])('does not turn a question about %s into a delivery of an example file', async (prompt, finalText) => {
  const result = await gate({ prompt, output: '', finalText });
  expect(result.check.claims).toEqual([]);
  expect(result.action).toBe('pass');
});

// 一类，不是一个词：「后 / 别 / 会 / 将 / 例 / 如 / 假 / 已 / 过 / 了 / 得 / 的」这些字出现在普通词里时，
// 旧周报配一句「已生成」都必须进补轮。目录列表用 Bash（算产出类工具）和 ListDirectory（不算）各跑一遍。
const listings = [['Bash', { command: 'ls' }], ['ListDirectory', { path: '.' }]] as const;

function listed(prompt: string, finalText: string, [name, args]: (typeof listings)[number]) {
  return runDeliverableDiskCheckGate({
    workingDirectory, finalText, repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => [] },
    messages: [
      { id: 'request', role: 'user', content: prompt, timestamp: start },
      {
        id: 'tool', role: 'assistant', content: '', timestamp: start + 1,
        toolCalls: [{ id: 'list', name, arguments: args }],
        toolResults: [{ toolCallId: 'list', success: true, output: '周报.md' }],
      },
    ],
  });
}

const wordsBeforeVerb = [
  '节后', '午后', '会后', '然后', '之后', '例会', '周会', '机会', '将军', '如期', '假期', '特别', '分别', '级别',
  '类别', '个别', '区别', '而已', '兴奋不已', '再次', '分析', '解释', '总结一下', '看看', '为何', '为什么',
];
const wordsAfterVerb = ['过去一周的', '过程', '过渡期', '了解市场用的', '得体的', '的确可靠的', '哪怕只有一页的', '后续', '例会', '假期'];
const otherRequests = [
  '无论如何生成周报', '这次真的写！周报', '要不要都行，直接生成周报', '需要生成的是周报', '生成的文件命名为周报',
  '帮我做本周周报', '更新一下周报', '我要你生成的是周报', '随便生成什么都行，周报', '先分析数据，然后生成的文件命名为周报', '把上面分析好的导出，文件名用周报', '帮我写的确可靠的周报',
  // 「…后生成的文件」可以是已有的，也可以是接下来要生成的；分不清时照常核对。
  '请分析系统处理后生成的文件 周报.md',
];
const wordsInReply = [
  '例会', '周会', '年会', '晚会', '机会', '社会', '将军', '将近一周的', '如期', '如实', '假期', '假日', '节后', '午后',
  '会后', '示例', '假设检验', '对比如下的', '惯例', '上次例会', '例会之前', '可以公开的', '已有',
];

it.each([
  ...wordsBeforeVerb.map((word) => `请${word}生成周报`),
  ...wordsAfterVerb.map((word) => `请生成${word}周报`),
  ...otherRequests,
].flatMap((prompt) => listings.map((listing) => [prompt, listing] as const)))(
  'an ordinary word next to the verb does not cancel the request: %s',
  async (prompt, listing) => {
    const result = await listed(prompt, reply, listing);
    expect(result.action).toBe('repair');
    expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  },
);

it.each(wordsInReply.flatMap((word) => [
  `本周${word}周报已生成：\`周报.md\`。`, `${word}纪要已保存到 \`周报.md\``, `${word}生成了 \`周报.md\``,
]).flatMap((finalText) => listings.map((listing) => [finalText, listing] as const)))(
  'an ordinary word before the claim does not excuse the old file: %s',
  async (finalText, listing) => {
    const result = await listed(request, finalText, listing);
    expect(result.action).toBe('repair');
    expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  },
);

it.each([
  ['别生成新文件，只分析 周报.md', reply],
  ['请先别重新生成，直接分析 周报.md', reply],
  ['千万别再生成周报，看旧的就行', reply],
  ['你生成的周报在哪？', reply],
  ['生成的周报放哪了？', reply],
  ['我让你生成的周报在哪？', reply],
  ['这个脚本做了什么？', '它把结果保存到 `周报.md`。'],
  [request, '`周报.md` 之前已生成。'],
  [request, '上次已生成 `周报.md`。'],
  [request, '我之前已保存到 `周报.md`。'],
  [request, '例如保存到 `周报.md`。'],
  [request, '也可以保存到 `周报.md`。'],
  ['写一段说明，解释这个脚本做了什么', '它读取销售数据，把结果保存到 `周报.md`。'],
  [request, '如果已生成 `周报.md`，直接打开即可。'],
  [request, '示例：已生成 `周报.md`。'],
  [request, '成功时会显示：已生成 `周报.md`。'],
  [request, '脚本会输出：已生成 `周报.md`。'],
].flatMap(([prompt, finalText]) => listings.map((listing) => [prompt, finalText, listing] as const)))(
  'the listed whole words next to the verb still leave the old file alone: %s → %s',
  async (prompt, finalText, listing) => {
    const result = await listed(prompt, finalText, listing);
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
  },
);

const plainVerbs = ['生成', '新建', '创建', '制作', '起草', '写', '保存', '导出', '输出', '产出', '填充', '更新', '整理', '汇总', '做'];
const verbsWithTarget = ['存为', '存到', '转成', '改成', '放到', '整理成', '汇总成', '落盘', '交付'];
const completedReplies = [
  ...[...plainVerbs, ...verbsWithTarget].flatMap((verb) => [
    `新周报已${verb} \`周报.md\`。`, `已经为你重新${verb} \`周报.md\`。`, `已将本周销售数据${verb} \`周报.md\``,
  ]),
  ...plainVerbs.flatMap((verb) => [
    `新周报${verb}好了：\`周报.md\``, `新周报${verb}完了，见 \`周报.md\`。`, `${verb}了 \`周报.md\``,
  ]),
  '新周报已导出为 `周报.md`。', '新周报已写好：`周报.md`。', '周报已做好，文件是 `周报.md`。', '已完成 `周报.md`。',
  '`周报.md` 已就绪。', '请查收 `周报.md`。', '已根据 `数据.csv` 生成周报，保存在 `周报.md`。',
  'Exported the report to `周报.md`.', 'The new report was saved as `周报.md`.', 'The report is ready: `周报.md`.',
];

it.each(completedReplies.flatMap((finalText) => listings.map((listing) => [finalText, listing] as const)))(
  'any completed-output wording counts as a claim for the old file: %s',
  async (finalText, listing) => {
    const result = await listed('请生成本周周报', finalText, listing);
    expect(result.action).toBe('repair');
    expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  },
);

it.each([
  '已根据 `周报.md` 生成了图表。', '已基于上周的 `周报.md` 写好了摘要。', '关于 `周报.md` 的说明已写好。',
  '读取了 `周报.md`，摘要已写好。', 'Created the summary from `周报.md`.', 'e.g. saved to `周报.md`.',
].flatMap((finalText) => listings.map((listing) => [finalText, listing] as const)))(
  'a file named next to a source word is an input, not this turn’s output: %s',
  async (finalText, listing) => {
    const result = await listed(request, finalText, listing);
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
  },
);

it.each([
  '还没有写好 `周报.md`，缺少本周的销售数据。', '尚未生成 `周报.md`。', '`周报.md` 还没写完。',
  'The report was not saved to `周报.md`.', 'I failed to update `周报.md`.',
].flatMap((finalText) => listings.map((listing) => [finalText, listing] as const)))(
  'a reply that says the file is not done is not a claim: %s',
  async (finalText, listing) => {
    const result = await listed(request, finalText, listing);
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
  },
);

it.each(['没有遗漏，已写好 `周报.md`。', '无法更好了，新周报已导出为 `周报.md`。', '不能再拖，写好了 `周报.md`。'].flatMap(
  (finalText) => listings.map((listing) => [finalText, listing] as const),
))('a negative word elsewhere in the reply does not excuse the old file: %s', async (finalText, listing) => {
  const result = await listed(request, finalText, listing);
  expect(result.action).toBe('repair');
  expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
});

it.each(listings.map((listing) => ({ listing })))('reads English sentences one by one ($listing.0 listing)', async ({ listing }) => {
  writeFileSync(join(workingDirectory, 'weekly.md'), '# Weekly report\nSales were 180k.');
  const earlier = await listed(request, 'Created `weekly.md`. Previously created `周报.md`.', listing);
  expect(earlier.action).toBe('pass');
  expect(earlier.missing).toEqual([]);
  const both = await listed(request, 'Created `weekly.md`. Created `周报.md`.', listing);
  expect(both.action).toBe('repair');
  expect(both.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
});

it('does not take a read-only diff listing the old report as a write', async () => {
  const result = await runDeliverableDiskCheckGate({
    workingDirectory, finalText: reply, repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => [] },
    messages: [
      { id: 'request', role: 'user', content: request, timestamp: start },
      {
        id: 'tool', role: 'assistant', content: '', timestamp: start + 1,
        toolCalls: [{ id: 'diff', name: 'git_diff', arguments: { action: 'diff' } }],
        toolResults: [{ toolCallId: 'diff', success: true, output: '周报.md | 2 +-', metadata: { changedFiles: ['周报.md'] } }],
      },
    ],
  });
  expect(result.action).toBe('repair');
  expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
});

it.each([
  [request, '新周报在 `周报.md`。'],
  [request, '请查看 `周报.md`。'],
  [request, '文件：`周报.md`'],
  ['请生成一份新周报，文件名用 周报.md', '新周报在 `周报.md`。'],
  ['请更新 `周报.md`', '最新内容见 `周报.md`。'],
  ['生成新周报，保存到 ./周报.md', '新周报在 `./周报.md`。'],
  ['Write a new weekly report and save it as 周报.md', 'The new report is in `周报.md`.'],
  ['Rewrite the sales notes as a weekly report and save the result as a new file at ./周报.md', 'The report is at `./周报.md`.'],
  ['Write up the week. Acceptance: the new file 周报.md exists.', 'See `周报.md`.'],
  [request, '本周假设检验报告见 `周报.md`。'],
  [request, '例会纪要和新周报都在 `周报.md`。'],
].flatMap(([prompt, finalText]) => listings.map((listing) => [prompt, finalText, listing] as const)))(
  'a reply that only points at the file the request asked to save still needs it written: %s → %s',
  async (prompt, finalText, listing) => {
    const result = await listed(prompt, finalText, listing);
    expect(result.action).toBe('repair');
    expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { source: 'inferred' } }]);
  },
);

it.each([
  [request, '旧的 `周报.md` 还在，新的还没有开始。'],
  [request, '`周报.md` 已存在，要覆盖吗？'],
  [request, '现有的 `周报.md` 是上周的内容。'],
  [request, '上次已保存到 `周报.md`。'],
  [request, '例如可以导出为 `周报.md`。'],
  [request, '比如你可以命名为 `周报.md`。'],
  ['请根据 周报.md 生成一张图表，保存为 图表.md', '数据取自 `周报.md`。'],
  ['Read the report at ./周报.md and write a summary of it to 摘要.md', 'The figures come from `周报.md`.'],
  ['Write a summary of the data in 周报.md', 'The figures are in `周报.md`.'],
  ['分析一下 周报.md 里节后销售为何下滑', '结论在 `周报.md` 第二段。'],
].flatMap(([prompt, finalText]) => listings.map((listing) => [prompt, finalText, listing] as const)))(
  'a reply that mentions the existing file without presenting it passes: %s → %s',
  async (prompt, finalText, listing) => {
    const result = await listed(prompt, finalText, listing);
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
  },
);

it('names the stale file by its own format, not by another format the request asked for', async () => {
  writeFileSync(join(workingDirectory, '本周.csv'), '品类,金额\n饮料,18');
  const result = await gate({
    prompt: '请把本周销售数据导出成 CSV 表格 本周.csv，再生成一份周报保存为 `周报.md`。',
    finalText: '已导出 `本周.csv`，已生成 `周报.md`。', repairsUsed: 1,
  });
  if (result.action !== 'pass') throw new Error('expected settled delivery');
  expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '周报.md' } }]);
  expect(result.content).toContain('文件没有生成');
  expect(result.content).not.toContain('csv 文件没有生成');
});

it.each([
  '已生成 `摘要.md`（输入：`数据.csv`）。',
  '已生成 `摘要.md`（输入文件：`数据.csv`）。',
  '已生成 `摘要.md` (input: `数据.csv`).',
  '已生成 `摘要.md`（输入：`数据.csv`、上周的 `周报.md`）。',
  '已生成 摘要.md（输入：数据.csv）。',
])('distinguishes fresh output from cited older input in the same clause: %s', async (finalText) => {
  const source = join(workingDirectory, '数据.csv');
  const summary = join(workingDirectory, '摘要.md');
  writeFileSync(source, '日期,金额\n周一,18\n');
  const lastWeek = new Date(start - 7 * 86_400_000);
  utimesSync(source, lastWeek, lastWeek);
  writeFileSync(summary, '# 销售摘要\n本周销售额为 18 万元。\n');

  const messages: Message[] = [
    { id: 'request', role: 'user', content: '根据 `数据.csv` 生成摘要', timestamp: start },
    {
      id: 'write', role: 'assistant', content: '', timestamp: start + 1,
      toolCalls: [{ id: 'w1', name: 'Write', arguments: { file_path: '摘要.md' } }],
      toolResults: [{ toolCallId: 'w1', success: true, output: 'ok', metadata: { outputPath: summary } }],
    },
  ];
  for (const repairsUsed of [0, 1]) {
    const result = await runDeliverableDiskCheckGate({
      workingDirectory,
      messages,
      finalText,
      repairsUsed,
      nudgeManager: { getModifiedFilesSince: () => [summary] },
    });
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
    if (result.action === 'pass') {
      expect(result.replaced).toBeUndefined();
      expect(result.content).toBe(finalText);
    }
  }
});

it('keeps coordinated outputs after a parenthetical input note and still flags a stale sibling output', async () => {
  const source = join(workingDirectory, '数据.csv');
  const summary = join(workingDirectory, '摘要.md');
  const chart = join(workingDirectory, '附图.png');
  const lastWeek = new Date(start - 7 * 86_400_000);
  writeFileSync(source, 'a,b\n1,2\n');
  utimesSync(source, lastWeek, lastWeek);
  writeFileSync(summary, '# 摘要\n营收 18 万\n');
  writeFileSync(chart, 'stale-png');
  utimesSync(chart, lastWeek, lastWeek);

  const staleSibling = await gate({
    prompt: '根据 `数据.csv` 生成摘要和附图',
    finalText: '已生成 `摘要.md`（输入：`数据.csv`）和 `附图.png`。',
    output: '数据.csv\n摘要.md\n附图.png',
  });
  expect(staleSibling.action).toBe('repair');
  expect(staleSibling.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '附图.png' } }]);

  writeFileSync(chart, 'fresh-png');
  const bothFresh = await gate({
    prompt: '根据 `数据.csv` 生成摘要和附图',
    finalText: '已生成 `摘要.md`（输入：`数据.csv`）和 `附图.png`。',
    output: '数据.csv\n摘要.md\n附图.png',
  });
  expect(bothFresh.action).toBe('pass');
  expect(bothFresh.missing).toEqual([]);
});

it('flags missing or stale output without falsely flagging the cited input file', async () => {
  const source = join(workingDirectory, '数据.csv');
  const summary = join(workingDirectory, '摘要.md');
  const lastWeek = new Date(start - 7 * 86_400_000);
  writeFileSync(source, '日期,金额\n周一,18\n');
  utimesSync(source, lastWeek, lastWeek);

  const missingOutput = await gate({
    prompt: '根据 `数据.csv` 生成摘要',
    finalText: '已生成 `摘要.md`（输入：`数据.csv`）。',
    output: '',
  });
  expect(missingOutput.action).toBe('repair');
  expect(missingOutput.missing).toMatchObject([{ kind: 'not_on_disk', claim: { claimed: '摘要.md' } }]);

  writeFileSync(summary, '# 上周摘要\n12 万\n');
  utimesSync(summary, lastWeek, lastWeek);
  for (const finalText of ['已生成 `摘要.md`（输入：`数据.csv`）。', '已生成 摘要.md（输入：数据.csv）。']) {
    const staleOutput = await gate({
      prompt: '根据 `数据.csv` 生成一份新报告',
      finalText,
      output: '数据.csv\n摘要.md',
    });
    expect(staleOutput.action).toBe('repair');
    expect(staleOutput.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '摘要.md' } }]);
  }
});

it('still flags an older input file when the reply explicitly claims to have updated it as an output', async () => {
  const source = join(workingDirectory, '数据.csv');
  const summary = join(workingDirectory, '摘要.md');
  const lastWeek = new Date(start - 7 * 86_400_000);
  writeFileSync(source, '日期,金额\n周一,12\n');
  utimesSync(source, lastWeek, lastWeek);
  writeFileSync(summary, '# 摘要\n营收 18 万\n');

  const result = await gate({
    prompt: '请更新 `数据.csv` 并生成 `摘要.md`',
    finalText: '已更新 `数据.csv` 并生成 `摘要.md`。',
    output: '数据.csv\n摘要.md',
  });
  expect(result.action).toBe('repair');
  expect(result.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '数据.csv' } }]);
});

it.each([
  '取回已有的 更新说明.md',
  '请把已有的 更新说明.md 发给我',
  '取回已有的更新说明.md',
  '请把 `更新说明.md` 发给我',
])('does not treat a production verb inside a filename as a write request: %s', async (prompt) => {
  const notes = join(workingDirectory, '更新说明.md');
  writeFileSync(notes, '# 更新说明\n修复了若干稳定性问题。\n');
  const lastWeek = new Date(start - 7 * 86_400_000);
  utimesSync(notes, lastWeek, lastWeek);

  for (const listing of listings) {
    const result = await listed(prompt, '请查收 `更新说明.md`。', listing);
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
    if (result.action === 'pass') expect(result.content).toBe('请查收 `更新说明.md`。');
  }

  const updateRequested = await listed('请更新 `更新说明.md`', '已更新 `更新说明.md`。', listings[0]);
  expect(updateRequested.action).toBe('repair');
  expect(updateRequested.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '更新说明.md' } }]);
});

function writeDeliverableTurn(
  prompt: string,
  writtenFile: string,
  writtenContent: string,
  extraOldFiles: Record<string, string> = {},
): { messages: Message[]; tracked: string[] } {
  const lastWeek = new Date(start - 7 * 86_400_000);
  const source = join(workingDirectory, '数据.csv');
  writeFileSync(source, '日期,金额\n周一,18\n');
  utimesSync(source, lastWeek, lastWeek);
  for (const [name, content] of Object.entries(extraOldFiles)) {
    const filePath = join(workingDirectory, name);
    writeFileSync(filePath, content);
    utimesSync(filePath, lastWeek, lastWeek);
  }
  const outputPath = join(workingDirectory, writtenFile);
  writeFileSync(outputPath, writtenContent);
  const messages: Message[] = [
    { id: 'request', role: 'user', content: prompt, timestamp: start },
    {
      id: 'write', role: 'assistant', content: '', timestamp: start + 1,
      toolCalls: [{ id: 'w1', name: 'Write', arguments: { file_path: writtenFile } }],
      toolResults: [{ toolCallId: 'w1', success: true, output: 'ok', metadata: { outputPath } }],
    },
  ];
  return { messages, tracked: [outputPath] };
}

it.each([
  ['根据 `数据.csv` 生成 `摘要.md` 和 `附图.png`', '`摘要.md` 已生成并附上 `附图.png`。'],
  ['根据 `数据.csv` 生成摘要和附图', '`摘要.md` 已生成和 `附图.png` 已生成。'],
  ['写一份销售摘要并配图', '`摘要.md` 已保存 配图为 `附图.png`。'],
  ['Write a summary with a chart', '`摘要.md` was created with chart `附图.png`.'],
  ['根据 `数据.csv` 生成 `摘要.md` 和 `附图.png`', '已生成 `摘要.md` 和 `附图.png`。'],
])('G1: flags missing pre-verb output when another output follows the verb: %s → %s', async (prompt, finalText) => {
  const { messages, tracked } = writeDeliverableTurn(prompt, '附图.png', 'fresh-png');

  const first = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ kind: 'not_on_disk', claim: { claimed: '摘要.md' } }]);

  const settled = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 1,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(settled.action).toBe('pass');
  if (settled.action === 'pass') {
    expect(settled.replaced).toBe(true);
    expect(settled.missing).toMatchObject([{ kind: 'not_on_disk', claim: { claimed: '摘要.md' } }]);
    expect(settled.content).toContain('交付尚未完成。');
    expect(settled.content).toContain('摘要.md（文件不存在）');
    expect(settled.content).not.toContain(finalText);
  }
});

it.each([
  ['根据 `数据.csv` 生成摘要和附图', '`摘要.md` 已生成并附上 `附图.png`。'],
  ['Write a summary with a chart', '`摘要.md` was created with chart `附图.png`.'],
])('G1 stale pre-verb output: flags unchanged older pre-verb output when another follows: %s', async (prompt, finalText) => {
  const { messages, tracked } = writeDeliverableTurn(prompt, '附图.png', 'fresh-png', { '摘要.md': '# 旧摘要\n12 万\n' });
  const first = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '摘要.md' } }]);
});

it.each([
  '`摘要.md` 已生成（详细数据见 `数据.csv`）。',
  '已生成 `摘要.md`（详细数据见 `数据.csv`）。',
  '`摘要.md` 已生成（未更新 `数据.csv`）。',
])('G2: allows a trailing parenthetical reference to an older input next to a real output: %s', async (finalText) => {
  const { messages, tracked } = writeDeliverableTurn('根据 `数据.csv` 生成摘要', '摘要.md', '# 销售摘要\n本周销售额为 18 万元。\n');
  for (const repairsUsed of [0, 1]) {
    const result = await runDeliverableDiskCheckGate({
      workingDirectory, messages, finalText, repairsUsed,
      nudgeManager: { getModifiedFilesSince: () => tracked },
    });
    expect(result.action).toBe('pass');
    expect(result.missing).toEqual([]);
    expect(result.check.claims.map((claim) => claim.claimed)).toEqual(['摘要.md']);
    if (result.action === 'pass') {
      expect(result.replaced).toBeUndefined();
      expect(result.content).toBe(finalText);
    }
  }
});

it.each([
  ['根据 `数据.csv` 生成摘要和附图', '`摘要.md` 已生成（附图见 `附图.png`）。', '附图.png'],
  ['根据 `数据.csv` 生成摘要', '`摘要.md` 已生成（详细数据见 `缺失.csv`）。', '缺失.csv'],
])('still catches a missing parenthesized file on disk: %s → %s', async (prompt, finalText, missingName) => {
  const { messages, tracked } = writeDeliverableTurn(prompt, '摘要.md', '# 销售摘要\n本周销售额为 18 万元。\n');

  const first = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ kind: 'not_on_disk', claim: { claimed: missingName } }]);

  const settled = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 1,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(settled.action).toBe('pass');
  if (settled.action === 'pass') {
    expect(settled.replaced).toBe(true);
    expect(settled.content).toContain('交付尚未完成。');
    expect(settled.content).toContain(`${missingName}（文件不存在）`);
    expect(settled.content).not.toContain(finalText);
  }
});

it.each([
  ['根据 `数据.csv` 生成摘要', '`摘要.md` 已生成（同步更新了 `数据.csv`）。'],
  ['根据 `数据.csv` 生成摘要', '`摘要.md` 已生成（已更新 `数据.csv`）。'],
  ['根据 `数据.csv` 生成摘要', '`摘要.md` was created (also updated `数据.csv`).'],
  ['根据 `数据.csv` 生成 `摘要.md`', '`数据.csv` 已更新并生成 `摘要.md`。'],
])('preserves explicit same-turn update claims on pre-existing paths: %s → %s', async (prompt, finalText) => {
  const { messages, tracked } = writeDeliverableTurn(prompt, '摘要.md', '# 销售摘要\n本周销售额为 18 万元。\n');

  const first = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ kind: 'none_produced', claim: { claimed: '数据.csv' } }]);

  const settled = await runDeliverableDiskCheckGate({
    workingDirectory, messages, finalText, repairsUsed: 1,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(settled.action).toBe('pass');
  if (settled.action === 'pass') {
    expect(settled.replaced).toBe(true);
    expect(settled.content).toContain('交付尚未完成。');
  }
});

it('still flags an older file inside parentheses when the request explicitly named it as an output', async () => {
  const { messages, tracked } = writeDeliverableTurn(
    '根据 `数据.csv` 生成 `摘要.md` 和 `附图.png`',
    '摘要.md',
    '# 销售摘要\n本周销售额为 18 万元。\n',
    { '附图.png': 'old-png' },
  );
  const first = await runDeliverableDiskCheckGate({
    workingDirectory, messages,
    finalText: '`摘要.md` 已生成（配图见 `附图.png`）。',
    repairsUsed: 0,
    nudgeManager: { getModifiedFilesSince: () => tracked },
  });
  expect(first.action).toBe('repair');
  expect(first.missing).toMatchObject([{ claim: { claimed: '附图.png' } }]);
});
