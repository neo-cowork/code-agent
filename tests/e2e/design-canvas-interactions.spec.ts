import { expect, test } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lR8aWQAAAABJRU5ErkJggg==';

test('design canvas image drop import, layer inspector controls, and camera gestures stay stable', async ({ page }) => {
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

  // Import an image via the canvas drag-and-drop handler (DesignCanvas.tsx onDrop)
  const dataTransfer = await page.evaluateHandle((base64) => {
    const dt = new DataTransfer();
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], 'design-canvas-smoke.png', { type: 'image/png' });
    dt.items.add(file);
    return dt;
  }, ONE_PIXEL_PNG_BASE64);
  await canvas.dispatchEvent('drop', { dataTransfer });

  // Open side panel and verify the imported image appears in the layer list
  const sidePanelToggle = page.getByTestId('design-canvas-sidepanel-toggle');
  await expect(sidePanelToggle).toBeVisible({ timeout: 10_000 });
  await sidePanelToggle.click();

  const sidePanel = page.getByTestId('design-canvas-sidepanel');
  await expect(sidePanel).toBeVisible({ timeout: 10_000 });
  const layersTab = page.getByTestId('design-canvas-sidepanel-tab-layers');
  await layersTab.click();

  const layerButton = sidePanel.getByRole('button', { name: /design-canvas-smoke|未命名节点/ }).first();
  await expect(layerButton).toBeVisible({ timeout: 15_000 });
  await layerButton.click();

  // Verify layer inspector fields and primary/discard action controls are visible and interactive
  const layerNameLabel = sidePanel.getByText('图层名称');
  await expect(layerNameLabel).toBeVisible();
  const setMainBtn = sidePanel.getByRole('button', { name: '设为主版' });
  const discardBtn = sidePanel.getByRole('button', { name: /^淘汰/ });
  await expect(setMainBtn).toBeVisible();
  await expect(setMainBtn).toBeEnabled();
  await expect(discardBtn).toBeVisible();
  await expect(discardBtn).toBeEnabled();

  await setMainBtn.click();
  await expect(layerButton).toContainText('主版');

  // Camera wheel, Ctrl+wheel zoom, and Space+drag pan gestures stay stable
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

  // Re-open side panel if blank-canvas click collapsed it, then confirm inspector persists
  if (!(await sidePanel.isVisible().catch(() => false))) {
    await sidePanelToggle.click();
    await expect(sidePanel).toBeVisible({ timeout: 5_000 });
  }
  await expect(layerButton).toBeVisible();
  await layerButton.click();
  await expect(layerNameLabel).toBeVisible();
  await expect(discardBtn).toBeVisible();
  await discardBtn.click();
  await expect(layerButton).toContainText('已淘汰');
  await layerButton.click();
  await expect(discardBtn).toBeDisabled();

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
