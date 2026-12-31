// ============================================================================
// E2E: Wave 1 #9 — 通知语义分流 + App 内 B / 系统通知 A 合并通知口径
//
// 验证：
// 1. 短反馈 Toast 固定在右上角槽位（绝不飘在水平正中 / bottom-32），自动避让顶部状态条，
//    与输入框上方 MeetingBar（meeting-upcoming）及会议提醒槽位彻底分槽不重叠。
// 2. 环境故障「系统通知已被关闭」移出 Toast：以顶部可关闭一次的持久化状态条 +
//    侧栏设置入口红点呈现，关闭一次后重复拒权与刷新页面均不再弹窗轰炸。
// 3. 会议提醒通知与短反馈 Toast 彻底分槽，不混入 Toast 堆栈。
// 4. App 内回前台摘要走 Policy B：一次性摘要，看过即清，再次离焦回前台不重弹。
// 5. 后台任务超时的常驻提醒在聊天列里占一行：等 11 秒、切到别的会话、点出提示、切回来，
//    都不压住消息文字；回到原会话点一次只发一条请求。
// ============================================================================

import path from 'node:path';
import type { NativePermissionSnapshot } from '../../src/shared/contract/nativeDesktop';
import type { MeetingSessionStatus } from '../../src/shared/contract/audioCapture';
import { test, expect, type APIRequestContext, type Page } from './fixtures/axeTest';

test.setTimeout(120_000);

const CAPTURE_DIR = process.env.E2E_CAPTURE_DIR || '';
const CAPTURE_PREFIX = process.env.E2E_CAPTURE_PREFIX || '';

async function maybeCapture(page: Page, name: string): Promise<void> {
  if (!CAPTURE_DIR) return;
  const filename = CAPTURE_PREFIX ? `${CAPTURE_PREFIX}-${name}.png` : `${name}.png`;
  await page.screenshot({ path: path.join(CAPTURE_DIR, filename), fullPage: false });
}

async function dismissOverlays(page: Page): Promise<void> {
  const skipBtn = page.getByRole('button', { name: '跳过，稍后在设置里配置' });
  await skipBtn.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
  for (const name of ['信任并加载', '跳过，稍后在设置里配置', '返回应用']) {
    const btn = page.getByRole('button', { name });
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
}

async function readWebToken(page: Page): Promise<string> {
  const token = await page.evaluate(
    () => (window as unknown as { __CODE_AGENT_TOKEN__?: string }).__CODE_AGENT_TOKEN__ ?? '',
  );
  expect(token, 'window.__CODE_AGENT_TOKEN__ missing').toBeTruthy();
  return token;
}

/** The same token without opening the app, so a test can prepare the server before the only page load. */
async function fetchWebToken(request: APIRequestContext): Promise<string> {
  const match = /window\.__CODE_AGENT_TOKEN__=("(?:[^"\\]|\\.)*")/.exec(await (await request.get('/')).text());
  expect(match, 'window.__CODE_AGENT_TOKEN__ missing').toBeTruthy();
  return JSON.parse(match![1]) as string;
}

