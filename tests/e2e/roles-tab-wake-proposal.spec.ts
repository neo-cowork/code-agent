import { test, expect } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { WAKE_CREATE_ROLE_PREFIX } from '../../src/shared/contract/roleAssets';

test.setTimeout(60_000);

test('accepting a wake proposal opens a new role session with an editable draft', { tag: '@role-wake' }, async ({ page, request }) => {
  const roleId = 'quote-reviewer';
  const proposal = {
    kind: 'create_role',
    title: 'Give recurring vendor follow-up a dedicated owner',
    draft: {
      name: 'Vendor Liaison',
      responsibilities: 'Track vendor quotes',
      initialRoutine: 'Review outstanding quotes each Friday',
    },
  };
  const draft = JSON.stringify(proposal.draft, null, 2);

  await page.route('**/api/domain/roles/firstWakeGet', (route) =>
    route.fulfill({ json: { success: true, data: null } }));
  await page.route('**/api/domain/roles/wakeProposalsList', (route) =>
    route.fulfill({ json: { success: true, data: [proposal] } }));
  await page.route('**/api/domain/roles/wakeProposalsAccept', async (route) => {
    expect(route.request().postDataJSON().payload).toEqual({ roleId, title: proposal.title });
    await route.fulfill({ json: { success: true, data: { prompt: WAKE_CREATE_ROLE_PREFIX + draft } } });
  });
  await page.goto('/');
  await dismissFirstRunDialogs(page);
  const token = await page.evaluate(() =>
    (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ as string,
  );
  const response = await request.post('/api/domain/session/create', {
    headers: { Authorization: `Bearer ${token}` },
    data: { action: 'create', payload: { expertRoleId: roleId, title: 'Quote reviewer' } },
  });
  expect(response.ok()).toBe(true);
  const created = await response.json();
  expect(created.success).toBe(true);
  const expertSession = created.data.id as string;
  await page.locator(`[data-session-id="${expertSession}"]`).first().click();
  const card = page.getByTestId('role-wake-proposals-card');
  await expect(card).toContainText('创建新角色 · Vendor Liaison');
  await expect(card).toContainText(proposal.draft.responsibilities);
  await expect(card).toContainText(proposal.draft.initialRoutine);

  await card.getByRole('button', { name: '接受', exact: true }).click();

  const composer = page.locator('[data-seed-composer-field]');
  await expect(composer).toHaveValue(
    '角色名称：Vendor Liaison\n职责：Track vendor quotes\n初始例行工作：Review outstanding quotes each Friday',
  );
  await expect(page.locator('[data-current-session-id]').first()).not.toHaveAttribute('data-current-session-id', expertSession);
  await expect(card).toHaveCount(0);
});
