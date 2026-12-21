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

function gate({ prompt = request, finalText = reply, repairsUsed = 0, output = '周报.md', command = 'ls', declared = false } = {}) {
  const messages: Message[] = [{ id: 'request', role: 'user', content: prompt, timestamp: start }];
  if (output) messages.push({
    id: 'tool', role: 'assistant', content: '', timestamp: start + 1,
    toolCalls: [{ id: 'script', name: 'Bash', arguments: { command } }],
    toolResults: [{ toolCallId: 'script', success: true, output }],
  });
  return runDeliverableDiskCheckGate({
    messages, workingDirectory, finalText, repairsUsed,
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
