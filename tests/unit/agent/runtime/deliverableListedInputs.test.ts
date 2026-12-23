// ============================================================================
// 请求里只是列出来的现有材料不是交付目标（夜跑 F08：周报写好了却因输入页「文件不存在」记失败）
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../src/host/services/infra/logger', () => {
  const instance = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), setLevel: vi.fn(), dispose: vi.fn(async () => {}) });
  return { logger: instance(), createLogger: instance };
});

import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';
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
async function gate(instruction: string, inputs: readonly string[], written: readonly string[]) {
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
  const result = await runDeliverableDiskCheckGate({ workingDirectory: workspace, messages, finalText, repairsUsed: 1 });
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
