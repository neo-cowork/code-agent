import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerDesktopHandlers } from '../../../../../src/host/ipc/desktop.ipc';
import { getNativeDesktopService } from '../../../../../src/host/services/desktop/nativeDesktopService';
import { getComputerSurface } from '../../../../../src/host/services/desktop/computerSurface';
import { captureVoiceScreenContext } from '../../../../../src/host/services/voice/voiceScreenContext';
import { executeSurfaceReadAction } from '../../../../../src/host/tools/vision/computerUseSurfaceRuntime';

const { execFile, resolveBridge, post } = vi.hoisted(() => ({
  execFile: vi.fn(),
  resolveBridge: vi.fn(),
  post: vi.fn(),
}));

vi.mock('child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('child_process')>(),
  execFile,
}));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../src/host/permissions/envAssist/shellBridge/client')>(),
  resolveShellBridgeClientFromEnv: resolveBridge,
}));
vi.mock('../../../../../src/host/services/desktop/computerSurfaceScreenshots', () => ({
  captureComputerSurfaceScreenshot: vi.fn(async () => '/virtual/screen.png'),
  captureComputerSurfaceAppScreenshot: vi.fn(),
}));
vi.mock('fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('fs/promises')>(),
  readFile: vi.fn(async () => Buffer.from('screen')),
}));

const { observeComputerSurface, listComputerSurfaceElements } = registerDesktopHandlers.routes.actions;
const service = getNativeDesktopService();
const macPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const target = { targetApp: 'Finder' };
const probeArgs = ['/v1/passive/automation', { targetBundleId: 'com.apple.systemevents' }];
const readCode = 'system_events_not_granted';
const commands = () => execFile.mock.calls.map(([file]) => file);
const scripts = () => execFile.mock.calls.filter(([file]) => file === 'osascript');

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.stubEnv('CODE_AGENT_COMPUTER_BACKGROUND_SURFACE', '1');
  resolveBridge.mockReset().mockReturnValue({ post });
  post.mockReset();
  execFile.mockReset().mockImplementation((
    file: string,
    args: string[],
    optionsOrCallback: unknown,
    callback?: (error: Error | null, stdout: string) => void,
  ) => {
    const done = callback ?? optionsOrCallback as NonNullable<typeof callback>;
    if (file === 'lsappinfo') {
      done(null, args[0] === 'front' ? 'ASN:0x0-0x1:' : '{ "LSASN"=ASN:0x0-0x1:, "LSDisplayName"="Finder" }\n---\n');
    } else if (file === 'osascript') {
      done(null, args.some((line) => line.includes('set winTitle')) ? 'Finder\nDesktop' : '');
    } else if (file === 'open') {
      done(null, '');
    } else {
      done(new Error(`Unexpected command: ${file}`), '');
    }
  });
});

