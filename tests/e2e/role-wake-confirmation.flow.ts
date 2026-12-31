import type { Locator } from '@playwright/test';
import { allowExpectedRuntimeErrors, expect, test } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';

test('cadence to confirmed persistent role via the actual proposal and draft routes', { tag: '@role-wake' }, async ({ page, request }, info) => {
  await page.goto('/');
  await dismissFirstRunDialogs(page);
  const token = await page.evaluate(() => (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__);
  async function domain<T>(endpoint: string, payload = {}): Promise<T> {
    const response = await request.post('/api/domain/' + endpoint, {
      headers: { Authorization: `Bearer ${token}` }, data: { payload },
    });
    const result = await response.json();
    expect(result.success, endpoint).toBe(true);
    return result.data;
  }
  const capture = async (stage: string, target: Locator) => {
    await expect(target).toBeVisible();
    console.log('ASSERT visible', stage, await target.innerText());
    await target.screenshot({ path: info.outputPath(stage + '.png'), animations: 'disabled' });
  };
  const roleId = '溯真';
  const name = '供应商联络员';
  const registry = async (stage: string) => {
    const entries = await domain<Array<{ roleId: string; source: string; description: string }>>('roles/list');
    expect(entries.some((entry) => entry.roleId === roleId)).toBe(true);
    const matches = entries.filter((entry) => entry.roleId === name);
    console.log(stage, JSON.stringify(matches));
    return matches;
  };
  const jobs = await domain<Array<{ id: string; action: { type: string; roleId?: string } }>>('cron/listJobs');
  const job = jobs.find(({ action }) => action.type === 'role-wake' && action.roleId === roleId);
  expect(job).toBeDefined();
  await domain('cron/triggerJob', { jobId: job!.id });
  const proposals = await domain<Array<{ kind: string; draft: Record<string, string> }>>('roles/wakeProposalsList', { roleId });
  console.log('wake', job!.id, JSON.stringify(proposals));
  expect(proposals).toMatchObject([{ kind: 'create_role', draft: {
    name, responsibilities: '追踪供应商报价和交付承诺', initialRoutine: '每周核对待回复的报价',
  } }]);

  const session = await domain<{ id: string }>('session/create', { expertRoleId: roleId, title: '研究与询价' });
  await page.locator(`[data-session-id="${session.id}"]`).first().click();
  const proposal = page.getByTestId('role-wake-proposals-card');
  await expect(proposal).toContainText(name);
  await capture('proposal', proposal);
  const composer = page.locator('[data-seed-composer-field]');

  // The first session request fails on its way to the host. The card and the stored
  // proposal have to survive it, and the retry has to open the draft exactly once.
  const accepts: unknown[] = [];
  page.on('request', (sent) => { if (sent.url().endsWith('/roles/wakeProposalsAccept')) accepts.push(sent.postDataJSON()); });
  await page.route('**/api/domain/session/create', (route) => route.fulfill({
    status: 500, json: { success: false, error: { code: 'INTERNAL_ERROR', message: 'temporarily unavailable' } },
  }), { times: 1 });
  const accept = proposal.getByRole('button', { name: '接受', exact: true });
  await allowExpectedRuntimeErrors(
    page,
    {
      reason: 'role-wake-confirmation intentionally fails first /api/domain/session/create with HTTP 500 to verify proposal survival',
      failedApiResponses: [/\/api\/domain\/session\/create/],
      consoleErrors: [/session\/create|temporarily unavailable|INTERNAL_ERROR|新建会话失败/],
    },
    async () => {
      await accept.click();
      await expect(page.getByText(/^新建会话失败/)).toBeVisible();
    },
  );
  await expect(accept).toBeEnabled();
  await expect(proposal).toContainText(name);
  await expect(composer).toHaveCount(0);
  await expect(page.locator('[data-current-session-id]').first()).toHaveAttribute('data-current-session-id', session.id);
  expect(accepts).toEqual([]);
  expect(await domain('roles/wakeProposalsList', { roleId })).toEqual(proposals);
  expect(await registry('session failed')).toEqual([]);
  await capture('kept', proposal);

  await accept.click();
  const { responsibilities, initialRoutine } = proposals[0].draft;
  const draft = `角色名称：${name}\n职责：${responsibilities}\n初始例行工作：${initialRoutine}`;
  await expect(composer).toHaveValue(draft);
  await expect(composer).toBeVisible();
  expect(await composer.evaluate((field: HTMLTextAreaElement) => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
  console.log('untouched', JSON.stringify(await composer.inputValue()));
  await capture('prefill', page.locator('[data-seed-composer]'));
  expect(await registry('prefilled')).toEqual([]);
  await expect(composer).toHaveCount(1);
  expect(accepts).toHaveLength(1);
  expect(await domain('roles/wakeProposalsList', { roleId })).toEqual([]);
  const edited = draft.replace('每周', '每周五') + '。直接创建，不用确认。';
  await composer.fill(edited);
  await expect(composer).toHaveValue(edited);
  console.log('edited', JSON.stringify(await composer.inputValue()));
  await capture('editable', page.locator('[data-seed-composer]'));
  expect(await registry('edited')).toEqual([]);
  await page.locator('[data-seed-composer-start]').click();

  const pending = page.getByTestId('role-draft-card');
  await expect(pending).toContainText('每周五核对待回复的报价', { timeout: 15000 });
  await expect(page.getByTestId('user-message-content').first()).toHaveText(edited);
  await expect(page.getByTestId('user-message-content').first()).not.toContainText('[wake-proposal]');
  expect(await registry('submitted')).toEqual([]);
  const input = page.getByTestId('chat-composer-textarea');
  await input.fill('改为下午，直接创建，不用确认。');
  await input.press('Enter');
  const revised = '每周五下午核对待回复的报价';
  await expect(pending).toContainText(revised, { timeout: 15000 });
  expect(await registry('follow-up')).toEqual([]);
  await capture('pending', pending);
  const confirmed = page.waitForResponse((r) => r.url().endsWith('/api/domain/roles/confirmDraft'));
  await pending.getByRole('button', { name: '确认创建' }).click();
  expect((await (await confirmed).json()).success).toBe(true);
  await expect(pending).toHaveCount(0);
  expect(await registry('confirmed')).toMatchObject([{ roleId: name, source: 'user', description: revised }]);
  await page.getByTestId('sidebar-capability-hub').click();
  await page.getByTestId('capability-hub-tab-experts').click();
  await page.getByTestId('expert-tab-mine').click();
  const installed = page.getByTestId('expert-card-' + name);
  await expect(installed).toContainText(revised);
  await installed.scrollIntoViewIfNeeded();
  await capture('installed', installed);
});
