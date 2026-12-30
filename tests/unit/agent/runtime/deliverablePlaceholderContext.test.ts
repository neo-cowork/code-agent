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
