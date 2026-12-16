import { chmod, mkdtemp, readdir, readFile, readlink, rename, stat, symlink, writeFile } from 'fs/promises';
import { readFileSync, type FSWatcher } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it, vi } from 'vitest';

const loggerMock = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

const secureStorageMock = {
  getSettingsFromKeychain: vi.fn(async () => null),
  saveSettingsToKeychain: vi.fn(async () => undefined),
  getApiKey: vi.fn(() => undefined),
  setApiKey: vi.fn(),
  getStoredApiKeyProviders: vi.fn(() => []),
};

// 提到顶层以便断言 reload 重跑了注入全局状态的 apply 函数
const loadUserRules = vi.fn();
const watchers: FSWatcher[] = [];
const setProviderConcurrencyOverrides = vi.fn();
const setProviderProxyOverrides = vi.fn();

async function loadConfigServiceForDataDir(dataDir: string) {
  vi.resetModules();
  vi.doMock('fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs')>();
    return { ...actual, watch: (...args: Parameters<typeof actual.watch>) => {
      const watcher = actual.watch(...args);
      vi.spyOn(watcher, 'unref');
      watchers.push(watcher);
      return watcher;
    } };
  });
  secureStorageMock.getSettingsFromKeychain.mockClear();
  secureStorageMock.saveSettingsToKeychain.mockClear();
  loadUserRules.mockClear();
  setProviderConcurrencyOverrides.mockClear();
  setProviderProxyOverrides.mockClear();
  loggerMock.warn.mockClear();
  loggerMock.info.mockClear();

  vi.doMock('../../../../src/host/platform', () => ({
    app: {
      isPackaged: false,
      getPath: (name: string) => {
        if (name === 'userData' || name === 'home') return dataDir;
        return dataDir;
      },
    },
  }));
  vi.doMock('../../../../src/host/services/core/secureStorage', () => ({
    getSecureStorage: () => secureStorageMock,
  }));
  vi.doMock('../../../../src/host/services/infra/logger', () => ({
    createLogger: () => loggerMock,
  }));
  vi.doMock('../../../../src/host/permissions/policyEngine', () => ({
    getPolicyEngine: () => ({ loadUserRules }),
  }));
  vi.doMock('../../../../src/host/model/concurrencyLimiter', () => ({
    setProviderConcurrencyOverrides,
  }));
  vi.doMock('../../../../src/host/model/providers/shared', () => ({
    setProviderProxyOverrides,
  }));

  return import('../../../../src/host/services/core/configService');
}

async function createDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'code-agent-config-reload-'));
}

afterEach(() => {
  vi.doUnmock('../../../../src/host/platform');
  vi.doUnmock('../../../../src/host/services/core/secureStorage');
  vi.doUnmock('../../../../src/host/services/infra/logger');
  vi.doUnmock('../../../../src/host/permissions/policyEngine');
  vi.doUnmock('../../../../src/host/model/concurrencyLimiter');
  vi.doUnmock('../../../../src/host/model/providers/shared');
  for (const watcher of watchers.splice(0)) watcher.close();
  vi.doUnmock('fs');
  vi.resetModules();
});

