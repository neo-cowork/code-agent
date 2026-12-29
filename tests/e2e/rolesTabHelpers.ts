import { expect, type Page } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';

/** 打开侧栏「能力中心」→ 专家 tab */
export async function openExpertPanel(page: Page) {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissFirstRunDialogs(page);

  await page.getByTestId('sidebar-capability-hub').click();
  const hub = page.getByTestId('capability-hub-page');
  await expect(hub).toBeVisible({ timeout: 15_000 });
  await hub.getByTestId('capability-hub-tab-experts').click();
  await expect(hub.getByTestId('expert-panel')).toBeVisible({ timeout: 15_000 });
  return hub;
}
