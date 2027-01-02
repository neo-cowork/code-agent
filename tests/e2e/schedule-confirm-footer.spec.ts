import { expect, scanA11y, test, type Locator, type Page } from './fixtures/axeTest';
type AxeTestInfo = Parameters<typeof scanA11y>[1];
import fs from 'node:fs';
import path from 'node:path';
import { chatInputZh } from '../../src/renderer/i18n/chatInput';

test.setTimeout(120_000);

const SHOT_DIR = process.env.SCHEDULE_CONFIRM_SHOT_DIR || '';

const DRAFT_NO_BANNER = {
  name: '通讯选题进展',
  description: '每天 9 点把我们刚才聊的选题再查一遍新进展',
  enabled: true,
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 9 * * *' },
  action: {
    type: 'agent',
    agentType: 'default',
    prompt: '把我们刚才聊的选题再查一遍新进展，最多搜索两次后直接给简短总结，不建文件',
  },
  restatement: {
    what: '通讯选题进展',
    notifyWhen: '任务完成或发现异常时通知',
  },
};

const DRAFT_WITH_CALENDAR_BANNER = {
  name: '每日日程汇总',
  description: '每天早上 9 点查看今天的日历安排并汇总重点会议',
  enabled: true,
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 9 * * *' },
  action: {
    type: 'agent',
    agentType: 'default',
    prompt: '每天早上 9 点查看今天的日历安排并汇总重点会议，给出简洁摘要',
  },
  restatement: {
    what: '每天早上 9 点查看今天的日历安排并汇总重点会议',
    notifyWhen: '有重要会议或日程冲突时通知',
  },
};

async function useZhLanguage(page: Page): Promise<void> {
  await page.route('**/api/domain/settings/get', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data = { ...body.data, ui: { ...body.data?.ui, language: 'zh' } };
    await route.fulfill({ response, json: body });
  });
}

async function mockDisconnectedCalendarConnector(page: Page): Promise<void> {
  await page.route('**/api/domain/connector/listStatuses', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: [
          {
            id: 'calendar',
            name: 'Calendar',
            connected: false,
            readiness: 'unchecked',
            detailCode: 'unchecked',
          },
        ],
      },
    }),
  );
}

async function waitForAppReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 20_000 });
  const skipBtn = page.getByRole('button', { name: /跳过，稍后|Skip for now/ }).first();
  await skipBtn.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
  for (const name of [/信任并加载|Trust and load/, /跳过，稍后|Skip for now/, /返回应用|Return to app/]) {
    const button = page.getByRole('button', { name }).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click();
      await expect(button).toBeHidden({ timeout: 10_000 }).catch(() => {});
    }
  }
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 20_000 });
}

async function openScheduleConfirmCard(
  page: Page,
  viewport: { width: number; height: number },
  draft: typeof DRAFT_NO_BANNER,
  withCalendarBanner: boolean,
): Promise<Locator> {
  await page.setViewportSize(viewport);
  await useZhLanguage(page);
  if (withCalendarBanner) {
    await mockDisconnectedCalendarConnector(page);
  }
  await page.route('**/api/domain/cron/generateFromPrompt', (route) =>
    route.fulfill({ json: { success: true, data: draft } }),
  );

  await waitForAppReady(page);
  const newTask = page.getByRole('button', { name: '新任务', exact: true });
  if (await newTask.isVisible().catch(() => false)) {
    await newTask.click();
  }
  const input = page.locator('[data-chat-input]');
  await expect(input).toBeVisible();
  await input.fill(`/schedule ${draft.description}`);
  await input.press('Enter');

  const card = page.locator('[data-schedule-confirm]');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(chatInputZh.chatInputSubmit.scheduleParsingToast)).toHaveCount(0, { timeout: 30_000 });
  if (withCalendarBanner) {
    await expect(card.locator('[data-schedule-connector-row="calendar"]')).toBeAttached({ timeout: 10_000 });
  }
  return card;
}

interface ElementGeometry {
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  viewport: { width: number; height: number };
  insideViewport: boolean;
  topEdgeHit: boolean;
  centerHit: boolean;
  bottomEdgeHit: boolean;
}

interface ControlGeometry extends ElementGeometry {
  cardRect: { left: number; top: number; right: number; bottom: number };
  clipBoundaryTop: number;
  clipBoundaryBottom: number;
  insideCard: boolean;
  cardInsideClipAncestors: boolean;
  insideClipAncestors: boolean;
  insideScrollBody: boolean;
}

