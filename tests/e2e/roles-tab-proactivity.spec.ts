import { test, expect } from './fixtures/axeTest';
import { openExpertPanel } from './rolesTabHelpers';

test.setTimeout(60_000);

test('主动性开关：开启每日简报 → 立即生效并持久化', async ({ page }) => {
  const hub = await openExpertPanel(page);
  await hub.getByTestId('expert-detail-溯真').click();
  const detail = page.getByTestId('role-detail-page-溯真');
  await detail.getByTestId('role-detail-tab-records').click();
  await expect(detail.getByText('主动性', { exact: true })).toBeVisible({ timeout: 10_000 });

  // 点击「每日简报」档
  await detail.getByText('每日简报', { exact: true }).click();
  await expect(detail.getByText(/每天 09:00 醒来巡检产物/)).toBeVisible({ timeout: 10_000 });

  // 退出再进入详情 → 配置已持久化（settings 写入 + detail 反映）
  await detail.getByRole('button', { name: '能力中心' }).click();
  await hub.getByTestId('expert-detail-溯真').click();
  await detail.getByTestId('role-detail-tab-records').click();
  await expect(detail.getByText('主动性', { exact: true })).toBeVisible({ timeout: 10_000 });
  // 选中态断言走 aria-pressed，不再靠 class 名（旧断言写死 border-emerald-600/70，
  // 该类名已改成 border-badge-success/70，断言从此静默腐烂）。
  const selectedOption = detail.locator('button[aria-pressed="true"]');
  await expect(selectedOption).toHaveCount(1, { timeout: 10_000 });
  await expect(selectedOption).toContainText('每日简报');

  await page.screenshot({ path: 'screenshots/roles-tab-proactivity.png', fullPage: false });

  // 收尾：改回静默（不污染后续测试/环境）
  await detail.getByText('静默', { exact: true }).click();
  await expect(detail.locator('button[aria-pressed="true"]')).toContainText('静默', { timeout: 10_000 });
});
