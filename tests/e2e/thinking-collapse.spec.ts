import fs from 'node:fs';
import path from 'node:path';
import type { Message } from '../../src/shared/contract';
import { expect, scanA11y, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';

const SHOT_DIR = process.env.THINKING_COLLAPSE_SHOT_DIR || '';
const SHOT_PREFIX = process.env.THINKING_COLLAPSE_SHOT_PREFIX || 'thinking-collapse';

async function dismissOverlays(page: Page): Promise<void> {
  await dismissFirstRunDialogs(page);
  for (const name of ['信任并加载', '跳过，稍后在设置里配置', '返回应用']) {
    const button = page.getByRole('button', { name });
    if (await button.first().isVisible().catch(() => false)) {
      await button.first().click();
      await expect(button.first()).toBeHidden({ timeout: 10_000 });
    }
  }
}

async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissOverlays(page);
  await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible({ timeout: 15_000 });
}

async function readAuthToken(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__);
}

async function createSession(request: APIRequestContext, auth: string, title: string): Promise<string> {
  const response = await request.post('/api/sessions', {
    data: { title },
    headers: { Authorization: `Bearer ${auth}` },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.id as string;
}

async function seedMessages(
  request: APIRequestContext,
  auth: string,
  sessionId: string,
  messages: Message[],
): Promise<void> {
  const response = await request.post('/api/dev/seed-messages', {
    data: { sessionId, messages },
    headers: { Authorization: `Bearer ${auth}` },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function setDisclosureLevel(
  request: APIRequestContext,
  auth: string,
  disclosureLevel: 'simple' | 'standard' | 'advanced' | 'expert',
): Promise<void> {
  const response = await request.post('/api/domain/settings/set', {
    data: { payload: { ui: { disclosureLevel } } },
    headers: { Authorization: `Bearer ${auth}` },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function saveShot(page: Page, name: string): Promise<void> {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${SHOT_PREFIX}-${name}.png`) });
}

test('纯思考无工具轮点击「已思考 N 秒」可展开和收起思考正文', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);

  const auth = await readAuthToken(page);
  await setDisclosureLevel(request, auth, 'standard');
  const sessionId = await createSession(request, auth, '纯思考展开验证');
  const now = Date.now();
  const reasoningText = '先提炼用户核心意图：明确边界与最小验证步骤，本轮无需调用任何外部工具。';
  const seeded: Message[] = [
    {
      id: `u-pure-thinking-${sessionId}`,
      role: 'user',
      content: '帮我把这段话总结成一句话',
      timestamp: now - 3_000,
    },
    {
      id: `a-pure-thinking-${sessionId}`,
      role: 'assistant',
      content: '核心结论：先确认边界，再最小改动验证。',
      reasoning: reasoningText,
      timestamp: now - 1_000,
    },
  ];
  await seedMessages(request, auth, sessionId, seeded);

  await openApp(page);
  const sessionItem = page.locator(`[data-session-id="${sessionId}"]`).first();
  await expect(sessionItem).toBeVisible({ timeout: 15_000 });
  await sessionItem.click();

  const banner = page.getByTestId('thinking-digest');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(banner).toContainText(/已思考 \d+ 秒|Thought for \d+s/);

  await saveShot(page, 'before');

  const toggle = banner.locator('button').first();
  await expect(toggle, '纯思考无工具轮应渲染可点击展开的 button').toBeVisible({ timeout: 5_000 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  const content = banner.locator('.thinking-digest-content');
  await expect(content).toHaveAttribute('aria-hidden', 'false');
  await expect(content).toContainText('先提炼用户核心意图');
  await expect.poll(async () => (await content.boundingBox())?.height ?? 0, { timeout: 5_000 }).toBeGreaterThan(10);

  await scanA11y(page, testInfo, { scanName: 'thinking-collapse-expanded' });
  await saveShot(page, 'expanded');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(content).toHaveAttribute('aria-hidden', 'true');
  await expect.poll(
    async () => content.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)),
    { timeout: 5_000 },
  ).toBe(0);
  await expect.poll(
    async () => (await content.locator('.thinking-digest-scroller').boundingBox())?.height ?? 0,
    { timeout: 5_000 },
  ).toBeLessThanOrEqual(1);

  await saveShot(page, 'collapsed');
});