async function emitNotification(
  request: APIRequestContext,
  token: string,
  event: Record<string, unknown>,
): Promise<void> {
  const response = await request.post('/api/dev/emit-sse', {
    data: { channel: 'notification:show', args: event },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `emit-sse failed: ${response.status()} ${await response.text()}`).toBe(true);
}

async function installSimulatedTauriUncDenied(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('code-agent-language', 'zh');
    localStorage.setItem('code-agent-theme', 'dark');
    let nextCbId = 1;
    const callbacks = new Map<number, (ev: unknown) => void>();
    (window as unknown as Record<string, unknown>).__E2E_SIM_TAURI_CALLS__ = [];
    (window as unknown as Record<string, unknown>).__E2E_SIM_DENIED__ = true;
    (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => {},
    };
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: (cb: (ev: unknown) => void) => {
        const id = nextCbId++;
        callbacks.set(id, cb);
        return id;
      },
      invoke: async (command: string, args?: Record<string, unknown>) => {
        const calls = (window as unknown as Record<string, unknown[]>).__E2E_SIM_TAURI_CALLS__;
        calls.push({ command, args });
        if (command === 'post_system_notification') {
          const denied = Boolean((window as unknown as Record<string, unknown>).__E2E_SIM_DENIED__);
          if (denied) {
            return {
              backend: 'unc',
              ok: false,
              reason: 'UNUserNotificationCenter authorization denied',
            };
          }
          return { backend: 'unc', ok: true };
        }
        if (command === 'retract_system_notification') {
          return { backend: 'unc', ok: true };
        }
        if (command === 'desktop_get_permission_status') {
          const denied = Boolean((window as unknown as Record<string, unknown>).__E2E_SIM_DENIED__);
          return {
            schemaVersion: 1,
            checkedAtMs: Date.now(),
            platform: 'macos',
            permissions: [{ kind: 'notifications', label: 'Notifications', required: false, status: denied ? 'denied' : 'granted' }],
            summary: {
              granted: denied ? 0 : 1, denied: denied ? 1 : 0,
              needsRestart: 0, wrongBundleId: 0, unknown: 0, unsupported: 0,
            },
          } satisfies NativePermissionSnapshot;
        }
        if (command === 'desktop_open_system_settings') {
          return true;
        }
        if (command === 'plugin:window|is_focused') {
          return document.hasFocus();
        }
        if (command === 'keybindings_set_global_hotkeys') {
          return [];
        }
        if (command === 'plugin:event|listen') {
          return 1;
        }
        if (
          command === 'plugin:event|unlisten'
          || command === 'plugin:notification|register_listener'
          || command === 'plugin:notification|remove_listener'
        ) {
          return null;
        }
        return null;
      },
    };
  });
}

async function routeUpcomingMeeting(page: Page, title = '产品周会同步'): Promise<void> {
  const status = {
    current: null,
    silenceMs: 0,
    silenceWarning: false,
    lastEnded: null,
    upcoming: { id: 'calendar-triage', title, startAtMs: Date.now() + 90_000 },
  } satisfies MeetingSessionStatus;
  await page.addInitScript((meetingStatus: MeetingSessionStatus) => {
    const NativeEventSource = window.EventSource;
    if (!NativeEventSource || (window as unknown as Record<string, unknown>).__upcomingMeetingSseTapInstalled) return;
    (window as unknown as Record<string, unknown>).__upcomingMeetingSseTapInstalled = true;
    class TappedEventSource extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        const deliver = () => {
          if (typeof this.onmessage === 'function') {
            this.onmessage(
              new MessageEvent('message', {
                data: JSON.stringify({
                  channel: 'desktop:meeting-status-changed',
                  args: meetingStatus,
                }),
              }),
            );
          }
        };
        this.addEventListener('open', () => setTimeout(deliver, 50));
        setTimeout(deliver, 350);
      }
    }
    window.EventSource = TappedEventSource as unknown as typeof EventSource;
  }, status);

  await page.route('**/api/domain/desktop/getMeetingStatus', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: status,
      }),
    });
  });
}

async function bootApp(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 20_000 });
  await dismissOverlays(page);
  await page.waitForTimeout(800);
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return !(
    a.x + a.width <= b.x
    || b.x + b.width <= a.x
    || a.y + a.height <= b.y
    || b.y + b.height <= a.y
  );
}

