import { describe, expect, it } from 'vitest';
import { toPlainTaskGoal } from '../../../src/shared/utils/plainTaskGoal';

// FB-3565 两次复现里前台模型写给后台任务的说明（原文节选）。
const RUN_A = [
  '用 Neo 应用自带的浏览器面板（builtin.browserControl 插件里的 in-app 浏览器工具）打开并显示这个页面：http://127.0.0.1:54542/',
  '',
  '硬性要求：',
  '1. 必须走 Neo 内置浏览器面板，让用户能直接在应用里看到这个页面并自己操作。',
  '2. 绝对不要用系统浏览器：不要执行 `open <url>`、`open -a "Google Chrome" ...`、`osascript` 打开浏览器，也不要调用任何会交给 shell 去启动外部浏览器的路径。',
].join('\n');
const RUN_B = [
  '用 Neo 自带的浏览器面板（builtin.browserControl 插件提供的浏览器控制能力，Playwright 驱动的内置面板）打开这个本地报名页：http://127.0.0.1:54542/',
  '',
  '硬性要求：',
  '2. 严禁使用系统默认浏览器，也严禁用 shell 的 `open <url>` / `open -a` 等命令来打开链接（这是本次要避免的错误路径）。',
].join('\n');
const INTERNAL = ['builtin.', 'Playwright', 'open -a', 'open <url>', 'osascript', 'ToolSearch', 'workbench', 'surface', '严禁', '不要执行'];

describe('toPlainTaskGoal', () => {
  it.each([
    ['Compare GitHub and GitLab pricing.', 'Compare GitHub and GitLab pricing.'],
    ['Fix readFile and update the taskList component.', 'Fix readFile and update the taskList component.'],
    ['Use read_xlsx. Compare GitHub and GitLab pricing.', 'Compare GitHub and GitLab pricing.'],
    [RUN_A, '用 Neo 应用自带的浏览器面板打开并显示这个页面：http://127.0.0.1:54542/'],
    [RUN_B, '用 Neo 自带的浏览器面板打开这个本地报名页：http://127.0.0.1:54542/'],
    ['用 Neo 自带的浏览器面板（builtin.browserControl 插件里的 Playwright 浏览器工具，先通过 ToolSearch 加载相关工具）打开本地页面 http://127.0.0.1:62450/ ，这是一个读书会报名页。\n\n要求：\n1. 必须在内置面板里打开',
      '用 Neo 自带的浏览器面板打开本地页面 http://127.0.0.1:62450/，这是一个读书会报名页。'],
    // 第二轮真跑的说明：括注里没有插件 id，但夹着写给模型的英文旁注。
    ['在 Neo 应用自带的浏览器面板（workbench 的 Browser 标签页 / 内置浏览器 surface）中打开这个本地页面：http://127.0.0.1:62450/\n\n要求：\n1. 严禁使用系统浏览器。',
      '在 Neo 应用自带的浏览器面板中打开这个本地页面：http://127.0.0.1:62450/'],
    ['Open http://127.0.0.1:8000/ in the built-in browser panel (builtin.browserControl, Playwright) and leave it for the user. Do not run `open -a` or osascript.',
      'Open http://127.0.0.1:8000/ in the built-in browser panel and leave it for the user.'],
    ['请用 ReadDocument/read_pdf 直接读取这份 PDF。整理这份合同的要点。', '整理这份合同的要点。'],
  ])('keeps only the objective sentence of a model-to-model brief', (brief, goal) => {
    expect(toPlainTaskGoal(brief)).toBe(goal);
    for (const term of INTERNAL) expect(toPlainTaskGoal(brief)).not.toContain(term);
  });

  it('skips label lines, list markers and rule sentences to reach the first plain goal', () => {
    expect(toPlainTaskGoal('任务：\n- 不要用 `osascript`。\n- 整理本周会议纪要，输出三条要点。')).toBe('整理本周会议纪要，输出三条要点。');
    expect(toPlainTaskGoal('目标：把 notes.txt 汇总成 summary.md')).toBe('把 notes.txt 汇总成 summary.md');
  });

  it('keeps harmless asides and returns empty when nothing plain is left', () => {
    expect(toPlainTaskGoal('用 Neo 内置浏览器面板打开本地报名页（用户自填）')).toBe('用 Neo 内置浏览器面板打开本地报名页（用户自填）');
    expect(toPlainTaskGoal('把本周周报导出成文件（PDF 版），再汇总成表格（Excel）。')).toBe('把本周周报导出成文件（PDF 版），再汇总成表格（Excel）。');
    expect(toPlainTaskGoal('不要执行 open -a "Google Chrome"，也不要用 osascript。')).toBe('');
    expect(toPlainTaskGoal('用 osascript 打开 Chrome 再访问 http://example.test/')).toBe('');
    expect(toPlainTaskGoal('```bash\nopen -a "Google Chrome"\n```')).toBe('');
  });

  it('shortens upload paths before the goal length limit can split the directory ID', () => {
    const upload = `/home/example/${'workspace/'.repeat(7)}.code-agent/uploads/882bb2d8-eef2-48f5-9b3c-a57c02027a6f`;
    expect(toPlainTaskGoal(`请阅读这份合同 PDF：${upload}/合同/合同.pdf 。整理要点。`))
      .toBe('请阅读这份合同 PDF：合同.pdf。');
  });

  it('caps the goal to one short line', () => {
    const goal = toPlainTaskGoal(`把${'报名表'.repeat(60)}整理好`, 20);
    expect(Array.from(goal)).toHaveLength(21);
    expect(goal.endsWith('…')).toBe(true);
  });
});