describe('ConfigService.reloadFromDisk', () => {
  it('picks up external edits into memory and re-runs apply hooks', async () => {
    const dataDir = await createDataDir();
    const configPath = join(dataDir, 'config.json');
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();

    expect(service.getSettings().models.default).not.toBe('openai');
    // 模拟外部直接编辑 config.json
    loadUserRules.mockClear();
    setProviderConcurrencyOverrides.mockClear();
    setProviderProxyOverrides.mockClear();
    await writeFile(configPath, JSON.stringify({ models: { default: 'openai' } }));

    const ok = await service.reloadFromDisk();

    expect(ok).toBe(true);
    expect(service.getSettings().models.default).toBe('openai');
    // 三个注入全局状态的 apply 函数都被重新执行
    expect(loadUserRules).toHaveBeenCalledTimes(1);
    expect(setProviderConcurrencyOverrides).toHaveBeenCalledTimes(1);
    expect(setProviderProxyOverrides).toHaveBeenCalledTimes(1);
  });

  it('does not write back to disk (no save/sanitize side effects)', async () => {
    const dataDir = await createDataDir();
    const configPath = join(dataDir, 'config.json');
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();

    // 写一份最小配置,reload 不应把完整默认值回写磁盘
    const minimal = { models: { default: 'openai' } };
    await writeFile(configPath, JSON.stringify(minimal));
    const ok = await service.reloadFromDisk();

    expect(ok).toBe(true);
    const onDisk = JSON.parse(await readFile(configPath, 'utf-8'));
    expect(onDisk).toEqual(minimal);
  });

  it('returns false and warns on invalid JSON and non-object files without changing memory', async () => {
    const dataDir = await createDataDir();
    const configPath = join(dataDir, 'config.json');
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();

    const before = service.getSettings().models.default;
    await writeFile(configPath, '{ this is not valid json');

    expect(await service.reloadFromDisk()).toBe(false);
    expect(service.getSettings().models.default).toBe(before);
    expect(loggerMock.warn).toHaveBeenCalledWith('Config reload skipped: file is not a JSON object');

    await writeFile(configPath, '[]');

    expect(await service.reloadFromDisk()).toBe(false);
    expect(service.getSettings().models.default).toBe(before);
    expect(loggerMock.warn).toHaveBeenCalledTimes(2);
  });
});

describe('ConfigService.reloadFromDisk 严格检查', () => {
  async function reloadWith(content: unknown) {
    const dataDir = await createDataDir();
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    const onExternalEdit = vi.fn();
    service.onExternalEdit(onExternalEdit);
    const before = service.getSettings();
    await writeFile(join(dataDir, 'config.json'), typeof content === 'string' ? content : JSON.stringify(content));
    const applied = await service.reloadFromDisk();
    return { applied, before, after: service.getSettings(), onExternalEdit };
  }

  it('字段类型错：整份不采用，同一份里写对的字段也不生效，并报出字段路径', async () => {
    const result = await reloadWith({ ui: { theme: 'light', fontSize: 'big' }, permissions: { blockedCommands: 'rm' } });
    expect(result.applied).toBe(false);
    expect(result.after).toEqual(result.before);
    expect(result.onExternalEdit).toHaveBeenCalledExactlyOnceWith(false, [
      { kind: 'type', path: 'permissions.blockedCommands', expected: 'array', actual: 'string' },
      { kind: 'type', path: 'ui.fontSize', expected: 'number', actual: 'string' },
    ]);
  });

  it('不认识的字段：只提示，其余照常生效；Neo 自己写回的旧字段不提示', async () => {
    const result = await reloadWith({ generation: {}, maxTokens: 4096, ui: { theme: 'light', tehme: 'dark' } });
    expect(result.applied).toBe(true);
    expect(result.after.ui.theme).toBe('light');
    expect(result.onExternalEdit).toHaveBeenCalledExactlyOnceWith(true, [
      { kind: 'unknown', path: 'generation' },
      { kind: 'unknown', path: 'ui.tehme' },
    ]);
  });

  it('报告只带字段名和类型，不带值（配置里可能有密钥）', async () => {
    loggerMock.warn.mockClear();
    const result = await reloadWith({ models: { providers: { openai: 'sk-secret-value' } } });
    expect(result.applied).toBe(false);
    expect(JSON.stringify([result.onExternalEdit.mock.calls, loggerMock.warn.mock.calls])).not.toContain('sk-secret-value');
  });

  it('Neo 自己保存的完整配置读回来没有任何问题', async () => {
    const dataDir = await createDataDir();
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    const onExternalEdit = vi.fn();
    service.onExternalEdit(onExternalEdit);
    expect(await service.reloadFromDisk()).toBe(true);
    expect(onExternalEdit).toHaveBeenCalledExactlyOnceWith(true, []);
  });
});