test.describe('Notification semantic triage (Wave 1 #9)', () => {
  test('Toast anchors in fixed top-right corner, never dead-center, and stays separated from MeetingBar', async ({ page, request }) => {
    await page.addInitScript(() => {
      localStorage.setItem('code-agent-language', 'zh');
      localStorage.setItem('code-agent-theme', 'dark');
    });
    await routeUpcomingMeeting(page, '产品周会同步');
    await bootApp(page);
    const token = await readWebToken(page);

    const meetingBar = page.getByTestId('meeting-upcoming');
    await expect(meetingBar).toBeVisible({ timeout: 10_000 });

    await emitNotification(request, token, {
      id: 'e2e-corner-toast-1',
      title: '任务失败 - 周报',
      body: '导出失败，请稍后重试',
      sessionId: 'sess-e2e-toast-1',
      urgent: true,
      failure: true,
    });

    const toastAlert = page.getByRole('alert').filter({ hasText: '导出失败，请稍后重试' }).first();
    await expect(toastAlert).toBeVisible({ timeout: 5_000 });

    const [geometry] = await Promise.all([
      page.evaluate(() => {
        const toastEl = Array.from(document.querySelectorAll('[role="alert"]')).find((el) =>
          el.textContent?.includes('导出失败，请稍后重试'),
        ) as HTMLElement | undefined;
        const meetingEl = document.querySelector('[data-testid="meeting-upcoming"]') as HTMLElement | null;
        const pendingBtn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === '去接入',
        ) as HTMLElement | undefined;
        if (!toastEl || !meetingEl) return null;
        const tr = toastEl.getBoundingClientRect();
        const mr = meetingEl.getBoundingClientRect();
        const pr = pendingBtn ? pendingBtn.getBoundingClientRect() : null;
        const tHit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2);
        const mHit = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2);
        return {
          toastBox: { x: tr.x, y: tr.y, width: tr.width, height: tr.height },
          meetingBox: { x: mr.x, y: mr.y, width: mr.width, height: mr.height },
          pendingBtnBox: pr && pr.width > 0 && pr.height > 0
            ? { x: pr.x, y: pr.y, width: pr.width, height: pr.height }
            : null,
          toastSelfHit: Boolean(tHit && toastEl.contains(tHit)),
          meetingSelfHit: Boolean(mHit && meetingEl.contains(mHit)),
          containerClasses: toastEl.parentElement?.className ?? '',
        };
      }),
      maybeCapture(page, 'toast-and-meeting'),
    ]);

    expect(geometry, 'toast & meeting geometry').not.toBeNull();
    const { toastBox, meetingBox, pendingBtnBox, toastSelfHit, meetingSelfHit, containerClasses } = geometry!;

    const toastCenterX = toastBox.x + toastBox.width / 2;
    expect(toastCenterX, 'toast must sit in right corner, not horizontal center').toBeGreaterThan(1200 * 0.65);
    expect(toastBox.x + toastBox.width, 'toast right edge near right viewport edge').toBeGreaterThan(1200 - 48);
    expect(toastBox.y, 'toast clears h-12 title bar').toBeGreaterThanOrEqual(48);
    expect(toastBox.y + toastBox.height, 'toast sits in top corner, not bottom-32').toBeLessThan(400);

    expect(rectsOverlap(toastBox, meetingBox), 'toast must not overlap MeetingBar').toBe(false);
    if (pendingBtnBox) {
      expect(rectsOverlap(toastBox, pendingBtnBox), 'toast must not overlap top banner action button').toBe(false);
    }
    expect({ toastSelfHit, meetingSelfHit }).toEqual({ toastSelfHit: true, meetingSelfHit: true });

    expect(containerClasses).not.toContain('left-1/2');
    expect(containerClasses).not.toContain('-translate-x-1/2');
    expect(containerClasses).not.toContain('bottom-32');
    expect(containerClasses).toContain('right-4');
    expect(containerClasses).toContain('top-14');

    await expect(toastAlert).toBeHidden({ timeout: 6_000 });
  });

  test('System notification denied env fault renders as once-dismissible status bar + Settings red dot, never a Toast; meeting reminder uses separate slot', async ({ page, request }) => {
    await installSimulatedTauriUncDenied(page);
    await routeUpcomingMeeting(page, '季度复盘会');
    await bootApp(page);
    const token = await readWebToken(page);

    await emitNotification(request, token, {
      id: 'e2e-meeting-denied-1',
      title: '「季度复盘会」快开始了',
      body: '要记这场会吗？打开 Neo，在输入框上方点「记这场会」。',
      sessionId: '',
      urgent: true,
    });

    const statusBar = page.getByTestId('notification-env-status-bar');
    const settingsDot = page.getByTestId('sidebar-settings-denied-dot');

    await page.waitForTimeout(500);
    await maybeCapture(page, 'env-fault-and-meeting-slot');

    await expect(page.getByRole('alert').filter({ hasText: '系统通知已被关闭' })).toHaveCount(0);

    await expect(statusBar).toBeVisible({ timeout: 5_000 });
    await expect(statusBar).toContainText('系统通知已被关闭');
    await expect(statusBar.getByRole('button', { name: '去开启' })).toBeVisible();
    await expect(settingsDot).toBeVisible({ timeout: 5_000 });

    await page.getByRole('button', { name: '用户菜单' }).click();
    await expect(page.getByTestId('settings-menu-denied-dot')).toBeVisible({ timeout: 3_000 });
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('toast-container')).toHaveCount(0);
    const meetingSlot = page.getByTestId('meeting-reminder-slot');
    await expect(meetingSlot).toBeVisible({ timeout: 5_000 });
    await expect(meetingSlot).toContainText('季度复盘会');
    const slotBox = await meetingSlot.boundingBox();
    const statusBox = await statusBar.boundingBox();
    const meetingBarBox = await page.getByTestId('meeting-upcoming').boundingBox();
    expect(slotBox && statusBox && meetingBarBox).toBeTruthy();
    expect(rectsOverlap(slotBox!, statusBox!), 'meeting slot must not overlap status bar').toBe(false);
    expect(rectsOverlap(slotBox!, meetingBarBox!), 'meeting slot must not overlap MeetingBar').toBe(false);

    await statusBar.getByRole('button', { name: '关闭' }).click();
    await expect(statusBar).toBeHidden();
    await expect(settingsDot).toBeVisible();

    await emitNotification(request, token, {
      id: 'e2e-task-denied-2',
      title: '任务完成 - 日报',
      body: '日报已生成',
      sessionId: 'sess-e2e-daily',
    });
    await page.waitForTimeout(400);
    await expect(statusBar).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: '系统通知已被关闭' })).toHaveCount(0);
    await expect(settingsDot).toBeVisible();

    await page.reload();
    await expect(page.locator('.h-screen')).toBeVisible({ timeout: 20_000 });
    await dismissOverlays(page);
    await page.waitForTimeout(500);
    await expect(settingsDot).toBeVisible({ timeout: 5_000 });
    await expect(statusBar).toHaveCount(0);

    const tokenAfterReload = await readWebToken(page);
    await emitNotification(request, tokenAfterReload, {
      id: 'e2e-task-denied-3',
      title: '任务失败 - 周报',
      body: '周报生成失败',
      sessionId: 'sess-e2e-weekly',
      urgent: true,
      failure: true,
    });
    await page.waitForTimeout(400);
    await expect(statusBar).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: '系统通知已被关闭' })).toHaveCount(0);
    await expect(settingsDot).toBeVisible();
  });

  test('Policy B in-app return summary appears once on return and clears after being seen', async ({ page, request }) => {
    await page.addInitScript(() => {
      localStorage.setItem('code-agent-language', 'zh');
      localStorage.setItem('code-agent-theme', 'dark');
      (window as unknown as Record<string, unknown>).__E2E_FOCUSED__ = true;
      Object.defineProperty(document, 'hasFocus', {
        configurable: true,
        value: () => Boolean((window as unknown as Record<string, unknown>).__E2E_FOCUSED__),
      });
    });
    await bootApp(page);
    const token = await readWebToken(page);

    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__E2E_FOCUSED__ = false;
      window.dispatchEvent(new Event('blur'));
    });

    for (const i of [1, 2, 3]) {
      await emitNotification(request, token, {
        id: `e2e-missed-${i}`,
        title: '有操作等你确认',
        body: `等待审批 #${i}`,
        sessionId: 'sess-e2e-away',
        urgent: true,
        dedupeKey: `e2e-perm-${i}`,
      });
    }
    await page.waitForTimeout(400);
    await expect(page.getByRole('alert').filter({ hasText: '3' })).toHaveCount(0);

    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__E2E_FOCUSED__ = true;
      window.dispatchEvent(new Event('focus'));
    });

    const summaryToast = page.getByRole('alert').filter({ hasText: '3' }).first();
    await expect(summaryToast).toBeVisible({ timeout: 5_000 });
    await maybeCapture(page, 'return-summary-once');

    await expect(summaryToast).toBeHidden({ timeout: 6_000 });

    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__E2E_FOCUSED__ = false;
      window.dispatchEvent(new Event('blur'));
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__E2E_FOCUSED__ = true;
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(600);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('960x640 minimum window (collapsed sidebar): MeetingReminderSlot and Toast clear stacked top banners and never occlude ChatInput', async ({ page, request }) => {
    await installSimulatedTauriUncDenied(page);
    await routeUpcomingMeeting(page, '极简窗周会');
    await page.setViewportSize({ width: 960, height: 640 });
    await page.goto('/');
    await expect(page.locator('.h-screen')).toBeVisible({ timeout: 20_000 });
    await dismissOverlays(page);
    await page.waitForTimeout(800);
    const token = await readWebToken(page);

    // Trigger both UNC-denied env status bar + meeting reminder slot, then trigger a short-feedback toast
    // while both NotificationEnvStatusBar and ModelSetupPendingBanner are mounted.
    await emitNotification(request, token, {
      id: 'e2e-960-meeting',
      title: '「极简窗周会」快开始了',
      body: '要记这场会吗？',
      sessionId: '',
      urgent: true,
    });
    await expect(page.getByTestId('notification-env-status-bar')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('meeting-reminder-slot')).toBeVisible({ timeout: 5_000 });

    await emitNotification(request, token, {
      id: 'e2e-960-toast',
      title: '任务失败 - 导出',
      body: '请稍后重试',
      sessionId: 'sess-e2e-960',
      urgent: true,
      failure: true,
    });
    const toastAlert = page.getByRole('alert').filter({ hasText: '请稍后重试' }).first();
    await expect(toastAlert).toBeVisible({ timeout: 5_000 });

    const geom = await page.evaluate(() => {
      const slot = document.querySelector('[data-testid="meeting-reminder-slot"]') as HTMLElement | null;
      const toastEl = document.querySelector('[data-testid="toast-container"] [role="alert"]') as HTMLElement | null;
      const statusBar = document.querySelector('[data-testid="notification-env-status-bar"]') as HTMLElement | null;
      const composer = document.querySelector('.composer-elevated') as HTMLElement | null;
      const chatInput = document.querySelector('[data-chat-input], [data-testid="chat-composer-textarea"]') as HTMLElement | null;
      const pendingBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '去接入') as HTMLElement | undefined;
      const turnOnBtn = statusBar?.querySelector('button') as HTMLElement | null;
      if (!slot || !toastEl || !statusBar || !composer || !chatInput) return null;
      const toBox = (el: HTMLElement) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const ir = chatInput.getBoundingClientRect();
      const inputHit = document.elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2);
      return {
        slotAnchor: slot.getAttribute('data-anchor'),
        slotBox: toBox(slot),
        toastBox: toBox(toastEl),
        statusBarBox: toBox(statusBar),
        composerBox: toBox(composer),
        pendingBtnBox: pendingBtn ? toBox(pendingBtn) : null,
        turnOnBtnBox: turnOnBtn ? toBox(turnOnBtn) : null,
        chatInputSelfHit: Boolean(inputHit && (chatInput.contains(inputHit) || composer.contains(inputHit))),
      };
    });

    expect(geom, '960x640 geometry snapshot').not.toBeNull();
    expect(rectsOverlap(geom!.slotBox, geom!.composerBox), 'MeetingReminderSlot must not overlap composer').toBe(false);
    expect(rectsOverlap(geom!.slotBox, geom!.toastBox), 'MeetingReminderSlot must not overlap Toast').toBe(false);
    expect(rectsOverlap(geom!.slotBox, geom!.statusBarBox), 'MeetingReminderSlot must not overlap env status bar').toBe(false);
    expect(rectsOverlap(geom!.toastBox, geom!.composerBox), 'Toast must not overlap composer').toBe(false);
    expect(rectsOverlap(geom!.toastBox, geom!.statusBarBox), 'Toast must not overlap env status bar').toBe(false);
    if (geom!.pendingBtnBox) {
      expect(rectsOverlap(geom!.toastBox, geom!.pendingBtnBox), 'Toast must not overlap 去接入 button').toBe(false);
      expect(rectsOverlap(geom!.slotBox, geom!.pendingBtnBox), 'MeetingReminderSlot must not overlap 去接入 button').toBe(false);
    }
    if (geom!.turnOnBtnBox) {
      expect(rectsOverlap(geom!.toastBox, geom!.turnOnBtnBox), 'Toast must not overlap 去开启 button').toBe(false);
    }
    expect(geom!.chatInputSelfHit, 'ChatInput must remain directly hit-testable').toBe(true);
  });
});

