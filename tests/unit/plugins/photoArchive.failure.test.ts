import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS } from '../../../src/shared/constants/envAssist';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { resetPassiveAutomationBridge } from '../../../src/host/connectors/native/passiveAutomation';
import { resetPhotosConnectorReadiness } from '../../../src/host/connectors/native/photos';
import { registerConnectorHandlers, stopConnectorStatusWatcher } from '../../../src/host/ipc/connector.ipc';
import { activate } from '../../../src/host/plugins/builtin/photoArchive';
import type { PluginAPI } from '../../../src/host/plugins/types';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { MemoryRepository } from '../../../src/host/services/core/repositories/MemoryRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { ToolRegistry } from '../../../src/host/tools/registry';

vi.unmock('better-sqlite3');

const seam = vi.hoisted(() => ({
  language: 'zh',
  automation: 0,
  stderr: '',
  killed: false,
  exportDirs: [] as string[],
  binaryAvailable: true,
  execFile: vi.fn(),
  getDatabase: vi.fn(),
  tempRoot: '',
}));

vi.mock('child_process', async (load) => ({
  ...await load<typeof import('child_process')>(), execFile: seam.execFile,
}));
vi.mock('os', async (load) => ({
  ...await load<typeof import('os')>(), tmpdir: () => seam.tempRoot,
}));
// CI does not build the native tagger; it must not run on any of these error paths.
vi.mock('fs', async (load) => {
  const fs = await load<typeof import('fs')>();
  return {
    ...fs,
    existsSync: (file: string) => file.endsWith('/vision-tagger') ? seam.binaryAvailable : fs.existsSync(file),
    statSync: (file: string) => fs.statSync(file.endsWith('/vision-tagger') ? process.execPath : file),
  };
});
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (load) => ({
  ...await load<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>(),
  resolveShellBridgeClientFromEnv: () => ({
    post: async (path: string, body: { targetBundleId: string }) => {
      expect([path, body.targetBundleId]).toEqual(['/v1/passive/automation', 'com.apple.Photos']);
      return { code: seam.automation };
    },
  }),
}));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: seam.getDatabase }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: seam.language } }) }),
}));

const systemTemp = (await vi.importActual<typeof import('node:os')>('node:os')).tmpdir();
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
let testTime = Date.UTC(2030, 0, 1);
const enabled = ['photos'];
let db: Database.Database;

beforeEach(() => {
  // better-sqlite3 selects its native binding on first open, before we simulate macOS for Photos.
  db = new Database(':memory:');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  // Use a fake clock but settle the mocked process directly; all filesystem work is real.
  vi.useFakeTimers({ toFake: ['Date'] });
  testTime += 60 * 60 * 1000;
  vi.setSystemTime(testTime);
  seam.tempRoot = mkdtempSync(join(systemTemp, 'photos-failure-test-'));
  seam.automation = 0;
  seam.getDatabase.mockReset();
  seam.binaryAvailable = true;
  seam.exportDirs = [];
  seam.execFile.mockReset().mockImplementation((cmd, args: string[], options, cb) => {
    expect(cmd).toBe('osascript');
    const script = args.join('\n');
    const exportDir = /POSIX file "([^"]+)"/.exec(script)?.[1];
    if (exportDir) {
      seam.exportDirs.push(exportDir);
      writeFileSync(join(exportDir, 'partial-export.jpg'), 'partial export');
    }
    if (seam.killed) vi.setSystemTime(Date.now() + options.timeout);
    cb(Object.assign(new Error(`Command failed: osascript\n${script}\n${seam.stderr}`), {
      stderr: seam.stderr,
      killed: seam.killed,
      signal: seam.killed ? 'SIGTERM' : null,
    }), '', seam.stderr);
    return {};
  });
  resetPassiveAutomationBridge();
  resetPhotosConnectorReadiness();
  getConnectorRegistry().configure(enabled);
});

afterEach(() => {
  stopConnectorStatusWatcher();
  getConnectorRegistry().configure([]);
  Object.defineProperty(process, 'platform', platform);
  vi.useRealTimers();
  db.close();
  rmSync(seam.tempRoot, { force: true, recursive: true });
});

