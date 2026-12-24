import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { inspectPptxQuality } from '../../../../../src/host/tools/media/ppt/ooxmlInspector';

const EMU = 914400;
const workRoot = path.join(os.tmpdir(), `ooxml-inspector-test-${process.pid}-${Date.now()}`);

afterEach(() => {
  if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
});

function emu(inches: number): number {
  return Math.round(inches * EMU);
}

function makeTextBoxXml(opts: {
  id: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fontSizePt?: number;
  colorHex?: string;
}): string {
  const sz = Math.round((opts.fontSizePt ?? 16) * 100);
  const clr = opts.colorHex ?? '111111';
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${opts.id}" name="${opts.name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr>
      <a:xfrm><a:off x="${emu(opts.x)}" y="${emu(opts.y)}"/><a:ext cx="${emu(opts.w)}" cy="${emu(opts.h)}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      <a:noFill/>
    </p:spPr>
    <p:txBody>
      <a:bodyPr wrap="square"/>
      <a:lstStyle/>
      <a:p><a:r><a:rPr lang="zh-CN" sz="${sz}"><a:solidFill><a:srgbClr val="${clr}"/></a:solidFill></a:rPr><a:t>${opts.text}</a:t></a:r></a:p>
    </p:txBody>
  </p:sp>`;
}

function makeShapeXml(opts: {
  id: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fillHex: string;
  geom?: string;
  alpha?: number;
}): string {
  const alphaXml = opts.alpha !== undefined ? `<a:alpha val="${Math.round(opts.alpha * 100000)}"/>` : '';
  const geomXml = opts.geom === 'custom'
    ? '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="0" b="0"/><a:pathLst/></a:custGeom>'
    : `<a:prstGeom prst="${opts.geom ?? 'roundRect'}"><a:avLst/></a:prstGeom>`;
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${opts.id}" name="${opts.name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr>
      <a:xfrm><a:off x="${emu(opts.x)}" y="${emu(opts.y)}"/><a:ext cx="${emu(opts.w)}" cy="${emu(opts.h)}"/></a:xfrm>
      ${geomXml}
      <a:solidFill><a:srgbClr val="${opts.fillHex}">${alphaXml}</a:srgbClr></a:solidFill>
    </p:spPr>
  </p:sp>`;
}

function bgXml(hex: string): string {
  return `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
}

async function buildPptx(
  fileName: string,
  slides: Array<{
    cSldBgHex?: string;
    spTreeBgHex?: string;
    shapesXml: string;
    chartXml?: string;
  }>,
): Promise<string> {
  mkdirSync(workRoot, { recursive: true });
  const zip = new JSZip();
  const sldIds = slides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
    .join('');
  const presRels = slides
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`)
    .join('');

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldIdLst>${sldIds}</p:sldIdLst>
      <p:sldSz cx="${emu(13.333)}" cy="${emu(7.5)}"/>
    </p:presentation>`,
  );
  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
  );

  slides.forEach((s, i) => {
    const num = i + 1;
    const directBg = s.cSldBgHex ? bgXml(s.cSldBgHex) : '';
    const treeBg = s.spTreeBgHex ? bgXml(s.spTreeBgHex) : '';
    zip.file(
      `ppt/slides/slide${num}.xml`,
      `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld>
          ${directBg}
          <p:spTree>
            <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
            <p:grpSpPr/>
            ${treeBg}
            ${s.shapesXml}
          </p:spTree>
        </p:cSld>
      </p:sld>`,
    );
    if (s.chartXml) {
      zip.file(`ppt/charts/chart${num}.xml`, s.chartXml);
      zip.file(
        `ppt/slides/_rels/slide${num}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${num}.xml"/></Relationships>`,
      );
    }
  });

  const outPath = path.join(workRoot, fileName);
  writeFileSync(outPath, await zip.generateAsync({ type: 'nodebuffer' }));
  return outPath;
}

