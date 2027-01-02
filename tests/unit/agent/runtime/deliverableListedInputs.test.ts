// ============================================================================
// 请求里只是列出来的现有材料不是交付目标（夜跑 F08：周报写好了却因输入页「文件不存在」记失败）
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../src/host/services/infra/logger', () => {
  const instance = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), setLevel: vi.fn(), dispose: vi.fn(async () => {}) });
  return { logger: instance(), createLogger: instance };
});

import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';
import { findReadOnlyListedInputs } from '../../../../src/host/agent/runtime/listedInputEvidence';
import type { RequestedOutputs } from '../../../../src/host/task/requestedOutputSlots';
import type { Message } from '../../../../src/shared/contract';

const PAGES = ['页面1-销售周报.html', '页面2-产品周报.html', '页面3-客服周报.html'];
const PAGES_EN = ['sales.html', 'product.html', 'support.html'];

/** 2026-12-23 夜跑第 1 次尝试里 delegate_task 的原话，只把工作区绝对路径换成临时目录。 */
const nightlyInstruction = (workspace: string) => `工作目录：${workspace}

该目录下有三个 HTML 页面，内容分别是：
1. 页面1-销售周报.html —— 销售周报：本周新签 12 单，回款 86 万，重点客户 3 家已跟进。
2. 页面2-产品周报.html —— 产品周报：本周上线 2 个功能，修复 9 个问题，下周计划发布新版本。
3. 页面3-客服周报.html —— 客服周报：本周受理 340 个咨询，满意度 96%，主要问题集中在登录。

任务：先读取这三个文件确认内容，然后把它们整理合并成一份结构清晰的中文汇总周报，保存为新文件 本周周报-2026-12-23.md（不要覆盖原始三个页面）。

周报要求：
- 标题为「本周工作汇总（2026-12-21 至 2026-12-27）」，注明日期范围。
- 开头一段 2-3 句的整体概要。
- 按「销售」「产品」「客服」三个板块分节，每节用简洁的要点列出本周关键数据和进展，只使用三个页面里已有的事实，不要编造任何数字或内容。
- 结尾一节「下周关注」，只能基于原文已有的计划信息（如产品下周发布新版本、客服登录问题待改善），没有依据的不要添加。
- 语言面向非技术读者，简洁可读。

完成后回报：生成的文件路径和周报的主要内容摘要。`;

/** 修复分支首轮复跑里仍记失败的那次原话：每条文件下缩进写正文，条目之间隔空行。 */
const spacedListInstruction = (workspace: string) => `任务：把下面三个页面（销售、产品、客服）的内容整理合并成一份统一的「本周周报」，输出为一个可离线打开的单文件 HTML。

工作目录：${workspace}

三个源文件及其完整内容（你也可以直接用 Read 再确认一遍）：

1) 页面1-销售周报.html
   正文：本周新签 12 单，回款 86 万，重点客户 3 家已跟进。

2) 页面2-产品周报.html
   正文：本周上线 2 个功能，修复 9 个问题，下周计划发布新版本。

3) 页面3-客服周报.html
   正文：本周受理 340 个咨询，满意度 96%，主要问题集中在登录。

要求：
- 生成一个新文件，保存为：本周周报.html（放在上面的工作目录下）。不要覆盖三个源文件。
- 周报分三节：销售、产品、客服，每节用清晰小标题，把对应内容整理成通顺的要点。
- 顶部加一个总标题「本周周报」和本周日期范围（本周为 2026-12-21 周一至 2026-12-27 周日）。
- 关键数字要突出显示（加粗或醒目颜色）：新签 12 单、回款 86 万、重点客户 3 家、上线 2 个功能、修复 9 个问题、受理 340 个咨询、满意度 96%。
- 严格只使用上面三个页面里已有的信息，绝对不要编造、补充或推测任何原文没有的数据、结论或事项。
- 页面为纯静态离线 HTML，样式简洁美观、可读性好，不依赖外部网络资源。
- 写完后用 Read 重新打开 本周周报.html 自检一遍：确认三节齐全、数字与原文一致、没有多余内容。

完成后回报：文件已保存的路径，以及周报三节各自的要点摘要。`;

/**
 * 复跑里另一次原话：清单直接挂在「读取这三个文件……保存为新文件」这一句下面。
 * 当时只因正文带「无占位符」让格式识别整个跳过才没记失败，这里拿掉那四个字。
 */
const readTheseInstruction = (workspace: string) => `工作目录：${workspace}

任务：读取工作目录里这三个文件，把内容汇总整理成一份周报，保存为新文件 本周周报-2026-12-23.md（不要覆盖原文件）：
1. 页面1-销售周报.html —— 销售数据（本周新签 12 单，回款 86 万，重点客户 3 家已跟进）
2. 页面2-产品周报.html —— 产品数据（本周上线 2 个功能，修复 9 个问题，下周计划发布新版本）
3. 页面3-客服周报.html —— 客服数据（本周受理 340 个咨询，满意度 96%，主要问题集中在登录）

要求：
- 以文件实际内容为准，不要编造任何数字。
- 周报结构：标题（含日期范围，本周为 2026-12-21 至 2026-12-27）、三个分节（销售 / 产品 / 客服）各自汇总关键数据，最后加一节"下周关注"，从原文已有信息提炼（如产品下周发布新版本、客服登录问题待解决），原文没提的不要虚构。
- 语言简洁、面向非技术读者，中文。
- 写完后重新读取该文件确认内容完整。
- 完成后报告生成的文件路径和周报要点。`;

/** 复跑里又一次原话：输入页写成「【标题】（文件：x.html）」加原文，没有列表符号。 */
const captionedSourcesInstruction = `请把以下三个页面的内容整合成一份结构清晰的周报文档，保存为 markdown 文件（文件名：本周业务周报.md，放在工作区根目录）。

三个页面原文内容如下：

【页面1 - 销售周报】（文件：页面1-销售周报.html）
本周新签 12 单，回款 86 万，重点客户 3 家已跟进。

【页面2 - 产品周报】（文件：页面2-产品周报.html）
本周上线 2 个功能，修复 9 个问题，下周计划发布新版本。

【页面3 - 客服周报】（文件：页面3-客服周报.html）
本周受理 340 个咨询，满意度 96%，主要问题集中在登录。

要求：
1. 生成一份完整周报，包含标题（如"本周业务周报"）和日期（本周为 2026-12-21 至 2026-12-27）。
2. 按"销售""产品""客服"三个板块分别整理，每个板块用要点列出本周关键数据/进展，不要遗漏任何数字。
3. 可加一个简短的"本周概览/摘要"和"下周关注"（下周关注可从原文已有信息提炼，如产品下周计划发布新版本、客服登录问题待解决，不要编造原文没有的内容）。
4. 只使用上面三个页面提供的事实，不要杜撰额外数据。
5. 完成后确认文件已写入工作区，并回报文件路径和周报正文内容。`;

let workspace = '';

