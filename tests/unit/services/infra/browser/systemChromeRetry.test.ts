import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserService } from '../../../../../src/host/services/infra/browserService';

const mocks = vi.hoisted(() => ({ root: '', system: vi.fn(), bundled: vi.fn() }));
vi.mock('../../../../../src/host/platform', () => ({
  app: { getPath: () => mocks.root, getAppPath: () => mocks.root },
  broadcastToRenderer: vi.fn(),
}));
vi.mock('../../../../../src/host/services/infra/browser/browserLaunchHelpers', () => ({
  getPlaywrightProxyOptions: vi.fn(),
  launchSystemChromeCdpBrowser: mocks.system,
  launchPlaywrightBundledBrowser: mocks.bundled,
}));

const options = { provider: 'auto', profileMode: 'isolated', mode: 'headless' } as const;
const timeout = 'Timed out waiting for Chrome CDP endpoint on port 56836';
const failures = /Timed out waiting for Chrome CDP endpoint.*retry failed: Error: Chrome exited/;
let service: BrowserService;

beforeEach(async () => {
  mocks.root = await mkdtemp(join(tmpdir(), 'chrome-retry-'));
  vi.stubEnv('TMPDIR', mocks.root);
  vi.stubEnv('CHROME_PATH', process.execPath);
  const launched = {
    browser: { close: vi.fn(async () => {}) },
    context: { on: vi.fn(), close: vi.fn(async () => {}), addInitScript: vi.fn(async () => {}), route: vi.fn(async () => {}) },
    executable: process.execPath,
  };
  mocks.system.mockReset().mockRejectedValueOnce(new Error(timeout)).mockResolvedValue({ ...launched, cdpPort: 56837 });
  mocks.bundled.mockReset().mockResolvedValue({ ...launched, missingExecutable: false, recommendedAction: null });
  service = new BrowserService('chrome-retry');
});

afterEach(async () => {
  await service.close();
  vi.unstubAllEnvs();
  await rm(mocks.root, { recursive: true, force: true });
});

describe('BrowserService.launch system Chrome recovery', () => {
  it('recovers a CDP timeout on the same isolated profile', async () => {
    await service.launch(options);
    expect(mocks.system).toHaveBeenCalledTimes(2);
    expect(mocks.system.mock.calls[1][0].profileDir).toBe(mocks.system.mock.calls[0][0].profileDir);
    expect(mocks.bundled).not.toHaveBeenCalled();
    expect(service.getSessionState()).toMatchObject({ provider: 'system-chrome-cdp', cdpPort: 56837 });
    expect(service.logger.getLogsAsString()).toContain('[WARN] System Chrome CDP launch failed; retrying once');
  });

  it('falls back once in auto mode after both system launches fail', async () => {
    mocks.system.mockRejectedValueOnce(new Error('Chrome exited'));
    await service.launch(options);
    expect(mocks.system).toHaveBeenCalledTimes(2);
    expect(mocks.bundled).toHaveBeenCalledTimes(1);
    expect(service.getSessionState()).toMatchObject({
      provider: 'playwright-bundled', providerFallbackReason: expect.stringMatching(failures),
    });
  });

  it('reports both failures without fallback for explicit system Chrome', async () => {
    mocks.system.mockRejectedValueOnce(new Error('Chrome exited'));
    await expect(service.launch({ ...options, provider: 'system-chrome-cdp' })).rejects.toThrow(failures);
    expect(mocks.system).toHaveBeenCalledTimes(2);
    expect(mocks.bundled).not.toHaveBeenCalled();
  });

  it('retains both system failures when bundled Chromium is missing too', async () => {
    mocks.system.mockRejectedValueOnce(new Error('Chrome exited'));
    mocks.bundled.mockRejectedValueOnce(new Error('Executable missing'));
    await expect(service.launch(options)).rejects.toThrow(new RegExp(`${failures.source}.*Executable missing`));
    expect(mocks.bundled).toHaveBeenCalledTimes(1);
  });
});
