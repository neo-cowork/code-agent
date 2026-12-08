import { expect, test, type Locator, type Page } from '@playwright/test';
import path from 'node:path';

test.use({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
test.skip((process.env.NEO_FAKE_MAIL_STATE ?? 'ready') !== 'ready', 'Requires the ready mail fixture');

type Lang = 'zh' | 'en';
const cardSelector = '[data-schedule-confirm]';
const bodySelector = '[data-schedule-confirm-body]';

async function useLanguage(page: Page, language: Lang): Promise<void> {
  await page.route('**/api/domain/settings/get', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data = { ...body.data, ui: { ...body.data?.ui, language } };
    await route.fulfill({ response, json: body });
  });
}

/** generateFromPrompt 的固定回放草案（不编造账号：卡内选）。 */
const MAIL_DRAFT_FROM_MODEL = {
  name: '新邮件变待办',
  description: '有新邮件就整理成待办',
  enabled: true,
  scheduleType: 'event',
  schedule: { type: 'event', source: 'connector', connector: 'mail', eventName: 'message' },
  action: { type: 'agent', agentType: 'default', prompt: '把新邮件整理成待办清单' },
  restatement: { what: '盯着收件箱的新邮件', notifyWhen: '有新邮件到达时' },
};

async function waitForAppReady(page: Page): Promise<void> {
  const ssePromise = page.waitForResponse((resp) => resp.url().includes('/api/events'), { timeout: 20_000 });
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  for (const name of [/信任并加载|Trust and load/, /跳过，稍后|Skip for now/, /返回应用|Return to app/]) {
    const btn = page.getByRole('button', { name });
    await btn.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    if (await btn.first().isVisible().catch(() => false)) {
      await btn.first().click();
      await expect(btn.first()).toBeHidden({ timeout: 10_000 });
    }
  }
  await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible({ timeout: 15_000 });
}

const DAILY_DRAFT = {
  name: '每日邮件巡检',
  description: '每天查看邮件并汇总重点',
  enabled: true,
  scheduleType: 'every',
  schedule: { type: 'every', interval: 1, unit: 'days' },
  action: { type: 'agent', agentType: 'default', prompt: '查看邮件并汇总重点' },
  restatement: { what: '检查新邮件和需要跟进的事项', notifyWhen: '发现需要回复的邮件时' },
};

const GROUP_DRAFT = {
  name: '盯发布群',
  description: '关注发布群，有人提到发布就总结',
  enabled: true,
  scheduleType: 'event',
  schedule: { type: 'event', source: 'channel', eventName: 'message' },
  action: { type: 'agent', agentType: 'default', prompt: '有人提到发布就总结给我' },
  groupName: '发布群',
  restatement: { what: '盯着发布群的新消息', notifyWhen: '有人提到发布时' },
};

async function enterCommand(page: Page, command: string, language: Lang = 'zh'): Promise<void> {
  await useLanguage(page, language);
  await waitForAppReady(page);
  await page.getByRole('button', { name: language === 'zh' ? '新任务' : 'New task', exact: true }).click();
  const input = page.locator('[data-chat-input]');
  await input.fill(command);
  await input.press('Enter');
}

async function openDraft(page: Page, draft: typeof MAIL_DRAFT_FROM_MODEL | typeof DAILY_DRAFT | typeof GROUP_DRAFT, language: Lang = 'zh') {
  await page.route('**/api/domain/cron/generateFromPrompt', (route) =>
    route.fulfill({ json: { success: true, data: draft } }),
  );
  await enterCommand(page, `/schedule ${draft.description}`, language);
  const card = page.locator(cardSelector);
  await expect(card).toBeVisible();
  await expect(page.locator('[role="alert"]')).toHaveCount(0, { timeout: 20_000 });
  return card;
}

async function wheelOver(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('No wheel target box');
  await page.mouse.move(box.x + box.width / 2, Math.max(0, box.y) + Math.min(box.height / 2, 80));
  await page.mouse.wheel(0, 2000);
}

async function buttonPosition(page: Page, button: Locator) {
  const box = await button.boundingBox();
  if (!box) throw new Error('No button box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const hit = await button.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x, y });
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('No configured viewport');
  return { box, hit, x, y, inside: box.x >= 0 && box.y >= 0 &&
    box.x + box.width <= viewport.width && box.y + box.height <= viewport.height };
}

async function shoot(page: Page, name: string, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  const file = path.join(test.info().outputDir, name + '.png');
  console.log(`ASSERT visible ${name}: ${await target.isVisible()} screenshot=${file}`);
  await page.screenshot({ path: file });
}

const variants = [
  { name: 'mail', draft: MAIL_DRAFT_FROM_MODEL },
  { name: 'daily', draft: DAILY_DRAFT },
  { name: 'im-group', draft: GROUP_DRAFT },
] as const;

for (const { name, draft } of variants) {
  test(`${name} at 1200×800 keeps its confirmation button reachable`, async ({ page }) => {
    const card = await openDraft(page, draft);
    const submit = card.locator('[data-schedule-confirm-submit]');
    if (name === 'mail') {
      const account = card.locator('#cron-event-mail-account');
      await expect(account).toBeEnabled();
      await account.selectOption({ label: 'iCloud · 艾达' });
      await expect(submit).toBeEnabled();
    }
    if (name === 'daily') {
      await card.locator('[data-schedule-edit="when"]').click();
      await card.locator('[data-schedule-edit="notifyWhen"]').click();
    }
    const body = card.locator(bodySelector);
    const hasBody = await body.count() > 0;
    const before = hasBody ? await body.evaluate((el) => el.scrollTop) : null;
    await wheelOver(page, hasBody ? body : card);
    if (before !== null) {
      await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
      await expect.poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
      console.log(`ASSERT ${name} body scrollTop: ${before} -> ${await body.evaluate((el) => el.scrollTop)} (bottom reached)`);
    } else {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    const position = await buttonPosition(page, submit);
    console.log(`ASSERT ${name} 1200×800 submit ${JSON.stringify(position)}`);
    await shoot(page, name + '-800', submit);
    expect(position.inside && position.hit, `${name} submit must be inside 1200×800 and hit-testable: ${JSON.stringify(position)}`).toBe(true);
    expect(hasBody).toBe(true);

    if (name === 'mail') {
      const request = page.waitForRequest('**/api/domain/cron/createJob');
      await page.mouse.click(position.x, position.y);
      const { payload } = (await request).postDataJSON();
      expect(payload.schedule.connector).toBe('mail');
      await expect(card).toBeHidden();
      console.log(`ASSERT mail create schedule=${JSON.stringify(payload.schedule)} card closed=${await card.isHidden()}`);
      await shoot(page, 'mail-created-800', page.locator('[data-chat-input]'));
    }
  });
}

for (const { width, height, language } of [
  { width: 1200, height: 700, language: 'zh' },
  { width: 1440, height: 900, language: 'en' },
] as const) {
  test(`mail at ${width}×${height} keeps its header and footer visible`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const draft = language === 'zh' ? MAIL_DRAFT_FROM_MODEL : {
      ...MAIL_DRAFT_FROM_MODEL,
      name: 'Turn new mail into a to-do',
      description: 'Turn each new email into a to-do',
      action: { ...MAIL_DRAFT_FROM_MODEL.action, prompt: 'Turn each new email into a to-do list' },
      restatement: { what: 'Watch the mailbox for new mail', notifyWhen: 'When new mail arrives' },
    };
    const card = await openDraft(page, draft, language);
    await expect(card.locator('#cron-event-mail-account')).toBeEnabled();
    const submit = await buttonPosition(page, card.locator('[data-schedule-confirm-submit]'));
    const bounds = await card.boundingBox();
    const composer = await page.locator('[data-chat-input]').boundingBox();
    if (!bounds || !composer) throw new Error('Missing card or composer box');
    expect(composer.y + composer.height).toBeLessThanOrEqual(height);
    console.log(`ASSERT mail ${width}×${height} card=${JSON.stringify(bounds)} composer=${JSON.stringify(composer)} submit=${JSON.stringify(submit)}`);
    expect(submit.inside && submit.hit).toBe(true);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
    await shoot(page, `mail-${height}-${language}`, card);
  });
}

test('schedule template composer at 1200×800', async ({ page }) => {
  await enterCommand(page, '/schedule');
  await page.locator('[data-schedule-template="daily-briefing"]').click();
  const button = page.locator('[data-schedule-create]');
  const position = await buttonPosition(page, button);
  console.log(`ASSERT ScheduleComposerCard 1200×800 submit ${JSON.stringify(position)}`);
  expect(position.inside && position.hit).toBe(true);
});

test('goal confirmation at 1200×800', async ({ page }) => {
  await enterCommand(page, '/goal 整理一份周报');
  const button = page.locator('[data-goal-start]');
  const folded = await buttonPosition(page, button);
  console.log(`ASSERT GoalConfirmCard folded 1200×800 submit ${JSON.stringify(folded)}`);
  await page.locator('[data-goal-advanced-toggle]').click();
  await expect(page.locator('[data-goal-field="acceptance"]')).toBeVisible();
  const expanded = await buttonPosition(page, button);
  console.log(`ASSERT GoalConfirmCard expanded 1200×800 submit ${JSON.stringify(expanded)}`);
  expect(folded.inside && folded.hit).toBe(true);
  expect(expanded.inside && expanded.hit).toBe(true);
});