async function archive(album = 'Test album not authorized -1728', cleanupExport = false) {
  const registry = new ToolRegistry();
  const registerToolModule: PluginAPI['registerToolModule'] = (module, options) => {
    expect(options).toEqual({ prefixWithPluginId: false });
    registry.register(module.schema, async () => module);
  };
  const registrationApi: Pick<PluginAPI, 'registerToolModule' | 'log'> = { registerToolModule, log: () => {} };
  await activate(registrationApi as PluginAPI);
  const handler = await registry.resolve('photo_archive');
  return handler.execute({ album, mode: 'classify', cleanupExport },
    { sessionId: 'photos-failure' } as never, async () => ({ allow: true }));
}

function connectorRoute() {
  const handlers = new Map<string, (event: unknown, request: IPCRequest) => Promise<IPCResponse>>();
  registerConnectorHandlers({ handle: (ch: string, fn: never) => handlers.set(ch, fn) } as never,
    () => null, () => ({
      getSettings: () => ({ connectors: { enabledNative: enabled } }),
      updateSettings: async () => {},
    }) as never);
  stopConnectorStatusWatcher();
  return (action: string) => handlers.get(IPC_DOMAINS.CONNECTOR)!(null, {
    action, payload: { connectorId: 'photos' },
  } as IPCRequest);
}

const cases = [
  {
    code: 'timeout', status: 'timeout', automation: 0, killed: true, stderr: '',
    zh: '照片没有及时响应。请检查 macOS 是否还有待处理的授权提示，然后试试较小的相册。',
    en: 'Photos did not respond in time. Check for a pending macOS permission dialog, then try a smaller album.',
  },
  {
    code: 'not_found', status: 'photos_unavailable', automation: 0, killed: false,
    stderr: '34:96: execution error: Photos got an error: Can’t get album whose name = "Test album not authorized -1728". (-1728)',
    zh: '在“照片”中找不到指定的相册。请检查相册名称，然后再试一次。',
    en: 'The album wasn’t found in Photos. Check the album name and try again.',
  },
  {
    code: 'awaiting_permission', status: 'awaiting_permission', automation: -1744, killed: true, stderr: '',
    zh: '正在等待你允许访问照片。尚未读取数据。请回答 macOS 的授权提示，然后再问一次。',
    en: 'Waiting for you to allow Photos. The data was not read yet. Answer the macOS dialog, then ask again.',
  },
  {
    code: 'not_authorized', status: 'photos_failed', automation: -1743, killed: false, stderr: 'Not authorized to send Apple events to Photos. (-1743)',
    zh: '照片访问未获授权。请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制照片，然后重试。',
    en: 'Photos access was denied. Allow Neo under System Settings > Privacy & Security > Automation, then try again.',
  },
  {
    code: 'ARCHIVE_FAILED', status: 'photos_unavailable', automation: 0, killed: false, stderr: 'unexpected export error',
    zh: '暂时无法读取照片，请稍后重试。',
    en: 'Could not read photos. Please try again later.',
  },
] as const;

function expectNoInternals(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toMatch(/osascript|Command failed|tell application|photo-archive-/);
  expect(text).not.toContain(seam.tempRoot);
}

for (const language of ['zh', 'en'] as const) {
  describe(language, () => {
    beforeEach(() => { seam.language = language; });

    it.each(cases)('registered photo_archive returns safe $code text and removes the partial export', async (scenario) => {
      Object.assign(seam, { automation: scenario.automation, killed: scenario.killed, stderr: scenario.stderr });
      const result = await archive();
      expectNoInternals(result);
      expect(result).toEqual({ ok: false, code: scenario.code, error: scenario[language] });
      expect(seam.exportDirs).toHaveLength(1);
      expect(existsSync(seam.exportDirs[0])).toBe(false);
      expect(readdirSync(seam.tempRoot)).toEqual([]);
    });

    it('tells users to enable Photos before exporting', async () => {
      getConnectorRegistry().configure([]);
      expect(await archive()).toEqual({
        ok: false, code: 'PHOTOS_DISABLED',
        error: language === 'en' ? 'Enable Photos in Capability Hub > Connectors, then try again.' : '请在能力中心的连接器中启用照片，然后再试一次。',
      });
      expect(seam.execFile).not.toHaveBeenCalled();
    });

    it('reports unavailable photo organizing when its helper is missing', async () => {
      seam.binaryAvailable = false;
      expect(await archive()).toEqual({
        ok: false, code: 'PHOTO_ARCHIVE_UNAVAILABLE',
        error: language === 'en' ? 'Photo organizing is unavailable in this installation.' : '当前安装的版本无法整理照片。',
      });
      expect(seam.execFile).not.toHaveBeenCalled();
    });

    it.each(cases)('probe and repair for $code keep safe summaries and IPC status', async (scenario) => {
      Object.assign(seam, { automation: scenario.automation, killed: scenario.killed, stderr: scenario.stderr });
      const call = connectorRoute();
      for (const [action, ipcAction] of [['probe_access', 'probe'], ['repair_permissions', 'repairPermission']]) {
        const result = await getConnectorRegistry().get('photos')!.execute(action, {});
        expectNoInternals(result);
        expect(result.summary).toBe(scenario[language]);
        const status = await call(ipcAction);
        expectNoInternals(status);
        expect(status).toMatchObject({ success: true, data: [expect.objectContaining({ id: 'photos', detailCode: scenario.status })] });
      }
    });
  });
}