afterEach(() => {
  if (macPlatform) Object.defineProperty(process, 'platform', macPlatform);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([
  [-1744, 'not_determined'],
  [-1743, 'denied'],
  [null, 'no_bridge'],
  [-600, 'not_running'],
  [42, 'probe_error'],
] as const)('IPC reads spawn zero scripts for %s (%s)', async (status, reason) => {
  if (status === null) resolveBridge.mockReturnValue(null);
  else post.mockResolvedValue({ code: status });
  const warn = vi.spyOn(console, 'error');

  const frontmost = await observeComputerSurface(service, { consent: 'may-prompt' });
  const targeted = await observeComputerSurface(service, target);
  const elements = await listComputerSurfaceElements(service, target);

  expect(scripts()).toHaveLength(0);
  expect(execFile).toHaveBeenCalledWith('lsappinfo', ['-all', 'info', '-only', 'name', 'ASN:0x0-0x1:'], expect.any(Object), expect.any(Function));
  expect(frontmost).toMatchObject({
    success: true,
    data: { snapshot: { appName: 'Finder', windowTitle: null, windowReadCode: readCode } },
  });
  expect(targeted).toMatchObject({
    success: true,
    data: { snapshot: { appName: 'Finder', windowTitle: null, windowReadCode: readCode } },
  });
  expect(elements).toMatchObject({
    success: true,
    data: { metadata: { targetApp: 'Finder', elements: [], windowReadCode: readCode } },
  });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('WARN [SystemEventsReadGuard] System Events read skipped'), { reason });
  if (status !== null) expect(post).toHaveBeenCalledWith(...probeArgs);
});

it('IPC observe launches System Events once after -600, then reads once after 0', async () => {
  post.mockResolvedValueOnce({ code: -600 }).mockResolvedValueOnce({ code: 0 });

  const result = await observeComputerSurface(service, {});

  expect(result).toMatchObject({ success: true, data: { snapshot: { appName: 'Finder', windowTitle: 'Desktop' } } });
  expect(execFile).toHaveBeenNthCalledWith(1, 'open', ['-g', '-b', 'com.apple.systemevents'], expect.any(Object), expect.any(Function));
  expect(post.mock.calls).toEqual([probeArgs, probeArgs]);
  expect(execFile.mock.invocationCallOrder[0]).toBeGreaterThan(post.mock.invocationCallOrder[0]);
  expect(execFile.mock.invocationCallOrder[0]).toBeLessThan(post.mock.invocationCallOrder[1]);
  expect(execFile.mock.invocationCallOrder[1]).toBeGreaterThan(post.mock.invocationCallOrder[1]);
  expect(commands()).toEqual(['open', 'osascript']);
});

it('IPC element listing launches System Events once after -600, then reads once after 0', async () => {
  post.mockResolvedValueOnce({ code: -600 }).mockResolvedValueOnce({ code: 0 });

  const result = await listComputerSurfaceElements(service, target);

  expect(result).toMatchObject({ success: true, data: { metadata: { targetApp: 'Finder', elements: [] } } });
  expect(post.mock.calls).toEqual([probeArgs, probeArgs]);
  expect(commands()).toEqual(['open', 'osascript']);
  expect(scripts()[0][1]).toContain('tell application id "com.apple.systemevents"');
});

it('IPC observe and element listing each issue one System Events read after 0', async () => {
  post.mockResolvedValue({ code: 0 });

  await observeComputerSurface(service, {});
  expect(scripts()).toHaveLength(1);
  await listComputerSurfaceElements(service, target);
  expect(scripts()).toHaveLength(2);
  expect(post.mock.calls).toEqual([probeArgs, probeArgs]);
  expect(commands()).toEqual(['osascript', 'osascript']);
});

it('voiceScreenContext spawns zero scripts when Automation returns -1744', async () => {
  post.mockResolvedValue({ code: -1744 });

  const result = await captureVoiceScreenContext();

  expect(scripts()).toHaveLength(0);
  expect(result).toMatchObject({ ok: true, capture: { appName: 'Finder', windowTitle: null } });
  expect(post).toHaveBeenCalledExactlyOnceWith(...probeArgs);
});

it('passive element location preserves the read-skip code', async () => {
  post.mockResolvedValue({ code: -1744 });

  const result = await getComputerSurface().locateBackgroundElement({
    action: 'locate_role',
    targetApp: 'Finder',
    role: 'button',
  });

  expect(result).toMatchObject({ success: false, metadata: { elements: [], windowReadCode: readCode } });
  expect(result.error).toBeUndefined();
  expect(scripts()).toHaveLength(0);
});

it('computer-use tool observe may prompt and runs its System Events script', async () => {
  post.mockResolvedValue({ code: -1744 });

  const result = await executeSurfaceReadAction(getComputerSurface(), { action: 'observe' });

  expect(result).toMatchObject({ success: true, metadata: { computerSurfaceSnapshot: { windowTitle: 'Desktop' } } });
  expect(commands()).toEqual(['osascript']);
  expect(scripts()[0][1]).toContain('tell application id "com.apple.systemevents" to set frontApp to first application process whose frontmost is true');
  expect(post).not.toHaveBeenCalled();
});
