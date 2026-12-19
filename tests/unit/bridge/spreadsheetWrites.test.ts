import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createBridgeServer } from '../../../packages/bridge/src/server';
import { fileDownloadTool } from '../../../packages/bridge/src/tools/fileDownload';
import { fileWriteTool } from '../../../packages/bridge/src/tools/fileWrite';
import { fileEditTool } from '../../../packages/bridge/src/tools/fileEdit';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';

const seam = vi.hoisted(() => ({ app: '', access: 'u', locale: 'zh', targets: [] as string[] }));
vi.mock('../../../src/host/config/hostUiLocale', async importOriginal => ({
  ...await importOriginal<object>(), getHostUiLocale: () => seam.locale,
}));
vi.mock('../../../packages/bridge/src/updater', () => ({
  Updater: class { async checkForUpdates() {} },
}));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile(...params: [string, string[], object,
    (err: object | null, stdout: string, stderr: string) => void]) {
    const [command, args, options, callback] = params;
    if (command !== '/usr/sbin/lsof') return Reflect.apply(actual.execFile, actual, params);
    const file = args[args.length - 1];
    seam.targets.push(file);
    expect(args.slice(-2)).toEqual(['--', file]);
    expect(options).toMatchObject({ timeout: expect.any(Number), maxBuffer: expect.any(Number) });
    const { dev, ino } = statSync(file, { bigint: true });
    const row = (pid: number, app: string, inode = ino) =>
      `p${pid}\0c${app}\0\nf3\0a${seam.access}\0D0x${dev.toString(16)}\0i${inode}\0\n`;
    const stdout = row(process.pid, 'self') + row(900001, 'probe') + row(900002, 'other', ino + 1n)
      + (seam.app ? row(900003, seam.app) : '');
    queueMicrotask(() => callback(null, stdout, ''));
    return { pid: 900001 };
  } };
});

let root: string;
let executor: ToolExecutor;
let book: Buffer;
const text = Buffer.from('name,count\napple,3\n');
const operations = [{ action: 'set_cell', cell: 'A1', value: 'pear' }];
const identity = { sessionId: 'guard-session', agentId: 'guard-agent' };
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(async () => {
  getProtocolRegistry();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sheet-guard-')));
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Sales').addRow(['apple', 3]);
  book = Buffer.from(await workbook.xlsx.writeBuffer());
  executor = new ToolExecutor({ workingDirectory: root, requestPermission: async () => true });
  executor.setAuditEnabled(false);
  Object.defineProperty(process, 'platform', { value: 'darwin' });
});
afterAll(async () => {
  Object.defineProperty(process, 'platform', platform);
  await fs.rm(root, { recursive: true, force: true });
});

const cases = [
  ['Office', '~$', 'Excel', 'Microsoft Excel'],
  ['WPS', '.~', 'et', 'WPS Office'],
  ['holder', '', 'Editor', 'Editor'],
  ['clear', '', '', ''],
  ['orphan', '~$', '', ''],
  ['readonly', '', 'WorkbookReader', 'WorkbookReader'],
];

async function fixture(ext: string, content: Buffer, marker: string, app: string) {
  const dir = await fs.mkdtemp(path.join(root, 'case-'));
  const base = 'sales & orders.' + ext;
  const file = path.join(dir, base);
  await fs.writeFile(file, content);
  if (marker) await fs.writeFile(path.join(dir, marker + base), '');
  seam.app = app;
  seam.access = app === 'WorkbookReader' ? 'r' : 'u';
  seam.targets.length = 0;
  return file;
}

async function verify(file: string, original: Buffer, app: string, result: {
  success: boolean; error?: string; metadata?: Record<string, unknown>; output?: string;
}) {
  expect(result.success, result.error).toBe(!app);
  expect(seam.targets).toEqual([file]);
  if (!app) {
    expect((await fs.readFile(file)).equals(original)).toBe(false);
    return;
  }
  expect(result.metadata).toMatchObject({ code: 'SPREADSHEET_OPEN_IN_APP', app });
  expect(result.error).toBe(seam.locale === 'en'
    ? `This spreadsheet is open in ${app}. Save and close it, then try again.`
    : `此电子表格正在 ${app} 中打开。请保存并关闭它，然后重试。`);
  expect(result.metadata?.artifact).toBeUndefined();
  expect(result.metadata?.snapshotId).toBeUndefined();
  expect(await fs.readdir(path.dirname(file))).not.toContain('.doc-snapshots');
  expect((await fs.readFile(file)).equals(original)).toBe(true);
}

async function native(route: string, file_path: string) {
  const generate = { title: 'Sales', data: 'name,count\npear,3', output_path: file_path, overwrite: true };
  const execute = (name: string, args: Record<string, unknown>) => executor.execute(name, args, identity);
  switch (route) {
    case 'ExcelAutomate edit': return execute('ExcelAutomate', { action: 'edit', file_path, operations });
    case 'ExcelAutomate generate': return execute('ExcelAutomate', { action: 'generate', ...generate });
    case 'excel_generate': return execute(route, generate);
    case 'DocEdit': return execute(route, { file_path, operations });
    default: {
      const read = await execute('Read', { file_path });
      expect(read.success, read.error).toBe(true);
      expect(seam.targets).toEqual([]);
      return execute(route, route === 'Edit'
        ? { file_path, edits: [{ old_text: 'apple', new_text: 'pear' }] }
        : { file_path, content: 'name,count\npear,4\n' });
    }
  }
}

