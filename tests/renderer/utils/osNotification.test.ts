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

    it('keeps denied warning unmuted through expiry on stale DOM focus and expires once visible on return', async () => {
      vi.useFakeTimers();
      const values = new Map<string, string>();
      const focusListeners = new Set<() => void>();
      const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) };
      vi.stubGlobal('document', { hasFocus: () => true, hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
      Object.assign(window, {
        localStorage: storage,
        addEventListener: (ev: string, cb: () => void) => { if (ev === 'focus') focusListeners.add(cb); },
        removeEventListener: (ev: string, cb: () => void) => { if (ev === 'focus') focusListeners.delete(cb); },
      });
      let nativeFocused = false;
      tauriInvoke.mockImplementation(async (cmd: string) => (
        cmd === 'plugin:window|is_focused' ? nativeFocused
          : cmd === 'post_system_notification' ? { backend: 'unc', ok: false, reason: 'UNUserNotificationCenter authorization denied' } : null
      ));
      getNativeDesktopPermissionStatus.mockResolvedValue({ platform: 'macos', permissions: [{ kind: 'notifications', status: 'denied' }] });
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
      await postOsNotification(notice, flags);
      expect(useToastStore.getState().toasts.filter((t) => t.type === 'error')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(storage.getItem('neo.notifications.deniedMuted')).toBeNull();
      expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
      nativeFocused = true;
      for (const cb of [...focusListeners]) cb();
      await vi.waitFor(() => expect(useToastStore.getState().toasts.filter((t) => t.type === 'error')).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.waitFor(() => expect(storage.getItem('neo.notifications.deniedMuted')).toBe('1'));
      expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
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

    it.each(['web', 'Windows', 'urgent'])('skips native focus for %s', async (platform) => {
      if (platform === 'web') vi.stubGlobal('window', { domainAPI: { invoke: domainInvoke } });
      if (platform === 'Windows') vi.stubGlobal('navigator', { platform: 'Win32' });
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      await postOsNotification(notice, { ...flags, urgent: platform === 'urgent', viewingSession: true });
      expect(tauriInvoke).not.toHaveBeenCalled();
      expect(domainInvoke.mock.calls).toEqual([[IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery',
        platform === 'urgent' ? { mode: 'suppressed-viewing', dispatched: false } : suppressed]]);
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
      expect(toasts[0]).toMatchObject({ type: 'error', message: 't: b', duration: 10000, action: { label: '查看' } });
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

  describe('finite deniedNotice recovery on permission grant', () => {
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

    const key = 'neo.notifications.deniedMuted';
    const denied = { backend: 'unc', ok: false, reason: uncDenialReason };
    const snapshot = (status: string) => ({ permissions: [{ kind: 'notifications', status }] });
    const message = { title: 'Calendar', body: 'Weekly meeting' };

    it('restores mute on reload, keeps fallback and rearms once after a fresh focus grant', async () => {
      const values = new Map<string, string>();
      const storage = {
        getItem: (k: string) => values.get(k) ?? null,
        setItem: (k: string, v: string) => values.set(k, v),
        removeItem: (k: string) => values.delete(k),
      };
      async function load() {
        vi.resetModules();
        const dom = installInteractiveDom();
        Object.assign(window, { localStorage: storage });
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
        return { dom, post: () => postOsNotification(message), store: useToastStore.getState };
      }
      tauriInvoke.mockResolvedValue(denied);
      getNativeDesktopPermissionStatus.mockResolvedValue(snapshot('denied'));
      const first = await load();
      await first.post();
      first.store().removeToast(first.store().toasts.find(t => t.type === 'error')!.id);
      expect(storage.getItem(key)).toBe('1');
      const next = await load();
      await next.post();
      expect(next.store().toasts.map(t => t.type)).toEqual(['info']);
      expect(getNativeDesktopPermissionStatus).toHaveBeenCalledOnce();
      expect(next.dom.windowListenerCount('focus')).toBe(1);
      getNativeDesktopPermissionStatus.mockResolvedValue(snapshot('granted'));
      next.dom.fireWindowFocus();
      await vi.waitFor(() => expect(storage.getItem(key)).toBeNull());
      expect(next.dom.documentListenerCount('visibilitychange')).toBe(0);
      await Promise.all([next.post(), next.post()]);
      expect(next.store().toasts.filter(t => t.type === 'error')).toHaveLength(1);
    });

    it('clears a restored mute at startup only when the snapshot grants permission', async () => {
      const dom = installInteractiveDom();
      const removeItem = vi.fn();
      Object.assign(window, { localStorage: { getItem: (k: string) => k === key ? '1' : null, removeItem } });
      await import('../../../src/renderer/utils/osNotification');
      await vi.waitFor(() => expect(removeItem).toHaveBeenCalledWith(key));
      expect(dom.windowListenerCount('focus')).toBe(0);
    });

    it('keeps in-memory mute on blocked storage, stale grant, timeout and unconfirmed success', async () => {
      vi.useFakeTimers();
      try {
        const dom = installInteractiveDom();
        Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
        tauriInvoke.mockResolvedValue(denied);
        const { postOsNotification, getOsNotificationPermissionSnapshot } = await import('../../../src/renderer/utils/osNotification');
        const { useToastStore } = await import('../../../src/renderer/hooks/useToast');
        await postOsNotification(message);
        const store = useToastStore.getState;
        store().removeToast(store().toasts.find(t => t.type === 'error')!.id);
        let resolve!: (value: ReturnType<typeof snapshot>) => void;
        getNativeDesktopPermissionStatus.mockReturnValueOnce(new Promise(done => { resolve = done; }));
        const stale = getOsNotificationPermissionSnapshot();
        await postOsNotification(message);
        resolve(snapshot('granted'));
        await stale;
        getNativeDesktopPermissionStatus.mockReturnValueOnce(new Promise(() => {}));
        dom.fireWindowFocus();
        await vi.advanceTimersByTimeAsync(OS_NOTIFICATION_TIMEOUTS.PERMISSION_READ_MS);
        getNativeDesktopPermissionStatus.mockResolvedValue(snapshot('unknown'));
        tauriInvoke.mockResolvedValueOnce({ backend: 'unc', ok: true });
        await postOsNotification(message);
        await postOsNotification(message);
        expect(store().toasts.map(t => t.type)).toEqual(['info']);
        expect(dom.windowListenerCount('focus')).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('dismisses the finite deniedNotice toast on window focus once permission becomes granted, coalesces simultaneous events, unbinds listeners, and allows re-raising on a subsequent denial', async () => {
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

        await postOsNotification({ title: '任务完成', body: '周报已生成' });

        const firstDenied = useToastStore.getState().toasts.find((t) => t.type === 'error');
        expect(firstDenied).toMatchObject({ type: 'error', duration: 10_000 });
        expect(dom.windowListenerCount('focus')).toBe(1);
        expect(dom.documentListenerCount('visibilitychange')).toBe(1);

        getNativeDesktopPermissionStatus.mockClear();
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });

        // Simultaneous focus + visibilitychange on return should coalesce into a single native permission check.
        dom.fireWindowFocus();
        dom.fireVisibilityChange(false);

        await vi.waitFor(() => {
          expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
        });
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);
        expect(useToastStore.getState().toasts).toEqual([
          expect.objectContaining({ type: 'info', message: '任务完成: 周报已生成' }),
        ]);
        expect(dom.windowListenerCount('focus')).toBe(0);
        expect(dom.documentListenerCount('visibilitychange')).toBe(0);

        // Listeners are unbound: subsequent focus/visibilitychange events do not poll native permissions.
        dom.fireWindowFocus();
        dom.fireVisibilityChange(false);
        await Promise.resolve();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);

        // Subsequent UNC denial raises the finite deniedNotice toast again.
        await postOsNotification({ title: '任务完成', body: '第二份周报' });
        const secondDenied = useToastStore.getState().toasts.find((t) => t.type === 'error');
        expect(secondDenied).toMatchObject({ type: 'error', duration: 10_000 });
        expect(secondDenied?.id).not.toBe(firstDenied?.id);
        expect(dom.windowListenerCount('focus')).toBe(1);
        expect(dom.documentListenerCount('visibilitychange')).toBe(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('dismisses the finite deniedNotice toast on document visibilitychange to visible (ignoring hidden), unbinds listeners, and allows a subsequent denial to raise it again', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const dom = installInteractiveDom(true);
        tauriInvoke.mockResolvedValue({ backend: 'unc', ok: false, reason: uncDenialReason });
        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });
        const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
        const { useToastStore } = await import('../../../src/renderer/hooks/useToast');

        await postOsNotification({ title: '任务完成', body: '周报已生成' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true);

        getNativeDesktopPermissionStatus.mockClear();
        // Transition remaining hidden must not query permissions or clear the toast.
        dom.fireVisibilityChange(true);
        await Promise.resolve();
        expect(getNativeDesktopPermissionStatus).not.toHaveBeenCalled();
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true);

        // Becoming visible rechecks permission and dismisses the finite toast.
        dom.fireVisibilityChange(false);
        await vi.waitFor(() => {
          expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
        });
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);
        expect(dom.windowListenerCount('focus')).toBe(0);
        expect(dom.documentListenerCount('visibilitychange')).toBe(0);

        await postOsNotification({ title: '任务完成', body: '新一轮周报' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('dismisses the finite deniedNotice toast and unbinds listeners when getOsNotificationPermissionSnapshot reads granted directly', async () => {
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
        const { useToastStore } = await import('../../../src/renderer/hooks/useToast');

        await postOsNotification({ title: '任务完成', body: '周报已生成' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true);
        expect(dom.windowListenerCount('focus')).toBe(1);

        const snapshot = await getOsNotificationPermissionSnapshot();
        expect(snapshot).toEqual({ permission: 'granted', platform: 'macos' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
        expect(dom.windowListenerCount('focus')).toBe(0);
        expect(dom.documentListenerCount('visibilitychange')).toBe(0);

        await postOsNotification({ title: '任务完成', body: '再次被拒' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it('keeps the finite toast while permission stays denied or unknown and preserves anti-nag after manual close or Turn on click', async () => {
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

        await postOsNotification({ title: '任务完成', body: '第一轮' });
        const initialDenied = useToastStore.getState().toasts.find((t) => t.type === 'error')!;
        expect(initialDenied).toBeTruthy();

        // Still denied on focus -> toast remains, listeners stay active.
        getNativeDesktopPermissionStatus.mockClear();
        dom.fireWindowFocus();
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(1);
        expect(useToastStore.getState().toasts.some((t) => t.id === initialDenied.id)).toBe(true);
        expect(dom.windowListenerCount('focus')).toBe(1);

        // Unknown on visibilitychange -> toast remains, listeners stay active.
        getNativeDesktopPermissionStatus.mockResolvedValueOnce({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'unknown' }],
        });
        dom.fireVisibilityChange(false);
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(2);
        expect(useToastStore.getState().toasts.some((t) => t.id === initialDenied.id)).toBe(true);
        expect(dom.documentListenerCount('visibilitychange')).toBe(1);

        // Manual close while still denied suppresses duplicate nagging across focus + subsequent denials.
        useToastStore.getState().removeToast(initialDenied.id);
        dom.fireWindowFocus();
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(3);
        await postOsNotification({ title: '任务完成', body: '第二轮' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);

        // Once granted on return, anti-nag state resets and listeners detach; a later denial shows the toast again.
        getNativeDesktopPermissionStatus.mockResolvedValueOnce({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'granted' }],
        });
        dom.fireWindowFocus();
        await vi.waitFor(() => expect(dom.windowListenerCount('focus')).toBe(0));

        getNativeDesktopPermissionStatus.mockResolvedValue({
          platform: 'macos',
          permissions: [{ kind: 'notifications', status: 'denied' }],
        });
        await postOsNotification({ title: '任务完成', body: '第三轮' });
        const reRaised = useToastStore.getState().toasts.find((t) => t.type === 'error')!;
        expect(reRaised).toBeTruthy();

        // Clicking "Turn on / 去开启" opens system settings, removes the toast, and still suppresses nagging while denied.
        reRaised.action!.onClick();
        expect(openNativeDesktopSystemSettings).toHaveBeenCalledWith('notifications');
        expect(useToastStore.getState().toasts.some((t) => t.id === reRaised.id)).toBe(false);
        dom.fireVisibilityChange(false);
        await flushAsync();
        expect(getNativeDesktopPermissionStatus).toHaveBeenCalledTimes(5);
        await postOsNotification({ title: '任务完成', body: '第四轮' });
        expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
      } finally {
        warn.mockRestore();
      }
    });
  });
});
