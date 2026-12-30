import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import type { AgentEvent } from '../../src/shared/contract';

type RendererAgentEvent = AgentEvent & { sessionId?: string };

test.setTimeout(150_000);
test.use({ viewport: { width: 1280, height: 800 } });

// Restore shared E2E webServer UI language to default 'zh' after every test so subsequent
// specs in the shared test:swarm:e2e run never inherit persisted English UI state.
test.afterEach(async ({ request }) => {
  const token = await acquireToken(request);
  await switchUiLanguage(request, token, 'zh');
});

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
  const updated = await request.put('/api/settings', {
    data: { ui: { language } },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(updated.ok(), `PUT /api/settings failed: ${updated.status()}`).toBe(true);
  const body = (await updated.json()) as { success?: boolean; error?: unknown };
  expect(body.success, `PUT /api/settings business failure: ${JSON.stringify(body)}`).toBe(true);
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

async function dismissOnboarding(page: Page, skipLabel: string): Promise<void> {
  const onboarding = page.getByRole('dialog', { name: /初始化 Neo|Set up Neo/i });
  await onboarding.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
  if (await onboarding.isVisible().catch(() => false)) {
    await onboarding.getByRole('button', { name: skipLabel }).click();
  }
}

async function prepareSession(
  page: Page,
  request: APIRequestContext,
  language: 'zh' | 'en',
): Promise<{ token: string; sessionId: string }> {
  const token = await acquireToken(request);
  await switchUiLanguage(request, token, language);
  await clearSessions(request, token);
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissOnboarding(
    page,
    language === 'zh' ? '跳过，稍后在设置里配置' : 'Skip for now, set up later in Settings',
  );
  const backToApp = page.getByRole('button', { name: /返回应用|Back to app/i });
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });
  const activeSession = page.locator('[data-current-session-id]').first();
  let sessionId: string | null = null;
  await expect.poll(async () => {
    const current = await activeSession.getAttribute('data-current-session-id', { timeout: 2_000 }).catch(() => null);
    const settled = current !== null && current === sessionId;
    sessionId = current;
    return settled;
  }, { timeout: 15_000, intervals: [500] }).toBe(true);
  return { token, sessionId: sessionId! };
}

function shotPath(testInfo: { outputPath: (name: string) => string }, fileName: string): string {
  const customDir = process.env.PERM_ALLOWLIST_SHOT_DIR;
  const prefix = process.env.PERM_ALLOWLIST_SHOT_PREFIX ? `${process.env.PERM_ALLOWLIST_SHOT_PREFIX}-` : '';
  if (!customDir) return testInfo.outputPath(`${prefix}${fileName}`);
  fs.mkdirSync(customDir, { recursive: true });
  return path.join(customDir, `${prefix}${fileName}`);
}

