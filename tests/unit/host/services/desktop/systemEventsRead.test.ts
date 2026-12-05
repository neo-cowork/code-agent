import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerDesktopHandlers } from '../../../../../src/host/ipc/desktop.ipc';
import { getNativeDesktopService } from '../../../../../src/host/services/desktop/nativeDesktopService';
import { getComputerSurface } from '../../../../../src/host/services/desktop/computerSurface';
import { captureVoiceScreenContext } from '../../../../../src/host/services/voice/voiceScreenContext';
import { executeSurfaceReadAction } from '../../../../../src/host/tools/vision/computerUseSurfaceRuntime';
import { getBrowserComputerNextSteps } from '../../../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { en } from '../../../../../src/renderer/i18n/en';
import { zh } from '../../../../../src/renderer/i18n/zh';

const { execFile, resolveBridge, post, captureComputerSurfaceScreenshot, readFile } = vi.hoisted(() => ({
  execFile: vi.fn(),
  resolveBridge: vi.fn(),
  post: vi.fn(),
  captureComputerSurfaceScreenshot: vi.fn(async () => '/virtual/screen.png'),
  readFile: vi.fn(async () => Buffer.from('screen')),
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
  captureComputerSurfaceScreenshot,
  captureComputerSurfaceAppScreenshot: vi.fn(),
}));
vi.mock('fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('fs/promises')>(),
  readFile,
}));