async function measureElement(target: Locator): Promise<ElementGeometry> {
  return target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const topY = Math.min(r.bottom - 1, r.top + 2);
    const bottomY = Math.max(r.top + 1, r.bottom - 2);
    const hitTop = document.elementFromPoint(cx, topY);
    const hitCenter = document.elementFromPoint(cx, cy);
    const hitBottom = document.elementFromPoint(cx, bottomY);
    return {
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      viewport: { width: vw, height: vh },
      insideViewport: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh,
      topEdgeHit: Boolean(hitTop && (el === hitTop || el.contains(hitTop))),
      centerHit: Boolean(hitCenter && (el === hitCenter || el.contains(hitCenter))),
      bottomEdgeHit: Boolean(hitBottom && (el === hitBottom || el.contains(hitBottom))),
    };
  });
}

async function measureControl(card: Locator, target: Locator): Promise<ControlGeometry> {
  const cardHandle = await card.elementHandle();
  if (!cardHandle) throw new Error('ScheduleConfirmCard element missing');
  return target.evaluate((el, cardEl) => {
    const r = el.getBoundingClientRect();
    const c = cardEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const topY = Math.min(r.bottom - 1, r.top + 2);
    const bottomY = Math.max(r.top + 1, r.bottom - 2);
    const hitTop = document.elementFromPoint(cx, topY);
    const hitCenter = document.elementFromPoint(cx, cy);
    const hitBottom = document.elementFromPoint(cx, bottomY);
    const body = cardEl.querySelector('[data-schedule-confirm-body]');

    // Collect vertical clip bounds from all overflow-clipping ancestors of cardEl
    // (including [data-composer-popover-boundary] / ChatView overflow-hidden).
    let clipTop = 0;
    let clipBottom = vh;
    for (let anc = cardEl.parentElement; anc; anc = anc.parentElement) {
      const style = window.getComputedStyle(anc);
      const isClipping = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY)
        || anc.hasAttribute('data-composer-popover-boundary');
      if (isClipping) {
        const ar = anc.getBoundingClientRect();
        if (ar.height > 0) {
          clipTop = Math.max(clipTop, ar.top);
          clipBottom = Math.min(clipBottom, ar.bottom);
        }
      }
    }

    return {
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      cardRect: { left: c.left, top: c.top, right: c.right, bottom: c.bottom },
      viewport: { width: vw, height: vh },
      clipBoundaryTop: clipTop,
      clipBoundaryBottom: clipBottom,
      insideViewport: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh,
      insideCard: r.left >= c.left - 0.5 && r.top >= c.top - 0.5 && r.right <= c.right + 0.5 && r.bottom <= c.bottom + 0.5,
      cardInsideClipAncestors: c.top >= clipTop - 0.5 && c.bottom <= clipBottom + 0.5,
      insideClipAncestors: r.top >= clipTop - 0.5 && r.bottom <= clipBottom + 0.5,
      topEdgeHit: Boolean(hitTop && (el === hitTop || el.contains(hitTop))),
      centerHit: Boolean(hitCenter && (el === hitCenter || el.contains(hitCenter))),
      bottomEdgeHit: Boolean(hitBottom && (el === hitBottom || el.contains(hitBottom))),
      insideScrollBody: Boolean(body && body.contains(el)),
    };
  }, cardHandle);
}

async function wheelScrollToBottom(page: Page, body: Locator): Promise<void> {
  const box = await body.boundingBox();
  if (!box) throw new Error('Scroll body boundingBox missing');
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 80));
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 2000);
    const remaining = await body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    if (remaining <= 1) break;
  }
}

async function saveShot(page: Page, filename: string): Promise<void> {
  const dir = SHOT_DIR || test.info().outputDir;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, filename);
  await page.screenshot({ path: target });
  console.log(`SHOT ${filename}=${target}`);
}

interface Scenario {
  id: string;
  viewport: { width: number; height: number };
  expectScrollableBody: boolean;
  testMultilineComposer: boolean;
  withCalendarBanner: boolean;
}