describe('inspectPptxQuality', () => {
  it('passes a clean slide with card background underneath text (z_card < z_text)', async () => {
    const file = await buildPptx('clean.pptx', [{
      cSldBgHex: '0B1F3A',
      shapesXml: [
        makeShapeXml({ id: 2, name: 'card-bg', x: 0.8, y: 2.0, w: 4.0, h: 2.5, fillHex: '143055' }),
        makeTextBoxXml({ id: 3, name: 'title', x: 0.8, y: 0.6, w: 8.0, h: 0.8, text: '清晰可读的主标题', fontSizePt: 28, colorHex: 'F5F8FC' }),
        makeTextBoxXml({ id: 4, name: 'card-body', x: 1.0, y: 2.3, w: 3.5, h: 1.2, text: '卡片正文在深底上对比度充足。', fontSizePt: 16, colorHex: 'E8F0FA' }),
      ].join('\n'),
    }]);

    const issues = await inspectPptxQuality(file);
    expect(issues).toEqual([]);
  });

  it('catches duplicate invalid <p:bg> left inside <p:spTree> (NEO-069)', async () => {
    const file = await buildPptx('dup-bg.pptx', [{
      cSldBgHex: '0B1F3A',
      spTreeBgHex: '0B1F3A',
      shapesXml: makeTextBoxXml({ id: 2, name: 'title', x: 0.8, y: 0.8, w: 6, h: 0.8, text: '标题', fontSizePt: 28, colorHex: 'FFFFFF' }),
    }]);

    const issues = await inspectPptxQuality(file);
    expect(issues.some((i) => i.kind === 'template_residue' && i.severity === 'high' && i.description.includes('p:spTree'))).toBe(true);
  });

  it('catches misplaced <p:bg> inside <p:spTree> and resulting white-on-white contrast (NEO-051)', async () => {
    const file = await buildPptx('bad-bg.pptx', [{
      spTreeBgHex: '0B1F3A',
      shapesXml: makeTextBoxXml({ id: 2, name: 'title', x: 0.8, y: 0.8, w: 6, h: 0.8, text: '白字标题', fontSizePt: 28, colorHex: 'F8FAFC' }),
    }]);

    const issues = await inspectPptxQuality(file);
    expect(issues.some((i) => i.kind === 'template_residue' && i.severity === 'high')).toBe(true);
    expect(issues.some((i) => i.kind === 'low_contrast' && i.severity === 'high')).toBe(true);
  });

  it('catches non-text decorative shape drawn above and occluding text (NEO-085)', async () => {
    const file = await buildPptx('deco-overlap.pptx', [{
      cSldBgHex: 'F7F3EA',
      shapesXml: [
        makeShapeXml({ id: 2, name: 'card', x: 0.7, y: 2.4, w: 3.6, h: 2.6, fillHex: 'FFFDF8' }),
        makeTextBoxXml({ id: 3, name: 'body', x: 1.0, y: 3.9, w: 2.9, h: 0.7, text: '从一张纸开始，折出属于自己的浮岛并参与现场手工体验。', fontSizePt: 14, colorHex: '1E2A22' }),
        makeShapeXml({ id: 4, name: 'deco-leaf', x: 3.4, y: 3.9, w: 0.7, h: 0.7, fillHex: '3D7A56', geom: 'custom' }),
      ].join('\n'),
    }]);

    const issues = await inspectPptxQuality(file);
    expect(issues.some((i) =>
      i.page === 1
      && i.kind === 'overlap'
      && i.severity === 'high'
      && i.description.includes('deco-leaf'),
    )).toBe(true);
  });

  it('catches slide narrative peak contradicting embedded chart data (NEO-059)', async () => {
    const chartXml = `<?xml version="1.0" encoding="UTF-8"?>
      <c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
        <c:chart><c:plotArea><c:barChart>
          <c:ser>
            <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>总预约人数</c:v></c:pt></c:strCache></c:strRef></c:tx>
            <c:cat><c:strRef><c:strCache>
              <c:pt idx="0"><c:v>1月</c:v></c:pt>
              <c:pt idx="1"><c:v>2月</c:v></c:pt>
              <c:pt idx="2"><c:v>3月</c:v></c:pt>
              <c:pt idx="3"><c:v>4月</c:v></c:pt>
            </c:strCache></c:strRef></c:cat>
            <c:val><c:numRef><c:numCache>
              <c:pt idx="0"><c:v>100</c:v></c:pt>
              <c:pt idx="1"><c:v>120</c:v></c:pt>
              <c:pt idx="2"><c:v>150</c:v></c:pt>
              <c:pt idx="3"><c:v>160</c:v></c:pt>
            </c:numCache></c:numRef></c:val>
          </c:ser>
        </c:barChart></c:plotArea></c:chart>
      </c:chartSpace>`;

    const file = await buildPptx('chart-mismatch.pptx', [{
      cSldBgHex: 'FFFFFF',
      shapesXml: makeTextBoxXml({
        id: 2,
        name: 'summary',
        x: 0.8,
        y: 0.6,
        w: 10.0,
        h: 0.8,
        text: '3 月预约与到场均为峰值。',
        fontSizePt: 22,
        colorHex: '111111',
      }),
      chartXml,
    }]);

    const issues = await inspectPptxQuality(file);
    expect(issues.some((i) =>
      i.severity === 'high'
      && i.description.includes('总预约人数')
      && i.description.includes('4月')
      && i.description.includes('160'),
    )).toBe(true);
  });

  it('catches out-of-bounds text shape overflow', async () => {
    const file = await buildPptx('oob.pptx', [{
      cSldBgHex: 'FFFFFF',
      shapesXml: makeTextBoxXml({
        id: 2,
        name: 'right-edge',
        x: 11.5,
        y: 1.0,
        w: 3.0,
        h: 0.6,
        text: '超出右侧画布的文本',
        fontSizePt: 18,
        colorHex: '111111',
      }),
    }]);

    const issues = await inspectPptxQuality(file);
    expect(issues.some((i) => i.kind === 'overflow' && i.severity === 'high')).toBe(true);
  });

  it('inherits placeholder xfrm from slideLayout and dark background from slideMaster without false positives', async () => {
    mkdirSync(workRoot, { recursive: true });
    const zip = new JSZip();
    zip.file(
      'ppt/presentation.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        <p:sldSz cx="${emu(13.333)}" cy="${emu(7.5)}"/>
      </p:presentation>`,
    );
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`,
    );
    zip.file(
      'ppt/slideMasters/slideMaster1.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld>${bgXml('111827')}<p:spTree><p:nvGrpSpPr/><p:grpSpPr/></p:spTree></p:cSld>
      </p:sldMaster>`,
    );
    zip.file(
      'ppt/slideLayouts/slideLayout1.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="${emu(0.8)}" y="${emu(0.8)}"/><a:ext cx="${emu(11.0)}" cy="${emu(1.2)}"/></a:xfrm></p:spPr>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sldLayout>`,
    );
    zip.file(
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
      </Relationships>`,
    );
    zip.file(
      'ppt/slides/slide1.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:spPr/>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="3200"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Inherited Dark Title</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sld>`,
    );
    zip.file(
      'ppt/slides/_rels/slide1.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
      </Relationships>`,
    );

    const file = path.join(workRoot, 'inherited-master.pptx');
    writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
    const issues = await inspectPptxQuality(file);
    expect(issues).toEqual([]);
  });
});