it('registered photo_archive gives an unanswered Photos dialog the full 90-second wait', async () => {
  Object.assign(seam, { automation: -1744, killed: true, stderr: '' });
  await archive();
  expect(seam.execFile).toHaveBeenCalledWith('osascript', expect.any(Array),
    expect.objectContaining({ timeout: APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS }), expect.any(Function));
});

it('reports an immediate -1743 as refusal even when the passive check was undecided', async () => {
  Object.assign(seam, { automation: -1744, killed: false, stderr: 'Not authorized to send Apple events to Photos. (-1743)' });
  const result = await archive();
  expect(seam.execFile.mock.calls[0][2].timeout).toBe(90_000);
  expect(result).toMatchObject({ ok: false, code: 'not_authorized' });
  expectNoInternals(result);
  expect(seam.getDatabase).not.toHaveBeenCalled();
});

it('rechecks Photos after waiting and refusal, then saves three classified photos on retry', async () => {
  const album = 'Neo E2E 测试相册';
  applySchema(db, createLogger('PhotoArchiveTest'));
  seam.getDatabase.mockReturnValue(new MemoryRepository(db));
  const rows = db.prepare('SELECT id, type, category, session_id, metadata FROM memories');
  Object.assign(seam, { automation: -1744, killed: true, stderr: '' });
  expect(await archive(album, true)).toMatchObject({ ok: false, code: 'awaiting_permission' });
  expect(rows.all()).toEqual([]);

  Object.assign(seam, { automation: -1743, killed: false, stderr: 'Not authorized to send Apple events to Photos. (-1743)' });
  expect(await archive(album, true)).toMatchObject({ ok: false, code: 'not_authorized' });
  expect(rows.all()).toEqual([]);

  seam.automation = 0;
  const names = ['flower.jpg', 'sailboat.jpg', 'mountains.jpg'];
  // Use the connector's actual export directory and SQLite schema with simulated native processes.
  seam.execFile.mockImplementationOnce((cmd, args: string[], _options, cb) => {
    expect(cmd).toBe('osascript');
    expect(args).toContain(`  set theAlbum to first album whose name is "${album}"`);
    const dir = /POSIX file "([^"]+)"/.exec(args.join('\n'))![1];
    for (const name of names) writeFileSync(join(dir, name), name);
    // promisify on a plain mock resolves to the first callback value, unlike Node's custom execFile wrapper.
    cb(null, { stdout: '3', stderr: '' });
    return {};
  }).mockImplementation((cmd: string, args: string[], _options, cb) => {
    expect(cmd).toMatch(/vision-tagger$/);
    expect(args).toEqual(['--photo', expect.any(String), '--mode', 'classify']);
    cb(null, JSON.stringify({ ok: true, path: args[1], classifications: [{ identifier: 'outdoors', confidence: 0.9 }] }), '');
    return {};
  });
  const result = await archive(album, true);
  expect(seam.execFile.mock.calls.slice(0, 3).map(call => call[2].timeout)).toEqual([90_000, 15_000, 15_000]);
  expect(result).toMatchObject({ ok: true, output: { processed: 3, failed: 0 }, meta: { memoryPersisted: 3 } });
  const saved = rows.all() as Array<{ id: string; metadata: string }>;
  expect(saved).toHaveLength(3);
  expect(saved.map(row => basename(JSON.parse(row.metadata).photoPath)).sort()).toEqual([...names].sort());
  for (const row of saved) {
    expect(row).toMatchObject({ type: 'photo_archive', category: 'theme_tag', session_id: 'photos-failure' });
    expect(JSON.parse(row.metadata)).toMatchObject({ album, mode: 'classify' });
  }
  expect(result).toMatchObject({ output: { memoryIds: expect.arrayContaining(saved.map(row => row.id)) } });
  expect(readdirSync(seam.tempRoot)).toEqual([]);
});