async function verifyScenarioOnOpenCard(
  page: Page,
  card: Locator,
  scenario: Scenario,
  testInfo: AxeTestInfo,
  options: { isReusedCard: boolean },
): Promise<void> {
  await page.setViewportSize(scenario.viewport);
  const headerClose = card.locator('> div:first-child button').first();
  const toggle = card.getByRole('switch');
  const submit = card.locator('[data-schedule-confirm-submit]');
  const cancel = card.locator('[data-schedule-confirm-cancel]');
  const body = card.locator('[data-schedule-confirm-body]');

  if (options.isReusedCard) {
    await card.evaluate((el) => {
      el.scrollTop = 0;
    });
    await body.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
  }

  await saveShot(page, `schedule-confirm-${scenario.id}.png`);

  const cardBox = await card.boundingBox();
  expect(cardBox, 'card bounding box missing').toBeTruthy();
  expect(cardBox!.y, `${scenario.id}: card top clipped above viewport`).toBeGreaterThanOrEqual(0);
  expect(cardBox!.y + cardBox!.height, `${scenario.id}: card bottom clipped below viewport`).toBeLessThanOrEqual(scenario.viewport.height);

  // Header close button & whole card must not be partially or fully clipped by ancestor overflow-hidden (ChatView).
  const headerCloseGeom = await measureControl(card, headerClose);
  expect(
    headerCloseGeom.cardInsideClipAncestors
    && headerCloseGeom.insideClipAncestors
    && headerCloseGeom.insideViewport
    && headerCloseGeom.insideCard
    && headerCloseGeom.topEdgeHit
    && headerCloseGeom.centerHit
    && headerCloseGeom.bottomEdgeHit,
    `${scenario.id}: card or header close button clipped by ancestor/viewport: ${JSON.stringify(headerCloseGeom)}`,
  ).toBe(true);

  const toggleGeom = await measureControl(card, toggle);
  const submitGeom = await measureControl(card, submit);
  const cancelGeom = await measureControl(card, cancel);

  console.log(`GEOM ${scenario.id} headerClose=${JSON.stringify(headerCloseGeom)}`);
  console.log(`GEOM ${scenario.id} toggle=${JSON.stringify(toggleGeom)}`);
  console.log(`GEOM ${scenario.id} submit=${JSON.stringify(submitGeom)}`);
  console.log(`GEOM ${scenario.id} cancel=${JSON.stringify(cancelGeom)}`);

  // Bottom toggle and primary action buttons must live outside the scroll body (sticky footer).
  expect(toggleGeom.insideScrollBody, `${scenario.id}: toggle must be outside scroll body`).toBe(false);
  expect(submitGeom.insideScrollBody, `${scenario.id}: submit must be outside scroll body`).toBe(false);
  expect(cancelGeom.insideScrollBody, `${scenario.id}: cancel must be outside scroll body`).toBe(false);

  // Strict geometric visibility & hit-test assertions (100% inside viewport & card, elementFromPoint hits self).
  for (const [label, geom] of [
    ['toggle', toggleGeom],
    ['submit', submitGeom],
    ['cancel', cancelGeom],
  ] as const) {
    expect(geom.insideViewport, `${scenario.id}: ${label} clipped outside viewport: ${JSON.stringify(geom)}`).toBe(true);
    expect(geom.insideCard, `${scenario.id}: ${label} clipped outside card: ${JSON.stringify(geom)}`).toBe(true);
    expect(geom.centerHit, `${scenario.id}: ${label} center not hit by elementFromPoint: ${JSON.stringify(geom)}`).toBe(true);
    expect(geom.bottomEdgeHit, `${scenario.id}: ${label} bottom edge not hit by elementFromPoint: ${JSON.stringify(geom)}`).toBe(true);
  }

  // Real interaction: toggle switch OFF -> ON.
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  // Hard assertion on expectScrollableBody + real mouse wheel scrolling.
  const bodyMetrics = await body.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    scrollTop: el.scrollTop,
  }));
  console.log(`BODY ${scenario.id} metrics=${JSON.stringify(bodyMetrics)}`);
  if (scenario.expectScrollableBody) {
    expect(bodyMetrics.scrollHeight, `${scenario.id}: expected body to overflow and scroll`).toBeGreaterThan(bodyMetrics.clientHeight + 1);
    await wheelScrollToBottom(page, body);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);

    if (scenario.withCalendarBanner) {
      const calendarRow = card.locator('[data-schedule-connector-row="calendar"]');
      const calGeom = await measureControl(card, calendarRow);
      console.log(`GEOM ${scenario.id} calendarRowAfterScroll=${JSON.stringify(calGeom)}`);
      expect(calGeom.insideViewport && calGeom.insideCard && calGeom.centerHit,
        `${scenario.id}: calendar banner row not reachable after wheel scroll: ${JSON.stringify(calGeom)}`).toBe(true);
    }

    // All three footer controls must stay fixed and hit-testable after wheel scroll.
    const toggleAfter = await measureControl(card, toggle);
    const submitAfter = await measureControl(card, submit);
    const cancelAfter = await measureControl(card, cancel);
    expect(Math.abs(toggleAfter.rect.top - toggleGeom.rect.top), `${scenario.id}: toggle moved while scrolling body`).toBeLessThanOrEqual(1);
    expect(Math.abs(submitAfter.rect.top - submitGeom.rect.top), `${scenario.id}: submit moved while scrolling body`).toBeLessThanOrEqual(1);
    expect(Math.abs(cancelAfter.rect.top - cancelGeom.rect.top), `${scenario.id}: cancel moved while scrolling body`).toBeLessThanOrEqual(1);
    for (const [label, geom] of [
      ['toggle', toggleAfter],
      ['submit', submitAfter],
      ['cancel', cancelAfter],
    ] as const) {
      expect(geom.insideViewport && geom.insideCard && geom.centerHit && geom.bottomEdgeHit,
        `${scenario.id}: ${label} lost visibility/hit-test after scroll: ${JSON.stringify(geom)}`).toBe(true);
    }
  }

  // Multiline composer stress check at 960x640 + calendar banner:
  // Typing 4 lines in [data-chat-input] must not push card header above ChatView or composer toolbar below 640px.
  if (scenario.testMultilineComposer) {
    const input = page.locator('[data-chat-input]');
    const singleLineBox = await input.boundingBox();
    expect(singleLineBox, 'single-line chat input boundingBox missing').toBeTruthy();
    await input.click();
    await page.keyboard.type('第一行补充说明');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('第二行补充说明');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('第三行补充说明');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('第四行补充说明');

    await expect(input).toHaveAttribute(
      'data-plain-text',
      '第一行补充说明\n第二行补充说明\n第三行补充说明\n第四行补充说明',
    );
    const multiLineBox = await input.boundingBox();
    expect(multiLineBox, 'multiline chat input boundingBox missing').toBeTruthy();
    expect(
      multiLineBox!.height,
      `${scenario.id}: 4-line Shift+Enter input should grow taller than single-line composer`,
    ).toBeGreaterThan(singleLineBox!.height + 24);

    await saveShot(page, `schedule-confirm-${scenario.id}-scrolled-on-multiline.png`);

    const headerMulti = await measureControl(card, headerClose);
    const toggleMulti = await measureControl(card, toggle);
    const submitMulti = await measureControl(card, submit);
    const cancelMulti = await measureControl(card, cancel);
    const inputMulti = await measureElement(input);
    const composerBox = await page.locator('.composer-elevated').boundingBox();
    const composerPlusBtn = page.locator('.composer-elevated button').first();
    const composerPlusMulti = await measureElement(composerPlusBtn);

    console.log(`MULTI ${scenario.id} headerClose=${JSON.stringify(headerMulti)}`);
    console.log(`MULTI ${scenario.id} toggle=${JSON.stringify(toggleMulti)}`);
    console.log(`MULTI ${scenario.id} submit=${JSON.stringify(submitMulti)}`);
    console.log(`MULTI ${scenario.id} cancel=${JSON.stringify(cancelMulti)}`);
    console.log(`MULTI ${scenario.id} input=${JSON.stringify(inputMulti)}`);
    console.log(`MULTI ${scenario.id} composerBox=${JSON.stringify(composerBox)}`);
    console.log(`MULTI ${scenario.id} composerToolbarBtn=${JSON.stringify(composerPlusMulti)}`);

    expect(composerBox, 'composer-elevated boundingBox missing').toBeTruthy();
    expect(composerBox!.y + composerBox!.height, `${scenario.id}: composer overflowed 640px viewport`).toBeLessThanOrEqual(scenario.viewport.height);
    expect(
      headerMulti.cardInsideClipAncestors
      && headerMulti.insideClipAncestors
      && headerMulti.insideViewport
      && headerMulti.insideCard
      && headerMulti.topEdgeHit
      && headerMulti.centerHit
      && headerMulti.bottomEdgeHit,
      `${scenario.id}: card or header close button clipped under multiline composer: ${JSON.stringify(headerMulti)}`,
    ).toBe(true);
    for (const [label, geom] of [
      ['toggle', toggleMulti],
      ['submit', submitMulti],
      ['cancel', cancelMulti],
    ] as const) {
      expect(
        geom.insideClipAncestors && geom.insideViewport && geom.insideCard
        && geom.topEdgeHit && geom.centerHit && geom.bottomEdgeHit,
        `${scenario.id}: footer ${label} clipped under multiline composer: ${JSON.stringify(geom)}`,
      ).toBe(true);
    }
    expect(inputMulti.insideViewport && inputMulti.centerHit,
      `${scenario.id}: chat input clipped under multiline composer`).toBe(true);
    expect(composerPlusMulti.insideViewport && composerPlusMulti.centerHit,
      `${scenario.id}: composer toolbar button clipped under multiline composer`).toBe(true);

    await scanA11y(page, testInfo, { scanName: scenario.id });

    // Clear multiline composer input before subsequent viewport steps.
    await input.fill('');
    await expect(input).toHaveAttribute('data-plain-text', '');
    // The emptied text is offered back in a row above the composer until the draft save (400ms) settles. The card moves
    // when that row leaves, so a click in the next step must not land in the same moment.
    await expect(page.getByTestId('unsent-draft-notice')).toHaveCount(0);
    return;
  }

  await scanA11y(page, testInfo, { scanName: scenario.id });
}