describe('ConfigService config.json watcher', () => {
  it('warns without throwing when the config directory is missing', async () => {
    const dataDir = join(await createDataDir(), 'missing');
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    expect(() => service.startWatchingConfigFile()).not.toThrow();
    expect(loggerMock.warn).toHaveBeenCalledWith(
      'Failed to watch config file', expect.objectContaining({ error: expect.any(String) }),
    );
    service.stopWatchingConfigFile();
  });

  it('watches a missing config file without retaining the process and closes on stop', async () => {
    const dataDir = await createDataDir();
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    service.startWatchingConfigFile();
    const watcher = watchers.at(-1)!;
    const closed = new Promise<void>((resolve) => watcher.once('close', resolve));
    expect(watcher.unref).toHaveBeenCalledOnce();
    service.stopWatchingConfigFile();
    await closed;
  });

  it('hot-reloads hand-edited deny rules without a later settings save writing them back', async () => {
    const webServerSource = readFileSync(join(process.cwd(), 'src/web/webServer.ts'), 'utf8');
    expect(webServerSource).toContain('configService.startWatchingConfigFile()');

    const dataDir = await createDataDir();
    const configPath = join(dataDir, 'config.json');
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    await service.initialize();
    await service.updateSettings({
      permissions: { ...service.getSettings().permissions, deny: [] },
    });
    service.startWatchingConfigFile();

    try {
      const handEdited = JSON.parse(await readFile(configPath, 'utf8')) as {
        permissions?: { deny?: string[] };
      };
      handEdited.permissions = { ...handEdited.permissions, deny: ['Bash(ls *)'] };
      loadUserRules.mockClear();
      await writeFile(configPath, JSON.stringify(handEdited, null, 2));

      await vi.waitFor(() => {
        expect(loadUserRules).toHaveBeenCalledWith(
          expect.objectContaining({ deny: ['Bash(ls *)'] }),
          'external',
        );
      }, { timeout: 4000, interval: 50 });
      expect(service.getSettings().permissions.deny).toEqual(['Bash(ls *)']);

      await service.updateSettings({
        permissions: { ...service.getSettings().permissions, ask: ['Bash(pwd *)'] },
      });

      const onDisk = JSON.parse(await readFile(configPath, 'utf8')) as {
        permissions: { deny: string[]; ask: string[] };
      };
      expect(onDisk.permissions.deny).toEqual(['Bash(ls *)']);
      expect(onDisk.permissions.ask).toEqual(['Bash(pwd *)']);
      expect(loggerMock.info).toHaveBeenCalledWith('Config hot-reloaded from disk');

      const before = service.getSettings();
      loggerMock.warn.mockClear();
      for (const invalid of ['{ invalid json', '[]']) {
        await writeFile(configPath, invalid);
        await vi.waitFor(() => {
          expect(loggerMock.warn).toHaveBeenCalledWith('Config reload skipped: file is not a JSON object');
        }, { timeout: 4000, interval: 50 });
        expect(service.getSettings()).toEqual(before);
        loggerMock.warn.mockClear();
      }
    } finally {
      service.stopWatchingConfigFile();
    }
  });
});