it('registered ExcelAutomate edit refuses a held workbook before saving', async () => {
  const file = await fixture('xlsx', book, '', 'WorkbookReader');
  const result = await native('ExcelAutomate edit', file);
  expect({ success: result.success, changed: !(await fs.readFile(file)).equals(book) })
    .toEqual({ success: false, changed: false });
  await verify(file, book, 'WorkbookReader', result);
  expect(result.userMessage).toBe(result.error);
  const terminal = resolveBackgroundRunTerminal({
    messages: [{ id: 'edit', role: 'tool', timestamp: 1, content: '',
      toolResults: [{ toolCallId: 'edit', ...result }] }],
    finalText: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"unavailable"}',
    locale: 'zh', artifactCount: 0, workingDirectory: root,
  });
  expect(terminal).toMatchObject({ type: 'task_error', data: { error: result.error } });
});

describe.each(['ExcelAutomate edit', 'ExcelAutomate generate', 'DocEdit', 'excel_generate', 'Write', 'Edit', 'Append'])('%s', route => {
  it.each(cases)('%s', async (_, marker, holder, app) => {
    const csv = ['Write', 'Edit', 'Append'].includes(route);
    for (const locale of ['zh', 'en']) {
      seam.locale = locale;
      const file = await fixture(csv ? 'csv' : 'xlsx', csv ? text : book, marker, holder);
      await verify(file, csv ? text : book, app, await native(route, file));
    }
  });
});

it('leaves reads, previews, new files and unrelated writes alone', async () => {
  const file_path = await fixture('xlsx', book, '.~', 'Editor');
  for (const action of ['list_sheets', 'edit']) {
    const result = await executor.execute('ExcelAutomate', { action, file_path, operations, dry_run: true }, identity);
    expect(result.success, result.error).toBe(true);
  }
  expect(await fs.readFile(file_path)).toEqual(book);
  expect((await native('excel_generate', path.join(root, 'new.xlsx'))).success).toBe(true);
  expect(seam.targets).toEqual([]);
  expect((await native('Append', await fixture('txt', text, '', 'Editor'))).success).toBe(true);
  expect(seam.targets).toEqual([]);
});

describe.each([true, false])('local bridge autoConfirmL2=%s', autoConfirmL2 => {
  let server: Awaited<ReturnType<typeof createBridgeServer>>;
  const token = randomUUID();
  let port: number;
  beforeAll(async () => {
    const listener = createServer();
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('missing port');
    port = address.port;
    await new Promise<void>(resolve => listener.close(() => resolve()));
    const config = {
      port, workingDirectories: [root], securityLevel: 'normal' as const, autoConfirmL2,
      commandWhitelist: [], commandBlacklist: [], shellTimeout: 60000,
    };
    server = await createBridgeServer({
      config, token, version: '1.0.0', onConfigUpdate: async () => config,
      tools: new Map([fileWriteTool, fileEditTool, fileDownloadTool].map(tool => [tool.name, tool])),
    });
    await server.listen();
  });
  afterAll(async () => server.close());

  async function post(endpoint: string, body: object) {
    const response = await fetch(`http://127.0.0.1:${port}/tools/${endpoint}`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return response.json();
  }
  describe.each(['file_write', 'file_download', 'file_edit'])('%s', tool => {
    it.each(cases)('%s', async (_, marker, holder, app) => {
      for (const ext of ['xlsx', 'xls', 'csv', 'numbers']) {
        for (const locale of ['zh', 'en']) {
          seam.locale = locale;
          const original = ext === 'xlsx' && tool !== 'file_edit' ? book : text;
          const file = await fixture(ext, original, marker, holder);
          const requestId = randomUUID();
          const params = {
            path: path.relative(root, file), old_string: 'apple', new_string: 'pear',
            content: 'pear', base64: Buffer.from('pear').toString('base64'),
          };
          let result = await post('invoke', { tool, params, requestId, locale });
          if (!autoConfirmL2) {
            expect(result.requiresConfirmation).toBe(true);
            expect(seam.targets).toEqual([]);
            expect((await fs.readFile(file)).equals(original)).toBe(true);
            result = await post('confirm', { requestId, approved: true });
          }
          expect(result.requestId).toBe(requestId);
          expect(result.requiresConfirmation).toBeUndefined();
          await verify(file, original, app, result);
        }
      }
    });
  });
});

describe.each(['xls', 'numbers', 'xlsx'])('Append to UTF-8 text with .%s suffix', ext => {
  it.each(cases)('%s', async (_, marker, holder, app) => {
    for (const locale of ['zh', 'en']) {
      seam.locale = locale;
      const file_path = await fixture(ext, text, marker, holder);
      const result = await executor.execute('Append', { file_path, content: 'pear,4\n' }, identity);
      await verify(file_path, text, app, result);
    }
  });
});

it('does not attribute a nearby marker to a different file or use an alias name for identity', async () => {
  const file = await fixture('csv', text, '.~', 'et');
  const alias = path.join(path.dirname(file), 'other.CSV');
  await fs.link(file, alias);
  await verify(alias, text, 'et', await native('Append', alias));
  expect(await fs.readFile(file)).toEqual(text);
});

it('keeps the UTF-8 refusal ahead of the probe', async () => {
  const file_path = await fixture('xlsx', book, '', 'Editor');
  const result = await executor.execute('Append', { file_path, content: 'pear' }, identity);
  expect(result.success).toBe(false);
  expect(result.error).toContain('UTF-8');
  expect(seam.targets).toEqual([]);
  expect(await fs.readFile(file_path)).toEqual(book);
});

it('retains normal writes on unsupported platforms even with a marker', async () => {
  const file = await fixture('csv', text, '~$', 'Excel');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    expect((await native('Append', file)).success).toBe(true);
    expect(seam.targets).toEqual([]);
  } finally {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  }
});
