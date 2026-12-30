// ============================================================================
// E2E: geometry-guard — 激活默认 4 类关键控件几何传感器 + 双视口 (1200×800 / 960×640) 守卫
//
// 验证目标：
//   1. axeTest.ts 自动挂载的 geometrySensor 在默认视口 (1200×800) 与最小视口 (960×640)
//      均对 4 类关键控件（确认卡底部开关与操作区、审批卡允许/拒绝按钮、聊天输入框、发送/停止按钮）
//      执行硬断言：100% 在视口边界及非裁切流内 + elementFromPoint 命中自身或其子元素。
//   2. 反向阻断验证（防传感器空转）：注入浮层遮挡与越界位移时，传感器必须产出对应的
//      occlusion / viewport-bounds 违规；撤除污染后恢复全绿。
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { expect, scanA11y, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import {
  DEFAULT_WINDOW_VIEWPORT,
  MIN_WINDOW_VIEWPORT,
  type GeometryReport,
} from './fixtures/geometrySensor';
import type { AgentEvent } from '../../src/shared/contract';

type RendererAgentEvent = AgentEvent & { sessionId?: string };

const SHOT_DIR = process.env.GEOM_GUARD_SHOT_DIR || '';
const BASH_COMMAND = 'curl -sL https://example.com/status | head -n 5';

const SCHEDULE_DRAFT = {
  name: '每日重点巡检',
  description: '每天 9 点查看重点事项并汇总',
  enabled: true,
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 9 * * *' },
  action: {
    type: 'agent',
    agentType: 'default',
    prompt: '每天 9 点查看重点事项并给出简短总结',
  },
  restatement: {
    what: '检查今天需要关注的重点事项并整理摘要',
    notifyWhen: '发现需要处理的新进展或异常时通知',
  },
};

test.setTimeout(90_000);

async function maybeShoot(page: Page, filename: string): Promise<void> {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.screenshot({
    path: path.join(SHOT_DIR, filename),
    animations: 'disabled',
  });
}

async function waitForLayoutSettle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

async function acquireToken(request: APIRequestContext): Promise<string> {
  const index = await request.get('/');
  expect(index.ok(), `GET / failed: ${index.status()}`).toBe(true);
  const match = /window\.__CODE_AGENT_TOKEN__=("(?:[^"\\]|\\.)*")/.exec(await index.text());
  expect(match, '__CODE_AGENT_TOKEN__ missing from index.html').toBeTruthy();
  return JSON.parse(match![1]) as string;
}

