import { expect, test } from '@playwright/test';
import { STANDING_REFRESH_FAILURE } from '../../src/shared/artifactStandingRefresh';
import { dismissFirstRunDialogs } from './firstRunDialogs';

test('shows refresh and rollback status and lets users manage refresh from Library', async ({ page }) => {
  const timestamp = Date.UTC(2026, 1, 3, 12, 30);
  const items = ['active', 'failed', 'ordinary'].map((id) => ({
    id,
    projectId: null,
    title: `${id}.html`,
    kind: 'artifact',
    pathOrUri: `/data/${id}.html`,
    tags: [],
    learnStatus: 'ready',
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  let enabled = true;
  let instruction = 'Summarize the latest metrics';

  // Keep the real web app and browser interactions while supplying deterministic IPC data.
  await page.route('**/api/domain/library/list', (route) =>
    route.fulfill({ json: { success: true, data: items } }));
  await page.route('**/api/domain/workspace/getPublishInfo', (route) => {
    const { filePath } = route.request().postDataJSON().payload;
    const failed = filePath === items[1].pathOrUri;
    const standingRefresh = filePath === items[2].pathOrUri ? undefined : {
      jobId: failed ? 'failed-job' : 'active-job',
      enabled: failed ? enabled : true,
      cadence: 'daily',
      instruction,
      lastRunAt: timestamp,
      ...(failed ? { lastRefreshFailed: { at: timestamp, reason: STANDING_REFRESH_FAILURE.fileMissing } } : {}),
    };
    return route.fulfill({
      json: { success: true, data: { publishState: { kind: 'draft' }, publishedVersions: [], standingRefresh } },
    });
  });
  await page.route('**/api/domain/cron/saveArtifactRefresh', (route) => {
    const payload = route.request().postDataJSON().payload;
    expect(payload.jobId).toBe('failed-job');
    expect(payload.filePath).toBe(items[1].pathOrUri);
    instruction = payload.instruction;
    return route.fulfill({ json: { success: true, data: { id: 'failed-job' } } });
  });
  await page.route('**/api/domain/cron/updateJob', (route) => {
    const { jobId, updates } = route.request().postDataJSON().payload;
    expect(jobId).toBe('failed-job');
    expect(updates).toEqual({ enabled: false });
    enabled = updates.enabled;
    return route.fulfill({ json: { success: true, data: { id: jobId, enabled } } });
  });

  await page.goto('/');
  await dismissFirstRunDialogs(page);
  const back = page.getByRole('button', { name: '返回应用' });
  if (await back.isVisible()) await back.click();
  await page.getByTestId('sidebar-capability-library').click();

  const active = page.locator('[data-library-item="active"]');
  const failed = page.locator('[data-library-item="failed"]');
  const ordinary = page.locator('[data-library-item="ordinary"]');
  const frequency = /自动更新 · 每天|Auto-update · Daily/;
  const details = /自动更新详情|Auto-update details/;
  const rollback = /更新失败 · 已保留上一版|Update failed · previous version kept/;
  await expect(active.getByText(frequency)).toBeVisible();
  await expect(active.getByText(/上次更新 ·|Last updated ·/)).toHaveAttribute('datetime', new Date(timestamp).toISOString());
  await expect(ordinary.getByRole('button', { name: details })).toHaveCount(0);
  await expect(ordinary.getByRole('button')).toHaveCount(4);
  await expect(failed.getByText(rollback)).toBeVisible();
  await failed.getByRole('button', { name: details }).click();

  const detail = page.getByTestId('library-versions-failed');
  const edit = detail.getByRole('button', { name: /编辑更新指令|Edit update instruction/ });
  await expect(detail.getByText(rollback)).toBeVisible();
  await edit.click();
  const input = detail.getByRole('textbox', { name: /更新指令|Refresh instruction/ });
  await expect(input).toHaveValue(instruction);
  await input.fill('Include month-over-month totals');
  await detail.getByRole('button', { name: /保存|Save/ }).click();
  await expect(edit).toBeVisible();
  await edit.click();
  await expect(input).toHaveValue('Include month-over-month totals');
  await detail.getByRole('button', { name: /取消|Cancel/ }).click();
  await detail.getByRole('button', { name: /关闭自动更新|Disable auto-update/ }).click();
  await expect(failed).toBeVisible();
  await expect(failed.getByText(rollback)).toHaveCount(0);
  await expect(failed.getByRole('button', { name: details })).toHaveCount(0);
});
