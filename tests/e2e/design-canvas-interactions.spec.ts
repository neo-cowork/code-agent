import { expect, test } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';

test('design canvas tab, side panel toggle, and camera gestures stay stable', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/');
  await dismissFirstRunDialogs(page);

  const newSessionBtn = page.getByRole('button', { name: /新任务|新会话/ }).first();
  await expect(newSessionBtn).toBeVisible({ timeout: 15_000 });
  await newSessionBtn.click();
  await expect(page.locator('[data-current-session-id]').first()).toBeVisible({ timeout: 10_000 });

  const expandBtn = page.locator('[data-testid="titlebar-expand-workbench"]');
  await expandBtn.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (await expandBtn.isVisible().catch(() => false)) await expandBtn.click();

  const entryBtn = page.locator('[data-testid="open-workbench-view-design-canvas"]');
  await expect(entryBtn).toBeVisible({ timeout: 10_000 });
  await entryBtn.click();

  const canvasTab = page.getByTestId('design-canvas-tab');
  await expect(canvasTab).toBeVisible({ timeout: 15_000 });

  const canvas = page.getByTestId('design-canvas');
  await expect(canvas).toBeVisible({ timeout: 10_000 });
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);

  // Side panel toggle opens and collapses cleanly without blocking canvas
  const sidePanelToggle = page.getByTestId('design-canvas-sidepanel-toggle');
  await expect(sidePanelToggle).toBeVisible({ timeout: 10_000 });
  await expect(sidePanelToggle).toHaveAttribute('aria-expanded', 'false');
  await sidePanelToggle.click();
  await expect(sidePanelToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('design-canvas-sidepanel')).toBeVisible({ timeout: 5_000 });
  await sidePanelToggle.click();
  await expect(sidePanelToggle).toHaveAttribute('aria-expanded', 'false');

  // Camera wheel, Ctrl+wheel zoom, and Space+drag pan gestures stay responsive
  const emptyGuide = page.getByTestId('design-canvas-empty-guide');
  await expect(emptyGuide).toBeVisible({ timeout: 10_000 });

  const center = {
    x: box!.x + box!.width / 2,
    y: box!.y + box!.height / 2,
  };

  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, 220);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -180);
  await page.keyboard.up('Control');

  await page.keyboard.down('Space');
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 80, center.y + 30, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');

  await expect(canvas).toBeVisible();
  await expect(emptyGuide).toBeVisible();
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