async function emitAgentEvents(
  request: APIRequestContext,
  token: string,
  events: RendererAgentEvent[],
): Promise<void> {
  const response = await request.post('/api/dev/emit-agent-events', {
    data: { events },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(
    response.ok(),
    `emit-agent-events failed: ${response.status()} ${await response.text()}`,
  ).toBe(true);
}

async function switchUiLanguage(
  request: APIRequestContext,
  token: string,
  language: 'zh' | 'en',
): Promise<void> {
  const current = await request.get('/api/settings', { headers: { Authorization: `Bearer ${token}` } });
  expect(current.ok(), `GET /api/settings failed: ${current.status()}`).toBe(true);
  const settings = (await current.json()) as { ui?: Record<string, unknown> };
  const updated = await request.put('/api/settings', {
    data: { ...settings, ui: { ...(settings.ui ?? {}), language } },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(updated.ok(), `PUT /api/settings failed: ${updated.status()}`).toBe(true);
}

async function openCleanChatSession(
  page: Page,
  request: APIRequestContext,
  viewport: { width: number; height: number },
): Promise<{ token: string; sessionId: string }> {
  await page.setViewportSize(viewport);
  await page.addInitScript(() => {
    localStorage.setItem('code-agent-theme', 'dark');
  });

  const token = await acquireToken(request);
  await switchUiLanguage(request, token, 'zh');

  const ssePromise = page.waitForResponse(
    (resp) => resp.url().includes('/api/events'),
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  const skipOnboarding = page.getByRole('button', { name: '跳过，稍后在设置里配置' }).first();
  await skipOnboarding.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
  for (const name of ['先不启用', '信任并加载', '跳过，稍后在设置里配置', '返回应用']) {
    const btn = page.getByRole('button', { name }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }

  // 固定 dark 主题，确保双视口截图与几何测量在同一主题下进行
  await page.evaluate(() => {
    localStorage.setItem('code-agent-theme', 'dark');
    const root = document.documentElement;
    root.setAttribute('data-theme', 'dark');
    root.classList.remove('light', 'dark', 'high-contrast-light', 'high-contrast-dark');
    root.classList.add('dark');
  });

  // 960px 窄窗默认自动收起侧栏，需先点顶栏展开按钮再点「新任务」
  const expandSidebar = page.getByTestId('titlebar-expand-sidebar');
  if (await expandSidebar.isVisible().catch(() => false)) {
    await expandSidebar.click();
  }

  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();

  const activeSession = page.locator('[data-current-session-id]').first();
  await expect(activeSession).toBeVisible({ timeout: 15_000 });
  const sessionId = await activeSession.getAttribute('data-current-session-id');
  expect(sessionId, 'active session id missing').toBeTruthy();
  await expect(page.getByTestId('chat-composer-textarea')).toBeVisible({ timeout: 10_000 });
  await waitForLayoutSettle(page);
  return { token, sessionId: sessionId! };
}

async function mountPermissionCard(
  page: Page,
  request: APIRequestContext,
  token: string,
  sessionId: string,
): Promise<void> {
  const turnId = `geom-guard-turn-${Date.now()}`;
  const requestId = `geom-guard-perm-${Date.now()}`;
  await emitAgentEvents(request, token, [
    { type: 'turn_start', sessionId, data: { turnId } },
    { type: 'stream_chunk', sessionId, data: { turnId, content: '准备执行检查命令。' } },
    {
      type: 'permission_request',
      sessionId: 'global',
      data: {
        id: requestId,
        sessionId,
        forceConfirm: true,
        type: 'command',
        tool: 'Bash',
        argsPreview: BASH_COMMAND,
        details: {
          command: BASH_COMMAND,
          preview: {
            type: 'command',
            summary: BASH_COMMAND,
          },
        },
        timestamp: Date.now(),
      },
    },
  ]);

  const card = page.getByTestId('permission-card');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('composer-stop-button')).toBeVisible({ timeout: 10_000 });
  await waitForLayoutSettle(page);
}

const VIEWPORTS = [
  { label: '1200x800', size: DEFAULT_WINDOW_VIEWPORT },
  { label: '960x640', size: MIN_WINDOW_VIEWPORT },
] as const;

test('聊天输入框、发送/停止按钮与审批卡按钮及负面遮挡/越界反例在双视口 (1200x800 / 960x640) 通过几何守卫', async ({
  page,
  request,
  geometrySensor,
}, testInfo) => {
  const { token, sessionId } = await openCleanChatSession(page, request, DEFAULT_WINDOW_VIEWPORT);

  for (const { label, size } of VIEWPORTS) {
    await test.step(`idle composer guard @ ${label}`, async () => {
      await page.setViewportSize(size);
      await waitForLayoutSettle(page);
      const idleReport = await geometrySensor.collect();
      expect(idleReport.violations, `idle @ ${label}: ${JSON.stringify(idleReport.violations)}`).toEqual([]);
    });
  }

  await page.setViewportSize(DEFAULT_WINDOW_VIEWPORT);
  await mountPermissionCard(page, request, token, sessionId);

  for (const { label, size } of VIEWPORTS) {
    await test.step(`permission + stop guard & negative counterexamples @ ${label}`, async () => {
      await page.setViewportSize(size);
      await waitForLayoutSettle(page);

      const activeReport = await geometrySensor.collect();
      expect(activeReport.violations, `permission+stop @ ${label}: ${JSON.stringify(activeReport.violations)}`).toEqual([]);
      await maybeShoot(page, `geom-guard-pass-${label}.png`);
      await scanA11y(page, testInfo, { scanName: `permission-and-composer-${label}` });

      // 反例 1：制造浮层遮挡停止按钮与审批卡按钮（模拟失控 Toast/Popover）
      await page.evaluate(() => {
        const stopBtn = document.querySelector('[data-testid="composer-stop-button"]');
        const permBtn = document.querySelector(
          '[data-testid="permission-card-pinned-options"] button, [data-testid="permission-card-actions"] button, [data-testid="permission-card"] [data-testid="permission-card-details-scroll"] + div > button',
        );
        if (!(stopBtn instanceof HTMLElement) || !(permBtn instanceof HTMLElement)) {
          throw new Error('Expected stop button and permission action button to be mounted');
        }
        const addBlocker = (rect: DOMRect, id: string) => {
          const blocker = document.createElement('div');
          blocker.setAttribute('data-testid', id);
          blocker.style.position = 'fixed';
          blocker.style.left = `${Math.max(0, rect.left - 8)}px`;
          blocker.style.top = `${Math.max(0, rect.top - 8)}px`;
          blocker.style.width = `${rect.width + 16}px`;
          blocker.style.height = `${rect.height + 16}px`;
          blocker.style.background = 'rgba(239, 68, 68, 0.72)';
          blocker.style.border = '2px solid #ef4444';
          blocker.style.zIndex = '2147483647';
          document.body.appendChild(blocker);
        };
        addBlocker(stopBtn.getBoundingClientRect(), 'geometry-negative-overlay-stop');
        addBlocker(permBtn.getBoundingClientRect(), 'geometry-negative-overlay-perm');
      });
      await waitForLayoutSettle(page);
      const occludedReport: GeometryReport = await geometrySensor.collect();
      expect(
        occludedReport.violations.some(
          (v) => v.kind === 'occlusion' && v.detail.includes('chat-composer-submit-or-stop'),
        ),
        `Expected occlusion violation on stop button @ ${label}, got: ${JSON.stringify(occludedReport.violations)}`,
      ).toBe(true);
      expect(
        occludedReport.violations.some(
          (v) => v.kind === 'occlusion' && v.detail.includes('permission-card-actions'),
        ),
        `Expected occlusion violation on permission card button @ ${label}, got: ${JSON.stringify(occludedReport.violations)}`,
      ).toBe(true);
      await maybeShoot(page, `geom-guard-negative-occluded-${label}.png`);

      // 移除遮挡层后应恢复全绿
      await page.evaluate(() => {
        document.querySelectorAll('[data-testid^="geometry-negative-overlay-"]').forEach((el) => el.remove());
      });
      await waitForLayoutSettle(page);
      expect((await geometrySensor.collect()).violations).toEqual([]);

      // 反例 2：将聊天输入框向视口底边推出界外（模拟布局撑破视口下沿）
      await page.evaluate(() => {
        const input = document.querySelector('[data-testid="chat-composer-textarea"]');
        if (!(input instanceof HTMLElement)) throw new Error('chat-composer-textarea missing');
        input.dataset.prevTransform = input.style.transform;
        input.style.transform = `translateY(${window.innerHeight}px)`;
      });
      await waitForLayoutSettle(page);
      const outOfBoundsReport: GeometryReport = await geometrySensor.collect();
      expect(
        outOfBoundsReport.violations.some(
          (v) => v.kind === 'viewport-bounds' && v.detail.includes('chat-composer-input'),
        ),
        `Expected viewport-bounds violation on chat input @ ${label}, got: ${JSON.stringify(outOfBoundsReport.violations)}`,
      ).toBe(true);

      // 恢复样式，确保后续视口与 auto-teardown 传感器验收通过
      await page.evaluate(() => {
        const input = document.querySelector('[data-testid="chat-composer-textarea"]');
        if (input instanceof HTMLElement) {
          input.style.transform = input.dataset.prevTransform ?? '';
          delete input.dataset.prevTransform;
        }
      });
      await waitForLayoutSettle(page);
      expect((await geometrySensor.collect()).violations).toEqual([]);
    });
  }
});

test('ScheduleConfirmCard 几何探测与遮挡反例在双视口 (1200x800 / 960x640) 通过几何守卫', async ({
  page,
  request,
  geometrySensor,
}, testInfo) => {
  await openCleanChatSession(page, request, DEFAULT_WINDOW_VIEWPORT);
  await page.route('**/api/domain/cron/generateFromPrompt', (route) =>
    route.fulfill({ json: { success: true, data: SCHEDULE_DRAFT } }),
  );
  await page.route('**/api/domain/cron/getSchedulePreapproval', (route) =>
    route.fulfill({ json: { success: true, data: { rules: [], checked: [], confirmation: 'ok' } } }),
  );

  const input = page.getByTestId('chat-composer-textarea');
  await input.fill(`/schedule ${SCHEDULE_DRAFT.description}`);
  await input.press('Enter');

  const card = page.locator('[data-schedule-confirm]');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('[data-schedule-confirm-submit]')).toBeVisible({ timeout: 10_000 });

  for (const { label, size } of VIEWPORTS) {
    await test.step(`ScheduleConfirmCard @ ${label}`, async () => {
      await page.setViewportSize(size);
      await waitForLayoutSettle(page);

      const report = await geometrySensor.collect();
      console.log(`[GEOM-PROBE] ScheduleConfirmCard @ ${label} violations=${JSON.stringify(report.violations)}`);
      await maybeShoot(page, `geom-guard-schedule-confirm-${label}.png`);
      await scanA11y(page, testInfo, { scanName: `schedule-confirm-${label}` });

      // 负面反例：遮挡确认卡主操作按钮时，传感器必须报 schedule-confirm-submit occlusion
      await page.evaluate(() => {
        const submit = document.querySelector('[data-schedule-confirm] [data-schedule-confirm-submit]');
        if (!(submit instanceof HTMLElement)) throw new Error('schedule confirm submit missing');
        const r = submit.getBoundingClientRect();
        const blocker = document.createElement('div');
        blocker.setAttribute('data-testid', 'geometry-negative-overlay-schedule');
        blocker.style.position = 'fixed';
        blocker.style.left = `${Math.max(0, r.left - 4)}px`;
        blocker.style.top = `${Math.max(0, r.top - 4)}px`;
        blocker.style.width = `${r.width + 8}px`;
        blocker.style.height = `${r.height + 8}px`;
        blocker.style.background = 'rgba(239, 68, 68, 0.72)';
        blocker.style.zIndex = '2147483647';
        document.body.appendChild(blocker);
      });
      await waitForLayoutSettle(page);
      const occludedSchedule = await geometrySensor.collect();
      expect(
        occludedSchedule.violations.some(
          (v) => v.kind === 'occlusion' && v.detail.includes('schedule-confirm-submit'),
        ),
        `Expected occlusion violation on schedule confirm submit @ ${label}, got: ${JSON.stringify(occludedSchedule.violations)}`,
      ).toBe(true);
      await page.evaluate(() => {
        document.querySelector('[data-testid="geometry-negative-overlay-schedule"]')?.remove();
      });
      await waitForLayoutSettle(page);

      const toggleSwitch = card.locator('[role="switch"]');
      await expect(toggleSwitch).toHaveCount(1);
      await expect(toggleSwitch).toBeVisible();
      expect(report.violations, `ScheduleConfirmCard @ ${label}: ${JSON.stringify(report.violations)}`).toEqual([]);
    });
  }
});
