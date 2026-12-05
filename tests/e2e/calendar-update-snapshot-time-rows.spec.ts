import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import type { AgentEvent } from '../../src/shared/contract';

// N-FIX-CALENDAR-UPDATE-CARD-SNAPSHOT-TIME-ROWS：calendar_update_event 只改地点时，
// 宿主查出来写入 calendarApprovalSnapshotFields 的旧 start_ms / end_ms 不在查看态渲染为字段行，
// 避免把原时间读成新时间；日历名、标题与新地点照常显示。

type RendererAgentEvent = AgentEvent & { sessionId?: string };

test.setTimeout(90_000);
test.use({ viewport: { width: 1440, height: 900 } });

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
  expect(updated.ok(), `PUT /api/settings failed: ${updated.status()} ${await updated.text()}`).toBe(true);
}

async function clearSessions(request: APIRequestContext, token: string): Promise<void> {
  const list = await request.get('/api/sessions', { headers: { Authorization: `Bearer ${token}` } });
  expect(list.ok(), `GET /api/sessions failed: ${list.status()}`).toBe(true);
  const body = (await list.json()) as { data?: Array<{ id?: string }> };
  for (const session of body.data ?? []) {
    if (typeof session.id !== 'string') continue;
    const removed = await request.delete(`/api/sessions/${session.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(removed.ok(), `DELETE /api/sessions/${session.id} failed: ${removed.status()}`).toBe(true);
  }
}

async function dismissOnboarding(
  page: Page,
  dialogTitle: string,
  skipLabel: string,
  closeLabels: readonly string[],
): Promise<void> {
  const onboarding = page.getByRole('dialog', { name: dialogTitle });
  await onboarding.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  if (await onboarding.isVisible().catch(() => false)) {
    await onboarding.getByRole('button', { name: skipLabel }).click();
  }
  for (const label of closeLabels) {
    const btn = page.getByRole('button', { name: label });
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
}

async function createCleanSession(page: Page): Promise<string> {
  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();
  const activeSession = page.locator('[data-current-session-id]').first();
  await expect(activeSession).toBeVisible({ timeout: 15_000 });
  const sessionId = await activeSession.getAttribute('data-current-session-id');
  expect(sessionId, 'active session id missing').toBeTruthy();
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });
  return sessionId!;
}

const SNAPSHOT_START_MS = new Date(2026, 7, 26, 9, 0, 0, 0).getTime();
const SNAPSHOT_END_MS = new Date(2026, 7, 26, 9, 30, 0, 0).getTime();
const INTERNAL_EVENT_UID = 'cal-event-uid-9f3c2a';

const COPY = {
  zh: {
    onboardingTitle: '初始化 Neo',
    skipButton: '跳过，稍后在设置里配置',
    closeLabels: ['返回应用', '关闭'],
    progress: '正在把「周度产品评审」的会议地点改到五楼 502 会议室。',
    calendarName: '工作',
    eventTitle: '周度产品评审',
    newLocation: '五楼 502 会议室',
    expectedCardTitle: '更新日历事件',
    expectedQuestion: '更新日历事件「周度产品评审」？',
    startLabel: '开始',
    endLabel: '结束',
  },
  en: {
    onboardingTitle: 'Set up Neo',
    skipButton: 'Skip for now, set up later in Settings',
    closeLabels: ['Back to app', 'Close', '返回应用', '关闭'],
    progress: 'Updating the location of “Weekly product review” to Room 502, 5F.',
    calendarName: 'Work',
    eventTitle: 'Weekly product review',
    newLocation: 'Room 502, 5F',
    expectedCardTitle: 'Update calendar event',
    expectedQuestion: 'Update calendar event “Weekly product review”?',
    startLabel: 'Start',
    endLabel: 'End',
  },
} as const;

for (const language of ['zh', 'en'] as const) {
  const copy = COPY[language];
  test(`日历只改地点审批卡不渲染快照时间行 · ${language}`, async ({ page, request }, testInfo) => {
    const token = await acquireToken(request);
    await switchUiLanguage(request, token, language);
    await clearSessions(request, token);
    await page.goto('/');
    await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
    await dismissOnboarding(page, copy.onboardingTitle, copy.skipButton, copy.closeLabels);

    const sessionId = await createCleanSession(page);
    const turnId = `calendar-update-loc-${language}-${Date.now()}`;

    await emitAgentEvents(request, token, [
      { type: 'turn_start', sessionId, data: { turnId } },
      { type: 'stream_chunk', sessionId, data: { turnId, content: copy.progress } },
      {
        type: 'permission_request',
        sessionId: 'global',
        data: {
          id: `calendar-update-loc-req-${language}-${Date.now()}`,
          sessionId,
          forceConfirm: true,
          type: 'file_write',
          tool: 'calendar_update_event',
          details: {
            calendar: copy.calendarName,
            event_uid: INTERNAL_EVENT_UID,
            location: copy.newLocation,
            title: copy.eventTitle,
            start_ms: SNAPSHOT_START_MS,
            end_ms: SNAPSHOT_END_MS,
            calendarApprovalSnapshotFields: ['title', 'start_ms', 'end_ms'],
          },
          boundary: {
            id: 'connector.external_write',
            connectorName: '日历',
            connectorNameEn: 'Calendar',
          },
          timestamp: Date.now(),
        },
      },
    ]);

    const permissionCard = page.getByTestId('permission-card');
    await expect(permissionCard).toBeVisible({ timeout: 15_000 });
    await expect(permissionCard).toContainText(copy.expectedCardTitle);
    await expect(permissionCard).toContainText(copy.expectedQuestion);

    const fieldsView = permissionCard.getByTestId('writeback-fields-view');
    await expect(fieldsView).toBeVisible({ timeout: 15_000 });
    await expect(fieldsView.getByTestId('writeback-view-calendar')).toHaveText(copy.calendarName);
    await expect(fieldsView.getByTestId('writeback-view-title')).toHaveText(copy.eventTitle);
    await expect(fieldsView.getByTestId('writeback-view-location')).toHaveText(copy.newLocation);
    await expect(fieldsView.getByTestId('writeback-view-start_ms')).toHaveCount(0);
    await expect(fieldsView.getByTestId('writeback-view-end_ms')).toHaveCount(0);
    await expect(fieldsView.getByTestId('writeback-view-event_uid')).toHaveCount(0);
    await expect(fieldsView).not.toContainText(copy.startLabel);
    await expect(fieldsView).not.toContainText(copy.endLabel);
    await expect(fieldsView).not.toContainText('09:00');
    await expect(fieldsView).not.toContainText('09:30');
    await expect(permissionCard).not.toContainText(INTERNAL_EVENT_UID);
    await expect(permissionCard).not.toContainText('calendar_update_event');

    const startCount = await fieldsView.getByTestId('writeback-view-start_ms').count();
    const endCount = await fieldsView.getByTestId('writeback-view-end_ms').count();
    const fieldsText = await fieldsView.textContent();
    console.log(
      `[calendar-update-snapshot-time-rows] ${language} start_ms=${startCount} end_ms=${endCount} fields=${JSON.stringify(fieldsText)}`,
    );

    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
    const fileName = `calendar-update-location-only-${language}.png`;
    const shotPath = process.env.CALENDAR_UPDATE_SHOT_DIR
      ? path.join(process.env.CALENDAR_UPDATE_SHOT_DIR, fileName)
      : testInfo.outputPath(fileName);
    await page.screenshot({
      path: shotPath,
      animations: 'disabled',
      fullPage: true,
    });
  });
}