describe('received task goal', () => {
  it.each([
    '请依次执行以下步骤：', '请按顺序完成以下步骤：', '请按以下步骤完成任务：',
    '你的任务是：', '任务说明：', '请在后台完成以下任务：', '按以下步骤原样执行：',
  ])('skips a generic Chinese introduction %s', intro => {
    const steps = '1. 先用 Read 看项目周报.md\n2. 再用 ExcelAutomate 读季度销售.xlsx\n3. 按区域汇总销售额并指出最高的区域';
    expect(toPlainTaskGoal(intro + '\n' + steps)).toBe('按区域汇总销售额并指出最高的区域');
  });

  it.each([
    'Follow these steps in order:', 'Please complete the following steps in order:',
    'Do the following:', 'Your task:', 'Perform the following steps word for word:',
  ])('skips a generic English introduction %s', intro => {
    const steps = '1. First use Read on 项目周报.md\n2. Then use ExcelAutomate to read 季度销售.xlsx\n3. Total sales by region and name the highest region.';
    expect(toPlainTaskGoal(intro + '\n' + steps)).toBe('Total sales by region and name the highest region.');
  });

  it('keeps a concrete job even when it includes ordering instructions', () => {
    expect(toPlainTaskGoal('Compare the following supplier quotes in order:\n1. Check discounts.'))
      .toBe('Compare the following supplier quotes in order');
  });

  it('prefers the sales goal over a localized Read fallback for the same member brief', () => {
    const step = 'Use Read on /tmp/reports/weekly.md.';
    const goal = 'Total sales by region and name the highest region.';

    expect(toPlainTaskGoal(step, 120, 'en')).toBe('Use Read file on weekly.md.');
    expect(toPlainTaskGoal(`${step} ${goal}`, 120, 'en')).toBe(goal);
  });

  it.each([
    ['请完成以下任务：\n1. 汇总各区域销售额\n2. 写一份简报', '汇总各区域销售额'],
    ['请按以下步骤执行：\n1. 先用 Read 看项目周报.md\n2. 再用 ExcelAutomate 读季度销售.xlsx\n3. 按区域汇总销售额并指出最高的区域', '按区域汇总销售额并指出最高的区域'],
    ['Follow these steps exactly:\n1. First use Read on 项目周报.md\n2. Then use ExcelAutomate to read 季度销售.xlsx\n3. Total sales by region and name the highest region.', 'Total sales by region and name the highest region.'],
    ['对两份供应商报价做价格对比：\n1. A报价单.txt（用 Read 读取）\n要求：\n- 只读', '对两份供应商报价做价格对比'],
    ['先用 Read 打开周报.md。\n然后按区域汇总销售额。', '然后按区域汇总销售额。'],
    ['Use ReadDocument to read a.md. The document-reading capability registered in this workspace is named Read. Summarize the report in three lines.', 'Summarize the report in three lines.'],
    ['You are a data analyst.\nWorking directory: /Users/example/ws\nTotal the sales by region.', 'Total the sales by region.'],
    ['Shorten the second point in /Users/example/ws/brief.md to one sentence.', 'Shorten the second point in brief.md to one sentence.'],
    ['Read the weekly report and list three risks.', 'Read the weekly report and list three risks.'],
    ['Write a summary of notes/brief.md.', 'Write a summary of notes/brief.md.'],
    ['Open http://127.0.0.1:8000/a/b for the user.', 'Open http://127.0.0.1:8000/a/b for the user.'],
    ['Requirements:\nWorkspace: /tmp/ws\nReview C:\\data\\reports\\', 'Review reports'],
    ['Read 项目周报.md and list risks.', 'Read 项目周报.md and list risks.'],
    ['Use the Read tool. Name the highest region.', 'Name the highest region.'],
    ['你是一名助理。\n工作目录：/tmp/ws\n核对销售额。', '核对销售额。'],
  ])('extracts %s', (brief, expected) => {
    expect(toPlainTaskGoal(brief)).toBe(expected);
  });

  it.each(['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob'])('labels %s only for a member without a clean goal', tool => {
    const brief = '用 ' + tool + ' 核对周报。';
    expect(toPlainTaskGoal(brief)).toBe('');
    expect(toPlainTaskGoal(brief, 120, 'zh')).toMatch(/^用 [\u3400-\u9fff]+ 核对周报。$/);
  });
});

it.each([
  ['Open https://example.org/docs/a_b?q=two for review.', 'Open https://example.org/docs/a_b?q=two for review.'],
  ['Use Read on notes.md.', 'Use Read file on notes.md.'],
  ['Use read_file on notes.md.', 'Use Read file on notes.md.'],
  ['Use Read with filePath: report.md.', ''],
  ['Use Bash to run cat report.md.', ''],
  ['Use CustomLookup to check totals.', ''],
  ['Use ExcelAutomate with rawParameter.', ''],
])('keeps member fallback safe for %s', (brief, expected) => {
  expect(toPlainTaskGoal(brief, 120, 'en')).toBe(expected);
});