/** Overlap of every open notice with every line of message text, measured on the text itself and not its box. */
async function coveredMessageText(page: Page): Promise<{ lines: number; covered: string[] }> {
  return page.evaluate(() => {
    const alerts = [...document.querySelectorAll('[role="alert"]')].map((el) => el.getBoundingClientRect());
    const covered: string[] = [];
    let lines = 0;
    const view = document.querySelector('[data-testid="virtuoso-scroller"]')?.getBoundingClientRect();
    if (!view) return { lines, covered };
    for (const turn of document.querySelectorAll('[data-trace-turn-id]')) {
      const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent?.trim();
        if (!text) continue;
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        for (const line of range.getClientRects()) {
          // Text scrolled out of the list is cut off there, so only its visible part can be covered.
          const top = Math.max(line.top, view.top);
          const bottom = Math.min(line.bottom, view.bottom);
          if (line.width === 0 || bottom <= top) continue;
          lines += 1;
          for (const alert of alerts) {
            const width = Math.min(line.right, alert.right) - Math.max(line.left, alert.left);
            const height = Math.min(bottom, alert.bottom) - Math.max(top, alert.top);
            if (width > 0 && height > 0) covered.push(`${text} ${Math.round(width)}x${Math.round(height)}`);
          }
        }
      }
    }
    return { lines, covered };
  });
}

