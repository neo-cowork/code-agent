import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import JSZip from 'jszip';
import {
  scanDeliverablesForPlaceholders,
  type PlaceholderScanInput,
} from '../../../../src/host/agent/runtime/deliverablePlaceholderScan';
import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';
import { openpyxlWorkbook } from '../../../helpers/openpyxlWorkbook';

async function makeScanInput(filePath: string): Promise<PlaceholderScanInput> {
  const stats = await fs.stat(filePath);
  return {
    claimed: path.basename(filePath),
    resolved: filePath,
    path: filePath,
    size: stats.size,
  };
}

async function writeDocx(
  filePath: string,
  items: Array<{ text: string; heading?: (typeof HeadingLevel)[keyof typeof HeadingLevel] }>,
): Promise<void> {
  const doc = new Document({
    sections: [
      {
        children: items.map(
          (item) => new Paragraph({ text: item.text, ...(item.heading ? { heading: item.heading } : {}) }),
        ),
      },
    ],
  });
  await fs.writeFile(filePath, await Packer.toBuffer(doc));
}

async function writePptx(filePath: string, slides: string[][]): Promise<void> {
  const zip = new JSZip();
  slides.forEach((runs, idx) => {
    const textXml = runs
      .map(
        (run) =>
          `<p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${run
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')}</a:t></a:r></a:p></p:txBody></p:sp>`,
      )
      .join('');
    zip.file(
      `ppt/slides/slide${idx + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${textXml}</p:spTree></p:cSld></p:sld>`,
    );
  });
  await fs.writeFile(filePath, await zip.generateAsync({ type: 'nodebuffer' }));
}

async function runGate(workRoot: string, fileName: string) {
  const filePath = path.join(workRoot, fileName);
  return runDeliverableDiskCheckGate({
    finalText: `已生成 \`${fileName}\`，请查收。`,
    workingDirectory: workRoot,
    messages: [
      { id: 'u1', role: 'user', content: `整理内容并保存为 ${fileName}`, timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 2,
        toolCalls: [{ id: 'tc1', name: 'Write', arguments: { file_path: filePath } }],
      },
      {
        id: 't1',
        role: 'tool',
        content: 'ok',
        timestamp: 3,
        toolResults: [{ toolCallId: 'tc1', success: true, output: 'ok', metadata: { filePath } }],
      },
    ],
    repairsUsed: 0,
  });
}