const { observeComputerSurface, listComputerSurfaceElements } = registerDesktopHandlers.routes.actions;
const service = getNativeDesktopService();
const macPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const target = { targetApp: 'Finder' };
const probeArgs = ['/v1/passive/automation', { targetBundleId: 'com.apple.systemevents' }];
const readCode = 'system_events_not_granted';
const commands = () => execFile.mock.calls.map(([file]) => file);
const scripts = () => execFile.mock.calls.filter(([file]) => file === 'osascript');
// The guard only reports through the host logger, which writes to console.error.
const guardSkipLine = 'WARN [SystemEventsReadGuard] System Events read skipped';
function guardSkipReasons(warn: { mock: { calls: unknown[][] } }): unknown[] {
  return warn.mock.calls
    .filter(([message]) => typeof message === 'string' && message.includes(guardSkipLine))
    .map(([, data]) => data);
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.stubEnv('CODE_AGENT_COMPUTER_BACKGROUND_SURFACE', '1');
  resolveBridge.mockReset().mockReturnValue({ post });
  post.mockReset();
  captureComputerSurfaceScreenshot.mockReset().mockResolvedValue('/virtual/screen.png');
  readFile.mockReset().mockResolvedValue(Buffer.from('screen'));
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
  vi.unstubAllGlobals();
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

it('voiceScreenContext keeps the screenshot and skips the window read when Automation returns -1744', async () => {
  post.mockResolvedValue({ code: -1744 });
  const warn = vi.spyOn(console, 'error');

  const result = await captureVoiceScreenContext();

  // The screenshot is captured and read back before the context lookup, so a skipped read never costs it.
  expect(captureComputerSurfaceScreenshot).toHaveBeenCalledTimes(1);
  expect(readFile).toHaveBeenCalledExactlyOnceWith('/virtual/screen.png');
  // The only subprocess is lsappinfo naming the frontmost app: no osascript, no launch of System Events.
  expect(commands()).toEqual(['lsappinfo', 'lsappinfo']);
  // That holds because the passive Automation probe was asked once and the guard refused on it.
  expect(post).toHaveBeenCalledExactlyOnceWith(...probeArgs);
  expect(guardSkipReasons(warn)).toEqual([{ reason: 'not_determined' }]);
  expect(result).toMatchObject({
    ok: true,
    capture: {
      appName: 'Finder',
      windowTitle: null,
      screenshotPath: '/virtual/screen.png',
      screenshotDataUrl: 'data:image/png;base64,c2NyZWVu',
    },
  });
});

it('IPC observe recovery action reports the skipped window read for -1744 without touching System Events', async () => {
  post.mockResolvedValue({ code: -1744 });
  const warn = vi.spyOn(console, 'error');

  const response = await observeComputerSurface(service, { includeScreenshot: false });

  expect(response).toMatchObject({
    success: true,
    data: { snapshot: { appName: 'Finder', windowTitle: null, windowReadCode: readCode } },
  });
  expect(post).toHaveBeenCalledExactlyOnceWith(...probeArgs);
  // lsappinfo only names the frontmost app; nothing reads the window and System Events is never launched.
  expect(commands()).toEqual(['lsappinfo', 'lsappinfo']);
  expect(scripts()).toHaveLength(0);
  expect(commands()).not.toContain('open');
  expect(guardSkipReasons(warn)).toEqual([{ reason: 'not_determined' }]);
});

it('IPC element-list recovery action reports the skipped window read for -1744 without touching System Events', async () => {
  post.mockResolvedValue({ code: -1744 });
  const warn = vi.spyOn(console, 'error');

  const response = await listComputerSurfaceElements(service, { targetApp: 'Finder', limit: 12 });

  expect(response).toMatchObject({
    success: true,
    data: { metadata: { targetApp: 'Finder', elements: [], windowReadCode: readCode } },
  });
  expect(post).toHaveBeenCalledExactlyOnceWith(...probeArgs);
  // The refusal comes back as an empty read, so there is no subprocess at all: no osascript, no launch.
  expect(commands()).toEqual([]);
  expect(guardSkipReasons(warn)).toEqual([{ reason: 'not_determined' }]);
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

async function runChatRecoveryReads(copy: typeof zh) {
  const routes: Record<string, typeof observeComputerSurface> = {
    observeComputerSurface,
    listComputerSurfaceElements,
  };
  vi.stubGlobal('window', {
    domainAPI: { invoke: (_domain: string, action: string, payload: unknown) => routes[action](service, payload) },
  });
  const actions = getBrowserComputerNextSteps({
    id: 'tool-1',
    name: 'computer_use',
    arguments: { action: 'click', targetApp: 'Finder', x: 120, y: 80 },
    result: { toolCallId: 'tool-1', success: false, error: 'Computer Surface blocked', metadata: { code: 'COMPUTER_SURFACE_BLOCKED' } },
  }, copy.rendererHumanPipe.toolDetails);
  const run = (id: string) => actions.find((action) => action.id === id)?.run?.();
  return { observed: await run('observe_current_window'), listed: await run('list_ax_candidates') };
}

it.each([
  ['zh', zh, 'Neo 还没有读取窗口内容的权限。操作电脑前，Neo 会先征求你的同意。'],
  ['en', en, "Neo isn't allowed to read window contents yet. Neo will ask you before it operates your computer."],
] as const)('chat recovery reads report the missing permission for -1744, not an empty success (%s)', async (_language, copy, sentence) => {
  post.mockResolvedValue({ code: -1744 });
  const recovery = copy.rendererHumanPipe.toolDetails.recovery;

  const outcomes = await runChatRecoveryReads(copy);

  expect(scripts()).toHaveLength(0);
  expect(outcomes).toEqual({
    observed: { status: 'failed', text: `${sentence}\n${recovery.frontmostApp}: Finder` },
    listed: { status: 'failed', text: `${sentence}\n${recovery.targetApp}: Finder` },
  });
});

it('chat recovery reads still report the observed window and controls after 0', async () => {
  post.mockResolvedValue({ code: 0 });
  const recovery = zh.rendererHumanPipe.toolDetails.recovery;

  const { observed, listed } = await runChatRecoveryReads(zh);

  expect(scripts()).toHaveLength(2);
  expect(observed?.status).toBe('success');
  expect(observed?.text).toContain(`${recovery.observeWindowSuccess}\n${recovery.frontmostApp}: Finder\n${recovery.windowTitle}: Desktop`);
  expect(listed?.status).toBe('success');
  expect(listed?.text).toContain(`${recovery.listCandidatesSuccess}\n${recovery.targetApp}: Finder`);
});
