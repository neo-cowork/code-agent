import { expect, it } from 'vitest';
import { browserIntent, type BrowserIntent } from '../../../src/renderer/utils/browserIntent';
import { shouldRevealBackgroundActivity } from '../../../src/renderer/services/surfaceIntentDispatcher';

// Combinations rather than examples: a rule tuned to one reviewed sentence fails its neighbours here.
const TOOLS = ['', '用 Neo 托管浏览器', '用我的 Chrome ', '在 Chrome 里', '用浏览器'];
const PAGES = ['这两个页面', '两个网页', '两家官网', '两个网站的首页', '这两个定价页面', 'A 官网和 B 官网'];
const VISUALS = ['布局', '配色', '首屏设计', '版式和字体'];
const FACTS = ['价格', '月费', '套餐价格', '配送时间', '库存', '价格和月费'];
const VERBS = ['对照', '对比', '比较', '对照分析', '对比分析'];

function mismatches(expected: BrowserIntent, prompts: string[]) {
  return prompts.filter(prompt => browserIntent(prompt) !== expected);
}

const combine = (make: (tool: string, page: string) => string[]) =>
  TOOLS.flatMap(tool => PAGES.flatMap(page => make(tool, page)));

it('opens the scene for page comparisons and side-by-side requests in either browser', () => {
  expect(mismatches('show', combine((tool, page) => [
    ...VERBS.flatMap(verb => [
      `请${tool}${verb}${page}`,
      `请${tool}把${page}${verb}一下给我看`,
      ...['的异同', '的差异', '的区别', '有什么不同', '有哪些差别'].map(tail => `请${tool}${verb}${page}${tail}`),
      ...VISUALS.flatMap(visual => [`请${tool}${verb}${page}的${visual}`, `请${tool}${verb}${page}的${visual}，再比较价格`]),
    ]),
    ...['并排展示给我', '并排给我看', '并排打开', '放在一起给我看', '展示给我', '打开让我标注'].map(verb => `请${tool}把${page}${verb}`),
    ...['打开', '并排展示', '标注', '验收'].map(verb => `请${tool}${verb}${page}`),
  ]))).toEqual([]);
});

it('stays inline when the object is data, whichever verb or browser is named', () => {
  expect(mismatches('inline', combine((tool, page) => FACTS.flatMap(fact => [
    ...VERBS.flatMap(verb => ['', '有什么不同', '差异', '，只给我报价表'].map(tail => `请${tool}${verb}${page}的${fact}${tail}`)),
    ...['展示给我', '并排展示给我', '整理给我'].map(verb => `请${tool}把${page}的${fact}${verb}`),
    `请${tool}查看${page}的${fact}`,
    `请${tool}去官网查看${fact}`,
  ])))).toEqual([]);
});

it('stays inline when the comparison runs in the background, stated or implied', () => {
  expect(mismatches('inline', combine((tool, page) => VERBS.flatMap(verb => [
    `请${tool}在后台${verb}${page}`,
    `请委派助手${tool}${verb}${page}`,
    `请${tool}${verb}${page}，我继续看 PPT`,
    `请${tool}${verb}${page}，做完告诉我`,
    `请${tool}${verb}${page}，不用打开给我看`,
    `请${tool}${verb}${page}，只给我报告`,
    `调研几家供应商，${tool}${verb}${page}，给我结论`,
  ])))).toEqual([]);
});

it('stays inline when looking at the pages is work assigned to Neo or an assistant', () => {
  const verbs = ['浏览', '访问', '看看', '看一下', '查看'];
  expect(mismatches('inline', combine((tool, page) => verbs.flatMap(verb => [
    `请委派助手${tool}${verb}${page}`,
    `请委派助手${tool}${verb}${page}，只给我报价表`,
    `请帮我${tool}${verb}${page}，整理套餐价格，只给我报价表`,
    `请${tool}${verb}${page}，做完告诉我`,
  ])))).toEqual([]);
  expect(mismatches('show', combine((tool, page) => verbs.flatMap(verb => [
    `请委派助手${tool}${verb}${page}，再把页面给我看`,
    `请${tool}${verb}${page}，打开页面让我看，再整理报价表`,
  ])))).toEqual([]);
});

it('reads English objects and places the same way', () => {
  const pages = ['these two pages', 'the two websites', 'both pricing pages'];
  const tools = ['', ' in my Chrome', ' using the Neo managed browser'];
  const each = (make: (page: string, tool: string) => string[]) => pages.flatMap(page => tools.flatMap(tool => make(page, tool)));
  expect(mismatches('show', each((page, tool) => [
    `Compare ${page}${tool}`, `Show ${page} side by side${tool}`, `Open ${page}${tool}`,
    `Compare the differences between ${page}${tool}`,
    ...['layouts', 'colors', 'navigation'].map(visual => `Compare the ${visual} of ${page}${tool}, then compare prices`),
  ]))).toEqual([]);
  expect(mismatches('inline', each((page, tool) => [
    `Compare ${page}${tool} while I keep editing the slides`, `Compare ${page} in the background${tool}`,
    ...['prices', 'monthly fees', 'delivery times'].flatMap(fact => [
      `Compare the ${fact} between ${page}${tool}`, `Show me the ${fact} on ${page}${tool}`,
      `Compare the differences in ${fact} between ${page}${tool}`,
    ]),
  ]))).toEqual([]);
});

it.each([
  // A verb inside a noun phrase asks for nothing by itself.
  ['对照分析我刚才打开的两个页面的价格', 'inline'],
  ['Compare prices in the tabs I have open', 'inline'],
  // “后台” names a console, or says how to work.
  ['请打开供应商后台给我看', 'show'],
  ['请在后台打开供应商后台查库存', 'inline'],
  // Switches and tickets operate the site.
  ['去官网打开消息通知', 'inline'],
  ['Open a support ticket on the website', 'inline'],
  // Files and slides use the same verbs and page counters.
  ['把第 3 页的标题展示给我', 'none'],
  ['整理 Chrome 扩展的开发笔记', 'none'],
  ['Compare the two contracts', 'none'],
] as const)('reads %s as %s', (prompt, expected) => {
  expect(browserIntent(prompt)).toBe(expected);
});

// “页面” also names files the user already has. Handing those off must still open the task panel.
const revealsTaskPanel = (content: string) => shouldRevealBackgroundActivity({
  isHydratingSession: false, messages: [{ id: 'prompt', role: 'user', timestamp: 1, content }],
});

it.each([
  '把这三个页面整理成周报，放后台去做，做完告诉我',
  '后台把这几个网页的内容汇总成一份总结，做完叫我',
  '请委派助手把三个部门的页面合并成一份月报',
])('opens the task panel for a hand-off of local pages: %s', (prompt) => {
  expect(browserIntent(prompt)).toBe('none');
  expect(revealsTaskPanel(prompt)).toBe(true);
});

it.each([
  '请委派助手去官网修改通知设置',
  '请委派助手浏览这两个页面',
  '请在后台对比这两个网页',
  '请用托管浏览器把这几个页面整理成报告',
  '把这三个官网页面整理成周报，放后台去做',
])('still keeps a delegated browser task off the task panel: %s', (prompt) => {
  expect(revealsTaskPanel(prompt)).toBe(false);
});

it.each([
  '把这些标签页整理成一份清单，放后台去做',
  '后台把这几个链接的内容汇总成一份总结，做完叫我',
  'Summarize these tabs into a report in the background',
])('tabs and links only exist in a browser, so the hand-off is browser work: %s', (prompt) => {
  expect(browserIntent(prompt)).toBe('inline');
});