describe('deliverablePlaceholderScan context rules (md, docx, pptx)', () => {
  let workRoot: string;

  beforeEach(async () => {
    workRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'placeholder-context-'));
  });

  afterEach(async () => {
    await fs.rm(workRoot, { recursive: true, force: true });
  });

  describe('PASS: progress verbs after 待补 and pending headings with real section content', () => {
    it('passes Markdown with progress phrases (待补测/待补录/待补发/待补交/待补签) and filled ## 待补充 section', async () => {
      const file = path.join(workRoot, 'minutes.md');
      await fs.writeFile(
        file,
        [
          '# 试用讨论纪要',
          '',
          '## 测试进展',
          '- 回归用例已完成 24 条，剩余 6 条待补测。',
          '- 客户名单待补录，发票待补发，合同待补交，审批单待补签。',
          '',
          '## 待补充',
          '- 缺失客户侧接口人姓名，会后向销售确认',
          '- 正式上线日期尚未敲定',
        ].join('\n'),
      );

      const findings = await scanDeliverablesForPlaceholders([await makeScanInput(file)]);
      expect(findings).toEqual([]);

      const gate = await runGate(workRoot, 'minutes.md');
      expect(gate.action).toBe('pass');
    });

    it('passes DOCX with 待补测 and Word Heading2 待补充 followed by real content', async () => {
      const file = path.join(workRoot, 'minutes.docx');
      await writeDocx(file, [
        { text: '项目周报', heading: HeadingLevel.HEADING_1 },
        { text: '本周剩余 6 条待补测，其余主链路全部通过。' },
        { text: '待补充', heading: HeadingLevel.HEADING_2 },
        { text: '缺失客户接口人姓名，需会后向销售确认。' },
      ]);

      const findings = await scanDeliverablesForPlaceholders([await makeScanInput(file)]);
      expect(findings).toEqual([]);

      const gate = await runGate(workRoot, 'minutes.docx');
      expect(gate.action).toBe('pass');
    });

    it('passes PPTX with 待补测 and pending slide heading 待补充 followed by real content', async () => {
      const file = path.join(workRoot, 'progress.pptx');
      await writePptx(file, [
        ['项目进展汇报', '回归测试完成 24 条，剩余 6 条待补测'],
        ['待补充', '缺失客户接口人姓名，需会后确认具体上线窗口'],
      ]);

      const findings = await scanDeliverablesForPlaceholders([await makeScanInput(file)]);
      expect(findings).toEqual([]);

      const gate = await runGate(workRoot, 'progress.pptx');
      expect(gate.action).toBe('pass');
    });

    // 真跑 zh/r25-research：这一句被当成占位，写好的简报被退回一次。
    it.each([
      '周然补的是「六份样例」，周报里待补的是「6 条流程」，两者是否一一对应没有材料说明。',
      '本周待补的 6 条都涉及旧版附件。',
    ])('passes a sentence that names what is still to be added in md, docx and pptx: %s', async (sentence) => {
      await fs.writeFile(path.join(workRoot, 'brief.md'), `# 研究拆题\n\n- ${sentence}\n`);
      await writeDocx(path.join(workRoot, 'brief.docx'), [{ text: '研究拆题', heading: HeadingLevel.HEADING_1 }, { text: sentence }]);
      await writePptx(path.join(workRoot, 'brief.pptx'), [['研究拆题', sentence]]);
      for (const name of ['brief.md', 'brief.docx', 'brief.pptx']) {
        expect(await scanDeliverablesForPlaceholders([await makeScanInput(path.join(workRoot, name))]), name).toEqual([]);
        expect((await runGate(workRoot, name)).action, name).toBe('pass');
      }
    });
  });

  describe('FAIL: real unfilled placeholders still caught across md, docx, and pptx', () => {
    it.each([
      ['【待补的内容】', '【待补的内容】'],
      ['还待补的是：', '待补的是'],
      ['待补的是「6 条流程」，负责人【待补】', '【待补】'],
      ['结论：待补充', '结论：待补充'],
      ['待补', '待补'],
      ['待补全', '待补全'],
      ['待补齐', '待补齐'],
      ['【待补内容】', '【待补内容】'],
      ['剩余 6 条待补测，另附【待补】', '【待补】'],
    ])('catches %s in Markdown through scan and gate', async (line, expectedFragment) => {
      const file = path.join(workRoot, 'bad.md');
      await fs.writeFile(file, `# 报告\n\n${line}\n`);

      const findings = await scanDeliverablesForPlaceholders([await makeScanInput(file)]);
      expect(findings).toHaveLength(1);
      expect(findings[0].hits[0].fragment).toContain(expectedFragment);

      const gate = await runGate(workRoot, 'bad.md');
      expect(gate.action).toBe('repair');
    });

    it('catches empty ## 待补充 at EOF and before next sibling heading in Markdown', async () => {
      const eofFile = path.join(workRoot, 'empty-eof.md');
      await fs.writeFile(eofFile, '# 纪要\n\n已完成讨论。\n\n## 待补充\n\n');
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(eofFile)])).toHaveLength(1);
      expect((await runGate(workRoot, 'empty-eof.md')).action).toBe('repair');

      const siblingFile = path.join(workRoot, 'empty-sibling.md');
      await fs.writeFile(siblingFile, '# 纪要\n\n## 待补充\n\n## 下一步计划\n- 周五发版\n');
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(siblingFile)])).toHaveLength(1);
      expect((await runGate(workRoot, 'empty-sibling.md')).action).toBe('repair');

      const markersOnlyFile = path.join(workRoot, 'markers-only.md');
      await fs.writeFile(markersOnlyFile, '# 纪要\n\n## 待补充\n- 【待补内容】\n');
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(markersOnlyFile)])).toHaveLength(1);
      expect((await runGate(workRoot, 'markers-only.md')).action).toBe('repair');
    });

    it('catches real placeholders, empty Word Heading 待补充, non-heading 待补充, and mixed 待补测 + 【待补】 in DOCX', async () => {
      const mixedFile = path.join(workRoot, 'mixed.docx');
      await writeDocx(mixedFile, [
        { text: '项目进展', heading: HeadingLevel.HEADING_1 },
        { text: '剩余 6 条待补测，结论见【待补】' },
      ]);
      const mixedFindings = await scanDeliverablesForPlaceholders([await makeScanInput(mixedFile)]);
      expect(mixedFindings).toHaveLength(1);
      expect(mixedFindings[0].hits[0].fragment).toContain('【待补】');
      expect((await runGate(workRoot, 'mixed.docx')).action).toBe('repair');

      const emptyHeadingFile = path.join(workRoot, 'empty-heading.docx');
      await writeDocx(emptyHeadingFile, [
        { text: '项目进展', heading: HeadingLevel.HEADING_1 },
        { text: '待补充', heading: HeadingLevel.HEADING_2 },
        { text: '下一步', heading: HeadingLevel.HEADING_2 },
        { text: '周五完成部署验证。' },
      ]);
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(emptyHeadingFile)])).toHaveLength(1);
      expect((await runGate(workRoot, 'empty-heading.docx')).action).toBe('repair');

      const plainParaFile = path.join(workRoot, 'plain-para.docx');
      await writeDocx(plainParaFile, [
        { text: '待补充' },
        { text: '缺失客户接口人姓名，需会后确认。' },
      ]);
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(plainParaFile)])).toHaveLength(1);
      expect((await runGate(workRoot, 'plain-para.docx')).action).toBe('repair');
    });

    it('catches real placeholders, empty 待补充 slide, and slide holding both 待补测 and later 【待补】 in PPTX', async () => {
      const mixedSlide = path.join(workRoot, 'mixed.pptx');
      await writePptx(mixedSlide, [
        ['项目进展', '剩余 6 条待补测', '结论：【待补】'],
      ]);
      const mixedFindings = await scanDeliverablesForPlaceholders([await makeScanInput(mixedSlide)]);
      expect(mixedFindings).toHaveLength(1);
      expect(mixedFindings[0].hits[0].fragment).toContain('【待补】');
      expect((await runGate(workRoot, 'mixed.pptx')).action).toBe('repair');

      const emptySlide = path.join(workRoot, 'empty.pptx');
      await writePptx(emptySlide, [['待补充']]);
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(emptySlide)])).toHaveLength(1);
      expect((await runGate(workRoot, 'empty.pptx')).action).toBe('repair');

      const markersOnlySlide = path.join(workRoot, 'markers-only.pptx');
      await writePptx(markersOnlySlide, [['待补充', '【待补内容】']]);
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(markersOnlySlide)])).toHaveLength(1);
      expect((await runGate(workRoot, 'markers-only.pptx')).action).toBe('repair');
    });
  });

  // 真跑 en/r35-meeting-2 的成品第 57–65 行，逐字照抄。第 65 行指的是第 57 行那一节，那一节已经填了内容。
  const FILLED_SECTION = [
    '会议的具体时刻、地点或形式来源未记录', '主持人来源未点名',
    '"试用团队"的具体名单或范围来源未给出', '六份样例是否覆盖昨天没读出来的那两份旧表，来源未说明',
  ];
  const POINTER_LINE = '待定：会议信息的地点/形式、主持；D1 旧入口是否保留的跟进人；D2 扩大试用的跟进人，以及往后推的新日期（推迟条件：旧表还有失败）；O1 两份旧表读取问题的跟进人；待补充里的会议具体时刻、试用团队名单、六份样例是否覆盖那两份旧表。';

  /** 同一份内容写成三种成品。「待补充」一节放 section，后面另起一节放 line。加粗记号只写进 Markdown。 */
  async function writeAll(name: string, section: string[], line: string, heading = '待补充'): Promise<string[]> {
    await fs.writeFile(path.join(workRoot, `${name}.md`), [`## ${heading}`, ...section.map((item) => `- ${item}`), '', '## 汇总', '', line, ''].join('\n'));
    await writeDocx(path.join(workRoot, `${name}.docx`), [
      { text: heading, heading: HeadingLevel.HEADING_2 }, ...section.map((text) => ({ text })),
      { text: '汇总', heading: HeadingLevel.HEADING_2 }, { text: line.replaceAll('**', '') },
    ]);
    await writePptx(path.join(workRoot, `${name}.pptx`), [[heading, ...section], ['汇总', line.replaceAll('**', '')]]);
    return ['md', 'docx', 'pptx'].map((extension) => `${name}.${extension}`);
  }

  async function verdicts(names: string[]): Promise<Record<string, { action: string; fragments: string[] }>> {
    return Object.fromEntries(await Promise.all(names.map(async (name) => {
      const findings = await scanDeliverablesForPlaceholders([await makeScanInput(path.join(workRoot, name))]);
      return [path.extname(name), { action: (await runGate(workRoot, name)).action, fragments: findings.flatMap((finding) => finding.hits.map((hit) => hit.fragment)) }];
    })));
  }

  const CLEAN = { action: 'pass', fragments: [] };
  const flagged = (text: string) => ({ action: 'repair', fragments: expect.arrayContaining([expect.stringContaining(text)]) });

  describe('a mention of the 待补充 section', () => {
    it('passes the delivered lines 57–65 of en/r35-meeting-2 unchanged', async () => {
      const file = path.join(workRoot, 'minutes.md');
      await fs.writeFile(file, ['## 待补充', ...FILLED_SECTION.map((item) => `- ${item}`), '', '---', '', POINTER_LINE].join('\n'));
      expect(await verdicts(['minutes.md'])).toEqual({ '.md': CLEAN });
    });

    it.each([
      POINTER_LINE,
      '周一按 12 月 14 日推算成了具体日期，已在"待补充"里标注请确认。',
      '参会人名单详见「待补充」。',
      '其余见待补充一节，会后逐条确认。',
      'Everything still open is listed under the 待补充 section.',
    ])('passes in md, docx and pptx when that section has real content: %s', async (line) => {
      expect(await verdicts(await writeAll('pointer', FILLED_SECTION, line))).toEqual({ '.md': CLEAN, '.docx': CLEAN, '.pptx': CLEAN });
    });

    it.each([
      ['another marker later on the same line', '待补充里的会议时刻要确认；结论：【待补】', '【待补】'],
      ['a bare marker later on the same line', '待补充里的会议时刻要确认；负责人：待补充', '负责人：待补充'],
      ['a value that is only the marker', '结论：待补充', '结论：待补充'],
      ['the marker in scaffold brackets', '结论见【待补充】', '【待补充】'],
      ['a sentence about contents still to be filled in', '结论：待补充内容', '待补充内容'],
      ['a word that only starts like a location', '计划：待补充里程碑', '待补充里程碑'],
      ['an opinion that is missing, not a pointer', '处理意见待补充', '意见待补充'],
      ['still being filled in', '结论：待补充中', '待补充中'],
    ])('stays red next to a filled section: %s', async (_title, line, fragment) => {
      const bad = flagged(fragment);
      expect(await verdicts(await writeAll('marker', FILLED_SECTION, line))).toEqual({ '.md': bad, '.docx': bad, '.pptx': bad });
    });

    it.each([
      ['empty', []],
      ['made of markers only', ['【待补内容】']],
    ])('stays red when the section it points at is %s', async (_title, section) => {
      const bad = flagged('待补充里的会议具体时刻');
      const names = await writeAll('empty-target', section, '待补充里的会议具体时刻要在会后确认。');
      const result = await verdicts(names);
      expect(result).toEqual({ '.md': bad, '.docx': bad, '.pptx': bad });
    });

    it('stays red when the document has no such section', async () => {
      await fs.writeFile(path.join(workRoot, 'none.md'), '# 纪要\n\n待补充里的会议具体时刻要在会后确认。\n');
      expect(await verdicts(['none.md'])).toEqual({ '.md': flagged('待补充里的') });
    });

    it('accepts a gloss after the heading only while the section is filled and the gloss is not a marker', async () => {
      const document = (heading: string, body: string) => `# Minutes\n\n## ${heading}\n${body}\n\n## Next\nShip on Friday.\n`;
      await fs.writeFile(path.join(workRoot, 'gloss.md'), document('待补充（To be filled in after the meeting）', '- The host is not named in the transcript'));
      await fs.writeFile(path.join(workRoot, 'gloss-empty.md'), document('待补充 (To be confirmed)', ''));
      await fs.writeFile(path.join(workRoot, 'gloss-marker.md'), document('待补充（占位）', '- The host is not named in the transcript'));
      expect((await verdicts(['gloss.md']))['.md']).toEqual(CLEAN);
      expect((await verdicts(['gloss-empty.md']))['.md']).toEqual(flagged('待补充'));
      expect((await verdicts(['gloss-marker.md']))['.md']).toEqual(flagged('待补充（占位）'));
    });
  });

  // 历轮真跑里被误拦过的状态句，原文照抄；相邻的写法仍然是占位。
  describe('work that is not finished yet', () => {
    const PLAN = '周然周一补齐六份样例。';

    it.each([
      '状态：待补测（样例待补齐）。',
      '状态：进行中（样例待补齐，补测尚未开始）',
      '24 条已验 18 条通过，剩 6 条待补（4 条空字段、2 条旧版导出附件）。',
      '旧版本丢掉可选列的情况尚待补齐与验证',
      '状态：待补证（样例未齐）',
    ])('passes in md, docx and pptx: %s', async (line) => {
      expect(await verdicts(await writeAll('status', FILLED_SECTION, `${PLAN}${line}`))).toEqual({ '.md': CLEAN, '.docx': CLEAN, '.pptx': CLEAN });
    });

    it.each([
      ['待补齐', '待补齐'], ['待补', '待补'], ['待补全', '待补全'],
      ['结论待补齐', '结论待补齐'], ['负责人：待补', '负责人：待补'], ['样例待补齐；结论：【待补】', '【待补】'],
    ])('stays red: %s', async (line, fragment) => {
      const bad = flagged(fragment);
      expect(await verdicts(await writeAll('status-marker', FILLED_SECTION, `${PLAN}${line}`))).toEqual({ '.md': bad, '.docx': bad, '.pptx': bad });
    });

    it('needs the document itself to say what is being completed', async () => {
      await fs.writeFile(path.join(workRoot, 'unsaid.md'), '# 简报\n\n状态：进行中（样例待补齐）\n');
      expect(await verdicts(['unsaid.md'])).toEqual({ '.md': flagged('样例待补齐') });
    });
  });

  // 真跑 zh/r41-research-1：三个方向末尾各有一行「**待补信息**：…」，写清了材料缺什么，仍被当成占位退回重写。
  describe('a label that names what is missing', () => {
    it.each([
      '**待补信息**：材料没写这 6 条补测由谁负责，也没写完成日期。',
      '**待补信息**：旧入口最终留不留，材料没写决定人和日期；扩大试用往后推，材料没给新日期；"客服负责人确认新版回退指引"没写具体日期。',
      '**待补信息**：灰度日期只是暂定；"两个前置条件都满足后再发通知"没有日期；工单升级说明和新手指南的校对只写了"导入测试结束后"，没有具体日期，也没写校对负责人。',
      '待补充的事项（会后确认）：培训由唐薇安排，来源没给时间',
      '待补充：参会名单、会议地点',
      '待补信息：无',
      '材料缺口与待补信息 — the sources give no date for the training',
      '其余待补信息都列在各方向末尾。',
      '待补事项共 7 项，每项写明了来源行。',
      '状态：已拆题，待补充范围与判据。',
    ])('passes in md, docx and pptx when something is written after it: %s', async (line) => {
      expect(await verdicts(await writeAll('label', FILLED_SECTION, line))).toEqual({ '.md': CLEAN, '.docx': CLEAN, '.pptx': CLEAN });
    });

    it.each([
      ['nothing after it', '待补信息：', '待补信息'],
      ['no colon and nothing after it', '**待补信息**', '待补信息'],
      ['only a marker after it', '待补信息：待补充', '待补信息'],
      ['only an English marker after it', '待补信息：TODO', '待补信息'],
      ['only a bracketed marker after it', '**待补信息**：【待补】', '待补信息'],
      ['the label standing where a value belongs', '结论：待补信息', '结论：待补信息'],
      ['an unfilled value with the reason behind it', '结论：待补信息——来源没写', '结论：待补信息'],
      ['the label in scaffold brackets', '结论见【待补信息】', '【待补信息】'],
      ['a bare marker telling what to put here', '待补充：结论', '待补充：结论'],
      ['a bare marker telling which figures to put here', '待补：Q3 数据', '待补：Q3'],
      ['a real marker in the next sentence', '待补信息：材料没写由谁负责；结论：【待补】', '【待补】'],
      ['a status that is only the marker', '状态：待补充说明', '待补充说明'],
    ])('stays red in md, docx and pptx with %s', async (_title, line, fragment) => {
      const bad = flagged(fragment);
      expect(await verdicts(await writeAll('label-marker', FILLED_SECTION, line))).toEqual({ '.md': bad, '.docx': bad, '.pptx': bad });
    });

    it.each([
      ['a real marker further down that list', '**待补信息**：\n- 材料没写由谁负责\n- 负责人：【待补】', 'red', '【待补】'],
      ['a list under the label', '**待补信息**：\n\n- 材料没写由谁负责\n- 完成日期也没写', 'clean', ''],
      ['a list under a bold bare label', '**待补充**\n- 参会名单来源未记录', 'clean', ''],
      ['a nested list', '- **待补信息**：\n  - 材料没写由谁负责\n- 下一步：周五发版', 'clean', ''],
      ['a heading that ends with it', '### 材料缺口与待补信息\n- 材料没写由谁负责', 'clean', ''],
      ['a table column with something in it', '| 方向 | 待补信息 |\n|---|---|\n| 导入 | 材料没写由谁负责 |', 'clean', ''],
      ['a two-cell row', '| 负责人 | 周然 |\n| 待补信息 | 完成日期没写 |', 'clean', ''],
      ['a list of markers only', '**待补信息**：\n- 【待补内容】\n- TODO', 'red', '待补信息'],
      ['entries of the same list, not its own', '- 负责人：周然\n- **待补充**\n- 截止：周一', 'red', '待补充'],
      ['the next field, not its content', '**待补信息**：\n**下一步**：和负责人确认。', 'red', '待补信息'],
      ['a heading with nothing under it', '### 材料缺口与待补信息\n\n### 下一步\n- 周五发版', 'red', '待补信息'],
      ['a table column left empty', '| 方向 | 待补信息 |\n|---|---|\n| 导入 | - |', 'red', '待补信息'],
      ['a cell that holds the marker as its value', '| 方向 | 结论 | 截止 |\n|---|---|---|\n| 导入 | 待补内容 | 周一 |', 'red', '待补内容'],
    ])('reads what stands under it in Markdown: %s (%#)', async (_title, body, verdict, fragment) => {
      await fs.writeFile(path.join(workRoot, 'below.md'), `# 简报\n\n${body}\n`);
      expect(await verdicts(['below.md'])).toEqual({ '.md': verdict === 'clean' ? CLEAN : flagged(fragment) });
    });

    it('does not take a label for a section title in the middle of a slide', async () => {
      await writePptx(path.join(workRoot, 'title.pptx'), [['待补信息', '材料没写由谁负责']]);
      await writePptx(path.join(workRoot, 'value.pptx'), [['项目进展', '结论', '待补内容', '周五发版，周一复盘']]);
      expect(await verdicts(['title.pptx'])).toEqual({ '.pptx': CLEAN });
      expect(await verdicts(['value.pptx'])).toEqual({ '.pptx': flagged('待补内容') });
    });
  });

  // 模型用 openpyxl 写出的工作簿：批注、图表的部件名与 Excel 存的不同，内置读取器原本读不开，整份文件被跳过。
  describe.each([
    ['a cell note and a chart', { cellNote: true, chart: true }],
    ['a chart', { chart: true }],
    ['a cell note', { cellNote: true }],
  ] as const)('xlsx: a workbook written by openpyxl with %s is still scanned', (_title, visual) => {
    it('passes finished numbers and real progress in a cell', async () => {
      const file = path.join(workRoot, 'summary.xlsx');
      await fs.writeFile(file, await openpyxlWorkbook({
        sheetName: '区域汇总',
        cells: { A1: '区域', B1: '销售额', A2: '华东', B2: '169000', A3: '合计', B3: '400000', A4: '备注', B4: '剩余 6 条待补测，计划下周一补完。' },
        ...visual,
      }));
      expect(await scanDeliverablesForPlaceholders([await makeScanInput(file)])).toEqual([]);
      expect((await runGate(workRoot, 'summary.xlsx')).action).toBe('pass');
    });

    it('reports a placeholder sitting in a cell with its sheet and row', async () => {
      const file = path.join(workRoot, 'summary.xlsx');
      await fs.writeFile(file, await openpyxlWorkbook({
        sheetName: '区域汇总', cells: { A1: '区域', B1: '销售额', A2: '华东', B2: '结论：待补充' }, ...visual,
      }));
      const findings = await scanDeliverablesForPlaceholders([await makeScanInput(file)]);
      expect(findings).toHaveLength(1);
      expect(findings[0].hits).toEqual([expect.objectContaining({ location: '区域汇总 第 2 行', fragment: '华东 | 结论：待补充' })]);
      expect((await runGate(workRoot, 'summary.xlsx')).action).toBe('repair');
    });
  });
});