describe('启动时 config.json 读不出来', () => {
  const setAside = async (dataDir: string) => (await readdir(dataDir)).filter((name) => name.startsWith('config.json.corrupt-'));
  async function start(content: string) {
    const dataDir = await createDataDir();
    const configPath = join(dataDir, 'config.json');
    await writeFile(configPath, content);
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const service = new ConfigService();
    return { dataDir, configPath, service };
  }

  it.each(['', '{"models": {"default": "ope', '[]'])('原文件一个字节都不动，用默认设置运行：%j', async (content) => {
    const { dataDir, configPath, service } = await start(content);
    await service.initialize();
    expect(service.isConfigFileUnreadable()).toBe(true);
    expect(await readFile(configPath, 'utf-8')).toBe(content);
    expect(await setAside(dataDir)).toEqual([]);
    // 默认值也不同步进钥匙串，否则会盖掉里面存的偏好
    expect(secureStorageMock.saveSettingsToKeychain).not.toHaveBeenCalled();
  });

  it('用户改设置时先把原文件改名留下，之后照常保存，只留一份', async () => {
    const broken = '{"models": {"default": "openai"';
    const { dataDir, configPath, service } = await start(broken);
    await service.initialize();
    await Promise.all([service.updateSettings({ ui: { ...service.getSettings().ui, fontSize: 17 } }), service.addRecentDirectory('/tmp/a')]);
    await service.updateSettings({ ui: { ...service.getSettings().ui, fontSize: 18 } });
    const kept = await setAside(dataDir);
    expect(kept).toHaveLength(1);
    expect(await readFile(join(dataDir, kept[0]), 'utf-8')).toBe(broken);
    expect(JSON.parse(await readFile(configPath, 'utf-8'))).toMatchObject({ ui: { fontSize: 18 }, workspace: { recentDirectories: ['/tmp/a'] } });
  });

  it('原文件没法改名留下时，不写新文件', async () => {
    const { dataDir, configPath, service } = await start('{');
    await service.initialize();
    await chmod(dataDir, 0o500);
    try {
      await service.addRecentDirectory('/tmp/a');
      expect(await readFile(configPath, 'utf-8')).toBe('{');
    } finally {
      await chmod(dataDir, 0o700);
    }
    // 能改名之后恢复正常
    await service.addRecentDirectory('/tmp/b');
    expect(await setAside(dataDir)).toHaveLength(1);
    expect(JSON.parse(await readFile(configPath, 'utf-8')).workspace.recentDirectories).toEqual(['/tmp/b', '/tmp/a']);
  });

  it('云端下发服务商不会挪走原文件', async () => {
    const { configPath, service } = await start('{');
    await service.initialize();
    await service.reconcileManagedProviders([{ id: 'custom-team', displayName: 'Team', baseUrl: 'https://team.example/v1', apiKey: 'k', models: [{ id: 'm' }] }]);
    expect(service.getSettings().models.providers['custom-team' as 'openai']).toMatchObject({ managedByCloud: true });
    expect(await readFile(configPath, 'utf-8')).toBe('{');
  });

  it('别的程序正写到一半：稍后再读就读到了，不算读不出来', async () => {
    const { configPath, service } = await start('');
    setTimeout(() => void writeFile(`${configPath}.next`, '{"models":{"default":"openai"}}').then(() => rename(`${configPath}.next`, configPath)), 100);
    await service.initialize();
    expect(service.isConfigFileUnreadable()).toBe(false);
    expect(service.getSettings().models.default).toBe('openai');
  });

  it('文件修好后热重载生效，不再算读不出来；期间改的默认值不残留', async () => {
    const { dataDir, configPath, service } = await start('{');
    await service.initialize();
    await service.setModelRouting('fast', { provider: 'openai', model: 'temp' });
    await writeFile(configPath, '{"models":{"default":"openai"}}');
    expect(await service.reloadFromDisk()).toBe(true);
    expect(service.isConfigFileUnreadable()).toBe(false);
    expect(service.getSettings().models.routing.fast?.model).not.toBe('temp');
    await service.addRecentDirectory('/tmp/a');
    expect(await setAside(dataDir)).toHaveLength(1);
  });
});

describe('保存 config.json', () => {
  it('写好新文件再整份替换，权限 0600，不留临时文件；软链保留', async () => {
    const dataDir = await createDataDir();
    const real = join(dataDir, 'dotfiles.json');
    await writeFile(real, '{"models":{"default":"openai"}}', { mode: 0o644 });
    await symlink(real, join(dataDir, 'config.json'));
    const { ConfigService } = await loadConfigServiceForDataDir(dataDir);
    const before = await stat(real);
    await new ConfigService().initialize();
    const after = await stat(real);
    expect(after.ino).not.toBe(before.ino);
    expect(after.mode & 0o777).toBe(0o600);
    expect(await readlink(join(dataDir, 'config.json'))).toBe(real);
    expect((await readdir(dataDir)).sort()).toEqual(['config.json', 'dotfiles.json']);
  });
});
