import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OS_NOTIFICATION_TIMEOUTS } from '../../../src/shared/constants';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const notificationPlugin = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
  onAction: vi.fn(),
}));

const domainInvoke = vi.hoisted(() => vi.fn());
const tauriInvoke = vi.hoisted(() => vi.fn());
const getNativeDesktopPermissionStatus = vi.hoisted(() => vi.fn());
const isNativeDesktopAvailable = vi.hoisted(() => vi.fn());
const openNativeDesktopSystemSettings = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/plugin-notification', () => notificationPlugin);
vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  getNativeDesktopPermissionStatus,
  isNativeDesktopAvailable,
  openNativeDesktopSystemSettings,
}));

function installTauriWindow(): void {
  (globalThis as Record<string, unknown>).window = {
    __TAURI_INTERNALS__: { invoke: tauriInvoke, metadata: { currentWindow: { label: 'main' } } },
    domainAPI: {
      invoke: domainInvoke,
    },
  };
}

describe('osNotification', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    installTauriWindow();
    vi.stubGlobal('navigator', { platform: 'Linux' });
    // 本文件是 node 环境（无 document）：焦点门控的安全访问视为"失焦"，
    // 既有发送路径用例不受影响；聚焦抑制由下面注入假 document 的用例覆盖。
    delete (globalThis as Record<string, unknown>).document;
    domainInvoke.mockResolvedValue({ success: true, data: null });
    tauriInvoke.mockResolvedValue({ backend: 'legacy-needed', ok: false, reason: 'test fallback' });
    isNativeDesktopAvailable.mockReturnValue(true);
    getNativeDesktopPermissionStatus.mockResolvedValue({
      permissions: [{ kind: 'notifications', status: 'granted' }],
    });
    openNativeDesktopSystemSettings.mockResolvedValue(true);
    notificationPlugin.isPermissionGranted.mockResolvedValue(true);
    notificationPlugin.requestPermission.mockResolvedValue('granted');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('suppresses the OS notification when the window is focused and visible', async () => {
    (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification({ title: '任务完成', body: '不该弹' });

    expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
    expect(domainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.NOTIFICATION,
      'reportClientDelivery',
      { mode: 'suppressed-focused', dispatched: false },
    );
  });

  describe('ordinary macOS window focus', () => {
    const notice = { title: '任务完成 - [定时] 志愿者交接摘要', body: '定时任务已完成 耗时: 5 秒' };
    const flags = { id: 'handoff-complete' };
    const focusRead = ['plugin:window|is_focused', { label: 'main' }, undefined];
    const posts = () => tauriInvoke.mock.calls.filter(([cmd]) => cmd === 'post_system_notification');
    const suppressed = { mode: 'suppressed-focused', dispatched: false };

    beforeEach(() => {
      vi.stubGlobal('navigator', { platform: 'MacIntel' });
      vi.stubGlobal('document', { hasFocus: () => true, hidden: false });
      tauriInvoke.mockResolvedValue({ backend: 'unc', ok: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('submits one Finder banner despite stale DOM focus', async () => {
      tauriInvoke.mockResolvedValueOnce(false);
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification(notice, flags);

      expect(posts()).toHaveLength(1);
      expect(tauriInvoke.mock.calls).toEqual([focusRead, ['post_system_notification', { ...notice, ...flags }]]);
      expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery',
        { mode: 'tauri', backend: 'unc', dispatched: true }]]);
      expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
    });

    it.each([true, false])('suppresses focused Neo before posting (DOM focus %s)', async (domFocus) => {
      vi.stubGlobal('document', { hasFocus: () => domFocus, hidden: false });
      tauriInvoke.mockResolvedValueOnce(true);
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification(notice, flags);

      expect(posts()).toHaveLength(0);
      expect(tauriInvoke.mock.calls).toEqual([focusRead]);
      expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
      expect(getNativeDesktopPermissionStatus).not.toHaveBeenCalled();
      expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery', suppressed]]);
    });

    it('checks focus again at delivery and retains the visibility guard', async () => {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      tauriInvoke.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
      await postOsNotification(notice, flags);
      vi.stubGlobal('document', { hasFocus: () => true, hidden: true });
      await postOsNotification(notice, flags);
      expect(tauriInvoke.mock.calls).toEqual([focusRead, focusRead, ['post_system_notification', { ...notice, ...flags }]]);
    });

    it.each(['error', 'unavailable', 'timeout'])('uses DOM focus on %s', async (reason) => {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      if (reason === 'error') tauriInvoke.mockRejectedValueOnce(new Error('focus unavailable'));
      if (reason === 'unavailable') tauriInvoke.mockResolvedValueOnce(undefined);
      if (reason === 'timeout') {
        vi.useFakeTimers();
        tauriInvoke.mockReturnValueOnce(new Promise(() => {}));
      }
      const pending = postOsNotification(notice, flags);
      if (reason === 'timeout') {
        await vi.waitFor(() => expect(tauriInvoke).toHaveBeenCalled());
        await vi.advanceTimersByTimeAsync(OS_NOTIFICATION_TIMEOUTS.FOCUS_READ_MS);
      }
      await pending;
      expect(tauriInvoke.mock.calls).toEqual([focusRead]);
      expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery', suppressed]]);
    });

    it.each(['web', 'Windows', 'urgent-other-session'])('skips native focus for %s', async (platform) => {
      if (platform === 'web') vi.stubGlobal('window', { domainAPI: { invoke: domainInvoke } });
      if (platform === 'Windows') vi.stubGlobal('navigator', { platform: 'Win32' });
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const isUrgentOtherSession = platform === 'urgent-other-session';
      await postOsNotification(notice, {
        ...flags,
        urgent: isUrgentOtherSession,
        viewingSession: !isUrgentOtherSession,
      });
      if (isUrgentOtherSession) {
        expect(tauriInvoke.mock.calls).toEqual([['post_system_notification', { ...notice, ...flags }]]);
        expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery',
          { mode: 'tauri', backend: 'unc', dispatched: true, urgent: true }]]);
      } else {
        expect(tauriInvoke).not.toHaveBeenCalled();
        expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery', suppressed]]);
      }
    });

    it('FU1-RED1: reads native macOS window focus for urgent viewingSession needs-input so stale WKWebView DOM focus does not suppress Finder banner', async () => {
      // User is on the active session, switched to Finder (native focus = false),
      // while WKWebView still reports stale document.hasFocus() === true.
      tauriInvoke.mockResolvedValueOnce(false);
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const onDeliveryOutcome = vi.fn();
      await postOsNotification(
        { title: '需要授权', body: 'Write' },
        { id: 'fu1-stale-focus', sessionId: 'S2', urgent: true, viewingSession: true, onDeliveryOutcome },
      );

      expect(tauriInvoke.mock.calls).toEqual([
        focusRead,
        ['post_system_notification', { title: '需要授权', body: 'Write', id: 'fu1-stale-focus', sessionId: 'S2' }],
      ]);
      expect(onDeliveryOutcome).toHaveBeenCalledWith('dispatched');
      expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery',
        { mode: 'tauri', backend: 'unc', dispatched: true, urgent: true }]]);
    });

    it('FU1: keeps suppressed-viewing for urgent viewingSession needs-input when native macOS window is truly focused', async () => {
      tauriInvoke.mockResolvedValueOnce(true);
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const onDeliveryOutcome = vi.fn();
      await postOsNotification(
        { title: '需要授权', body: 'Write' },
        { id: 'fu1-true-focus', sessionId: 'S2', urgent: true, viewingSession: true, onDeliveryOutcome },
      );

      expect(tauriInvoke.mock.calls).toEqual([focusRead]);
      expect(onDeliveryOutcome).toHaveBeenCalledWith('suppressed');
      expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery',
        { mode: 'suppressed-viewing', dispatched: false }]]);
    });
  });

  describe('needs-input viewing matrix', () => {
    const cases: Array<[string, boolean, boolean, boolean, boolean]> = [
      // name, hasFocus, hidden, viewingSession, expectSent
      ['viewing + focused + visible', true, false, true, false],
      ['other session + focused + visible', true, false, false, true],
      ['viewing + unfocused', false, false, true, true],
      ['viewing + hidden', true, true, true, true],
    ];
    it.each(cases)('%s', async (_n, focus, hidden, viewingSession, expectSent) => {
      (globalThis as Record<string, unknown>).document = { hasFocus: () => focus, hidden };
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: '需要授权', body: 'bash' }, { urgent: true, viewingSession });
      expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(expectSent ? 1 : 0);
      expect(domainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.NOTIFICATION,
        'reportClientDelivery',
        expectSent
          ? expect.objectContaining({ dispatched: true, urgent: true })
          : { mode: 'suppressed-viewing', dispatched: false },
      );
    });

    it('failure events ignore viewingSession', async () => {
      (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: '失败', body: 'x' }, { urgent: true, failure: true, viewingSession: true });
      expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
    });

    it('non-urgent stays suppressed-focused', async () => {
      (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: '完成', body: 'x' }, { viewingSession: true });
      expect(domainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery', { mode: 'suppressed-focused', dispatched: false });
    });
  });

  it('tags Web replacements and closes only the latest live instance on withdrawal', async () => {
    vi.stubGlobal('window', { domainAPI: { invoke: domainInvoke } });
    const instances: BrowserNotification[] = [];
    class BrowserNotification extends EventTarget {
      static permission = 'granted';
      close = vi.fn();
      constructor(readonly title: string, readonly options: NotificationOptions) {
        super();
        instances.push(this);
      }
    }
    vi.stubGlobal('Notification', BrowserNotification);
    const { postOsNotification, retractOsNotification } = await import('../../../src/renderer/utils/osNotification');
    const flags = { id: 'web-fold', urgent: true, pendingApproval: true };
    await postOsNotification({ title: 'Four', body: '4' }, flags);
    await postOsNotification({ title: 'Three', body: '3' }, flags);
    expect(instances.map((n) => n.options)).toEqual([{ tag: flags.id, body: '4' }, { tag: flags.id, body: '3' }]);
    instances[0].dispatchEvent(new Event('close'));
    await retractOsNotification(flags.id);
    await retractOsNotification(flags.id);
    expect(instances[1].close).toHaveBeenCalledTimes(1);
    await postOsNotification({ title: 'Two', body: '2' }, flags);
    instances[2].dispatchEvent(new Event('close'));
    await retractOsNotification(flags.id);
    expect(instances[2].close).not.toHaveBeenCalled();
    expect(tauriInvoke).not.toHaveBeenCalled();
  });

  it('serializes legacy fallback so rapid pending count updates emit just one plugin notification', async () => {
    const { postOsNotification, retractOsNotification } = await import('../../../src/renderer/utils/osNotification');
    const flags = { id: 'legacy-fold', urgent: true, pendingApproval: true };
    const posts = [4, 3, 2, 1].map((count) => postOsNotification({ title: 'Pending', body: String(count) }, flags));
    await Promise.all([...posts, retractOsNotification(flags.id)]);
    expect(notificationPlugin.sendNotification.mock.calls).toEqual([[{ title: 'Pending', body: '4' }]]);
    await postOsNotification({ title: 'New batch', body: '2' }, flags);
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(2);
    // Cross-window newly added pending request via hasNewPendingItems=true while same bannerId is active MUST still deliver
    await postOsNotification({ title: 'Cross-window addition', body: '3' }, { ...flags, hasNewPendingItems: true });
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(3);
    await retractOsNotification(flags.id);

    // In-flight 4->3->2->1 rapid settlements queued concurrently with pendingKeys MUST emit only 1 legacy plugin notification,
    // and once k1 is settled, re-using k1 while k4 remains pending MUST deliver again
    notificationPlugin.sendNotification.mockClear();
    const banner2 = { ...flags, id: 'pending-keys-race' };
    await Promise.all([
      postOsNotification({ title: 'Pending', body: '4' }, { ...banner2, pendingKeys: ['k1', 'k2', 'k3', 'k4'] }),
      postOsNotification({ title: 'Pending', body: '3' }, { ...banner2, pendingKeys: ['k2', 'k3', 'k4'] }),
      postOsNotification({ title: 'Pending', body: '2' }, { ...banner2, pendingKeys: ['k3', 'k4'] }),
      postOsNotification({ title: 'Pending', body: '1' }, { ...banner2, pendingKeys: ['k4'] }),
    ]);
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
    await postOsNotification({ title: 'Reused takeover', body: '2' }, { ...banner2, pendingKeys: ['k4', 'k1'] });
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(2);

    // I1: Foreground settlement while macOS readWindowFocus() is in-flight must prune k1 synchronously in-slot
    // BEFORE a concurrently queued background reuse of k1 evaluates legacyDeliveredKeysById.
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    vi.stubGlobal('document', { hasFocus: () => true, hidden: false });
    let resolveFocus: ((focused: boolean) => void) | undefined;
    tauriInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:window|is_focused') {
        return await new Promise<boolean>((resolve) => { resolveFocus = resolve; });
      }
      return { backend: 'legacy-needed', ok: false, reason: 'test fallback' };
    });
    const fgSettle = postOsNotification(
      { title: 'Pending', body: '1' },
      { ...banner2, viewingSession: true, pendingKeys: ['k4'] },
    );
    const bgReuse = postOsNotification(
      { title: 'Reused after foreground settle', body: '2' },
      { ...banner2, viewingSession: false, pendingKeys: ['k4', 'k1'] },
    );
    await vi.waitFor(() => expect(resolveFocus).toBeTypeOf('function'));
    resolveFocus!(true);
    await Promise.all([fgSettle, bgReuse]);
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(3);

    // Nit: Reset resolveFocus first so waitFor genuinely waits for the second readWindowFocus() invocation.
    resolveFocus = undefined;
    let staleFlag = false;
    const staleSettle = postOsNotification(
      { title: 'Pending', body: '1' },
      { ...banner2, viewingSession: true, pendingKeys: ['k4'], isStale: () => staleFlag },
    );
    const bgReuseAfterStale = postOsNotification(
      { title: 'Reused after stale abort', body: '2' },
      { ...banner2, viewingSession: false, pendingKeys: ['k4', 'k1'] },
    );
    await vi.waitFor(() => expect(resolveFocus).toBeTypeOf('function'));
    staleFlag = true;
    resolveFocus!(false);
    await Promise.all([staleSettle, bgReuseAfterStale]);
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(4);
    await retractOsNotification(banner2.id);
  });

  it('sends task notifications through the Tauri notification plugin', async () => {
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

    expect(notificationPlugin.sendNotification).toHaveBeenCalledWith({
      title: '任务完成 - 循环',
      body: '已完成 1 轮',
    });
    expect(domainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.NOTIFICATION,
      'reportClientDelivery',
      { mode: 'tauri', backend: 'legacy', granted: true, dispatched: true },
    );
  });

  it('uses UNC without calling the legacy plugin when the command succeeds', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'unc', ok: true });
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

    expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
    expect(tauriInvoke).toHaveBeenCalledWith('post_system_notification', {
      title: '任务完成 - 循环',
      body: '已完成 1 轮',
    });
    expect(domainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.NOTIFICATION,
      'reportClientDelivery',
      { mode: 'tauri', backend: 'unc', dispatched: true },
    );
  });

  it('forwards the session, job and failure flag so a cold click can rebuild the route', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'unc', ok: true });
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification(
      { title: '定时任务没跑成 · 周报整理提醒', body: '模型账号没通过授权（密钥错误或已过期）' },
      { id: 'fail-1', sessionId: 'sess-f', jobId: 'job-f', urgent: true, failure: true },
    );

    expect(tauriInvoke).toHaveBeenCalledWith('post_system_notification', {
      title: '定时任务没跑成 · 周报整理提醒',
      body: '模型账号没通过授权（密钥错误或已过期）',
      id: 'fail-1',
      sessionId: 'sess-f',
      jobId: 'job-f',
      failure: true,
    });
  });

  it('uses the legacy plugin only when the command says legacy-needed', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'legacy-needed', ok: false, reason: 'not an app bundle' });
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
    expect(domainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.NOTIFICATION,
      'reportClientDelivery',
      { mode: 'tauri', backend: 'legacy', granted: true, dispatched: true },
    );
  });

  it('legacy-needed with denied permission does not send and reports not dispatched', async () => {
    getNativeDesktopPermissionStatus.mockResolvedValue({
      permissions: [{ kind: 'notifications', status: 'denied' }],
    });
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

    expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
    expect(domainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.NOTIFICATION,
      'reportClientDelivery',
      { mode: 'tauri', backend: 'legacy', granted: false, dispatched: false },
    );
  });

  it('warns with the reason and falls back to the legacy plugin when the command invoke rejects', async () => {
    tauriInvoke.mockRejectedValue(new Error('Command post_system_notification not allowed by ACL'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' });

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('post_system_notification'),
        'Command post_system_notification not allowed by ACL',
      );
      expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
      const reports = domainInvoke.mock.calls.filter((call) => call[1] === 'reportClientDelivery');
      expect(reports).toHaveLength(1);
      expect(reports[0][2]).toMatchObject({ mode: 'tauri', backend: 'legacy', dispatched: true });
    } finally {
      warn.mockRestore();
    }
  });

  it('reports UNC failure without calling the legacy plugin', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: 'authorization denied' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

      expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('[osNotification] UNUserNotificationCenter 发送失败', 'authorization denied');
      const reports = domainInvoke.mock.calls.filter((call) => call[1] === 'reportClientDelivery');
      expect(reports).toHaveLength(1);
      expect(reports[0][2]).toEqual({ mode: 'tauri', backend: 'unc', error: 'authorization denied', fallbackToast: true });
      // 系统通知发不出不静默：补一条应用内 toast
      const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
      expect(useToastStore.getState().toasts).toEqual([
        expect.objectContaining({ type: 'info', message: '任务完成 - 循环: 已完成 1 轮', duration: 0 }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  describe('UNC authorization-denial delivery reports', () => {
    it.each([
      'UNUserNotificationCenter authorization request failed: UNErrorDomain 1 Notifications are not allowed for this application',
      'UNUserNotificationCenter authorization denied',
    ])('reports granted:false and dispatched:false for native denial: %s', async (reason) => {
      tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

        const reports = domainInvoke.mock.calls.filter((call) => call[1] === 'reportClientDelivery');
        expect(reports).toHaveLength(1);
        expect(reports[0][2]).toEqual({
          mode: 'tauri',
          backend: 'unc',
          granted: false,
          dispatched: false,
          error: reason,
          fallbackToast: true,
        });
      } finally {
        warn.mockRestore();
      }
    });

    it.each([
      'authorization denied',
      'UNUserNotificationCenter authorization timed out',
    ])('omits granted and dispatched for ordinary UNC failure: %s', async (reason) => {
      tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

        const reports = domainInvoke.mock.calls.filter((call) => call[1] === 'reportClientDelivery');
        expect(reports).toHaveLength(1);
        expect(reports[0][2]).toEqual({
          mode: 'tauri',
          backend: 'unc',
          error: reason,
          fallbackToast: true,
        });
        expect(reports[0][2]).not.toHaveProperty('granted');
        expect(reports[0][2]).not.toHaveProperty('dispatched');
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('away from the window an urgent UNC failure adds no fallback toast (the missed-alert merge on return owns it)', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: 'authorization denied' });
    (globalThis as Record<string, unknown>).document = { hasFocus: () => false, hidden: false };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: '需要授权', body: '需要授权：日历' }, { urgent: true });
      const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
      expect(useToastStore.getState().toasts).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('toast text does not repeat a title the body already starts with', async () => {
    const { notificationToastText } = await import('../../../src/renderer/utils/notificationToastText');
    expect(notificationToastText('需要授权', '需要授权：日历')).toBe('需要授权：日历');
    expect(notificationToastText('任务完成', '已完成 1 轮')).toBe('任务完成: 已完成 1 轮');
  });

  it('repeated UNC failures keep only the latest fallback toast', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: 'authorization denied' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: '任务完成', body: '第 1 轮' });
      await postOsNotification({ title: '任务完成', body: '第 2 轮' });
      await postOsNotification({ title: '任务完成', body: '第 3 轮' });
      const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
      expect(useToastStore.getState().toasts).toEqual([expect.objectContaining({ message: '任务完成: 第 3 轮' })]);
    } finally {
      warn.mockRestore();
    }
  });

  it('UNC failure for an urgent failure already toasted in the foreground does not add a second toast', async () => {
    tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: 'authorization denied' });
    (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' }, { urgent: true, failure: true });
      const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
      expect(useToastStore.getState().toasts).toHaveLength(1);
      const reports = domainInvoke.mock.calls.filter((call) => call[1] === 'reportClientDelivery');
      expect(reports[0][2]).toEqual({ mode: 'tauri', backend: 'unc', error: 'authorization denied', toastShown: true });
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    {
      scenario: 'bridge missing',
      arrange: () => getNativeDesktopPermissionStatus.mockRejectedValue(new Error('Tauri runtime not available')),
    },
    {
      scenario: 'bridge throws',
      arrange: () => getNativeDesktopPermissionStatus.mockRejectedValue(new Error('probe failed')),
    },
    {
      scenario: 'status unknown',
      arrange: () => getNativeDesktopPermissionStatus.mockResolvedValue({
        permissions: [{ kind: 'notifications', status: 'unknown' }],
      }),
    },
  ])('reports unknown instead of granted:true for $scenario', async ({ arrange }) => {
    arrange();
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');

    await postOsNotification({ title: '任务完成 - 循环', body: '已完成 1 轮' });

    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
    const reportCall = domainInvoke.mock.calls.find((call) => call[1] === 'reportClientDelivery');
    expect(reportCall?.[0]).toBe(IPC_DOMAINS.NOTIFICATION);
    expect(reportCall?.[2]).toEqual({ mode: 'tauri', backend: 'legacy', permission: 'unknown', dispatched: true });
    expect(reportCall?.[2]).not.toHaveProperty('granted');
  });

  it('returns unknown outside Tauri without querying the native bridge', async () => {
    isNativeDesktopAvailable.mockReturnValue(false);
    const { getOsNotificationPermission } = await import('../../../src/renderer/utils/osNotification');

    await expect(getOsNotificationPermission()).resolves.toBe('unknown');
    expect(getNativeDesktopPermissionStatus).not.toHaveBeenCalled();
  });

  // urgent（失败类）× 焦点 2x2：只有 focused+非 urgent 被抑制
  it.each([
    { urgent: true, focused: true, sent: true },
    { urgent: true, focused: false, sent: true },
    { urgent: false, focused: true, sent: false },
    { urgent: false, focused: false, sent: true },
  ])('urgent=$urgent focused=$focused → dispatched=$sent', async ({ urgent, focused, sent }) => {
    (globalThis as Record<string, unknown>).document = { hasFocus: () => focused, hidden: false };
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
    // resetModules 后 osNotification 用的是新 store 实例，需同批动态取真实 store
    const { useToastStore } = await import('../../../src/renderer/hooks/useToast');

    const onOpen = vi.fn();
    await postOsNotification({ title: 't', body: 'b' }, { urgent, failure: urgent, onOpen, openLabel: '查看' });

    // 应用内 toast 只在 urgent+聚焦时出现，恰好一条且带动作按钮
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(urgent && focused ? 1 : 0);
    if (urgent && focused) {
      expect(toasts[0]).toMatchObject({ type: 'error', message: 't: b', duration: 3000, action: { label: '查看' } });
      toasts[0].action!.onClick();
      expect(onOpen).toHaveBeenCalledTimes(1);
    }

    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(sent ? 1 : 0);
    expect(domainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.NOTIFICATION,
      'reportClientDelivery',
      sent
        ? { mode: 'tauri', backend: 'legacy', granted: true, dispatched: true, ...(urgent ? { urgent: true } : {}), ...(urgent && focused ? { toastShown: true } : {}) }
        : { mode: 'suppressed-focused', dispatched: false },
    );
  });

  it('needs-input（urgent 但非 failure）聚焦时不弹错误 toast，原生分发照常', async () => {
    (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
    const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
    const { useToastStore } = await import('../../../src/renderer/hooks/useToast');

    await postOsNotification({ title: '需要你确认', body: '权限请求' }, { urgent: true, onOpen: vi.fn(), openLabel: '查看' });

    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
  });

  describe('exactly one delivery report per call', () => {
    const reports = () => domainInvoke.mock.calls.filter((c) => c[1] === 'reportClientDelivery');

    it('legacy-needed + permission read never settles -> timeout report with permissionReadTimedOut, sendNotification once', async () => {
      vi.useFakeTimers();
      try {
        getNativeDesktopPermissionStatus.mockReturnValue(new Promise(() => {}));
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        const pending = postOsNotification({ title: 't', body: 'b' });
        await vi.advanceTimersByTimeAsync(3_000);
        await pending;
        expect(notificationPlugin.sendNotification).toHaveBeenCalledTimes(1);
        expect(reports()).toHaveLength(1);
        expect(reports()[0][2]).toEqual({ mode: 'tauri', backend: 'legacy', permission: 'unknown', dispatched: true, permissionReadTimedOut: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it('toast.error throwing on urgent failure while focused -> one report with error', async () => {
      (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const { toast } = await import('../../../src/renderer/hooks/useToast');
      vi.spyOn(toast, 'error').mockImplementation(() => {
        throw new Error('toast boom');
      });
      await postOsNotification({ title: 't', body: 'b' }, { urgent: true, failure: true });
      expect(reports()).toHaveLength(1);
      expect(reports()[0][2]).toEqual({ mode: 'tauri', error: 'toast boom' });
    });

    it('legacy-needed + denied -> one report (granted:false, dispatched:false), no send', async () => {
      getNativeDesktopPermissionStatus.mockResolvedValue({ permissions: [{ kind: 'notifications', status: 'denied' }] });
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' });
      expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
      expect(reports()).toHaveLength(1);
      expect(reports()[0][2]).toEqual({ mode: 'tauri', backend: 'legacy', granted: false, dispatched: false });
    });

    it('legacy-needed + unknown permission -> one legacy report', async () => {
      getNativeDesktopPermissionStatus.mockRejectedValue(new Error('nope'));
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' });
      expect(reports()).toHaveLength(1);
      expect(reports()[0][2]).toMatchObject({ backend: 'legacy', permission: 'unknown', dispatched: true });
    });

    it('web Notification constructor throwing when permission=granted -> exactly one error report (no duplicate perm report)', async () => {
      (globalThis as Record<string, unknown>).window = { domainAPI: { invoke: domainInvoke } };
      (globalThis as Record<string, unknown>).document = { hasFocus: () => false, hidden: true };
      const origNotif = (globalThis as Record<string, unknown>).Notification;
      function ThrowingNotification(): never {
        throw new Error('Notification constructor blocked');
      }
      ThrowingNotification.permission = 'granted';
      (globalThis as Record<string, unknown>).Notification = ThrowingNotification;
      const outcomeSpy = vi.fn();
      try {
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        await postOsNotification({ title: 't', body: 'b' }, { urgent: true, onDeliveryOutcome: outcomeSpy });
        expect(outcomeSpy).toHaveBeenCalledWith('failed');
        expect(reports()).toHaveLength(1);
        expect(reports()[0][2]).toEqual({ mode: 'web', error: 'Notification constructor blocked', urgent: true });
      } finally {
        if (origNotif !== undefined) {
          (globalThis as Record<string, unknown>).Notification = origNotif;
        } else {
          delete (globalThis as Record<string, unknown>).Notification;
        }
      }
    });

    it('web Notification.requestPermission rejection -> exactly one report with error', async () => {
      (globalThis as Record<string, unknown>).window = { domainAPI: { invoke: domainInvoke } };
      (globalThis as Record<string, unknown>).document = { hasFocus: () => false, hidden: true };
      const origNotif = (globalThis as Record<string, unknown>).Notification;
      (globalThis as Record<string, unknown>).Notification = {
        permission: 'default',
        requestPermission: vi.fn().mockRejectedValue(new Error('permission prompt exploded')),
      };
      const outcomeSpy = vi.fn();
      try {
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        await postOsNotification({ title: 't', body: 'b' }, { urgent: true, onDeliveryOutcome: outcomeSpy });
        expect(outcomeSpy).toHaveBeenCalledWith('failed');
        expect(reports()).toHaveLength(1);
        expect(reports()[0][2]).toEqual({ mode: 'web', error: 'permission prompt exploded', urgent: true });
      } finally {
        if (origNotif !== undefined) {
          (globalThis as Record<string, unknown>).Notification = origNotif;
        } else {
          delete (globalThis as Record<string, unknown>).Notification;
        }
      }
    });

    it('suppressed-focused / suppressed-viewing -> one report each', async () => {
      (globalThis as Record<string, unknown>).document = { hasFocus: () => true, hidden: false };
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' });
      expect(reports()).toHaveLength(1);
      await postOsNotification({ title: 't', body: 'b' }, { urgent: true, viewingSession: true });
      expect(reports()).toHaveLength(2);
      expect(reports()[1][2]).toEqual({ mode: 'suppressed-viewing', dispatched: false });
    });

    it('tauri sendNotification error -> one report with error', async () => {
      notificationPlugin.sendNotification.mockImplementation(() => {
        throw new Error('send boom');
      });
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' });
      expect(reports()).toHaveLength(1);
      expect(reports()[0][2]).toEqual({ mode: 'tauri', backend: 'legacy', error: 'send boom' });
    });

    it('web mode -> one report', async () => {
      (globalThis as Record<string, unknown>).window = { domainAPI: { invoke: domainInvoke } };
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification({ title: 't', body: 'b' });
      expect(reports()).toHaveLength(1);
      expect(reports()[0][2]).toMatchObject({ mode: 'web' });
    });
  });

  it('keeps UNC isolated and legacy delivery behind the legacy-needed result', () => {
    const tauriRoot = path.resolve(__dirname, '../../../src-tauri');
    const cargoToml = fs.readFileSync(path.join(tauriRoot, 'Cargo.toml'), 'utf8');
    if (!cargoToml.includes('tauri-plugin-notification')) {
      return;
    }

    const collectRsFiles = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...collectRsFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith('.rs')) {
          files.push(fullPath);
        }
      }
      return files;
    };

    const rsFiles = collectRsFiles(path.join(tauriRoot, 'src'));
    const unUserNotificationCenterToken = ['UNUser', 'NotificationCenter'].join('');
    const offenders = rsFiles
      .filter((filePath) => fs.readFileSync(filePath, 'utf8').includes(unUserNotificationCenterToken))
      .filter((filePath) => path.relative(tauriRoot, filePath) !== 'src/native_notification.rs')
      .map((filePath) => path.relative(tauriRoot, filePath));

    expect(
      offenders,
      'tauri-plugin-notification (via notify-rust -> mac-notification-sys) delivers macOS banners through the legacy NSUserNotificationCenter API. Calling UNUserNotificationCenter in the same process causes macOS usernoted to reject legacy connections ("Legacy client ... connecting to modern client. You can\'t mix modern clients with legacy clients.") and silently deny all system notifications.',
    ).toEqual([]);

    const notificationSource = fs.readFileSync(
      path.resolve(__dirname, '../../../src/renderer/utils/osNotification.ts'),
      'utf8',
    );
    const branchStart = notificationSource.search(/if\s*\(result\.backend\s*===\s*['"]legacy-needed['"]\)\s*\{/);
    const branchEnd = notificationSource.indexOf('if (result.ok)');
    const legacyBranch = branchStart >= 0 && branchEnd > branchStart ? notificationSource.slice(branchStart, branchEnd) : '';
    const sendCalls = [...notificationSource.matchAll(/sendNotification\s*\(/g)];
    expect(legacyBranch).toContain('sendNotification');
    expect(sendCalls).toHaveLength(1);
  });

  describe('env-fault deniedNotice recovery on permission grant (status bar + Settings red dot, never Toast)', () => {
    const uncDenialReason =
      'UNUserNotificationCenter authorization request failed: UNErrorDomain 1 Notifications are not allowed for this application';

    function installInteractiveDom(initialHidden = false) {
      const windowListeners = new Map<string, Set<() => void>>();
      const documentListeners = new Map<string, Set<() => void>>();
      const winAdd = vi.fn((event: string, cb: () => void) => {
        if (!windowListeners.has(event)) windowListeners.set(event, new Set());
        windowListeners.get(event)!.add(cb);
      });
      const winRemove = vi.fn((event: string, cb: () => void) => {
        windowListeners.get(event)?.delete(cb);
      });
      const docAdd = vi.fn((event: string, cb: () => void) => {
        if (!documentListeners.has(event)) documentListeners.set(event, new Set());
        documentListeners.get(event)!.add(cb);
      });
      const docRemove = vi.fn((event: string, cb: () => void) => {
        documentListeners.get(event)?.delete(cb);
      });
      const doc = {
        hidden: initialHidden,
        hasFocus: () => false,
        addEventListener: docAdd,
        removeEventListener: docRemove,
      };
      (globalThis as Record<string, unknown>).window = {
        __TAURI_INTERNALS__: { invoke: tauriInvoke },
        domainAPI: { invoke: domainInvoke },
        addEventListener: winAdd,
        removeEventListener: winRemove,
      };
      (globalThis as Record<string, unknown>).document = doc;
      return {
        doc,
        windowListenerCount: (event: string) => windowListeners.get(event)?.size ?? 0,
        documentListenerCount: (event: string) => documentListeners.get(event)?.size ?? 0,
        fireWindowFocus: () => {
          for (const cb of [...(windowListeners.get('focus') ?? [])]) cb();
        },
        fireVisibilityChange: (hidden: boolean) => {
          doc.hidden = hidden;
          for (const cb of [...(documentListeners.get('visibilitychange') ?? [])]) cb();
        },
      };
    }

    it('clears env-fault status bar and settings dot on window focus once permission becomes granted, coalesces simultaneous events, unbinds listeners, and allows re-raising on a subsequent denial', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const dom = installInteractiveDom(false);
        tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: uncDenialReason });
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'denied' }],
        });
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
        const {
          selectShowNotificationDeniedBanner,
          selectShowNotificationSettingsDot,
          useNotificationEnvFaultStore,
        } = await import('../../../src/renderer/stores/notificationEnvFaultStore');
        useNotificationEnvFaultStore.getState().resetForTest();

        await postOsNotification({ title: '任务完成', body: '周报已生成' });

        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(dom.windowListenerCount('focus')).toBe(1);
        expect(dom.documentListenerCount('visibilitychange')).toBe(1);

        getNativeDesktopPermissionStatus.mockClear();
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });

        dom.fireWindowFocus();
        dom.fireVisibilityChange(false);

        await vi.waitFor(() => {
          expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);
        });
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);
        expect(useToastStore.getState().toasts).toEqual([
          expect.objectContaining({ type: 'info', message: '任务完成: 周报已生成' }),
        ]);
        expect(dom.windowListenerCount('focus')).toBe(0);
        expect(dom.documentListenerCount('visibilitychange')).toBe(0);

        dom.fireWindowFocus();
        dom.fireVisibilityChange(false);
        await Promise.resolve();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);

        await postOsNotification({ title: '任务完成', body: '第二份周报' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(dom.windowListenerCount('focus')).toBe(1);
        expect(dom.documentListenerCount('visibilitychange')).toBe(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('clears env-fault state on document visibilitychange to visible (ignoring hidden), unbinds listeners, and allows a subsequent denial to raise it again', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const dom = installInteractiveDom(true);
        tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: uncDenialReason });
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        const {
          selectShowNotificationDeniedBanner,
          selectShowNotificationSettingsDot,
          useNotificationEnvFaultStore,
        } = await import('../../../src/renderer/stores/notificationEnvFaultStore');
        useNotificationEnvFaultStore.getState().resetForTest();

        await postOsNotification({ title: '任务完成', body: '周报已生成' });
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);

        getNativeDesktopPermissionStatus.mockClear();
        dom.fireVisibilityChange(true);
        await Promise.resolve();
        expect(getNativeDesktopPermissionStatus).not.toHaveBeenCalled();
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);

        dom.fireVisibilityChange(false);
        await vi.waitFor(() => {
          expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);
        });
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);
        expect(dom.windowListenerCount('focus')).toBe(0);
        expect(dom.documentListenerCount('visibilitychange')).toBe(0);

        await postOsNotification({ title: '任务完成', body: '新一轮周报' });
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('clears env-fault state and unbinds listeners when getOsNotificationPermissionSnapshot reads granted directly', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const dom = installInteractiveDom(false);
        tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: uncDenialReason });
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });
        const { getOsNotificationPermissionSnapshot, postOsNotification } = await import(
          '../../../src/renderer/utils/osNotification'
        );
        const {
          selectShowNotificationDeniedBanner,
          selectShowNotificationSettingsDot,
          useNotificationEnvFaultStore,
        } = await import('../../../src/renderer/stores/notificationEnvFaultStore');
        useNotificationEnvFaultStore.getState().resetForTest();

        await postOsNotification({ title: '任务完成', body: '周报已生成' });
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(dom.windowListenerCount('focus')).toBe(1);

        const snapshot = await getOsNotificationPermissionSnapshot();
        expect(snapshot).toEqual({ permission: 'granted', platform: 'macos' });
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
        expect(dom.windowListenerCount('focus')).toBe(0);
        expect(dom.documentListenerCount('visibilitychange')).toBe(0);

        await postOsNotification({ title: '任务完成', body: '再次被拒' });
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('keeps Settings red dot while permission stays denied or unknown and preserves anti-nag after dismissing status bar once', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
      try {
        const dom = installInteractiveDom(false);
        tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: uncDenialReason });
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'denied' }],
        });
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
        const {
          selectShowNotificationDeniedBanner,
          selectShowNotificationSettingsDot,
          useNotificationEnvFaultStore,
        } = await import('../../../src/renderer/stores/notificationEnvFaultStore');
        useNotificationEnvFaultStore.getState().resetForTest();

        await postOsNotification({ title: '任务完成', body: '第一轮' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);

        getNativeDesktopPermissionStatus.mockClear();
        dom.fireWindowFocus();
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(dom.windowListenerCount('focus')).toBe(1);

        getNativeDesktopPermissionStatus.mockResolvedValueOnce({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'unknown' }],
        });
        dom.fireVisibilityChange(false);
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(2);
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(dom.documentListenerCount('visibilitychange')).toBe(1);

        useNotificationEnvFaultStore.getState().dismissBanner();
        dom.fireWindowFocus();
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(3);
        await postOsNotification({ title: '任务完成', body: '第二轮' });
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(false);
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);

        getNativeDesktopPermissionStatus.mockResolvedValueOnce({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });
        dom.fireWindowFocus();
        await vi.waitFor(() => expect(dom.windowListenerCount('focus')).toBe(0));
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(false);

        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'denied' }],
        });
        await postOsNotification({ title: '任务完成', body: '第三轮' });
        expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
        expect(selectShowNotificationSettingsDot(useNotificationEnvFaultStore.getState())).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('opening settings keeps repeated denied returns quiet and clears the fault when granted', async () => {
      const dom = installInteractiveDom();
      tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: uncDenialReason });
      const snapshot = (status: string) => ({ platform: 'macos', permissions: [{ kind: 'notifications', status }] });
      getNativeDesktopPermissionStatus.mockResolvedValue(snapshot('denied'));
      const { openNotificationSettings, postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const { useNotificationEnvFaultStore, selectShowNotificationDeniedBanner, selectShowNotificationSettingsDot } =
        await import('../../../src/renderer/stores/notificationEnvFaultStore');
      const state = useNotificationEnvFaultStore.getState;
      state().resetForTest();
      await postOsNotification({ title: 'Done', body: 'Report' });
      expect(selectShowNotificationDeniedBanner(state())).toBe(true);
      openNotificationSettings();
      expect(openNativeDesktopSystemSettings.mock.calls).toEqual([['notifications']]);
      expect(selectShowNotificationDeniedBanner(state())).toBe(false);
      for (let check = 1; check <= 2; check++) {
        dom.fireWindowFocus();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(check);
        expect(selectShowNotificationDeniedBanner(state())).toBe(false);
        expect(selectShowNotificationSettingsDot(state())).toBe(true);
      }
      await postOsNotification({ title: 'Done again', body: 'Report' });
      expect(selectShowNotificationDeniedBanner(state())).toBe(false);
      expect(openNativeDesktopSystemSettings).toHaveBeenCalledTimes(1);
      getNativeDesktopPermissionStatus.mockResolvedValue(snapshot('granted'));
      dom.fireVisibilityChange(false);
      await vi.waitFor(() => expect(selectShowNotificationSettingsDot(state())).toBe(false));
      expect(state().bannerDismissed).toBe(false);
      expect(dom.windowListenerCount('focus')).toBe(0);
    });

    it('serializes rapid same-ID Policy A upserts and trailing retract in strict order (4→3→2→1→0)', async () => {
      const order: string[] = [];
      let releaseFirst!: () => void;
      tauriInvoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === 'post_system_notification') {
          const title = String(args?.title ?? '');
          order.push(`post:${args?.id}:${title}`);
          if (title === '4 approvals needed') {
            await new Promise<void>((resolve) => { releaseFirst = resolve; });
          }
          return { backend: 'unc', ok: true };
        }
        if (command === 'retract_system_notification') {
          order.push(`retract:${args?.id}`);
          return { backend: 'unc', ok: true };
        }
        return { backend: 'unc', ok: true };
      });
      const { postOsNotification, retractOsNotification } = await import('../../../src/renderer/utils/osNotification');

      const p4 = postOsNotification({ title: '4 approvals needed', body: '4' }, { id: 'banner-1', urgent: true });
      const p3 = postOsNotification({ title: '3 approvals needed', body: '3' }, { id: 'banner-1', urgent: true });
      const p2 = postOsNotification({ title: '2 approvals needed', body: '2' }, { id: 'banner-1', urgent: true });
      const p1 = postOsNotification({ title: '1 approval needed', body: '1' }, { id: 'banner-1', urgent: true });
      const p0 = retractOsNotification('banner-1');

      await vi.waitFor(() => expect(order).toEqual(['post:banner-1:4 approvals needed']));
      releaseFirst();
      await Promise.all([p4, p3, p2, p1, p0]);

      expect(order).toEqual([
        'post:banner-1:4 approvals needed',
        'post:banner-1:3 approvals needed',
        'post:banner-1:2 approvals needed',
        'post:banner-1:1 approval needed',
        'retract:banner-1',
      ]);
    });

    it('P2-1: clears persisted bannerDismissed when startup permission snapshot reads granted even while in-memory denied is false', async () => {
      const storage = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => { storage.set(k, v); },
        removeItem: (k: string) => { storage.delete(k); },
      });
      storage.set('neo.notificationDeniedBannerDismissed.v1', '1');
      getNativeDesktopPermissionStatus.mockResolvedValue({
        platform: 'macos',
        permissions: [{ kind: 'notifications', status: 'granted' }],
      });

      const { getOsNotificationPermissionSnapshot } = await import('../../../src/renderer/utils/osNotification');
      const {
        selectShowNotificationDeniedBanner,
        useNotificationEnvFaultStore,
      } = await import('../../../src/renderer/stores/notificationEnvFaultStore');

      // Initial state after reload: denied=false, bannerDismissed=true from localStorage
      expect(useNotificationEnvFaultStore.getState().denied).toBe(false);
      expect(useNotificationEnvFaultStore.getState().bannerDismissed).toBe(true);

      const snapshot = await getOsNotificationPermissionSnapshot();
      expect(snapshot).toEqual({ permission: 'granted', platform: 'macos' });
      expect(useNotificationEnvFaultStore.getState().bannerDismissed).toBe(false);
      expect(storage.has(useNotificationEnvFaultStore.getState().dismissedStorageKey)).toBe(false);

      // Next denial can now show the one-time status bar again
      useNotificationEnvFaultStore.getState().markDenied();
      expect(selectShowNotificationDeniedBanner(useNotificationEnvFaultStore.getState())).toBe(true);
    });
  });
});