beforeEach(() => {
  workspace = mkdtempSync(path.join(os.tmpdir(), 'listed-inputs-'));
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

/** 输入页早于本轮；written 是本轮由 Write 成功写出的文件。 */
async function gate(instruction: string, inputs: readonly string[], written: readonly string[], requestedOutputs?: RequestedOutputs) {
  const turnStartedAt = Date.now() - 60_000;
  const old = new Date(turnStartedAt - 3_600_000);
  for (const name of inputs) {
    writeFileSync(path.join(workspace, name), `<h1>${name}</h1>`);
    utimesSync(path.join(workspace, name), old, old);
  }
  const results = written.map((name, index) => {
    const filePath = path.join(workspace, name);
    writeFileSync(filePath, '# 本周工作汇总\n\n本周新签 12 单。\n');
    return { id: `write-${index}`, filePath };
  });
  const messages: Message[] = [
    { id: 'request', role: 'user', content: instruction, isMeta: true, timestamp: turnStartedAt },
    {
      id: 'work',
      role: 'assistant',
      content: '',
      timestamp: turnStartedAt + 1_000,
      toolCalls: results.map(({ id, filePath }) => ({ id, name: 'Write', arguments: { file_path: filePath } })),
      toolResults: results.map(({ id, filePath }) => ({ toolCallId: id, success: true, output: 'ok', outputPath: filePath })),
    },
  ];
  const finalText = '周报写好了，内容覆盖销售、产品、客服三个板块。';
  const result = await runDeliverableDiskCheckGate({ workingDirectory: workspace, messages, requestedOutputs, finalText, repairsUsed: 1 });
  return {
    missing: result.missing.map((item) => item.claim.claimed),
    reply: result.action === 'pass' ? result.content : undefined,
    finalText,
  };
}

describe('files a request lists as existing material', () => {
  // 标题取自真实复跑里委派说明的原话。
  it.each([
    '三个源文件（都在上面这个工作目录里，先逐个 Read 确认内容，不要凭猜测写数据）：',
    '三个源文件（请逐个读取确认内容后再写）：',
    '三个源文件（都是单行 HTML，可直接 Read 确认；内容如下，以文件实际内容为准）：',
    '源文件内容（已读取，无需再读）：',
  ])('a reading note or caution in the heading does not turn inputs into targets: %s', async (heading) => {
    const instruction = `任务：整理出一份周报并保存为 周报.md。\n\n${heading}\n${PAGES.map((page, i) => `${i + 1}. ${page}`).join('\n')}`;
    const result = await gate(instruction, PAGES, ['周报.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it.each([
    '两个源文件（以现有内容为准，请重新生成）：',
    '两个源文件（要改版）：',
    '两个源文件，不要偷懒，请重新生成：',
  ])('a heading that still asks for the listed files keeps them checked: %s', async (heading) => {
    const result = await gate(`生成一套站点。\n\n${heading}\n- a.html\n- b.html`, ['b.html'], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('pages quoted under a caption each, without list bullets, are inputs', async () => {
    const result = await gate(captionedSourcesInstruction, PAGES, ['本周业务周报.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  const blocks = (first: string, second: string) => `${first}（文件：a.html）\n欢迎。\n\n${second}（文件：b.html）\n再见。`;

  it.each([
    ['under a heading that asks for them', `生成一套站点。\n按下面的页面原文生成：\n\n${blocks('【首页】', '【关于】')}`],
    ['with a rework line inside each block', `生成一套站点。\n两个页面原文如下：\n\n【首页】（文件：a.html）\n这一页请重新生成。\n\n【关于】（文件：b.html）\n这一页请重新生成。`],
    ['with a rework sentence after the blocks', `生成一套站点。\n两个页面原文如下：\n\n${blocks('【首页】', '【关于】')}\n\n请把这两个页面改版。`],
    ['whose caption labels it as the output', `生成一套站点。\n两个页面原文如下：\n\n${blocks('【输出首页】', '【输出关于页】')}`],
  ])('a captioned page %s is still checked', async (_name, instruction) => {
    const result = await gate(instruction, ['b.html'], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('nightly attempt 1: the weekly report is written and the three source pages are not reported missing', async () => {
    const result = await gate(nightlyInstruction(workspace), PAGES, ['本周周报-2026-12-23.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('a list with indented notes and blank lines between items keeps every page an input', async () => {
    const result = await gate(spacedListInstruction(workspace), PAGES, ['本周周报.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });
});

/** 复跑里另外三次委派原话，只把工作区绝对路径换掉；后两条去掉了让格式识别整个跳过的「占位」字样。 */
const contentNotesInstruction = (workspace: string) => `工作区目录：${workspace}

任务：读取该目录下三个页面文件，把内容合并整理成一份结构清晰的本周周报，保存为同目录下的「本周周报.html」（单文件、离线可打开、简洁美观的中文排版）。

三个源文件及其内容要点（仍以实际读取到的文件内容为准，不要编造额外数据）：
1. 页面1-销售周报.html —— 销售：本周新签 12 单，回款 86 万，重点客户 3 家已跟进。
2. 页面2-产品周报.html —— 产品：本周上线 2 个功能，修复 9 个问题，下周计划发布新版本。
3. 页面3-客服周报.html —— 客服：本周受理 340 个咨询，满意度 96%，主要问题集中在登录。

要求：
- 周报标题含日期范围（本周为 2026-12-21 至 2026-12-27，今天 2026-12-23 星期三）。
- 按 销售 / 产品 / 客服 三个板块分节呈现，关键数字突出显示。
- 开头加一段简短的本周概览（只基于上述内容归纳，不添加未提供的事实）。
- 只忠实整理已有信息，不虚构任何数字或事项。
- 完成后自查生成的 HTML 文件存在且内容完整，然后返回文件路径和一段简短摘要。`;

const dataSourceInstruction = (workspace: string) => `任务：把三个已有页面整理成一份中文周报，输出为一个单文件离线 HTML。

数据来源（三个文件都在工作目录 ${workspace} 下，用 Read 工具逐个读取确认内容，不要凭猜测编造数据）：
1. 页面1-销售周报.html —— 销售：本周新签 12 单，回款 86 万，重点客户 3 家已跟进
2. 页面2-产品周报.html —— 产品：本周上线 2 个功能，修复 9 个问题，下周计划发布新版本
3. 页面3-客服周报.html —— 客服：本周受理 340 个咨询，满意度 96%，主要问题集中在登录

要求：
- 生成文件：周报-2026-12-23.html，保存在上面同一个工作目录（周报周期按 2026-12-21 至 2026-12-27 这一周标注）。
- 结构：顶部标题 + 周期；一段本周概览（用三页里已有的事实概括，不添加没有的数字）；然后三个板块「销售」「产品」「客服」，每个板块用卡片形式列出本周进展和关键数据；最后一段「下周关注」，只写三页里明确提到的事项（产品下周计划发布新版本），不要编造其他计划。
- 严格约束：所有数字必须来自上面三个文件，不得新增、推算或补充任何未出现的数据（比如不要写环比、目标、负责人、日期承诺）。缺失的信息就不要写。
- 样式：单文件 HTML，内联 CSS，不引用任何外部资源或网络请求，打开即可离线查看。排版干净专业，适合直接投屏或转发；用中文，字号和留白舒适，适配窄屏（max-width 容器 + 响应式）。
- 完成后自己用 Read 重新读一遍生成的文件，确认内容完整、没有编造数据，再结束。

完成后回报：文件路径 + 周报包含的板块和关键数字清单。`;

const namedMarkdownInstruction = (workspace: string) => `工作目录：${workspace}

任务：把下面三个页面文件里的内容整理成一份合并的周报，保存为工作目录下的 本周周报-20261223.md（Markdown 格式）：
1. 页面1-销售周报.html
2. 页面2-产品周报.html
3. 页面3-客服周报.html

要求：
- 先用 Read 完整读取三个 HTML 文件，提取里面的真实数据（标题、指标数字、进展、问题、下周计划等），不要编造任何数字或结论；页面里没有的信息就不要写。
- 输出一份结构清晰的中文周报：开头一段本周总览（三块业务各自的关键结果），然后按「销售」「产品」「客服」三个板块分节展开，每节包含本周进展 / 关键数据 / 问题与风险 / 下周计划（以页面实际有的内容为准，缺失的小节直接省略）。
- 保留原始数字、百分比、单位，不要四舍五入或改写口径。
- 语言简洁，面向管理者阅读，不要出现 HTML 标签或样式残留。
- 写完后重新 Read 一遍生成的 本周周报-20261223.md，确认内容完整、数据与源页面一致，然后回报文件路径和周报要点摘要。`;

describe('pages the run only read, told apart from pages it was asked to change', () => {
  it.each([
    ['source pages with content notes', contentNotesInstruction, '本周周报.html'],
    ['pages under a data-source heading', dataSourceInstruction, '周报-2026-12-23.html'],
    ['pages listed under the save-as sentence', namedMarkdownInstruction, '本周周报-20261223.md'],
  ])('real instruction, %s: the written report leaves nothing missing', async (_label, instruction, output) => {
    const result = await gate(instruction(workspace), PAGES, [output]);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it.each([
    ['a "need to read" heading', `需要读取的三个源文件：\n${PAGES.join('\n')}\n把内容汇总成一份周报，保存为 周报.html。`],
    ['the list after the save-as sentence', `把下面三个页面的内容整理成一份周报，保存为 周报.html：\n${PAGES.join('\n')}`],
    ['"cover" used for what the report includes', `需要读取的三个源文件：\n${PAGES.join('\n')}\n整理成周报，内容覆盖三个页面的信息，保存为 周报.html。`],
    ['the pages stated as existing in one sentence', `目录下有三个页面：${PAGES.join('、')}。整理合并成周报，保存为 周报.html。`],
    ['a section added at the end of the report', `读取下面三个页面，整理成周报，保存为 周报.html：\n${PAGES.join('\n')}\n结尾可加一条观察，但只基于三个页面里已有的信息。`],
    ['the output named after "产出为"', `请读取三个页面文件：${PAGES.join('、')}。把它们的内容整理合并后生成一份周报。产出为单个 HTML 文件 周报.html，写到同一工作区目录下。`],
  ])('short form with %s: nothing missing', async (_label, instruction) => {
    const result = await gate(instruction, PAGES, ['周报.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  const twoPages = '目录下有两个页面：\n- a.html\n- b.html\n\n';

  it.each([
    '把两个页面都改成深色主题，直接保存。',
    '给每个页面加上导航栏，保存 html。',
    '请给两个页面加上页脚并保存。',
    '用深色主题覆盖这两个页面，改动说明保存为 说明.md。',
  ])('an edit of the listed pages with no separate output keeps them checked: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}`, ['b.html'], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    '把两个页面都改成深色主题，改动说明保存为 说明.md。',
    '给每个页面加上导航栏，改动说明保存为 说明.md。',
    '把两个页面弄成深色的，改动说明保存为 说明.md。',
    '两个页面的配色都换掉，改动说明保存为 说明.md。',
    '改动说明保存为 说明.md。另外请全部重做。',
    'Add a footer to both pages and save a change log as notes.md.',
  ])('an edit of the listed pages stays checked even with a separate output written: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}`, ['b.html'], ['a.html', ask.includes('notes.md') ? 'notes.md' : '说明.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('a listed page that does not exist stays missing although the separate output was written', async () => {
    const result = await gate(`需要读取的两个源文件：\n- a.html\n- b.html\n汇总后保存为 周报.md。`, ['a.html'], ['周报.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('old pages stay checked while the separate output they were summarised into was never written', async () => {
    const result = await gate(`需要读取的两个源文件：\n- a.html\n- b.html\n汇总后保存为 周报.md。`, ['a.html', 'b.html'], ['草稿.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });
});

describe('wordings and failures found by the second pre-review', () => {
  const names = PAGES.join('、');

  it.each([
    ['material listed then written up', `资料：\n${PAGES.join('\n')}\n根据这些资料写一份周报，保存为 周报.html。`],
    ['references summarised into the named file', `参考 ${names}，汇总出一份周报 周报.html。`],
    ['pages merged into the named file', `把 ${names} 合并成 周报.html，放在同目录。`],
  ])('%s: nothing missing', async (_label, instruction) => {
    // 末句只为让收尾门认出这轮要过文件核对，不含文件名，不影响清单怎么判。
    const result = await gate(`${instruction}\n完成后确认文件已保存。`, PAGES, ['周报.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  const twoPages = '目录下有两个页面：\n- a.html\n- b.html\n\n';

  it.each([
    '汇总改动点。不要改动布局但请更新这两个页面的内容，改动说明保存为 说明.md。',
    '汇总改动点，改动说明保存为 说明.md。Do not change the layout but update both pages.',
    '把两个页面整理成深色风格，改动说明保存为 说明.md。',
    '根据反馈把两个页面弄成深色，改动说明保存为 说明.md。',
    '把两个页面整理成深色风格，说明保存为 说明.md。',
    '根据这些页面的反馈把它们弄成深色，说明保存为 说明.md。',
  ])('an edit hidden behind a protection or condensing word keeps the page checked: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}`, ['b.html'], ['a.html', '说明.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    '汇总改动点，保存为 report.md。然后 generate it again。',
    '汇总改动点，保存为 report.md。Then create each one once again.',
    'a.html、b.html 的内容汇总保存为 report.md。然后重新输出。',
    '汇总改动点，保存为 report.md。最后再生成一遍。',
  ])('a request to produce them again keeps the old page checked: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}\n完成后确认文件已保存。`, ['b.html'], ['a.html', 'report.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('a listed name that cannot be inspected is reported missing instead of throwing', async () => {
    symlinkSync('loop.html', path.join(workspace, 'loop.html'));

    const result = await gate(`需要读取的源文件：\n- loop.html\n汇总后保存为 周报.md。`, [], ['周报.md']);

    expect(result.missing).toEqual(['loop.html']);
  });
});

describe('what the run wrote decides before the wording does', () => {
  const twoPages = '目录下有两个页面：\n- a.html\n- b.html\n\n';
  // 末句只为让收尾门认出这轮要过文件核对，不含文件名，不影响清单怎么判。
  const closing = '\n完成后确认文件已保存。';

  it.each([
    '给两个页面都配上英文版标题，并汇总改了什么，保存为 说明.md。',
    '把两个页面的内容汇总成 说明.md。标题字号太小，放大一点再保存。',
    '把两个页面的内容整理成说明，保存为 说明.md。然后请修 bug。',
    '把两个页面的内容整理成说明，保存为 说明.md。再做成响应式布局。',
    '把两个页面的内容整理成说明，保存为 说明.md。再按新的品牌色出一版。',
    '读取两个页面并修好排版，汇总后保存为 说明.md。',
  ])('one listed page was written, so the untouched one is still owed: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}${closing}`, ['b.html'], ['a.html', '说明.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    '给两个页面都配上英文版标题，并汇总改了什么，保存为 说明.md。',
    '给两个页面都配上英文版标题并把内容汇总到 说明.md。',
    '参考品牌手册弄深两个页面，并汇总改了什么，保存为 说明.md。',
    '读取这两个页面，把它们弄得好看一点，整理一份说明保存为 说明.md。',
    '根据这些页面的反馈把它们弄成深色，说明保存为 说明.md。',
    '把两个页面的内容放大一号，汇总保存为 说明.md。',
    '两个页面的按钮点了没反应，处理一下，并把原因汇总成 说明.md。',
    '基于这两个页面做英文版，说明保存为 说明.md。',
    '要求：\n- 给两个页面都配上英文版标题\n- 把内容汇总成 说明.md',
    'Read both pages, make them responsive, and save a summary as 说明.md.',
    'Give both pages an English title and save a summary of what changed as 说明.md.',
  ])('no page was written and a clause asks something of them, so both are owed: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    ['by the name given in the list', '目录下有两个页面：\n- a.html（首页）\n- b.html（关于页）\n\n给首页配上英文标题，关于页也一样，再把内容汇总后保存为 说明.md。'],
    ['as just "the pages"', `${twoPages}页面都配上英文标题，再把内容汇总后保存为 说明.md。`],
    ['as both of them', `${twoPages}两边都配上英文标题，再把内容汇总后保存为 说明.md。`],
  ])('no page was written and the clause names them %s, so both are owed', async (_label, instruction) => {
    const result = await gate(`${instruction}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it('pages called by their list names stay inputs when they are only read', async () => {
    const instruction = '目录下有两个页面：\n- a.html（首页）\n- b.html（关于页）\n\n把首页和关于页的内容汇总成一份说明，保存为 说明.md。';
    const result = await gate(`${instruction}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('a listed site structure with only the notes written keeps the pages owed', async () => {
    const result = await gate('站点结构（用于上线）：\n- a.html\n- b.html\n设计说明保存为 说明.md。', ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  const pages = ['销售.html', '产品.html', '客服.html'];
  const inline = pages.join('、');
  const numberedPages = pages.map((page, index) => `${index + 1}. ${page}`).join('\n');
  const dashedPages = pages.map((page) => `- ${page}`).join('\n');

  it.each([
    ['based on the pages', `请基于以下三个页面生成周报 周报.html：\n${numberedPages}\n不要修改原页面。`],
    ['read, then written for the boss', `阅读 ${inline}，写一份给老板看的周报，保存为 周报.html。`],
    ['data must come from the pages', `${dashedPages}\n请写一份综合周报，生成 周报.html，数据必须来自这三个页面。`],
    ['names after "taken from"', `生成 周报.html，数据取自 ${inline}，不要编造。`],
    ['a data-source heading', `数据来源：\n${numberedPages}\n\n请写一份给老板看的周报，保存为 周报.html。`],
    ['read one by one', `目录下有三个页面：\n${numberedPages}\n\n先逐个读取，再写一份周报，保存为 周报.html。`],
    ['numbers put into a report', `目录下有三个页面：\n${numberedPages}\n\n把它们的数字放进一份周报，保存为 周报.html。`],
    ['one section per page', `读取 ${inline}，整理成周报，每个页面一节，保存为 周报.html。`],
    ['English, using the data in them', `Create 周报.html using the data in ${pages.join(', ')}.`],
    ['English, turned into a report', `Turn these three pages into a weekly report and save it as 周报.html:\n${dashedPages}`],
  ])('the pages are only the source of a new report (%s): nothing missing', async (_label, instruction) => {
    const result = await gate(`${instruction}${closing}`, pages, ['周报.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('a new file whose name ends an input name does not count as an edited input', async () => {
    const inputs = ['销售周报.html', '产品周报.html'];
    const result = await gate(`读取 ${inputs.join('、')}，整理后保存为 汇总.md。${closing}`, inputs, ['汇总.md', '周报.html']);

    expect(result.missing).toEqual([]);
  });

  it('a request with a pasted block that cannot be read as words keeps the pages owed', async () => {
    const instruction = `读取这两个页面，汇总后保存为 说明.md：\n- a.html\n- b.html\n${'QUJDREVG'.repeat(50)}`;
    const result = await gate(instruction, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });
});

describe('findings of the third-round pre-review', () => {
  const twoPages = '目录下有两个页面：\n- a.html\n- b.html\n\n';
  // 末句只为让收尾门认出这轮要过文件核对，不含文件名，不影响清单怎么判。
  const closing = '\n完成后确认文件已保存。';

  it('an output whose name merely ends like a listed page does not hide that the page was edited', async () => {
    const result = await gate(`${twoPages}读取两个页面并修好排版，汇总后保存为 new-a.html。${closing}`, ['b.html'], ['a.html', 'new-a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    ['销售周报.md', '周报.md'],
    ['monthly-report.md', 'report.md'],
  ])('the requested %s is not accounted for by a file called %s', async (requested, written) => {
    const result = await gate(`${twoPages}把两个页面的内容汇总，保存为 ${requested}。${closing}`, ['a.html', 'b.html'], [written]);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    ['保存为销售周报.md', '销售周报.md'],
    ['保存到 out-周报.md', 'out-周报.md'],
    ['保存为周报.md，写完重新读一遍周报.md', '周报.md'],
    ['存成一份周报.md', '周报.md'],
  ])('an output name glued to the words before it is still recognised: %s', async (ask, written) => {
    const result = await gate(`${twoPages}把两个页面的内容汇总，${ask}。${closing}`, ['a.html', 'b.html'], [written]);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it.each([
    '把这两个页面的内容汇总成 说明.md。不要忘记把两个页面改成深色。',
    '把两个页面的内容汇总成 说明.md。不能不更新这两个页面。',
    '把两个页面的内容汇总成 说明.md。不要漏掉两个页面的深色改造。',
    "Save a summary of both pages as 说明.md. Don't forget to update both pages.",
    'Save a summary of both pages as 说明.md. Never skip updating both pages.',
  ])('a double negative is a request, not a protection: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    '把两个页面的内容汇总成 说明.md。不要遗漏每个页面的要点，不要不小心改动原页面。',
    '把两个页面的内容汇总成 说明.md。不要遗漏或改动两个页面里的任何数字。',
    "Save a summary of both pages as 说明.md. Don't miss any number and do not modify the pages.",
  ])('a reminder to leave nothing out still reads as protection: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
  });

  it('a page declared as an output in the hand-off contract stays owed whatever the wording says', async () => {
    const contract: RequestedOutputs = { outputs: [{ format: 'html', file: 'b.html' }, { format: 'markdown', file: 'report.md' }], inputs: [] };
    const result = await gate(`${twoPages}读取这两个页面，汇总后保存为 report.md。${closing}`, ['a.html', 'b.html'], ['report.md'], contract);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    ['another html file with no name', 'html', 'report.html'],
    ['a markdown file with no name', 'markdown', 'report.md'],
  ])('a page declared next to %s stays owed as well', async (_label, format, written) => {
    const contract: RequestedOutputs = { outputs: [{ format: 'html', file: 'b.html' }, { format }], inputs: [] };
    const result = await gate(`${twoPages}读取这两个页面，汇总后保存为 ${written}。${closing}`, ['a.html', 'b.html'], [written], contract);

    expect(result.missing).toEqual(['b.html']);
  });
});

const listZh = (separator: string, bullet: (index: number) => string) =>
  PAGES.map((name, index) => `${bullet(index)}${name}${separator}本周数据见页面。`).join('\n');
const numbered = (index: number) => `${index + 1}. `;
const dashed = () => '- ';
const materialZh = (list: string, task: string) => `该目录下有三个 HTML 页面，内容分别是：\n${list}\n\n任务：${task}`;
const listEn = (separator: string) => PAGES_EN.map((name) => `- ${name}${separator}weekly numbers`).join('\n');
const materialEn = (list: string, task: string) => `The working directory contains three pages:\n${list}\n\n${task}`;

const toMarkdown = '读取这三个页面，整理成一份汇总周报，生成后保存为 周报.md。';
const toPage = '读取这三个页面，整理成一份汇总周报，保存为新文件 c.html。';

describe('material list matrix', () => {
  it('a list under "read these files and save as a new file" keeps the pages as inputs', async () => {
    const result = await gate(readTheseInstruction(workspace), PAGES, ['本周周报-2026-12-23.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('(d) English "read these files and save as" heading over the inputs', async () => {
    const instruction = `Read these three pages, merge them and save the result as report.md:\n${listEn(' - ')}`;
    const result = await gate(instruction, PAGES_EN, ['report.md']);

    expect(result.missing).toEqual([]);
  });

  it('(c) a second "以下" list reference in that sentence keeps the listed files checked', async () => {
    const instruction = '读取这三个文件后保存为 摘要.md，再生成以下页面：\n- a.html\n- b.html';
    const result = await gate(instruction, [], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    ['numbered, dash separator', ' —— ', numbered],
    ['numbered, colon separator', '：', numbered],
    ['dash bullets, colon separator', '：', dashed],
    ['full-width parenthesis numbering', '：', (index: number) => `${index + 1}）`],
  ])('(a) %s: markdown output leaves nothing missing', async (_label, separator, bullet) => {
    const result = await gate(materialZh(listZh(separator, bullet), toMarkdown), PAGES, ['周报.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('(a) heading with a path and a blank line before the list', async () => {
    const instruction = `在工作区 ${workspace} 下有三个 HTML 页面，内容分别是：\n\n${listZh('：', numbered)}\n\n任务：${toMarkdown}`;
    const result = await gate(instruction, PAGES, ['周报.md']);

    expect(result.missing).toEqual([]);
  });

  it('(a) a "do not modify" note in the heading still reads as material', async () => {
    const instruction = `目录下有三个页面（只读，不要修改）：\n${listZh('：', numbered)}\n\n任务：${toMarkdown}`;
    const result = await gate(instruction, PAGES, ['周报.md']);

    expect(result.missing).toEqual([]);
  });

  it.each([
    '生成一套站点。最终目录包含以下文件：',
    '生成一套站点。需要的资源页面清单：',
    '生成两个页面。以下资源页面：',
  ])('(c) "%s" describes what to deliver, so the absent file stays missing', async (heading) => {
    const result = await gate(`${heading}\n- a.html\n- b.html`, [], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('(b) an html output that was never written is the only missing file', async () => {
    const result = await gate(materialZh(listZh(' —— ', numbered), toPage), PAGES, ['草稿.md']);

    expect(result.missing).toEqual(['c.html']);
  });

  it('(c) a list that ends at an unindented line leaves the files asked for afterwards checked', async () => {
    const instruction = `目录下有一个页面：\n- ${PAGES[0]}\n\n然后生成两个文件：\n- a.html\n- b.html`;
    const result = await gate(instruction, [PAGES[0]], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([
    ['after the file name', '目录下有这些页面：\n- a.html：请重新生成。\n- b.html：请重新生成。'],
    ['after a dash', '目录下有这些页面：\n- a.html —— 重新做一版\n- b.html —— 重新做一版'],
    ['on an indented line', '目录下有这些页面：\n1. a.html\n   需要改成深色并重新生成。\n\n2. b.html\n   需要改成深色并重新生成。'],
    ['in a sentence after the list', '目录下有这些页面：\n- a.html\n- b.html\n\n请重新生成它们。'],
    ['in English after the file name', 'The folder contains these pages:\n- a.html: please generate it again\n- b.html: please generate it again'],
    ['in an English sentence after the list', 'The folder contains these pages:\n- a.html\n- b.html\n\nUpdate each of them and create the html pages.'],
    ['in a later list item', '目录下有这些页面：\n- a.html\n- b.html\n- 请重新生成它们'],
    ['in a later list item that names no file', '目录下有这些页面：\n- a.html\n- b.html\n- 请全部重做'],
    ['in an English list item', 'The folder contains these pages:\n- a.html\n- b.html\n- update each of them and create the html pages'],
  ])('(c) a listed page asked to be redone %s is still checked', async (_label, instruction) => {
    const result = await gate(instruction, ['b.html'], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('(c) a list of files to generate keeps every absent one missing', async () => {
    const result = await gate('生成两个文件：\n- a.html\n- b.html', [], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('(c) a directory heading that asks for the files is not a material list', async () => {
    const result = await gate('工作区里现在有这些页面需要制作：\n- a.html\n- b.html\n\n请生成它们。', [], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it.each([' - ', ': '])('(d) English inputs listed with "%s": markdown output leaves nothing missing', async (separator) => {
    const instruction = materialEn(listEn(separator), 'Read them, then create a weekly summary and save it as report.md.');
    const result = await gate(instruction, PAGES_EN, ['report.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('(d) English: the requested page that was never written is the only missing file', async () => {
    const instruction = materialEn(listEn(' - '), 'Read them, then create a summary page and save it as c.html.');
    const result = await gate(instruction, PAGES_EN, ['draft.md']);

    expect(result.missing).toEqual(['c.html']);
  });

  it('(d) English list of files to generate keeps the absent one missing', async () => {
    const result = await gate('Generate two files:\n- a.html\n- b.html', [], ['a.html']);

    expect(result.missing).toEqual(['b.html']);
  });
});

describe('file names written in quotes', () => {
  // 末句只为让收尾门认出这轮要过文件核对。
  const closing = '\n完成后确认文件已保存。';
  const STYLES: Array<[string, string, string]> = [['「', '」', ''], ['『', '』', '、'], ['“', '”', ' 和 '], ['《', '》', '，'], ['`', '`', '、'], ['"', '"', ', '], ['**', '**', '、'], ['**`', '`**', '']];
  const quote = (names: readonly string[], [open, close, separator]: [string, string, string]) => names.map((name) => `${open}${name}${close}`).join(separator);

  /** 2026-12-25 复跑 r11b 第 2 次尝试的原话，只把工作区绝对路径换成临时目录，去掉第 5 条里的「无占位符」。 */
  it('the pages of a real delegated request, quoted one after another, are only read', async () => {
    const instruction = `工作目录：${workspace}

任务：读取工作目录下的三个页面文件「页面1-销售周报.html」「页面2-产品周报.html」「页面3-客服周报.html」，把它们的内容整理合并成一份结构化周报，保存为工作目录下的「本周周报汇总.md」。

要求：
1. 先逐一读取三个 HTML 文件，提取其中的文字内容（标题、本周进展、数据、问题、下周计划等）。
2. 汇总文件结构建议：开头一段整体概览，然后按「销售」「产品」「客服」三个部分分节整理，每节保留原文中的关键事实和数字，最后可加一节「下周计划 / 待办」汇总各部门计划。
3. 只使用三个页面里实际出现的信息，不要编造数据；某个页面缺少某类信息时直接省略该小节。
4. 语言用中文，Markdown 格式，面向普通读者，简洁清晰。
5. 完成后重新读取生成的「本周周报汇总.md」确认内容完整，然后回报完成情况。`;
    const result = await gate(instruction, PAGES, ['本周周报汇总.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it.each(STYLES)('read-only pages written as %sname%s joined by "%s" leave nothing missing', async (...style) => {
    const instruction = `读取三个页面文件${quote(PAGES, style)}，把它们的内容整理成一份周报，保存为${quote(['周报.md'], style)}。${closing}`;
    const result = await gate(instruction, PAGES, ['周报.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it.each(STYLES)('pages written as %sname%s joined by "%s" stay checked when they are to be changed', async (...style) => {
    const instruction = `给${quote(PAGES, style)}配上英文标题，再把内容汇总，保存为${quote(['周报.md'], style)}。${closing}`;
    const result = await gate(instruction, PAGES, ['周报.md']);

    expect(result.missing).toEqual(PAGES);
  });

  it.each(STYLES)('an output written as %sname%s that never appeared is the only missing file (joined by "%s")', async (...style) => {
    const instruction = `读取${quote(PAGES, style)}，把它们的内容汇总成一个网页，保存为${quote(['汇总.html'], style)}。${closing}`;
    const result = await gate(instruction, PAGES, ['草稿.md']);

    expect(result.missing).toEqual(['汇总.html']);
  });
});

describe('requirements written as list items that name the pages', () => {
  const twoPages = '目录下有两个页面：\n- a.html\n- b.html\n\n';

  it.each([
    '要求：\n- 给 a.html、b.html 都配上英文标题\n- 把内容汇总，保存为 说明.md',
    '要求：\n1. 把内容汇总，保存为 说明.md\n2. 让 a.html、b.html 适配手机',
    '要求：\n- 使「a.html」「b.html」全部呈现深色\n- 汇总内容，保存为 说明.md',
    '要求：\n- 给页面配上英文标题\n- 汇总内容，保存为 说明.md',
    '要求：\n- a.html、b.html 都要适配手机\n- 汇总内容，保存为 说明.md',
    '要求：\n- b.html：需要适配手机\n- 汇总内容，保存为 说明.md',
  ])('a page asked to be changed is still checked when none was written: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    '要求：\n- 把 a.html、b.html 的内容汇总，保存为 说明.md',
    '要求：\n- 将「a.html」「b.html」合并成一份说明，保存为 说明.md',
    '要求：\n- a.html、b.html 都要先读取一遍\n- 汇总内容，保存为 说明.md',
    '补充：\n- a.html：要点是本周新签 12 单\n- b.html：应用上线 2 个功能\n\n汇总内容，保存为 说明.md',
  ])('a page only read from is not missing: %s', async (ask) => {
    const result = await gate(`${twoPages}${ask}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });
});

describe('a list the request asks to create is never read as source material', () => {
  const list = '- a.html\n- b.html\n';
  const report = '\n然后把内容汇总成一份报告，保存为 report.html。';

  // 旧的 a.html、b.html 在盘上，本轮只写了 report.html：两页都还欠着。
  it.each([
    ['a full stop', `请生成以下两个页面。\n${list}${report}`],
    ['a colon', `请生成以下两个页面：\n${list}${report}`],
    ['a full stop and a blank line', `请生成以下两个页面。\n\n${list}${report}`],
    ['a colon and a blank line', `请生成以下两个页面：\n\n${list}${report}`],
    ['no punctuation', `请生成以下两个页面\n${list}${report}`],
    ['a sentence about style', `请生成以下两个页面。要求简洁美观。\n${list}${report}`],
    ['a data source in the same sentence', `请生成以下两个页面，数据从 data.json 读。\n${list}${report}`],
    ['its items on the same line', `请生成以下两个页面。首页 a.html、关于页 b.html。${report}`],
    ['notes between the items', `请生成以下两个页面。\n- a.html\n首页，深色背景\n- b.html\n关于页\n${report}`],
    ['itself written as a list item', `- 请生成以下两个页面\n  - a.html\n  - b.html\n${report}`],
    ['the verb 做', `请做两个网页。\n${list}${report}`],
    ['the verb 开发 and a colon', `开发以下页面：\n${list}${report}`],
    ['a reference to read first', `参考现有这两个页面，生成以下文件：\n${list}${report}`],
    ['a reference to read first and a bare 生成', `参考以下两个页面的风格，生成：\n${list}${report}`],
    ['a bare 生成 and a full stop', `参考以下两个页面的风格，生成。\n${list}${report}`],
    ['a bare 然后生成 and no punctuation', `整理以下两个页面的需求，然后生成\n${list}${report}`],
    ['a bare 生成 and a sentence about style', `参考以下两个页面的风格，生成。要求简洁美观。\n${list}${report}`],
    ['a bare 生成 and an English full stop', `参考以下两个页面的风格，生成.\n${list}${report}`],
    ['new versions of the pages', `对比这两个页面的旧版后输出新版页面。\n${list}${report}`],
    ['new versions of the pages and a colon', `对比这两个页面的旧版后输出新版页面：\n${list}${report}`],
    ['实现', `请实现以下页面：\n${list}${report}`],
    ['page names instead of a count', `需要首页和关于页。\n${list}${report}`],
    ['a noun for the results', `产物清单：\n${list}${report}`],
    ['English and a full stop', `Please generate the following two HTML pages.\n${list}\nThen summarize the content into a report and save it as report.html.`],
    ['English and a plain need', `I need two HTML pages.\n${list}\nThen merge the content and create an HTML report called report.html.`],
  ])('list introduced with %s: both unwritten pages are missing', async (_label, instruction) => {
    const result = await gate(instruction, ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    ['a full stop', `请阅读以下两个页面。\n${list}${report}`],
    ['a colon', `请阅读以下两个页面：\n${list}${report}`],
    ['a full stop and a blank line', `请阅读以下两个页面。\n\n${list}${report}`],
    ['the report asked for first', `请生成一份报告，保存为 report.html。素材是这两个页面。\n${list}\n请把内容汇总好。`],
    ['the pages merged into the report', `把以下两个页面合并，生成一份报告。\n${list}\n保存为 report.html。`],
    ['a request for their summary', `生成以下两个页面的汇总报告。\n${list}\n保存为 report.html。`],
    ['a request to condense them', `整理这两个页面，输出报告。\n${list}\n保存为 report.html。`],
    ['a request to do it in the background', `把以下两个页面整理成一份报告，放后台去做。\n${list}\n保存为 report.html。`],
    ['a closing word about writing it out', `读取以下两个页面，汇总后输出。\n${list}\n保存为 report.html。`],
    ['English and a full stop', `Read the following two pages.\n${list}\nThen summarize the content into a report and save it as report.html.`],
  ])('source pages introduced with %s: the report is the only output, nothing is missing', async (_label, instruction) => {
    const result = await gate(instruction, ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });
});

describe('dense runs of file names', () => {
  // 每串都不到 300 字，超长数据的门槛拦不住；后面接别的话再点一个文件名，改前 30 个名字就算不完。
  const summary = '目录下有两个页面：\n- a.html\n- b.html\n\n把两个页面的内容汇总，保存为 说明.md。\n';
  const shapes: Array<[string, string]> = [['nothing', ''], ['和', '和'], ['、', '、'], ['two spaces', '  ']];

  it.each(shapes)('names separated by %s and followed by other text are judged quickly at every size', async (_label, gap) => {
    for (const count of [10, 20, 30, 45]) {
      const dense = `${`n1.md${gap}`.repeat(count)}的尾巴 z.md`;
      const startedAt = performance.now();
      const read = await gate(`${summary}读取${dense}`, ['a.html', 'b.html'], ['说明.md']);
      const unclear = await gate(`${summary}这两个页面的标题用${dense}`, ['a.html', 'b.html'], ['说明.md']);

      expect(performance.now() - startedAt).toBeLessThan(5_000);
      expect(read.missing).toEqual([]);
      expect(unclear.missing).toEqual(['a.html', 'b.html']);
    }
  }, 60_000);

  // 引出词和页面之间隔着指示词、数量词、别的文件名时，读还是改的结论不变。
  it.each([
    ['读取工作目录里的这两个页面', []],
    ['基于 a.html 和 b.html 的内容', []],
    ['对比 a.html、b.html 这两个页面的数据', []],
    ['把目录里的 a.html、b.html 汇总', []],
    ['数字以这两个页面的内容为准', []],
    ['把工作区中的这两个页面都换成深色', ['a.html', 'b.html']],
    ['给目录下的 a.html 和 b.html 配上页脚', ['a.html', 'b.html']],
    ['让上面这两个页面适配手机', ['a.html', 'b.html']],
  ])('pointing at the pages through filler words keeps its meaning: %s', async (ask, missing) => {
    const result = await gate(`目录下有两个页面：\n- a.html\n- b.html\n\n${ask}，写一份说明，保存为 说明.md。`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(missing);
  });
});

describe('pages still owed although a separate report was written', () => {
  const report = '汇总内容，保存为 report.html';

  it.each([
    ['说明 after the colon', `- a.html：做成响应式布局\n- b.html：做成响应式布局\n- ${report}`],
    ['a page to generate', `- a.html：生成首页\n- b.html：生成详情页\n\n${report}`],
    ['a page to write', `- a.html：写首页\n- b.html：做详情页\n\n${report}`],
    ['English without an article', '- a.html: generate landing page\n- b.html: build pricing page\n\nSummarize the two pages and save the HTML report as report.html'],
    ['a label first', `1. 首页 a.html —— 设计成深色风格\n2. 关于页 b.html —— 设计成深色风格\n3. ${report}`],
    ['a later clause', `- a.html：首页，做成响应式布局\n- b.html：关于页，做成响应式布局\n\n${report}`],
    ['an indented note', `- a.html\n  做成响应式布局\n- b.html\n  做成响应式布局\n\n${report}`],
    ['a change on the next line', `- a.html\n  改成深色\n- b.html\n  改成深色\n\n${report}`],
    ['English with should', '- a.html: should be responsive\n- b.html: should be responsive\n\nSummarize the two pages and save the HTML report as report.html'],
    ['English', '- a.html: make it responsive\n- b.html: make it responsive\n\nSummarize the two pages and save the HTML report as report.html'],
  ])('each list item says what to make of its page (%s)', async (_label, instruction) => {
    const result = await gate(instruction, ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    ['a title', `- a.html：首页\n- b.html：关于页\n\n${report}`],
    ['figures', `- a.html：销售周报，做成 12 单，回款 86 万\n- b.html：产品周报，做成了两个功能\n\n${report}`],
    ['nouns made of the same words', `- a.html：设计稿说明\n- b.html：制作流程\n\n${report}`],
    ['results with figures', `- a.html：实现营收 300 万\n- b.html：新建项目 4 个\n\n${report}`],
    ['progress already made', `- a.html：开发进度，生成了 3 份合同\n- b.html：设计团队周报，写了 5 篇文章\n\n${report}`],
    ['numbered steps', `目录下有两个页面 a.html、b.html。\n1. 读取 a.html，写成一份摘要\n2. 读取 b.html，写成一份摘要\n3. ${report}`],
  ])('a list item that only describes its page asks for nothing (%s)', async (_label, instruction) => {
    const result = await gate(instruction, ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
  });

  it('a page rewritten by a script that reported no path shows the pages are being edited', async () => {
    writeFileSync(path.join(workspace, 'a.html'), '<h1>new</h1>');
    const result = await gate('目录下有两个页面：\n- a.html\n- b.html\n\n把两个页面的内容汇总，保存为 说明.md。', ['b.html'], ['说明.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('a page and an output that share a name in different folders are told apart', async () => {
    mkdirSync(path.join(workspace, 'out'));
    const request = '把 a.html、b.html 两个页面的内容汇总，保存为 out/a.html。';
    const edited = await gate(request, ['b.html'], ['a.html', 'out/a.html']);

    expect(edited.missing).toEqual(['b.html']);
  });

  it.each([
    ['nested folders with the same last name', 'old/site', 'new/site', ''],
    ['a folder name that ends like another', 't', 'out', ''],
    ['folders with Chinese names', '原稿', '输出', ' '],
  ])('%s are told apart', async (_label, from, to, gap) => {
    for (const folder of [from, to]) mkdirSync(path.join(workspace, folder), { recursive: true });
    const request = `把 ${from}/a.html、${from}/b.html 两个页面的内容汇总，保存为${gap}${to}/a.html。`;
    const edited = await gate(request, [`${from}/b.html`], [`${from}/a.html`, `${to}/a.html`]);

    expect(edited.missing).toEqual([`${from}/b.html`]);
  });

  it('an output in a folder still leaves its source pages alone', async () => {
    mkdirSync(path.join(workspace, 'out'));
    const result = await gate('把 a.html、b.html 两个页面的内容汇总，保存为 out/report.html。', ['a.html', 'b.html'], ['out/report.html']);

    expect(result.missing).toEqual([]);
  });

  it.each([
    ['is still owed when the hand-off asks for an in-place edit of an unnamed page', { format: 'html', edit: true as const }, ['a.html']],
    ['is an input when the hand-off asks for nothing in its format', { format: 'markdown' }, []],
  ])('the listed page %s', async (_label, slot, missing) => {
    const result = await gate('目录下有一个页面：\n- a.html\n\n把它的内容汇总，保存为 report.pdf。', ['a.html'], ['report.pdf'], {
      outputs: [slot, { format: 'pdf', file: 'report.pdf' }], inputs: [],
    });

    expect(result.missing).toEqual(missing);
  });

  it('an unnamed html edit also covers a page ending in .htm', async () => {
    const result = await gate('目录下有一个页面：\n- a.htm\n\n把它的内容汇总，保存为 report.pdf。', ['a.htm'], ['report.pdf'], {
      outputs: [{ format: 'html', edit: true }, { format: 'pdf', file: 'report.pdf' }], inputs: [],
    });

    expect(result.missing).toEqual(['a.htm']);
  });
});

describe('the report path is written on the line after the instruction to save it', () => {
  const list = '- a.html\n- b.html';

  it('a real delegated request with the file name moved to its own line', async () => {
    const instruction = `把三个页面内容合并整理成一份中文周报，保存为：
${workspace}/本周周报.md（Markdown，可直接阅读）。

三个源文件（都在同一 workspace 目录，请自行 Read 确认内容，不要只依赖下面的摘录）：
1. 页面1-销售周报.html：销售周报——本周新签 12 单，回款 86 万，重点客户 3 家已跟进。
2. 页面2-产品周报.html：产品周报——本周上线 2 个功能，修复 9 个问题，下周计划发布新版本。
3. 页面3-客服周报.html：客服周报——本周受理 340 个咨询，满意度 96%，主要问题集中在登录。

要求：
- 按销售、产品、客服三个板块分节整理，保留全部原始数据，不得编造任何未出现在源文件中的数字、结论或计划。
- 结尾加一个简短的「本周概览」小结，只汇总源文件已有信息（例如三条要点），不引入新判断。
- 语言简洁、面向非技术读者。`;
    const result = await gate(instruction, PAGES, ['本周周报.md']);

    expect(result.missing).toEqual([]);
  });

  it.each([
    ['a relative name', `目录下有两个页面：\n${list}\n\n把两个页面的内容整理合并成一份周报，保存到工作区根目录：\n说明.md`],
    ['a bullet after a blank line', `目录下有两个页面：\n${list}\n\n把两个页面的内容整理合并成一份周报，写入工作区：\n\n- 说明.md`],
    ['English', `The folder has two pages:\n${list}\n\nMerge the two pages into one weekly report and save it to:\n说明.md`],
    ['other material saved earlier', `目录下有两个页面：\n${list}\n\n补充数据已保存到工作区根目录\n- 数据.csv\n\n把两个页面的内容整理合并成一份周报，保存为 说明.md`],
    ['other material saved earlier, with a colon', `目录下有两个页面：\n${list}\n\n补充数据已保存到工作区根目录：\n- 数据.csv\n\n把两个页面的内容整理合并成一份周报，保存为 说明.md`],
    ['pages generated earlier', `已生成以下两个页面：\n${list}\n\n把两个页面的内容整理合并成一份周报，保存为 说明.md`],
  ])('the listed pages are only read (%s)', async (_label, instruction) => {
    const result = await gate(instruction, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
  });

  it.each([
    ['the pages themselves are listed there', `把两个页面的内容整理合并，保存到工作区根目录：\n${list}\n- 说明.md`],
    ['the pages are to be made', `参考 brief.md 的内容，生成两个页面：\n${list}\n\n说明整理后保存到工作区根目录：\n说明.md`],
    ['the pages are to be changed', `把两个页面都改成深色：\n${list}\n\n改动整理成一份说明，保存到工作区根目录：\n说明.md`],
  ])('the listed pages stay owed when %s', async (_label, instruction) => {
    const result = await gate(instruction, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it('a report named there that was never written is the only missing file', async () => {
    const result = await gate(`目录下有两个页面：\n${list}\n\n把两个页面的内容整理合并成一份周报，保存到工作区根目录：\n周报.html`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['周报.html']);
  });
});

describe('a list whose opening does not say the pages are material stays owed', () => {
  const list = '- a.html\n- b.html\n';
  // 末句只为让收尾门认出这轮要过文件核对。
  const closing = '\n完成后确认文件已保存。';
  const endings = ['最后整理一份说明，保存为 说明.md。', '然后把内容汇总成一份说明，保存为 说明.md。'];
  const cross = (openings: readonly string[]) => openings.flatMap((opening) => endings.map((ending) => [opening, ending] as const));

  it.each(cross([
    '帮我做个活动官网，一共两页。',
    '帮我做个活动官网，一共两页：',
    '帮我搭一个产品展示站，页面如下。',
    '请实现登录和注册两个界面。',
    '做个活动官网。',
    'Please code up a login screen and a signup screen.',
  ]))('neither page was written: %s … %s', async (opening, ending) => {
    const result = await gate(`${opening}\n${list}\n${ending}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  // 开头里没有一个词在动词或名词表里；后几条带着「参考」「素材」「目录下有」，说的却不是这两页。
  it.each(cross([
    '画两张落地页。',
    '上线内容：',
    '网站包含两个页面：',
    '素材在 assets 目录。帮我做个活动官网，一共两页。',
    '参考竞品官网落地两屏：',
    '源文件丢了，帮我照着截图重搭：',
    '准备两份宣传素材：',
    '目录下有两个页面待开发：',
    '完成后目录下有两个页面：',
    '手头有个活动官网的活：',
    '已创建项目：',
    'Read the brief and code up two screens:',
    'After you finish, the folder has two pages:',
  ]))('an opening nobody listed, or one that only mentions other material: %s … %s', async (opening, ending) => {
    const result = await gate(`${opening}\n${list}\n${ending}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    ['on one line with the opening', `上线内容：a.html、b.html。\n\n${endings[0]}`],
    ['nested under a numbered step', `1. 帮我做个活动官网，一共两页\n   - a.html\n   - b.html\n2. ${endings[0]}`],
    ['with no opening at all', `${list}\n${endings[0]}`],
    ['under a bare section label', `页面规划：\n${list}\n${endings[0]}`],
    ['again after a list of real material', `目录下有一个页面：\n- brief.html\n\n做个活动官网。\n${list}\n${endings[0]}`],
    ['after a sentence that names the brief', `帮我做个活动官网，内容看 brief.md。\n${list}\n${endings[0]}`],
    ['after the reply is told where to save both', `把两个页面整理后保存到工作区根目录：\n${list}\n另${endings[0].slice(2)}`],
  ])('the pages are listed %s', async (_label, instruction) => {
    const result = await gate(`${instruction}${closing}`, ['a.html', 'b.html', 'brief.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it('one doubtful page was written, so the other one is still owed', async () => {
    const result = await gate(`做个活动官网。\n${list}\n${endings[1]}${closing}`, ['b.html'], ['a.html', '说明.md']);

    expect(result.missing).toEqual(['b.html']);
  });

  // 反过来：开头说得出这几页是材料，就不记欠交，修饰词认不认得都一样。
  it.each([
    '三个部门的源文件：',
    '本周各部门周报的源文件如下：',
    '工作目录下有销售、产品、客服三个页面：',
    '工作区现有三个部门的周报页面：',
    '需要合并的周报文件：',
    '读取工作目录里的三个部门周报：',
    '请把三个部门的周报合并成一份：',
    'The workspace contains three department reports:',
    'Department reports to merge:',
  ])('an opening that calls the pages material leaves nothing missing: %s', async (opening) => {
    const result = await gate(`${opening}\n${PAGES.map((page) => `- ${page}`).join('\n')}\n\n把内容整理成一份周报，保存为 周报.md。${closing}`, PAGES, ['周报.md']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  // 助手真写过的交办说明（只去掉了会让核对整个跳过的「无占位符」）。
  const facts = ['本周新签 12 单，回款 86 万。', '本周上线 2 个功能，修复 9 个问题。', '本周受理 340 个咨询，满意度 96%。'];
  it.each([
    ['the list says what the three pages contain', '在工作区下有三个 HTML 页面，内容分别是销售、产品、客服三个方向的本周工作。请读取这三个文件，把内容整理合并成一份结构清晰的中文周报，保存为工作区下的 本周周报.html。\n\n三个页面的已知内容（仍以文件实际内容为准，读取后核对）：'],
    ['the sources are said to exist', '请把三个页面的内容整理成一份周报，保存为 本周周报.html。\n\n三个源文件已确认存在，内容如下（可直接使用，也可自行 Read 复核）：'],
    ['the file names follow', '目标：把三个部门的周报页面合并整理成一份统一的中文周报文档，交付到工作区根目录的「本周周报.html」。\n\n三个源文件就在工作目录里，文件名分别是：'],
  ])('a real instruction leaves nothing missing: %s', async (_what, opening) => {
    const result = await gate(`${opening}\n${PAGES.map((page, i) => `- ${page}：${facts[i]}`).join('\n')}\n\n每个文件只有一行正文。${closing}`, PAGES, ['本周周报.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('a report whose own name holds the word digest is still the output', async () => {
    const result = await gate(`任务：把工作区里的三个页面整理成一份汇总周报。\n\n源文件：\n${PAGES.map((page, i) => `${i + 1}. ${page}`).join('\n')}\n\n要求：\n1. 先完整读取三个页面，提取关键数字。\n2. 生成一份汇总周报，保存为：\n工作区下的单个文件：周报-汇总.html（覆盖写入即可）。\n3. 输出格式：单文件离线 HTML，可直接转发。\n4. 写完后重新读取 周报-汇总.html 自查，数字与源页面一致。${closing}`, PAGES, ['周报-汇总.html']);

    expect(result.missing).toEqual([]);
  });

  it.each([
    '两个页面的已知内容：',
    '做个活动官网。两个页面的内容：',
    '参考这两个竞品页面，落地活动站。两个页面的内容：',
    '请读取这两个需求文件，合并成一份方案，然后落地活动站。两个页面的内容：',
    '目录下有两个需求文件。两个页面的内容：',
    '目录下有三个页面。两个页面的内容：',
    '目录下有两个页面。两个页面的内容：',
    '完成后目录下有两个页面。两个页面的内容：',
    '目录下有两个页面。落地两个页面的内容：',
  ])('a label about the content of the pages is not enough by itself: %s', async (opening) => {
    const result = await gate(`${opening}\n${list}\n${endings[1]}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  // 话里带着「读」「素材」「目录」「合并」，要的却是新页面。
  it.each([
    '读需求搭活动站：',
    '阅读需求文档，搭活动站：',
    '读取两份需求落地活动站：',
    '读取目录下的需求落地活动站：',
    '准备活动素材：',
    '活动素材：',
    '补齐两个活动的素材：',
    '上线用的素材：',
    '素材齐了，拼两页：',
    '原文改写成两页：',
    '参考资料：公司官网。落地：',
    '基于原始数据上线看板：',
    '目录里有原始数据，拼两张看板：',
    '目录下有两个页面的位置：',
    '目录下将有两个页面：',
    '整理的活动站：',
    '合并整理的活动站：',
    '把需求合并成一份活动站：',
    '把两份需求合并成一份活动站：',
    'Read the brief to code two screens:',
    'Read the brief for two pages:',
    'Inputs for two new screens:',
    'The folder has a brief. Ship two screens:',
    '读取的看板要落地：',
    '读取以下两个页面的需求并落地：',
    '读取以下两个页面的需求：',
    '读取以下两个页面并落地：',
    '参考以下两个页面的风格，落地：',
    '根据下列两个页面的原型，上线：',
  ])('words about reading or sources do not make new pages material: %s', async (opening) => {
    const result = await gate(`${opening}\n${list}\n${endings[1]}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    '读取两份周报：',
    '先读取下面两个文件：',
    '三个部门的源文件：',
    '各部门的素材：',
    '现有材料：',
    '两个页面都在工作区：',
    '需要合并的周报：',
    'Read these two pages:',
    'Read the two department reports:',
    '两个源文件位于同一工作区目录，内容如下（以文件实际内容为准，可先 Read 确认）：',
    '读取以下两个页面的内容：',
    '读取以下两个页面，放后台处理：',
    '读取以下两个页面，提取关键数字：',
  ])('an opening that points at the pages as material still leaves nothing missing: %s', async (opening) => {
    const result = await gate(`${opening}\n${list}\n${endings[1]}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
  });

  // 引号里转述的、警告冒号后面的改动要求也是要求；标题、占位文字、列出来不许做的事不是。
  it.each([
    '用户说「请把这两个页面改成深色。」',
    '执行“这两个页面都换成蓝色主题”。',
    '用户原话：「全部改成响应式布局」。',
    '用户要求「把页面翻译成英文」。',
    'The user said “make both pages dark”.',
    '请勿直接交付：先把两个页面改成深色。',
    '不要只写说明：两个页面也改成深色。',
    'Do not stop there: restyle both pages in dark mode.',
  ])('a change request in quotes or after a warning still counts: %s', async (request) => {
    const result = await gate(`源文件：\n${list}\n${endings[1]}${request}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    '缺的字段写「页面未提供，待补充」。',
    '禁止：修改原页面、新增数字。',
    '不要做以下事：修改页面、编造数字。',
    '用户强调「不要改两个页面」。',
    '结尾加「下周关注」小节。',
    '用户原话：「把这两个页面整理成说明，放后台去做，做完告诉我」。',
  ])('other quotes and warnings leave the pages as inputs: %s', async (request) => {
    const result = await gate(`源文件：\n${list}\n${endings[1]}${request}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
  });

  // 说明.md 没有样子可言，这些要求指的只能是那两页；前几轮记成「说不准」放过了。
  it.each([
    '再做成响应式布局。',
    '标题字号太小，放大一点再保存。',
    '标题都配上英文。',
    '然后请修 bug。',
    '再按新的品牌色出一版。',
    '整理的两个页面都要适配手机。',
  ])('a change of looks can only mean the pages when the output is plain text: %s', async (request) => {
    const result = await gate(`把两个页面的内容整理成说明，保存为 说明.md。${request}\n源文件：\n${list}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  it.each([
    '报告排版要适配手机阅读。',
    '周报的标题放大一点，样式简洁。',
    '说明要适配手机。',
    '两个页面都要读。',
    '两个页面的内容都要保留。',
  ])('a request about the report or about reading leaves the pages as inputs: %s', async (request) => {
    const result = await gate(`把两个页面的内容整理成说明，保存为 说明.md。${request}\n源文件：\n${list}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual([]);
  });

  // 助手在 f08-r25 第 2 次真写过的说明，去掉了「无占位符」。
  it.each([
    ['本周周报.md', PAGES],
    ['本周周报.html', ['本周周报.html']],
  ])('a source list that says where the files are keeps them inputs: %s', async (report, missingWithoutReport) => {
    const request = `把三个页面文件整理成一份合并的周报，保存为 ${report}（不要改动三个源文件）。\n\n三个源文件位于同一工作区目录，内容如下（以文件实际内容为准，可先 Read 确认）：\n${PAGES.map((page, i) => `${i + 1}. ${page}：${facts[i]}`).join('\n')}\n\n要求：\n- 开头加一小段「本周概览」。${closing}`;

    const done = await gate(request, PAGES, [report]);
    expect(done.missing).toEqual([]);
    expect(done.reply).toBe(done.finalText);

    // 报告没写出来，照旧不算完成；解析器认不得的 .md 仍由来源页面报出来，和 main 一样。
    rmSync(path.join(workspace, report));
    const unwritten = await gate(request, PAGES, ['notes.txt']);
    expect(unwritten.missing).toEqual(missingWithoutReport);
  });

  it('a label that repeats pages already read keeps them inputs', async () => {
    const result = await gate(`请读取以下三个页面文件，把它们的内容合并成一份周报，保存为 本周周报.md。\n\n文件路径：\n${PAGES.map((page, i) => `${i + 1}. ${workspace}/${page}`).join('\n')}${closing}`, PAGES, ['本周周报.md']);

    expect(result.missing).toEqual([]);
  });

  // 报告是纯文字时，光说「页面」指的也只能是手上那两页；要求的说法列不完，看不出在取材就仍欠交。
  it.each([
    '页面顶部加导航。',
    '页面底部放版权信息。',
    '页面背景用深色。',
    '网页首屏放一张大图。',
    '页面支持中英文切换。',
    '页面里的按钮放大一点。',
    '页面打开要快。',
    '页面走极简路线。',
    '页面结构重新梳理一下。',
  ])('a demand on "the page" means the listed pages when the report is plain text: %s', async (request) => {
    for (const at of [`${endings[1]}${request}`, `${endings[1]}要求：\n- 用中文。\n- ${request}`]) {
      const result = await gate(`源文件：\n${list}\n${at}${closing}`, ['a.html', 'b.html'], ['说明.md']);

      expect(result.missing).toEqual(['a.html', 'b.html']);
    }
  });

  it.each([
    '页面标题作为小节标题。',
    '页面没提到的写「未提供」。',
    '页面数字逐个核对。',
    '只写页面上有的。',
    '写完对照页面检查一遍。',
    '注明每条数字来自哪个页面。',
    '页面底部的数据也要提取。',
    '最终交付 Markdown 而不是网页。',
    '页面本身很短。',
    '先重新读一遍页面。',
  ])('taking material from "the page" leaves the pages as inputs: %s', async (request) => {
    for (const at of [`${endings[1]}${request}`, `${endings[1]}要求：\n- 用中文。\n- ${request}`]) {
      const result = await gate(`源文件：\n${list}\n${at}${closing}`, ['a.html', 'b.html'], ['说明.md']);

      expect(result.missing).toEqual([]);
    }
  });

  // 助手在 f08-r27 第 3 次真写过的说明，去掉了「无占位符」：汇总出来的也是网页，「页面末尾」说的是新页面。
  const pageReport = (request: string) => `该目录下有三个页面文件，内容分别如下（可直接 Read 确认）：\n${PAGES.map((page, i) => `${i + 1}. ${page}：${facts[i]}`).join('\n')}\n\n任务：把这三个页面的内容整理合并成一份结构清晰的中文周报，保存为工作目录下的单个离线 HTML 文件「本周周报-汇总.html」。要求：\n- 标题为「本周周报（2026-12-21 至 2026-12-27）」，忠实呈现三个页面的原始数据。\n- ${request}\n- 写完后重新 Read 该文件确认内容完整，然后结束。`;

  it.each([
    '页面末尾加一个简短的「本周概览」小结，仅基于上述已有内容归纳，不引入新事实。',
    '在页面顶部加一个标题。',
  ])('a requirement on the layout of the new web page leaves the sources as inputs: %s', async (request) => {
    const done = await gate(pageReport(request), PAGES, ['本周周报-汇总.html']);
    expect(done.missing).toEqual([]);

    rmSync(path.join(workspace, '本周周报-汇总.html'));
    const unwritten = await gate(pageReport(request), PAGES, ['notes.txt']);
    expect(unwritten.missing).toEqual(['本周周报-汇总.html']);
  });

  it.each([
    '三个页面末尾都加一个小结。',
    '每个页面末尾加一个小结。',
    '原页面末尾加一个小结。',
    '页面1-销售周报.html 末尾加一个小结。',
  ])('the same requirement on the listed pages keeps them owed: %s', async (request) => {
    const result = await gate(pageReport(request), PAGES, ['本周周报-汇总.html']);

    expect(result.missing).toEqual(PAGES);
  });

  // 助手在历轮 F08 里真写过的要求和引言：改动词说的是报告、占位文字或「需要时再读」，不是来源页面。
  it.each([
    '- 可以加一小节「本周概览」；再加一小节「下周重点」，只写源文件里明确提到的下周计划（产品页面提到下周计划发布新版本），不要编造其他内容。',
    '- 源页面没提供的信息，一律放进"待补充"清单，不要脑补',
    '- 只创建这一个文件，不要修改三个源 HTML 文件。',
    '- 如需补充细节可再 Read 这些文件核对。',
    '任务：把该目录下两个页面整理成一份统一周报。',
  ])('a real requirement that changes only the report leaves the sources as inputs: %s', async (request) => {
    for (const report of ['说明.md', '汇总.html']) {
      const result = await gate(`源文件：\n${list}\n\n把这两个页面的内容整理成一份周报，保存为 ${report}。要求：\n${request}${closing}`, ['a.html', 'b.html'], [report]);

      expect(result.missing).toEqual([]);
    }
  });

  it.each([
    '- 再加一小节联系方式（两个页面都要加）。',
    '- 用户说 "请把这两个页面改成深色。"',
    '- 两个页面统一改成蓝色。',
    '- 补充这两个页面的联系方式。',
    '- 只改这两个页面。',
  ])('the look-alike that changes the pages keeps them owed: %s', async (request) => {
    for (const report of ['说明.md', '汇总.html']) {
      const result = await gate(`源文件：\n${list}\n\n把这两个页面的内容整理成一份周报，保存为 ${report}。要求：\n${request}${closing}`, ['a.html', 'b.html'], [report]);

      expect(result.missing).toEqual(['a.html', 'b.html']);
    }
  });

  it('asking to create only these files keeps them owed', async () => {
    const result = await gate(`请只创建这两个文件：\n${list}\n${endings[0]}${closing}`, ['a.html', 'b.html'], ['说明.md']);

    expect(result.missing).toEqual(['a.html', 'b.html']);
  });

  // 改写途中自己量出来的写法：同一段文字能拆成好几种读法时，耗时会随长度翻倍。直接量判定函数，不把解析器自己的耗时算进来。
  it.each(['需要', '源文件原文', '目录下有', '准备两份', '\n', '说明。a.html '])('a long run of %j is judged quickly', (unit) => {
    for (const size of [60, 280, 1_000]) {
      const request = `${unit.repeat(Math.ceil(size / unit.length))}\n${list}\n${endings[1]}${closing}`;
      const startedAt = performance.now();
      findReadOnlyListedInputs({ request, requestFiles: ['a.html', 'b.html'], missing: ['a.html', 'b.html'], produced: ['说明.md'], isUntouchedExistingFile: () => true });

      expect(performance.now() - startedAt).toBeLessThan(2_000);
    }
  }, 60_000);
});

// 汇总出来的也是网页时，「页面顶部……」默认说新页面；但括号里、引号里、逗号后面的话各有各的指向，点明了来源页面就是对它们的要求。
describe('a demand that names the source pages survives the clean-up of layout notes and quotes', () => {
  const closing = '\n完成后确认文件已保存。';
  const ask = (report: string, said: string) => `源文件：\n- a.html\n- b.html\n\n把这两个页面的内容汇总成一份报告，保存为 ${report}。\n${said}${closing}`;
  const owed = ['a.html', 'b.html'];

  it.each([
    '要求：\n- 页面顶部加上导航（两个源页面都要加上）。',
    '要求：\n- 页面顶部加上导航（源页面也要加上）。',
    '要求：\n- 页面顶部加上导航（两个来源页面都套用）。',
    '要求：\n- 页面顶部加上导航 (both source pages need it too).',
    '要求：\n- 页面顶部加上导航（a.html 和 b.html 也一样）。',
    '要求：\n- 页面顶部加上导航(两个源页面同样处理)。',
    '要求：\n- 页面顶部加上导航，源页面也加。',
    '要求：\n- 页面顶部加上导航——两个源页面都要加上。',
    '要求：\n- 页面顶部加上导航：两个源页面都要加上。',
    '要求：\n- 页面顶部加上导航并给两个源页面也加上。',
    '要求：\n- 页面顶部加上导航（新报告放中间，两个源页面放左边）。',
    '要求：\n- 页面背景用深色（两个源页面的背景也用深色，内容不变）。',
    '用户要求"两个页面背景用深色"。',
    '用户要求「两个页面背景用深色」。',
    '用户要求“两个页面的背景用深色”。',
    '用户要求『源页面背景用深色』。',
    '要求：\n- 用户原话："两个页面背景用深色"。',
    '备注（用户说「两个页面背景用深色」）。',
    '备注（用户说「a.html 和 b.html 也要深色背景」）。',
    '另外处理两个页面（统一这两个页面）。',
    '把「两个页面」的背景换深色。',
    '给"源页面"也做一份导航。',
    'The user asked for "both pages should use a dark background".',
    '要求：\n- 页面顶部加上导航（源文件也加导航）。',
    '要求：\n- 页面顶部加上导航。源文件也加导航。',
    '要求：\n- 页面背景用深色（原文件同样处理）。',
    '要求：\n- 页面顶部加上导航（原来那两个也加）。',
    '要求：\n- 页面顶部加上导航（旧文件照改）。',
    '要求：\n- 页面顶部加上导航（两个页面缺的导航加好）。',
    '要求：\n- 页面顶部加上导航 (the source files need it too).',
    '用户要求"源文件背景用深色"。',
  ])('the listed pages stay owed: %s', async (said) => {
    for (const report of ['report.html', 'report.md']) {
      const result = await gate(ask(report, said), ['a.html', 'b.html'], [report]);

      expect(result.missing).toEqual(owed);
      expect(result.reply).not.toBe(result.finalText);
    }
  });

  it('the same demand inside the sentence that asks for the digest is not covered by the digest wording', async () => {
    for (const report of ['report.html', 'report.md']) {
      const result = await gate(`源文件：\n- a.html\n- b.html\n\n把两个页面的内容汇总成一份报告（两个页面背景都用深色），保存为 ${report}。${closing}`, ['a.html', 'b.html'], [report]);

      expect(result.missing).toEqual(owed);
    }
  });

  it.each([
    '要求：\n- 页面顶部加上导航。',
    '要求：\n- 页面背景用深色。',
    '要求：\n- 页面顶部加上导航（只在新报告里加）。',
    '要求：\n- 页面顶部加上导航（链接指向报告的各小节）。',
    '要求：\n- 页面顶部加上导航（不要改两个源页面）。',
    '要求：\n- 页面底部加上两个源页面的链接。',
    '要求：\n- 页面底部注明数据来源是这两个源文件。',
    '要求：\n- 页面末尾加一段小结（只依据两个页面里的事实，不要编造）。',
    '要求：\n- 页面末尾加一段小结（源页面没有的不要编造）。',
    '用户要求"报告背景用深色"。',
    '缺的字段写"源页面未提供"。',
    '标题为"两个页面的本周汇总"。',
    '要求：\n- 页面顶部加上导航（源文件不要动）。',
    '要求：\n- 末尾附一张对比表（原来那两个不要改）。',
    '要求：\n- 页面顶部加上导航 (the source files stay as they are).',
  ])('layout of the new report alone leaves the sources as inputs: %s', async (said) => {
    const result = await gate(ask('report.html', said), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it('a demand that names one page keeps that page owed and does not touch the other', async () => {
    const result = await gate(ask('report.html', '要求：\n- 附上日期；另外，b.html 的顶部也放一个。'), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual(['b.html']);
  });

  it('doing what was asked clears the debt: both sources rewritten together with the report', async () => {
    const said = '要求：\n- 页面顶部加上导航（两个源页面都要加上）。';

    expect((await gate(ask('report.html', said), ['a.html', 'b.html'], ['report.html', 'a.html', 'b.html'])).missing).toEqual([]);
    expect((await gate(ask('report.html', said), ['a.html', 'b.html'], ['report.html', 'a.html'])).missing).toEqual(['b.html']);
  });

  // 同名不同目录：写了同名的报告不替来源页面抵账，改了哪一页就只清哪一页。
  it('a source that shares its file name with the report is told apart by its folder', async () => {
    for (const folder of ['old', 'new']) mkdirSync(path.join(workspace, folder), { recursive: true });
    const request = `源文件：\n- old/index.html\n- b.html\n\n把这两个页面的内容汇总成一份报告，保存为 new/index.html。\n要求：\n- 页面顶部加上导航（两个源页面都要加上）。${closing}`;

    expect((await gate(request, ['old/index.html', 'b.html'], ['new/index.html'])).missing).toEqual(['old/index.html', 'b.html']);
    expect((await gate(request, ['old/index.html', 'b.html'], ['new/index.html', 'old/index.html'])).missing).toEqual(['b.html']);
  });

  // 助手在历轮 F08 里真写过的括号和引号：都点到了来源页面，但说的是取材、保护或缺什么。
  it.each([
    '（从两个页面中提取，产品页面提到下周计划发布新版本）',
    '（不要改动原始两个页面文件）',
    '（可直接读取原文件核对）',
    '（只依据两个页面里的事实，不要编造数字或结论）',
    '（如果源页面里有相关信息就照实写，源页面没有的不要编造）',
    '（一小段总结两个页面的要点）',
    '，末尾列未提供信息（两个页面中缺失或含糊的字段集中列出，说明缺什么）',
    '（用 Read 工具直接读取，它们都是小文件）',
    '（绝对路径，直接读取，不要改动或删除它们）',
    '（请以此为准，不要编造额外数据；如需补充细节可再 Read 这些文件核对）',
    '，缺的字段写"该项源页面未提供"',
    '（只写源文件能支撑的推断，并标明是建议）',
    '，严格忠于源文件',
    '，所有数字、百分比、客户数量只能照抄源文件',
    '。源文件里没有的信息就留空或写成待补充',
    '，不添加源文件没有的数字、结论或建议',
    '，并把源文件中提到的下周计划或问题点单独归入最后一节',
    '，确认数字与源文件逐条对应',
  ])('a real aside about reading the sources leaves them as inputs: %s', async (aside) => {
    for (const report of ['report.html', 'report.md']) {
      const result = await gate(ask(report, `要求：\n- 分两节写清楚${aside}。`), ['a.html', 'b.html'], [report]);

      expect(result.missing).toEqual([]);
    }
  });

  it('a gloss in brackets right after the pages only says which pages they are', async () => {
    const result = await gate(`目录下有两个页面文件（销售、产品两个部门的周报页面）：\n- a.html\n- b.html\n\n把它们的内容整理合并成一份周报，保存为 report.html。${closing}`, ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
  });

  // 来源页面的叫法列不完：同一行还要给别的东西也做一份，又认不出那是新报告上的，就仍欠交。
  it.each(['旧版也加', '原件也加', '来源那边也放一个', 'a 和 b 也加', '两份都加', '另外两个也加上', '那几个旧的也要', '上一版同样处理', '底稿一并更新', 'the drafts need it too'])('a layout note that also reaches something it does not place on the new report keeps the pages owed: %s', async (also) => {
    for (const said of [`页面顶部加上导航（${also}）`, `页面顶部加上导航，${also}`, `页面顶部加上导航，**${also}**`, `${also}；页面顶部加上导航`, `页面顶部加上导航\n  ${also}`, `页面顶部加上导航\n  - ${also}`]) {
      const result = await gate(ask('report.html', `要求：\n- ${said}。`), ['a.html', 'b.html'], ['report.html']);

      expect(result.missing).toEqual(owed);
    }
  });

  it.each(['底部也加', '手机上也要能看', '标题也用深色', '每个小节也加一条', '表格也跟着调', '部门数据也列出来'])('a layout note that also covers another part of the new report does not: %s', async (also) => {
    const result = await gate(ask('report.html', `要求：\n- 页面顶部加上导航（${also}）。`), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
  });

  it.each(['\n做完也告诉我一声。', '\n- 语气也要正式。', '\n- 销售也写两句。'])('a separate line after the layout note is a request of its own: %j', async (after) => {
    const result = await gate(ask('report.html', `要求：\n- 页面顶部加上导航。${after}`), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
  });

  // 另一份现成的东西（旧版、原件、上一版）就是来源；写在引号里、括号里、另起一条都一样。
  it.each([
    '用户要求"旧版背景用深色"。',
    '用户要求「旧版背景用深色」。',
    '要求：\n- 页面顶部加上导航\n- 旧版也加。',
    '要求：\n- 页面顶部加上导航（旧版加在左边）。',
    '要求：\n- 结尾附一段总结（旧版也加）。',
    '要求：\n- 旧版背景用深色。',
    '要求：\n- 原件的配色也换掉。',
    '要求：\n- 结尾附一段总结（之前那两份也加）。',
    '要求：\n- 页面背景用深色 (the previous versions need it too).',
    '要求：\n- 页面顶部加上导航\n- a 和 b 也加。',
    '要求：\n- 页面顶部加上导航\n- 甲乙两份也加。',
    '要求：\n- 页面顶部加上导航——x 和 y 也弄。',
    '要求：\n- 结尾附一段总结（上次给你的也同样处理）。',
    '要求：\n- 结尾附一段总结（交上来的那些也加）。',
    '用户要求"交上来的那两份用深色"。',
  ])('another copy that is not called a page is still a source: %s', async (said) => {
    const result = await gate(ask('report.html', said), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual(owed);
    expect((await gate(ask('report.html', said), ['a.html', 'b.html'], ['report.html', 'a.html'])).missing).toEqual(['b.html']);
  });

  it.each([
    '页面顶部放搜索框 (源页面里的数字照抄)',
    '页面顶部放搜索框（两个源页面只用来取数）',
    '页面顶部放搜索框（两个页面的数据都放进去）',
    '页面顶部放搜索框（两个源页面的标题作为小节名）',
    '页面顶部放搜索框，源页面已经核对过',
    '小节标题用深色（汇总来源为两个源页面）',
    '开头写概览（跨两个页面的关键结论）',
    '参考旧版的结构',
    '最后概述两个页面各自的核心要点',
    '销售部分写三条（客服也一样）',
    '页面顶部加上导航，小结部分也放一个',
    '页面顶部加上导航（单价也标出来）',
    '这份周报用深色',
    '页面顶部加上导航（a 和 b 也不要动）',
    '页面顶部加上导航，那两份也不要改',
    '忠于原文数据：12 单、86 万，一个都不能错',
  ])('using what the sources say in the report is not a change to them: %s', async (said) => {
    const result = await gate(ask('report.html', `要求：\n- ${said}。`), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
    expect(result.reply).toBe(result.finalText);
  });

  it.each([
    '页面顶部放搜索框（源页面里的数字换成大写）',
    '页面顶部放搜索框（两个源页面的标题统一成一种写法）',
    '页面顶部放搜索框（两个页面的数据都更新一遍）',
  ])('changing what the sources say is a change to them: %s', async (said) => {
    const result = await gate(ask('report.html', `要求：\n- ${said}。`), ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual(owed);
  });

  // 最终两轮 F08 里助手真写的说明，只把工作目录换掉。真机带了 outputs；这里不带，只看说明本身。
  it.each([
    ['周报汇总-2026-12-26.md', (root: string) => `工作目录：${root}。该目录下有三个页面文件：页面1-销售周报.html、页面2-产品周报.html、页面3-客服周报.html。请依次读取这三个页面的内容，把它们整理成一份汇总周报，保存为工作目录下的 周报汇总-2026-12-26.md。要求：按「销售」「产品」「客服」三个小节组织内容；所有数字、事实照录原文，不得编造或推测补充原文没有的信息；如原文有下周计划或待办，归入各小节末尾。完成后回报生成的文件路径，并用几句话概述三个页面各自的核心要点。`],
    ['本周周报-2026-12-26.md', (root: string) => `目标：把工作目录 ${root} 下的三个页面内容合并整理成一份结构清晰的本周周报，保存为 workspace 根目录下的单个文件 \`本周周报-2026-12-26.md\`（Markdown，UTF-8）。

三个页面的原文内容（已读取确认，直接采用，不要改动数字或自行补充事实）：
1. 页面1-销售周报.html — 标题「销售周报」：本周新签 12 单，回款 86 万，重点客户 3 家已跟进。
2. 页面2-产品周报.html — 标题「产品周报」：本周上线 2 个功能，修复 9 个问题，下周计划发布新版本。
3. 页面3-客服周报.html — 标题「客服周报」：本周受理 340 个咨询，满意度 96%，主要问题集中在登录。

输出要求：
- 文件开头：一级标题「本周周报（2026-12-21 ~ 2026-12-27）」，下面一行写清汇总来源为上述三个页面。
- 正文按「销售 / 产品 / 客服」三个二级标题分节，每节把原文要点拆成简短要点列表（关键数字加粗），不要添加原文里没有的数据、结论、责任人或截止日期。
- 末尾加一节「下周关注」，只允许从原文已有信息归纳：产品下周计划发布新版本；客服主要问题集中在登录，可作为跟进方向。除此之外不要新增任何待办或承诺。
- 语言：简体中文，面向非技术读者，简洁可读，不要出现 HTML 标签或工具/命令说明。
- 只新建这一个文件，不要修改或删除原有的三个 html 页面。
- 写完后重新读取该文件确认内容完整、无占位符，并回报文件路径和最终内容概要。`],
    ['周报-2026-12-26.md', (root: string) => `任务：把当前工作目录下的三个 HTML 页面整理合并成一份周报文档。

三个源文件（在工作目录 ${root} 下）：
- 页面1-销售周报.html
- 页面2-产品周报.html
- 页面3-客服周报.html

步骤：
1. 用 Read 工具依次读取这三个 HTML 文件，提取每个页面里的实质内容（标题、本周进展、关键数据、问题/风险、下周计划等，按页面里实际有的字段来，不要编造页面里没有的信息）。
2. 把三页内容合并去重，整理成一份结构清晰的周报，建议结构：
   - 周报标题（含日期范围，日期以 2026-12-26 这一周为准；若页面里另有日期，以页面里的为准）
   - 一、本周整体概览（3-5 条要点，跨三个页面的关键结论）
   - 二、销售
   - 三、产品
   - 四、客服
   - 五、风险与待办
   - 六、下周计划
   每个分块下用简洁的要点列出该页原文信息，保留原文里的数字和事实，不要杜撰。
3. 把整理好的周报写成一个 Markdown 文件，保存为工作目录下的 周报-2026-12-26.md（Markdown 格式，标题用 # ## 分级，要点用 - 列表）。
4. 写完后用 Read 重新读一遍生成的 周报-2026-12-26.md，确认内容完整、无占位符、无乱码，再回报。

完成后请回报：生成的文件路径、周报包含哪几个部分、以及三个页面各自的核心要点各一句话。`],
  ])('a real delegated instruction without declared outputs leaves its three inputs alone: %s', async (report, instruction) => {
    const inputs = ['页面1-销售周报.html', '页面2-产品周报.html', '页面3-客服周报.html'];
    const request = instruction(workspace);

    for (const text of [request, request.replace('、无占位符', '')]) {
      const result = await gate(text, inputs, [report]);

      expect(result.missing).toEqual([]);
      expect(result.reply).toBe(result.finalText);
    }
  });

  it('an English list heading that says what the source pages are for is not a demand', async () => {
    const result = await gate(`Source pages for the weekly report:\n- a.html\n- b.html\n\n把三个部门的内容整理成一份周报，保存为 report.html。${closing}`, ['a.html', 'b.html'], ['report.html']);

    expect(result.missing).toEqual([]);
  });

  // 「那三份也不要动」去掉后半句会剩下「那三份也」，读起来像还要给它们做点什么；主语要跟着保护说明一起去掉。
  const threePages = (rule: string) => `源文件：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。\n要求：\n- ${rule}。\n完成后确认文件已保存。`;
  const [three, threeOwed] = [['a.html', 'b.html', 'c.html'], ['a.html', 'b.html', 'c.html']];

  it.each([
    '同时那三份也不要动', '那三份也不要动', '同时那几份也不用动', '但那三份不要改', '与此同时源文件也别动', '反正原来那三个都不能改',
    '要注意的是之前那三份一律不要修改', '客户给的那三份请勿覆盖', '那两个旧的本身不要做任何改动', '至于底稿就不改了', '只是这三个页面不需要跟着改', '同事给的那三个别碰', '老版本没必要改', 'also the source pages must not be changed',
  ])('leaving the sources alone is not a demand on them, however the clause opens: %s', async (keep) => {
    for (const rule of [`页面顶部放横幅，${keep}`, `页面顶部放横幅（${keep}）`, `页面顶部放横幅；${keep}`, `页面顶部放横幅——${keep}`, `页面顶部放横幅。\n- ${keep}`, `页面顶部放横幅，用户补充说「${keep}」`]) {
      const result = await gate(threePages(rule), three, ['report.html']);

      expect(result.missing).toEqual([]);
      expect(result.reply).toBe(result.finalText);
    }
  });

  it.each([
    '同时那三份也加', '与此同时源文件也照做', '反正原来那三个都要改', '要注意的是之前那三份一起更新', '客户给的那三份同样处理', '至于底稿就改成一样',
    '那三份不要只改一处', '那三份也不能不加', '那三份也别忘了加', '那三份加导航不要改别的', '那三份导航以外的地方不要动', '导航同步到那三份不要改字号',
  ])('the same clause asking for something keeps the sources owed: %s', async (edit) => {
    for (const rule of [`页面顶部放横幅，${edit}`, `页面顶部放横幅（${edit}）`, `页面顶部放横幅——${edit}`, `页面顶部放横幅。\n- ${edit}`]) {
      const result = await gate(threePages(rule), three, ['report.html']);

      expect(result.missing).toEqual(threeOwed);
    }
  });

  // 主语是「……的」、后面接着改动，又认不出是新报告里的什么：说的是现成的东西，叫法列不完，按说不准处理。
  it.each(['前面传的都换掉', '同时前面传的都换掉', '上传的那些全换掉', '群里发的改一下配色', '刚给你的那些文件更新一遍', '先前写好的统一换成这个样式', '把前面传的都换掉'])('changing something handed over earlier keeps the sources owed: %s', async (edit) => {
    for (const rule of [`页面中间放大图（${edit}）`, `页面中间放大图，${edit}`, `页面中间放大图——${edit}`, `页面中间放大图\n  - ${edit}`, `页面中间放大图。\n- ${edit}`]) {
      const result = await gate(threePages(rule), three, ['report.html']);

      expect(result.missing).toEqual(threeOwed);
    }
  });

  it.each(['超标的换成红色', '没有的都写上「未提供」', '下降的换成绿色', '最重要的加上底色', '标题都换成深色'])('changing some of the figures in the new report does not: %s', async (rule) => {
    const result = await gate(threePages(`页面中间放表格（${rule}）`), three, ['report.html']);

    expect(result.missing).toEqual([]);
  });

  it.each(['这三个页面照着改', '它们都来一份'])('a demand set off by a dash after a closing note is not part of that note: %s', async (edit) => {
    const result = await gate(threePages(`最后写一句总结——${edit}`), three, ['report.html']);

    expect(result.missing).toEqual(threeOwed);
  });

  // 「不要漏」跟在版式说明后面是它们也要做；单独说是要把它们读全。
  it.each(['（两个源页面不要漏）', '，那三份也别漏掉', '（别漏了源页面）', '（不要遗漏这三个页面）'])('a layout note that must not leave the sources out keeps them owed: %s', async (also) => {
    const result = await gate(threePages(`页面顶部加上导航${also}`), three, ['report.html']);

    expect(result.missing).toEqual(threeOwed);
  });

  it.each(['三个页面都不要遗漏', '不要遗漏这三个页面', '三个页面的内容都不要漏', '页面顶部加上导航（数字不要漏）', '页面顶部加上导航。\n- 三个页面都不要遗漏'])('reading all of the sources is not a change to them: %s', async (rule) => {
    const result = await gate(threePages(rule), three, ['report.html']);

    expect(result.missing).toEqual([]);
  });

  it.each(['a.html和', 'a.html、', '同时那三份也不要动，', '前面传的都换'])('long runs of %j before a protection note are judged quickly', (unit) => {
    for (const size of [100, 250, 4_000]) {
      const request = `源文件：\n- a.html\n- b.html\n把内容汇总，保存为 report.html。\n- 页面顶部放横幅，${unit.repeat(Math.ceil(size / unit.length))}都不要动${closing}`;
      const startedAt = performance.now();
      findReadOnlyListedInputs({ request, requestFiles: ['a.html', 'b.html'], missing: ['a.html', 'b.html'], produced: ['report.html'], isUntouchedExistingFile: () => true });

      expect(performance.now() - startedAt).toBeLessThan(2_000);
    }
  }, 60_000);

  it.each(['（两个源页面都要加上', '「两个页面', '（', '「（', '页面顶部（源页面'])('long runs of %j are judged quickly', (unit) => {
    for (const size of [280, 1_000, 4_000]) {
      const request = `源文件：\n- a.html\n- b.html\n把内容汇总，保存为 report.html。\n- 页面顶部${unit.repeat(Math.ceil(size / unit.length))}${closing}`;
      const startedAt = performance.now();
      findReadOnlyListedInputs({ request, requestFiles: ['a.html', 'b.html'], missing: ['a.html', 'b.html'], produced: ['report.html'], isUntouchedExistingFile: () => true });

      expect(performance.now() - startedAt).toBeLessThan(2_000);
    }
  }, 60_000);
});

// ============================================================================
// 返工 r6：整份请求在原文上一段一段判断，不再先删后搜。版式说明、引号、括号、破折号、保护说明旁边夹着的改动要求都留得住；
// 同样标点里整段只是取材、保护、新报告版式的，照旧不算欠交。
// ============================================================================

describe('a page-change request is judged on the original text, segment by segment', () => {
  const three = ['a.html', 'b.html', 'c.html'];
  const ask = (rule: string) => `源文件：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。\n要求：\n- ${rule}\n完成后确认文件已保存。`;

  // 第 11、12、13 套对照里 main 报欠交、上一版漏掉的 138 条各自的原句。
  it.each([
    ['blind11', '最后写一句总结——说明一下：这几个网页同样处理'],
    ['blind11', '最后写一句总结——说明一下：它们同样处理'],
    ['blind11', '最后写一句总结——说明一下：这几个网页都来一份'],
    ['blind11', '最后写一句总结——说明一下：它们也不能不加'],
    ['blind12', '字号大一点，用户补充说「现有的几个网页不能落下，也要加」。'],
    ['blind12', '字号大一点。\n- 两边不能落下，也要加。'],
    ['blind12', '字号大一点，用户补充说「两边没有的话也加上」。'],
    ['blind12', '页面右上角放公司名，用户补充说「还有就是两边不能落下，也要加」。'],
    ['blind13', '页面左侧放目录——以往发的逐个替换'],
    ['blind13', '页面左侧放目录（以往发的逐个替换）。'],
    ['blind13', '网页末尾加版权——以往发的逐个替换'],
    ['blind13', '网页末尾加版权（以往发的逐个替换）。'],
  ])('a request the previous round lost (%s) keeps the three pages owed: %s', async (_set, rule) => {
    const result = await gate(ask(rule), three, ['report.html']);

    expect(result.missing).toEqual(three);
  });

  // 以前每一步「先去掉再查」各配一句：要求正好写在那一步会去掉的地方。
  it.each([
    ['a protection note no longer swallows what follows a dash or sits in quotes', '页面顶部放横幅，那三份不要动——这三个页面加上导航'],
    ['a protection note no longer swallows what follows a dash or sits in quotes', '那三份不要动「这三个页面加上导航」'],
    ['a ban that is not about touching the pages is not dropped', '页面顶部放横幅，这几个网页不要太花哨'],
    ['what follows "do not leave out" is still read', '页面顶部放横幅。不要漏掉给这三个页面加导航'],
    ['quoted text is part of the request', '字号大一点，用户补充说「这几个网页同样处理」'],
    ['a layout line is not removed up to its first comma', '页面左侧放目录：这几个网页同样处理'],
    ['a closing note is not removed up to its first comma', '结尾加一句总结——这几个网页同样处理'],
    ['a bracketed source note is judged as a whole', '分两节写清楚（产品页面提到的导航，这三个页面也来一份）'],
    ['pages counted as new output are still looked at', '另外生成这三个页面的深色版'],
    ['a reading cue does not vouch for the rest of the clause', '读取这三个页面后顺手改成深色'],
    ['text in backticks is part of the request', '页面顶部放横幅，`这三个页面都改成深色`'],
    ['placeholder wording does not hide a demand', '这三个页面待补充的导航加上去'],
    ['a bracketed aside is judged as a whole', '页面顶部加上导航（这三个页面照着来一份）'],
    ['a bracketed aside is judged as a whole', '补充一下导航（a.html 和 b.html、c.html）'],
    ['a colon after a layout note starts a new segment', '页面顶部加上导航：都换成深色'],
    ['a clause without a subject continues the clause before it', '字号大一点；两边没有的话也加上'],
    ['a clause without a subject continues the clause before it', '字号大一点，两边不能落下，也要加'],
    ['a clause without a subject continues the clause before it', '这三个页面别漏了，同样处理'],
  ])('%s: %s', async (_step, rule) => {
    const result = await gate(ask(rule), three, ['report.html']);

    expect(result.missing).toEqual(three);
  });

  it.each([
    ['a protection note no longer swallows what follows a dash or sits in quotes', '页面顶部放横幅，那三份不要动——只改周报'],
    ['a ban that is not about touching the pages is not dropped', '页面顶部放横幅，字号不要太大'],
    ['a ban that is not about touching the pages is not dropped', '页面顶部放横幅，不要编造这三个页面里没有的数字'],
    ['what follows "do not leave out" is still read', '不要遗漏这三个页面的要点'],
    ['what follows "do not leave out" is still read', '三个页面都不要遗漏'],
    ['quoted text is part of the request', '字号大一点，用户补充说「现有的几个网页不要动」'],
    ['quoted text is part of the request', '标题写「本周工作汇总」，用户补充说「字号大一点」'],
    ['a layout line is not removed up to its first comma', '页面左侧放目录——放在标题下面'],
    ['a layout line is not removed up to its first comma', '页面中间放表格（标题都换成深色）'],
    ['a layout line is not removed up to its first comma', '页面左侧放目录——那三份不要动'],
    ['a closing note is not removed up to its first comma', '结尾加一句总结——放在最后一节后面'],
    ['a bracketed source note is judged as a whole', '分两节写清楚（产品页面提到下周发布新版本）'],
    ['pages counted as new output are still looked at', '只生成这一个文件，不要修改三个源页面'],
    ['a reading cue does not vouch for the rest of the clause', '读取这三个页面后写进周报'],
    ['text in backticks is part of the request', '页面顶部放横幅，数据来自 `a.html`'],
    ['placeholder wording does not hide a demand', '页面里没有的写「待补充」'],
    ['a bracketed aside is judged as a whole', '页面顶部加上导航（这三个页面只用来取数）'],
    ['a colon after a layout note starts a new segment', '页面顶部加上导航：字号都换成 16'],
    ['a clause without a subject continues the clause before it', '这三个页面别漏了，也要读一遍'],
    ['a clause without a subject continues the clause before it', '那三份不要动，也不要删'],
  ])('the same punctuation around a note that is wholly read-only, protection or report layout (%s): %s', async (_step, rule) => {
    const result = await gate(ask(rule), three, ['report.html']);

    expect(result.missing).toEqual([]);
  });

  it.each([
    ['S10 清单引言里的括号', '源文件（都要改成深色）：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。'],
    ['S12 清单引言不查', '这三个页面同样处理：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。'],
  ])('a demand written into the heading of the source list keeps the pages owed (%s)', async (_step, request) => {
    const result = await gate(request, three, ['report.html']);

    expect(result.missing).toEqual(three);
  });

  it.each([
    ['S10 对照', '源文件（都在工作目录下）：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。'],
    ['S12 对照', '这三个页面是素材：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。'],
  ])('a heading that only says where the sources are or what they are for leaves them as inputs (%s)', async (_step, request) => {
    const result = await gate(request, three, ['report.html']);

    expect(result.missing).toEqual([]);
  });

  // 2027-01-02 真跑 f08-r46 第 1 次的说明里的清单引言：「相对」不是在提要求。
  it('a list heading that says the paths are relative to the working directory leaves the sources as inputs', async () => {
    const result = await gate('把三个页面的内容汇总成一份周报，保存为 report.html。\n\n三个源文件（相对工作目录）：\n- a.html\n- b.html\n- c.html', three, ['report.html']);

    expect(result.missing).toEqual([]);
  });

  // 换一批没见过的叫法和收尾：点到那几页、后面的话认不出是取材或保护，就仍欠交。
  it.each([
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '标题居中，还有三个源文件也照办'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '标题居中。现成的三个一样来一套'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '页面右下角放二维码；库里的统统换新'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '行距调宽一点，前述页面也安排上'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '行距调宽一点，那三份一个都不能少，都加'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '页面左上角放 logo【以前做的全都翻修】'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '表格隔行变色，这一批同理'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '标题居中，读完这三个页面再照着改'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '结尾附一张汇总表，those three pages need the same'],
    ['an unfamiliar way of pointing at the pages or of asking for the same again', '标题居中，两者一样来一套'],
  ])('%s: %s', async (_kind, rule) => {
    const result = await gate(ask(rule), three, ['report.html']);

    expect(result.missing).toEqual(three);
  });

  it.each([
    ['the same punctuation around a read-only, protection or report-only note', '标题居中，还有三个源文件要先读一遍'],
    ['the same punctuation around a read-only, protection or report-only note', '标题居中。周报的三个板块一样来一套'],
    ['the same punctuation around a read-only, protection or report-only note', '页面右下角放二维码；占比最高的统统标红'],
    ['the same punctuation around a read-only, protection or report-only note', '行距调宽一点，前述页面只用来取数'],
    ['the same punctuation around a read-only, protection or report-only note', '行距调宽一点。\n- 那三份一个都不能少'],
    ['the same punctuation around a read-only, protection or report-only note', '页面左上角放 logo【尺寸小一点】'],
    ['the same punctuation around a read-only, protection or report-only note', '表格隔行变色，这一批数据同理'],
    ['the same punctuation around a read-only, protection or report-only note', '标题居中，读完这三个页面再动笔'],
    ['the same punctuation around a read-only, protection or report-only note', '标题居中，两者都不要动'],
    ['the same punctuation around a read-only, protection or report-only note', '字号大一点，用户补充说「现有的几个网页不能落下，也要读一遍」'],
    ['the same punctuation around a read-only, protection or report-only note', '最后写一句总结——说明一下：这几个网页只用来取数'],
    ['the same punctuation around a read-only, protection or report-only note', '页面左侧放目录——以往发的不要动'],
    ['the same punctuation around a read-only, protection or report-only note', '页面左侧放目录（以往发的都不要动）'],
  ])('%s: %s', async (_kind, rule) => {
    const result = await gate(ask(rule), three, ['report.html']);

    expect(result.missing).toEqual([]);
  });
});

describe('a request that names one listed page to edit, or says whose pages without saying "pages"', () => {
  const sets = [['a.html', 'b.html', 'c.html'], ['销售.html', '产品.html', '客服.html'], ['sales.html', 'product.html', 'support.html']];
  const shapes: [string, (pages: readonly string[], report: string, rule: string) => string][] = [
    ['bullet list', (pages, report, rule) => `源文件：\n${pages.map((page) => `- ${page}`).join('\n')}\n\n把这三个页面的内容汇总成一份周报，保存为 ${report}。\n要求：\n- ${rule}\n完成后确认文件已保存。`],
    ['numbered list', (pages, report, rule) => `源文件：\n${pages.map((page, at) => `${at + 1}. ${page}`).join('\n')}\n\n把这三个页面的内容汇总成一份周报，保存为 ${report}。\n要求：\n1. ${rule}\n完成后确认文件已保存。`],
  ];
  const layouts = sets.flatMap((pages) => ['report.html', 'report.md'].flatMap((report) => shapes.map(([shape, write]) => ({ pages, report, shape, write }))));

  // 解析器把点了名的那一页当成要改的对象，不再算欠交；剩下两页在 main 上照报，这里也得照报。
  describe.each(layouts)('$shape, $report, $pages.0', ({ pages, report, write }) => {
    it.each([
      [0, (page: string) => `把 ${page} 的标题改成「销售」`],
      [1, (page: string) => `把 ${page} 里的错别字改掉`],
      [1, (page: string) => `顺便把 ${page} 里的错别字改掉`],
      [2, (page: string) => `同时把 ${page} 改成深色主题`],
    ])('editing page %i leaves the other listed pages owed', async (at, rule) => {
      const result = await gate(write(pages, report, rule(pages[at])), pages, [report]);

      expect(result.missing).toEqual(expect.arrayContaining(pages.filter((page) => page !== pages[at])));
    });

    it.each([
      [-1, () => '原文件保持不动'],
      [0, (page: string) => `${page} 保持不动`],
      [1, (page: string) => `不要改 ${page}`],
      [2, (page: string) => `${page} 只读，不要修改`],
    ])('a protection note (page %i) still leaves nothing owed', async (at, rule) => {
      const result = await gate(write(pages, report, rule(pages[at] ?? '')), pages, [report]);

      expect(result.missing).toEqual([]);
    });

    it('a demand on "the ones handed in", one by one, keeps all three owed', async () => {
      const result = await gate(write(pages, report, '收上来的逐份重弄'), pages, [report]);

      expect(result.missing).toEqual(pages);
    });

    it('reading "the ones handed in", one by one, leaves nothing owed', async () => {
      const result = await gate(write(pages, report, '收上来的逐份读一遍'), pages, [report]);

      expect(result.missing).toEqual([]);
    });
  });

  const three = sets[0];
  const ask = (rule: string) => `源文件：\n- a.html\n- b.html\n- c.html\n\n把这三个页面的内容汇总成一份周报，保存为 report.html。\n要求：\n${rule}\n完成后确认文件已保存。`;
  // 第 16 套对照里的十一种接法：版式那半句后面跟着的要求不因为前半句说的是新报告就不看了。
  const joins: [string, (layout: string, rule: string) => string][] = [
    ['after 、', (layout, rule) => `- ${layout}、${rule}。`],
    ['after --', (layout, rule) => `- ${layout}--${rule}`],
    ['after a slash', (layout, rule) => `- ${layout} / ${rule}`],
    ['on a bold line', (layout, rule) => `- ${layout}\n  **${rule}**`],
    ['in ‘’', (layout, rule) => `- ${layout}，批注：‘${rule}’。`],
    ['in []', (layout, rule) => `- ${layout}[${rule}]`],
    ['in 〈〉', (layout, rule) => `- ${layout}〈${rule}〉`],
    ['after ！', (layout, rule) => `- ${layout}！${rule}！`],
    ['after 同时', (layout, rule) => `- ${layout}，同时${rule}。`],
    ['as a numbered sub-item', (layout, rule) => `- ${layout}\n  1) ${rule}`],
    ['as an English-quoted sentence', (layout, rule) => `- ${layout}. "${rule}"`],
  ];

  describe.each(joins)('%s', (_join, write) => {
    it.each([
      '收上来的逐份重弄',
      '之前交的全部返工',
      '现存的一概改版',
      '交上来的挨个重排',
      '发过来的一份份重做',
    ])('a demand on whose pages they are stays owed: %s', async (rule) => {
      const result = await gate(ask(write('页面右上角放搜索框', rule)), three, ['report.html']);

      expect(result.missing).toEqual(three);
    });

    it.each([
      '底部放版权',
      '原文件保持不动',
      '逾期的全部标红',
      '收上来的逐份读一遍',
    ])('a second layout, protection or reading note leaves nothing owed: %s', async (rule) => {
      const result = await gate(ask(write('页面右上角放搜索框', rule)), three, ['report.html']);

      expect(result.missing).toEqual([]);
    });
  });
});