test.describe('Time-limit notice keeps the conversation readable', () => {
  // The whole suite shares one server, so conversations left here would show up in the specs that run next.
  const created: Array<{ id: string; headers: Record<string, string> }> = [];
  test.afterAll(async ({ request }) => {
    for (const { id, headers } of created.splice(0)) {
      const removed = await request.delete(`/api/sessions/${id}`, { headers });
      expect(removed.ok(), `DELETE /api/sessions/${id} failed: ${removed.status()}`).toBe(true);
    }
  });

  for (const copy of [{
    language: 'zh',
    question: '项目文档的备份和照片整理现在都还在后台运行吗？',
    otherQuestion: '请把这周的项目周报总结成三点，发给我看看。',
    rerun: '重新运行',
    wrongSession: '请回到原来的会话再点重新运行。',
    rerunPrompt: '刚才那个因运行太久被停止的后台任务，请帮我在后台重新运行一次。',
  }, {
    language: 'en',
    question: 'Are the document backup and photo sorting still running?',
    otherQuestion: 'Summarize this week\u2019s project report in three points.',
    rerun: 'Re-run',
    wrongSession: 'Go back to the original conversation and click Re-run again.',
    rerunPrompt: 'The background task that was just stopped for running too long: please run it again in the background.',
  }]) {
    const { language, question, otherQuestion } = copy;
    test(`${language}: 1440x900, after 11 seconds, in another conversation and on return`, async ({ page, request }) => {
      await page.addInitScript(() => localStorage.setItem('code-agent-theme', 'light'));
      // The settings response decides the language, so change it only for this page and not on the shared server.
      await page.route('**/api/domain/settings/get', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        body.data = { ...body.data, ui: { ...body.data?.ui, language } };
        await route.fulfill({ response, json: body });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      const headers = { Authorization: `Bearer ${await fetchWebToken(request)}` };
      const ids: string[] = [];
      for (const content of [question, otherQuestion]) {
        const response = await request.post('/api/sessions', { data: { title: content.slice(0, 12) }, headers });
        expect(response.ok(), await response.text()).toBe(true);
        const id = (await response.json()).data.id as string;
        created.push({ id, headers });
        const seeded = await request.post('/api/dev/seed-messages', {
          data: { sessionId: id, messages: [{ id: `${id}-question`, role: 'user', content, timestamp: Date.now() }] },
          headers,
        });
        expect(seeded.ok(), await seeded.text()).toBe(true);
        ids.push(id);
      }
      const [original, other] = ids;
      let delivered = false;
      await page.route('**/api/domain/backgroundTasks/drainNotifications', async (route) => {
        const mine = !delivered && (route.request().postData() ?? '').includes(original);
        delivered ||= mine;
        await route.fulfill({ json: { success: true, data: mine ? [{
          id: 'event', taskId: 'shell:backup', sessionId: original, type: 'task_failed', title: 'backup', message: '',
          createdAt: Date.now(), payload: { reason: 'timeout', maxRuntimeMs: 1_800_000 },
        }] : [] } });
      });
      const runs: Array<{ sessionId?: string; prompt?: string }> = [];
      await page.route('**/api/run', async (route) => {
        runs.push(route.request().postDataJSON());
        await route.fulfill({ contentType: 'text/event-stream', body: '' });
      });
      await page.goto('/');
      const skip = page.getByRole('button', { name: /跳过，稍后在设置里配置|Skip for now, set up later/ });
      await skip.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      if (await skip.isVisible().catch(() => false)) await skip.click();

      const open = async (id: string, text: string) => {
        await page.locator(`[data-session-id="${id}"]`).first().click();
        await expect(page.locator('[data-trace-turn-id]').getByText(text)).toBeVisible({ timeout: 15_000 });
      };
      const rerun = page.getByRole('alert').getByRole('button', { name: copy.rerun, exact: true });
      const readable = async (where: string) => {
        await expect(rerun).toHaveCount(1);
        await expect(rerun).toBeInViewport();
        const { lines, covered } = await coveredMessageText(page);
        expect(lines, `${where}: message text on screen`).toBeGreaterThan(0);
        expect(covered, where).toEqual([]);
        await maybeCapture(page, `notice-${language}-${where}`);
      };

      await open(original, question);
      await expect(rerun).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(11_000);
      await readable('late');

      await open(other, otherQuestion);
      await readable('other');
      await rerun.click();
      await expect(page.getByText(copy.wrongSession)).toBeVisible();
      await readable('hint');
      expect(runs).toEqual([]);

      await open(original, question);
      await readable('return');
      await rerun.click();
      await expect(rerun).toHaveCount(0);
      await expect.poll(() => runs.length).toBe(1);
      await page.waitForTimeout(1_000);
      expect(runs.map(({ sessionId, prompt }) => ({ sessionId, prompt }))).toEqual([
        { sessionId: original, prompt: copy.rerunPrompt },
      ]);
    });
  }
});
