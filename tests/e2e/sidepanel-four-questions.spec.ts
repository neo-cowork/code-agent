import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, type Page } from './fixtures/axeTest';

test.setTimeout(90_000);

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/design/neo-sidepanel-four-questions-assets');

async function waitForAppReady(page: Page): Promise<void> {
  const ssePromise = page.waitForResponse(
    (resp) => resp.url().includes('/api/events'),
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  for (const name of ['信任并加载', '跳过，稍后在设置里配置']) {
    const btn = page.getByRole('button', { name });
    await btn.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
  const backToApp = page.getByRole('button', { name: '返回应用' });
  await backToApp.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
}

async function openOverviewPanel(page: Page): Promise<void> {
  const expandPanel = page.getByTestId('titlebar-expand-workbench');
  if (await expandPanel.isVisible().catch(() => false)) {
    await expandPanel.click();
  }
  const overviewTab = page.getByTestId('workbench-tab-overview');
  if (await overviewTab.isVisible().catch(() => false)) {
    await overviewTab.click();
  } else {
    const openOverview = page.getByTestId('open-workbench-view-overview');
    await openOverview.waitFor({ state: 'visible', timeout: 10_000 });
    await openOverview.click();
  }
  await expect(page.getByTestId('sidepanel-four-questions')).toBeVisible({ timeout: 10_000 });
}

async function assertZeroHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

test('side panel stays closed by default (#2837), renders 4 sections at 1200px & 390px with zero overflow, and stops a live scheduled job in place', async ({ page }) => {
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.setViewportSize({ width: 1200, height: 800 });
  await waitForAppReady(page);

  // Create a session so titlebar controls are active
  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });

  // Secondary panel MUST be closed by default (#2837)
  await expect(page.getByTestId('titlebar-expand-workbench')).toBeVisible();
  await expect(page.getByTestId('sidepanel-four-questions')).toHaveCount(0);

  // Create a real scheduled task through the renderer's domainAPI -> real host CronService
  const createResult = await page.evaluate(async () => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<{ success: boolean; error?: { message?: string } }> };
    }).domainAPI;
    if (!api) return { success: false, error: { message: 'domainAPI missing' } };
    return api.invoke('cron', 'createJob', {
      name: '每周三页周报汇总',
      enabled: true,
      schedule: { type: 'cron', expression: '0 9 * * 1' },
      action: { type: 'agent', agentType: 'default', prompt: 'Summarize the weekly 3-page report' },
    });
  });
  expect(createResult.success, `cron createJob failed: ${createResult.error?.message}`).toBe(true);

  // Open side panel at 1200px (zh)
  await openOverviewPanel(page);
  await expect(page.getByTestId('sidepanel-section-environment')).toBeVisible();
  await expect(page.getByTestId('sidepanel-section-context')).toBeVisible();
  await expect(page.getByTestId('sidepanel-section-connectors')).toBeVisible();
  await expect(page.getByTestId('sidepanel-local-ops-entry')).toBeVisible();
  await expect(page.getByTestId('sidepanel-section-background')).toBeVisible();
  await expect(page.getByTestId('sidepanel-scheduled-job-item').filter({ hasText: '每周三页周报汇总' })).toBeVisible({ timeout: 10_000 });

  const zhText = await page.getByTestId('sidepanel-four-questions').innerText();
  expect(zhText).not.toMatch(/\b(stdio|sse|cua-driver|mcp__)\b/i);
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-1200-zh.png') });

  // Resize to 390px (zh) and verify zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('sidepanel-four-questions')).toBeVisible();
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-390-zh.png') });

  // Test inline Stop/Pause on the live scheduled job in the side panel
  await page.setViewportSize({ width: 1200, height: 800 });
  const jobRow = page.getByTestId('sidepanel-scheduled-job-item').filter({ hasText: '每周三页周报汇总' });
  await expect(jobRow).toBeVisible({ timeout: 10_000 });
  await jobRow.getByTestId('sidepanel-scheduled-job-stop').click();
  await expect(jobRow).toHaveCount(0, { timeout: 10_000 });

  // Switch language to English via settings domain IPC and verify en at 1200px & 390px
  await page.evaluate(async () => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<unknown> };
    }).domainAPI;
    await api?.invoke('settings', 'set', { ui: { language: 'en' } });
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await waitForAppReady(page);
  await openOverviewPanel(page);
  const enText = await page.getByTestId('sidepanel-four-questions').innerText();
  expect(enText).toContain('Environment');
  expect(enText).toContain('Context');
  expect(enText).toContain('Local Operations');
  expect(enText).toContain('Background tasks');
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-1200-en.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('sidepanel-four-questions')).toBeVisible();
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-390-en.png') });
});
