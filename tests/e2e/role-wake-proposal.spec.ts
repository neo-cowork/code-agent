import { expect, test } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { WAKE_CREATE_ROLE_PREFIX } from '../../src/shared/contract/roleAssets';

test('accepting a wake proposal opens a new role session with an editable draft', async ({ page }) => {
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
  // Start in an expert thread. The second creation request goes through the real session handler.
  await page.route('**/api/domain/session/create', async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    expect(result.success).toBe(true);
    result.data.metadata = { ...result.data.metadata, expertThread: { roleId, setAt: Date.now() } };
    await route.fulfill({ response, json: result });
  }, { times: 1 });

  await page.goto('/');
  await dismissFirstRunDialogs(page);
  await page.getByRole('button', { name: '新任务', exact: true }).click();
  const card = page.getByTestId('role-wake-proposals-card');
  await expect(card).toContainText('创建新角色 · Vendor Liaison');
  await expect(card).toContainText(proposal.draft.responsibilities);
  await expect(card).toContainText(proposal.draft.initialRoutine);

  const expertSession = await page.locator('[data-current-session-id]').first().getAttribute('data-current-session-id');
  await card.getByRole('button', { name: '接受', exact: true }).click();

  const composer = page.locator('[data-seed-composer-field]');
  await expect(composer).toHaveValue(draft);
  await expect(page.locator('[data-current-session-id]').first()).not.toHaveAttribute('data-current-session-id', expertSession!);
  await expect(card).toHaveCount(0);
});