test('calendar-banner viewports (1440x900, 1200x800, 960x640 multiline, 1024x420 short-window fallback): sticky footer stays unclipped and operable', async ({ page }, testInfo) => {
  const card = await openScheduleConfirmCard(
    page,
    { width: 1440, height: 900 },
    DRAFT_WITH_CALENDAR_BANNER,
    true,
  );

  for (const scenario of [
    {
      id: '1440x900-calendar-banner',
      viewport: { width: 1440, height: 900 },
      withCalendarBanner: true,
      expectScrollableBody: false,
      testMultilineComposer: false,
    },
    {
      id: '1200x800-calendar-banner',
      viewport: { width: 1200, height: 800 },
      withCalendarBanner: true,
      expectScrollableBody: true,
      testMultilineComposer: false,
    },
    {
      id: '960x640-calendar-banner',
      viewport: { width: 960, height: 640 },
      withCalendarBanner: true,
      expectScrollableBody: true,
      testMultilineComposer: true,
    },
  ] satisfies Scenario[]) {
    const isReusedCard = scenario.id !== '1440x900-calendar-banner';
    await test.step(scenario.id, async () => {
      await verifyScenarioOnOpenCard(page, card, scenario, testInfo, { isReusedCard });
    });
  }

  await test.step('1024x420-short-window-fallback', async () => {
    const body = card.locator('[data-schedule-confirm-body]');
    const whenRow = card.locator('[data-schedule-row="when"]');
    const toggle = card.getByRole('switch');
    const submit = card.locator('[data-schedule-confirm-submit]');
    const cancel = card.locator('[data-schedule-confirm-cancel]');

    await card.evaluate((el) => {
      el.scrollTop = 0;
    });
    await body.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    await page.setViewportSize({ width: 1024, height: 420 });
    await expect(card).toBeVisible();

    const bodyMetrics = await body.evaluate((el) => ({
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }));
    // Body must retain its minimum operable height (>= 80px for 5.5rem) rather than collapsing to 0px.
    expect(bodyMetrics.clientHeight).toBeGreaterThanOrEqual(80);
    await expect(whenRow).toBeVisible();

    // Scroll the card container to reach footer actions in the 420px short window and verify hit-testability + toggle interaction.
    await card.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(async () => (await measureControl(card, submit)).centerHit).toBe(true);
    const submitShortGeom = await measureControl(card, submit);
    const cancelShortGeom = await measureControl(card, cancel);
    expect(submitShortGeom.insideViewport && submitShortGeom.insideCard && submitShortGeom.centerHit).toBe(true);
    expect(cancelShortGeom.insideViewport && cancelShortGeom.insideCard && cancelShortGeom.centerHit).toBe(true);

    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await scanA11y(page, testInfo, { scanName: '1024x420-short-window-fallback' });
  });
});

test('960x640-no-banner: sticky footer toggle and primary actions stay 100% unclipped and hit-testable', async ({ page }, testInfo) => {
  const card = await openScheduleConfirmCard(
    page,
    { width: 960, height: 640 },
    DRAFT_NO_BANNER,
    false,
  );
  await verifyScenarioOnOpenCard(
    page,
    card,
    {
      id: '960x640-no-banner',
      viewport: { width: 960, height: 640 },
      withCalendarBanner: false,
      expectScrollableBody: true,
      testMultilineComposer: false,
    },
    testInfo,
    { isReusedCard: false },
  );
});
