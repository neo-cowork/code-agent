import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Workbook } from 'exceljs';
import { hasFolderPdf } from '../../src/host/agent/messageHandling/folderPdf';
import { guardBinaryNotText } from '../../src/host/tools/modules/file/binaryNotText';
import type { MessageAttachment } from '../../src/shared/contract';

const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts as Record<string, string>;
const l1 = ['approval-command-card.spec.ts', 'approval-compact-action-summary.spec.ts', 'folder-pdf-attachment.spec.ts'];

interface Suite {
  specs: { file: string; title: string; tags: string[]; tests: { projectName: string }[] }[];
  suites?: Suite[];
}

function list(config: string, ...filters: string[]) {
  // JSON retains tags, including @role-wake, and avoids writing a runtime axe report during discovery.
  const output = execFileSync(process.execPath, [
    cli, 'test', '--config', `tests/e2e/playwright.${config}.config.ts`, ...filters, '--list', '--reporter=json',
  ], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, E2E_BROWSER_CHANNEL: 'chrome' } });
  function flatten(suite: Suite): Suite['specs'] {
    return [...suite.specs, ...(suite.suites ?? []).flatMap(flatten)];
  }
  const { suites } = JSON.parse(output) as { suites: Suite[] };
  return suites.flatMap(flatten).flatMap(spec => spec.tests.map(test => ({
    file: basename(spec.file), title: spec.title, tags: spec.tags, project: test.projectName,
  })));
}

describe('L1 Playwright discovery', () => {
  it('limits WebKit to three functional files including deny and single-command allow', () => {
    const tests = list('e2e', '--project=webkit');
    expect([...new Set(tests.map(t => t.file))].sort()).toEqual(l1);
    expect(tests.every(t => t.project === 'webkit')).toBe(true);
    const commands = tests.filter(t => t.file === 'approval-command-card.spec.ts').map(t => t.title);
    expect(commands).toContainEqual(expect.stringMatching(/^F06 deny roundtrip/));
    expect(commands).toContainEqual(expect.stringMatching(/^F07 command-scoped allow/));
    expect(tests.map(t => t.file)).not.toContain('visual-shotbase.spec.ts');
    expect(scripts['test:l1:e2e:webkit']).toContain('--browser webkit --config tests/e2e/playwright.e2e.config.ts && playwright test --config tests/e2e/playwright.e2e.config.ts --project=webkit');
    expect(scripts['test:l1:e2e'].split('--project=chromium ')[1].split(' ').map(file => basename(file)).sort()).toEqual(l1);
  });

  it('keeps the two tagged wake tests on Chromium', () => {
    const tests = list('wake-role');
    expect(tests).toHaveLength(2);
    for (const entry of tests) {
      expect(entry.project).toBe('chromium');
      expect(entry.tags).toContain('role-wake');
    }
  });

  it('keeps all swarm files on Chromium in exact 1:1 parity with wired manifest entries', () => {
    const files = scripts['test:swarm:e2e'].split(' ').filter(arg => arg.endsWith('.spec.ts'));
    const manifest = JSON.parse(readFileSync('tests/e2e/e2e-spec-manifest.json', 'utf8')) as {
      specs: Array<{ path: string; bucket: string; ciStatus: string; axeExempt?: boolean; entry?: { npmScript?: string } }>;
    };
    const PR_SWARM_BUCKETS = new Set(['pr-required', 'pr-ui-tiered', 'pr-local-model']);
    const authorizedSwarmSpecs = manifest.specs
      .filter(s => s.ciStatus === 'wired' && s.entry?.npmScript === 'test:swarm:e2e' && !s.axeExempt && PR_SWARM_BUCKETS.has(s.bucket))
      .map(s => s.path)
      .sort();
    expect(files).toEqual(expect.arrayContaining([
      'tests/e2e/swarm-chain.spec.ts',
      'tests/e2e/design-canvas-conversational.e2e.spec.ts',
      'tests/e2e/workbench-overview-preview-first.spec.ts',
      'tests/e2e/visual-shotbase.spec.ts',
      'tests/e2e/chat-long-session-entry-wheel.spec.ts',
    ]));
    expect([...files].sort()).toEqual(authorizedSwarmSpecs);
    const tests = list('e2e', ...files);
    expect([...new Set(tests.map(t => t.file))].sort()).toEqual(files.map(file => basename(file)).sort());
    expect([...new Set(tests.map(t => t.project))]).toEqual(['chromium']);
  });

  it.each([
    ['cron-cloud-shots', 'cronCloudUnconfiguredScheduleShots.ts'],
    ['schedule-confirm-shots', 'scheduleConfirmSourceChatShots.ts'],
  ])('preserves the dedicated %s entry', (config, file) => {
    expect([...new Set(list(config).map(t => t.file))]).toEqual([file]);
  });
});

describe('sanitized folder upload', () => {
  const dir = resolve('tests/fixtures/folder-attachment/合同样本');
  const pdf = join(dir, '采购合同-文字层.pdf');
  const workbook = join(dir, 'budget.xlsx');

  it('extracts both lines from the page content stream without requiring Poppler on unit runners', () => {
    const source = readFileSync(pdf, 'latin1');
    expect(source).toMatch(/^%PDF-/);
    expect(source).not.toMatch(/\/Users\/|\/home\/|\/var\/folders\/|\/Author|\/Creator|\/Metadata|\/Info/i);
    // The fixture uses a single uncompressed page, Helvetica and literal Tj operators.
    const ref = source.match(/\/Type \/Page\b.*?\/Contents (\d+) 0 R/)?.[1];
    expect(ref).toBeDefined();
    const stream = source.split(`${ref} 0 obj\n`)[1].split('endstream')[0];
    const text = stream.match(/stream\s+BT\s+([\s\S]+?)\s+ET/)?.[1] ?? '';
    expect([...text.matchAll(/\(([^()]*)\)\s+Tj/g)].map(match => match[1])).toEqual([
      'CONTRACT-CLAUSE-ALPHA-2026', 'Deliver 12 sample units within 30 days.',
    ]);
    expect(readFileSync(join(dir, 'scan-contract.pdf'), 'latin1')).toContain('/Subtype /Image');
  });

  it('requires an absolute PDF entry and redirects an actual spreadsheet away from text decoding', async () => {
    const folder: MessageAttachment = {
      id: 'sample', type: 'file', category: 'folder', mimeType: 'inode/directory', name: basename(dir),
      size: statSync(pdf).size + statSync(workbook).size,
      files: [pdf, workbook].map(absolutePath => ({
        path: join(basename(dir), basename(absolutePath)), size: statSync(absolutePath).size, absolutePath, binary: true,
      })),
    };
    expect(hasFolderPdf([folder])).toBe(true);
    expect(hasFolderPdf([{ ...folder, files: folder.files?.slice(1) }])).toBe(false);
    const book = new Workbook();
    await book.xlsx.readFile(workbook);
    expect(book.getWorksheet('Budget')?.getCell('A1').value).toBe(1200);
    const result = await guardBinaryNotText(workbook, '', ['read_xlsx']);
    expect(result).toMatchObject({ ok: false, code: 'BINARY_FILE_NOT_TEXT', error: expect.stringContaining('Use read_xlsx') });
    if (result?.ok !== false) throw new Error('Expected a binary file refusal');
    expect(result.userMessage).toBeTruthy();
    expect(result.userMessage).not.toMatch(/PK|�|read_xlsx|budget\.xlsx|uploads/);
    expect(await guardBinaryNotText(join(dir, 'notes.txt'))).toBeNull();
  });
});