async function settleFontsAndFrames(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

const NON_UPLOAD_IMAGE_PATH = '/Users/demo/Pictures/invoices/2026/receipt.png';
const SHORTENED_IMAGE_PATH = '/Users/demo/…/2026/receipt.png';
const LONG_PDF_OUTPUT_PATH = '/Users/demo/Documents/finance/quarterly-reports/archive-2026-section-alpha/final-deliverables-v2/2026/q4-revenue-summary-report.pdf';
const SHORTENED_PDF_PATH = '/Users/demo/…/2026/q4-revenue-summary-report.pdf';
const CALENDAR_UID = 'cal-uid-9f8e7d6c-opaque';

for (const language of ['zh', 'en'] as const) {
  test(`真实 image_analyze + pdf_generate 硬白名单与路径简写/展开核实 · ${language}`, async ({ page, request }, testInfo) => {
    const { token, sessionId } = await prepareSession(page, request, language);
    const turnId = `allowlist-real-${language}-${Date.now()}`;
    const imgReqId = `img-req-${language}-${Date.now()}`;
    const promptValue = language === 'zh' ? '提取发票总金额与开票日期' : 'Extract invoice total and date';

    // 1. 真实 image_analyze（走 kind === 'image_read' 专卡）：非上传/临时路径默认简写 + 点击展开 + 屏蔽 detail
    await emitAgentEvents(request, token, [
      { type: 'turn_start', sessionId, data: { turnId } },
      {
        type: 'stream_chunk',
        sessionId,
        data: {
          turnId,
          content: language === 'zh' ? '准备识别图片并提取关键信息。' : 'Preparing to analyze the image.',
        },
      },
      {
        type: 'permission_request',
        sessionId: 'global',
        data: {
          id: imgReqId,
          sessionId,
          forceConfirm: true,
          type: 'network',
          tool: 'image_analyze',
          details: {
            path: NON_UPLOAD_IMAGE_PATH,
            imagePrompt: promptValue,
            prompt: promptValue,
            detail: 'high',
            preview: {
              type: 'generic',
              summary: '执行工具 image_analyze',
              diff: [
                `path: ${NON_UPLOAD_IMAGE_PATH}`,
                `prompt: ${promptValue}`,
                'detail: high',
                'detail_level: low',
                'quality_mode: auto',
              ].join('\n'),
            },
          } as unknown as Record<string, unknown>,
          timestamp: Date.now(),
        },
      },
    ]);

    const card = page.getByTestId('permission-card');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await emitAgentEvents(request, token, [
      { type: 'stream_chunk', sessionId, data: { turnId, content: ' ' } },
    ]);
    await settleFontsAndFrames(page);
    await page.screenshot({
      path: shotPath(testInfo, `allowlist-image-read-${language}.png`),
      animations: 'disabled',
      fullPage: false,
    });

    const imgText = (await card.innerText()).trim();
    expect(imgText).toContain(promptValue);
    expect(imgText).toContain(SHORTENED_IMAGE_PATH);
    expect(imgText).not.toContain('/Users/demo/Pictures/invoices');
    expect(imgText).not.toMatch(/\b(detail|detail_level|quality_mode|low|high|auto)\b/iu);

    const imgToggle = card.getByTestId('permission-path-toggle');
    await expect(imgToggle).toBeVisible();
    await expect(imgToggle).toHaveText(language === 'zh' ? '查看完整路径' : 'Show full path');
    await imgToggle.click();
    const imgFull = card.getByTestId('permission-path-full');
    await expect(imgFull).toBeVisible();
    await expect(imgFull).toContainText(NON_UPLOAD_IMAGE_PATH);
    await imgToggle.click();
    await expect(imgFull).toBeHidden();

    // 2. 真实 pdf_generate（通用预览硬白名单）：屏蔽 page_size/chart_mode/detail/Details，超长路径展开不截断
    const pdfReqId = `pdf-req-${language}-${Date.now()}`;
    await emitAgentEvents(request, token, [
      {
        type: 'permission_request',
        sessionId: 'global',
        data: {
          id: pdfReqId,
          sessionId,
          forceConfirm: true,
          type: 'file_write',
          tool: 'pdf_generate',
          details: {
            preview: {
              type: 'generic',
              summary: '执行工具 pdf_generate',
              diff: [
                `output_path: ${LONG_PDF_OUTPUT_PATH}`,
                `title: ${language === 'zh' ? '季度营收汇总' : 'Quarterly Revenue Summary'}`,
                'page_size: Letter',
                'detail: low',
                'chart_mode: auto',
                '详情: Letter',
                'Details: high',
              ].join('\n'),
            },
          },
          timestamp: Date.now() + 1,
        },
      },
    ]);

    // 先关闭第一张卡（点不允许）切到第二张 pdf_generate 卡
    await card.getByRole('button', { name: language === 'zh' ? '不允许' : "Don't allow", exact: true }).click();
    await expect(card).toContainText(SHORTENED_PDF_PATH, { timeout: 15_000 });
    await settleFontsAndFrames(page);
    await page.screenshot({
      path: shotPath(testInfo, `allowlist-pdf-${language}.png`),
      animations: 'disabled',
      fullPage: false,
    });

    const pdfText = (await card.innerText()).trim();
    expect(pdfText).toContain(language === 'zh' ? '季度营收汇总' : 'Quarterly Revenue Summary');
    expect(pdfText).toContain(SHORTENED_PDF_PATH);
    expect(pdfText).not.toContain('/Users/demo/Documents/finance');
    expect(pdfText).not.toMatch(/\b(page_size|Letter|chart_mode|detail|Details|low|high|auto)\b/iu);
    expect(pdfText).not.toContain('详情');

    const pdfToggle = card.getByTestId('permission-path-toggle');
    await pdfToggle.click();
    await expect(card.getByTestId('permission-path-full')).toContainText(LONG_PDF_OUTPUT_PATH);
  });

  test(`日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · ${language}`, async ({ page, request }, testInfo) => {
    const { token, sessionId } = await prepareSession(page, request, language);
    const turnId = `allowlist-cal-${language}-${Date.now()}`;
    const calReqId = `cal-req-${language}-${Date.now()}`;
    const calendarName = language === 'zh' ? '工作' : 'Work';
    const eventTitle = language === 'zh' ? '产品季度评审' : 'Quarterly Product Review';
    const eventLocation = language === 'zh' ? '三楼大会议室' : 'Conference Room 3F';
    const eventNotes = language === 'zh' ? '请提前准备好演示文稿' : 'Please bring the slide deck';

    // 真实 calendar_update_event 写回审批卡（含 event_uid + 完整中英字段，严禁露出 UID）
    const startMs = new Date(2026, 11, 30, 14, 0, 0).getTime();
    const endMs = new Date(2026, 11, 30, 15, 0, 0).getTime();
    await emitAgentEvents(request, token, [
      { type: 'turn_start', sessionId, data: { turnId } },
      {
        type: 'stream_chunk',
        sessionId,
        data: {
          turnId,
          content: language === 'zh' ? '正在更新你的日程安排。' : 'Preparing to update your calendar event.',
        },
      },
      {
        type: 'permission_request',
        sessionId: 'global',
        data: {
          id: calReqId,
          sessionId,
          forceConfirm: true,
          type: 'file_write',
          tool: 'calendar_update_event',
          details: {
            calendar: calendarName,
            event_uid: CALENDAR_UID,
            title: eventTitle,
            start_ms: startMs,
            end_ms: endMs,
            location: eventLocation,
            notes: eventNotes,
            detail: 'auto',
            sync_cursor: 'raw_cursor_token',
            preview: {
              type: 'generic',
              summary: language === 'zh' ? '更新日历事件' : 'Update calendar event',
              diff: [
                language === 'zh' ? '更新日历事件' : 'Update calendar event',
                `${language === 'zh' ? '日历' : 'Calendar'}: ${calendarName}`,
                `${language === 'zh' ? '标题' : 'Title'}: ${eventTitle}`,
                `${language === 'zh' ? '开始' : 'Start'}: 2026/12/30 14:00:00`,
                `${language === 'zh' ? '结束' : 'End'}: 2026/12/30 15:00:00`,
                `${language === 'zh' ? '地点' : 'Location'}: ${eventLocation}`,
                `${language === 'zh' ? '备注' : 'Notes'}: ${eventNotes}`,
              ].join('\n'),
            },
          } as unknown as Record<string, unknown>,
          timestamp: Date.now(),
        },
      },
    ]);

    const card = page.getByTestId('permission-card');
    await expect(card).toBeVisible({ timeout: 15_000 });
    await emitAgentEvents(request, token, [
      { type: 'stream_chunk', sessionId, data: { turnId, content: ' ' } },
    ]);
    await settleFontsAndFrames(page);
    await page.screenshot({
      path: shotPath(testInfo, `calendar-preview-${language}.png`),
      animations: 'disabled',
      fullPage: false,
    });

    const cardText = (await card.innerText()).trim();
    expect(cardText).toContain(calendarName);
    expect(cardText).toContain(eventTitle);
    expect(cardText).toContain(eventLocation);

    expect(cardText).not.toContain(CALENDAR_UID);
    expect(cardText).not.toMatch(/\bUID\b/u);
    expect(cardText).not.toMatch(/\b(detail|auto|low|high|sync_cursor|raw_cursor_token)\b/iu);

    if (language === 'zh') {
      for (const zhLabel of ['日历', '标题', '开始时间', '结束时间', '地点']) {
        expect(cardText).toContain(zhLabel);
      }
      expect(cardText).not.toMatch(/\b(Calendar|Title|Start|End|Location|Notes|UID|detail|low|high|auto)\b/u);
    } else {
      for (const enLabel of ['Calendar', 'Title', 'Start time', 'End time', 'Location']) {
        expect(cardText).toContain(enLabel);
      }
      expect(cardText).not.toMatch(/日历|标题|开始|结束|地点|备注/);
    }

    // 真实 delegate_session 多行指令（含第二行无缩进），验证两行均不丢失
    const delReqId = `delegate-req-${language}-${Date.now()}`;
    await emitAgentEvents(request, token, [
      {
        type: 'permission_request',
        sessionId: 'global',
        data: {
          id: delReqId,
          sessionId,
          forceConfirm: true,
          type: 'command',
          tool: 'delegate_session',
          details: {
            preview: {
              type: 'generic',
              summary: language === 'zh' ? '把这句话转给会话「财务」' : 'Hand this message to the session "Finance"',
              diff: language === 'zh'
                ? '内容：请核对季度报表。\n并转发附件给财务负责人。'
                : 'Content: Review the quarterly report.\nForward the attachment to finance lead.',
            },
          },
          timestamp: Date.now() + 1,
        },
      },
    ]);

    await card.getByRole('button', { name: language === 'zh' ? /^取消(?:\s*n)?$/u : /^Cancel(?:\s*n)?$/u }).click();
    const expectedLine1 = language === 'zh' ? '请核对季度报表。' : 'Review the quarterly report.';
    const expectedLine2 = language === 'zh' ? '并转发附件给财务负责人。' : 'Forward the attachment to finance lead.';
    await expect(card).toContainText(expectedLine1, { timeout: 15_000 });
    await expect(card).toContainText(expectedLine2);
  });
}
