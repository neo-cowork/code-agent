import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import type { Message } from '../../src/shared/contract';
import { TOOL_SCREENSHOTS } from '../../src/shared/constants/storage';

test('delegated image pixels are visible in the parent timeline after reloading', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissFirstRunDialogs(page);
  const { token, dataDir } = await page.evaluate(() => {
    const app = window as unknown as { __CODE_AGENT_TOKEN__: string; __CODE_AGENT_DATA_DIR__: string };
    return { token: app.__CODE_AGENT_TOKEN__, dataDir: app.__CODE_AGENT_DATA_DIR__ };
  });
  expect(dataDir).toBeTruthy();
  const headers = { Authorization: `Bearer ${token}` };
  const created = await request.post('/api/sessions', { data: { title: 'Delegated chart preview' }, headers });
  expect(created.ok(), `Create session HTTP ${created.status()}`).toBe(true);
  const sessionId = (await created.json()).data.id as string;

  const dir = join(dataDir, TOOL_SCREENSHOTS.DIR_NAME, sessionId);
  const path = join(dir, 'delegated-chart.png');
  await mkdir(dir, { recursive: true });
  await writeFile(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQKT0LAAI/AW+RQuZeAAAAAElFTkSuQmCC', 'base64'));
  try {
    const toolCallId = `${sessionId}-chart`;
    const now = Date.now();
    const messages: Message[] = [
      { id: `${toolCallId}-user`, role: 'user', content: 'Delegate a chart.', timestamp: now },
      {
        id: `${toolCallId}-call`, role: 'assistant', content: '', timestamp: now + 1,
        toolCalls: [{ id: toolCallId, name: 'Task', arguments: { prompt: 'Draw a chart.', subagent_type: 'coder' } }],
      },
      {
        id: `${toolCallId}-result`, role: 'tool', content: '', timestamp: now + 2,
        toolResults: [{
          toolCallId, success: true, output: 'Chart ready',
          metadata: { images: [{ path, mimeType: 'image/png', alt: 'Chart from the delegated task' }] },
        }],
      },
      { id: `${toolCallId}-final`, role: 'assistant', content: 'The chart is ready.', timestamp: now + 3 },
    ];
    const seeded = await request.post('/api/dev/seed-messages', { headers, data: { sessionId, messages } });
    expect(seeded.ok(), `Seed conversation HTTP ${seeded.status()}`).toBe(true);

    await page.reload();
    await dismissFirstRunDialogs(page);
    await page.locator(`[data-session-id="${sessionId}"]`).first().click();
    const preview = page.getByRole('img', { name: 'Chart from the delegated task' });
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

    await page.reload();
    await expect(preview).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  } finally {
    await rm(path, { force: true });
  }
});
