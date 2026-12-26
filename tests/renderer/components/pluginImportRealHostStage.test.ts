// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginRegistry } from '../../../src/host/plugins/pluginRegistry';
import { ManualCapabilityPackageService } from '../../../src/host/services/capabilities/manualCapabilityPackageService';
import { resolvePluginImportError } from '../../../src/renderer/i18n/pluginImportCopy';

const CJK_RE = /[\u4e00-\u9fff]/u;
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeToolPlugin(
  id: string,
  entrySource: string,
  extra?: (dir: string) => Promise<void>,
): Promise<string> {
  const dir = await makeTempDir(`neo-real-stage-${id}-`);
  await fs.writeFile(
    path.join(dir, 'plugin.json'),
    JSON.stringify({
      id,
      name: `Test ${id}`,
      description: 'Test plugin for real stage localization',
      version: '1.0.0',
      main: 'index.js',
      permissions: [],
      surfaces: ['tools'],
    }, null, 2),
    'utf8',
  );
  await fs.writeFile(path.join(dir, 'index.js'), entrySource, 'utf8');
  if (extra) await extra(dir);
  return dir;
}

function createRealService(pluginsDir: string): ManualCapabilityPackageService {
  return new ManualCapabilityPackageService({
    pluginsDir: () => pluginsDir,
    registry: new PluginRegistry(),
    useOsSandbox: false,
    internalFeatureRuntime: {
      isLoaded: () => false,
      load: async () => undefined,
      loadedHash: () => undefined,
      unload: async () => undefined,
    },
    isCurrentUserAdmin: () => true,
  });
}

async function expectStageFailure(service: ManualCapabilityPackageService, targetPath: string): Promise<string> {
  try {
    await service.stage(targetPath);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`Expected ManualCapabilityPackageService.stage(${targetPath}) to reject`);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Real ManualCapabilityPackageService.stage() error localization', () => {
  it('localizes undeclared network permission for a registered tool from real stage()', async () => {
    const pluginsDir = await makeTempDir('neo-real-stage-plugins-');
    const pkgDir = await writeToolPlugin(
      'net-ping-plugin',
      `module.exports = {
        activate(api) {
          api.registerTool({
            name: 'ping',
            description: 'Ping host',
            permissionLevel: 'network',
            execute: async () => ({ ok: true }),
          });
        },
      };`,
    );

    const hostMessage = await expectStageFailure(createRealService(pluginsDir), pkgDir);
    expect(hostMessage).toContain('工具 ping');
    expect(resolvePluginImportError(hostMessage, 'zh')).toBe(hostMessage);

    const enMessage = resolvePluginImportError(hostMessage, 'en');
    expect(enMessage).not.toMatch(CJK_RE);
    expect(enMessage).toContain('ping');
    expect(enMessage).toContain('network');
  });

  it('localizes undeclared storage permission from real stage()', async () => {
    const pluginsDir = await makeTempDir('neo-real-stage-plugins-');
    const pkgDir = await writeToolPlugin(
      'storage-plugin',
      `module.exports = {
        activate(api) {
          api.getStorage();
        },
      };`,
    );

    const hostMessage = await expectStageFailure(createRealService(pluginsDir), pkgDir);
    expect(hostMessage).toContain('本地存储');
    expect(resolvePluginImportError(hostMessage, 'zh')).toBe(hostMessage);

    const enMessage = resolvePluginImportError(hostMessage, 'en');
    expect(enMessage).not.toMatch(CJK_RE);
    expect(enMessage).toContain('local storage');
    expect(enMessage).toContain('storage');
  });

  it('localizes undeclared notification permission from real stage()', async () => {
    const pluginsDir = await makeTempDir('neo-real-stage-plugins-');
    const pkgDir = await writeToolPlugin(
      'notify-plugin',
      `module.exports = {
        activate(api) {
          api.showNotification('hi');
        },
      };`,
    );

    const hostMessage = await expectStageFailure(createRealService(pluginsDir), pkgDir);
    expect(hostMessage).toContain('系统通知');
    expect(resolvePluginImportError(hostMessage, 'zh')).toBe(hostMessage);

    const enMessage = resolvePluginImportError(hostMessage, 'en');
    expect(enMessage).not.toMatch(CJK_RE);
    expect(enMessage).toContain('system notification');
    expect(enMessage).toContain('notification');
  });

  it('localizes undeclared credential-read permission from real stage()', async () => {
    const pluginsDir = await makeTempDir('neo-real-stage-plugins-');
    const pkgDir = await writeToolPlugin(
      'cred-plugin',
      `module.exports = {
        async activate(api) {
          await api.getApiKey('demo');
        },
      };`,
    );

    const hostMessage = await expectStageFailure(createRealService(pluginsDir), pkgDir);
    expect(hostMessage).toContain('读取服务凭据');
    expect(resolvePluginImportError(hostMessage, 'zh')).toBe(hostMessage);

    const enMessage = resolvePluginImportError(hostMessage, 'en');
    expect(enMessage).not.toMatch(CJK_RE);
    expect(enMessage).toContain('reading service credentials');
    expect(enMessage).toContain('network');
  });

  it('localizes symbolic link rejection from real stage() while keeping relative path', async () => {
    const pluginsDir = await makeTempDir('neo-real-stage-plugins-');
    const pkgDir = await writeToolPlugin(
      'symlink-plugin',
      `module.exports = {
        activate(api) {
          api.registerTool({
            name: 'safe',
            description: 'Safe tool',
            execute: async () => ({ ok: true }),
          });
        },
      };`,
      async (dir) => {
        await fs.symlink(path.join(dir, 'index.js'), path.join(dir, 'link.js'));
      },
    );

    const hostMessage = await expectStageFailure(createRealService(pluginsDir), pkgDir);
    expect(hostMessage).toContain('符号链接');
    expect(hostMessage).toContain('link.js');
    expect(resolvePluginImportError(hostMessage, 'zh')).toBe(hostMessage);

    const enMessage = resolvePluginImportError(hostMessage, 'en');
    expect(enMessage).not.toMatch(CJK_RE);
    expect(enMessage).toContain('symbolic link');
    expect(enMessage).toContain('link.js');
  });
});
