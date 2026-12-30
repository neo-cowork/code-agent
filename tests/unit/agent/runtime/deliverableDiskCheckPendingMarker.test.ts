import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, Packer, Paragraph } from 'docx';
import { expect, it } from 'vitest';
import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';

async function checkReport(text: string, name = 'report.md') {
  const workingDirectory = mkdtempSync(join(tmpdir(), 'pending-marker-'));
  try {
    const body = name.endsWith('.docx')
      ? await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }))
      : text;
    writeFileSync(join(workingDirectory, name), body);
    return await runDeliverableDiskCheckGate({
      workingDirectory,
      messages: [{ id: 'user', role: 'user', content: '整理交接报告', timestamp: 1 }],
      declaredDeliverables: { finalArtifacts: [name], declaredAtMs: 2 },
      finalText: '报告已生成。',
      repairsUsed: 0,
    });
  } finally {
    rmSync(workingDirectory, { recursive: true, force: true });
  }
}

it.each([
  ['report.md', '剩余 6 条待补测'],
  ['report.md', '| 待补测 | 6 |'],
  ['report.md', '待补录、待补发'],
  ['report.docx', '待补测'],
])('%s accepts status text %s', async (name, text) => {
  const result = await checkReport(text, name);
  expect(result.action).toBe('pass');
  expect(result.missing).toEqual([]);
  expect(result.check.evidenceRefs).toHaveLength(1);
});

it.each(['结论：待补充', '（待补）', '结论：待补\n下一行', '| 待补全 | 6 |'])(
  'requests repair for %s',
  async (text) => {
    const result = await checkReport(text);
    expect(result.action).toBe('repair');
    expect(result.missing.map(item => item.kind)).toEqual(['placeholder']);
  },
);
