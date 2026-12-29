import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';

const NAME = '供应商联络员';
const ANSWER = '三家供应商的报价和交期都已核对。';
const REASON = '连续三周的调研都需要跟进报价，建议由专人接手。';
const REQUEST = '三周询价又来了，帮我把供应商的报价和交期再跟进一遍。';

async function open(page: Page, request: APIRequestContext, info: TestInfo) {
  await page.goto('/');
  await dismissFirstRunDialogs(page);
  const token = await page.evaluate(() => (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__);
  const domain = async <T>(endpoint: string, payload = {}): Promise<T> => {
    const response = await request.post('/api/domain/' + endpoint, {
      headers: { Authorization: `Bearer ${token}` }, data: { payload },
    });
    const result = await response.json();
    expect(result.success, endpoint).toBe(true);
    return result.data;
  };
  return {
    domain,
    openChat: async (payload: object) => {
      const session = await domain<{ id: string }>('session/create', payload);
      await page.locator(`[data-session-id="${session.id}"]`).first().click();
      await expect(page.locator('[data-current-session-id]').first()).toHaveAttribute('data-current-session-id', session.id);
      return session.id;
    },
    send: async (text: string) => {
      const input = page.getByTestId('chat-composer-textarea');
      await input.fill(text);
      await input.press('Enter');
    },
    capture: async (stage: string, target: Locator) => {
      await expect(target).toBeVisible();
      console.log('ASSERT visible', stage, JSON.stringify(await target.innerText()));
      await page.screenshot({ path: info.outputPath(stage + '.png'), animations: 'disabled' });
    },
    installed: async (stage: string) => {
      const entries = await domain<Array<{ roleId: string; source: string; description: string }>>('roles/list');
      const matches = entries.filter((entry) => entry.roleId === NAME);
      console.log('registry', stage, JSON.stringify(matches));
      return matches;
    },
  };
}

test('a role suggests a new role in its own chat and the user confirms it', { tag: '@role-wake' }, async ({ page, request }, info) => {
  const roleId = '牧之';
  const app = await open(page, request, info);
  const sessionId = await app.openChat({ expertRoleId: roleId, title: '询价跟进' });
  expect(await app.domain('roles/wakeProposalsList', { roleId })).toEqual([]);

  await app.send(REQUEST);
  const card = page.getByTestId('role-wake-proposals-card');
  await expect(card).toContainText(NAME, { timeout: 15_000 });
  await expect(page.getByText(ANSWER)).toBeVisible();
  await expect(page.getByText(REASON)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/wake_proposals|create_role|new_role_suggestion/);
  await expect(page.locator('[data-current-session-id]').first()).toHaveAttribute('data-current-session-id', sessionId);
  const proposals = await app.domain<unknown[]>('roles/wakeProposalsList', { roleId });
  console.log('stored', JSON.stringify(proposals));
  expect(proposals).toMatchObject([{ kind: 'create_role', draft: {
    name: NAME, responsibilities: '追踪供应商报价和交付承诺', initialRoutine: '每周核对待回复的报价',
  } }]);
  expect(await app.installed('suggested')).toEqual([]);
  await app.capture('chat-proposal', card);

  // Reopening the chat reads the saved reply, which has to be as clean as the streamed one.
  await page.reload();
  await expect(page.getByText(ANSWER)).toBeVisible();
  await expect(page.getByText(REASON)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/wake_proposals|create_role|new_role_suggestion/);
  await expect(card).toContainText(NAME);

  await card.getByRole('button', { name: '接受', exact: true }).click();
  const composer = page.locator('[data-seed-composer-field]');
  await expect(composer).toHaveValue(`角色名称：${NAME}\n职责：追踪供应商报价和交付承诺\n初始例行工作：每周核对待回复的报价`);
  expect(await app.installed('accepted')).toEqual([]);
  await app.capture('chat-prefill', composer);
  await composer.fill((await composer.inputValue()).replace('每周', '每周五'));
  await page.locator('[data-seed-composer-start]').click();

  const pending = page.getByTestId('role-draft-card');
  await expect(pending).toContainText('每周五核对待回复的报价', { timeout: 15_000 });
  expect(await app.installed('proposed')).toEqual([]);
  await app.capture('chat-confirmation', pending);
  const confirmed = page.waitForResponse((r) => r.url().endsWith('/api/domain/roles/confirmDraft'));
  await pending.getByRole('button', { name: '确认创建' }).click();
  expect((await (await confirmed).json()).success).toBe(true);
  expect(await app.installed('confirmed')).toMatchObject([{ source: 'user', description: '每周五核对待回复的报价' }]);

  // The other flows on this server start without the role.
  await app.domain('roles/deleteRole', { roleId: NAME });
});

test('a role picked in an ordinary chat suggests once, and stays quiet after a dismissal', { tag: '@role-wake' }, async ({ page, request }, info) => {
  const roleId = '青禾';
  const app = await open(page, request, info);
  await app.openChat({ title: '普通对话' });
  const input = page.getByTestId('chat-composer-textarea');
  await input.click();
  await page.keyboard.insertText('/agent ' + roleId);
  await page.locator('[data-agent-command-autocomplete] button').filter({ hasText: roleId }).first().click();
  await expect(page.getByTestId('chat-input-agent-chip')).toContainText(roleId);

  await app.send(REQUEST);
  const card = page.getByTestId('role-wake-proposals-card');
  await expect(card).toContainText(NAME, { timeout: 15_000 });
  await app.capture('side-chat-proposal', card);
  await card.getByRole('button', { name: '先不', exact: true }).click();
  await expect(card).toHaveCount(0);

  // The model writes the same reply with the same block. The work shows again, and the case for the role does not:
  // its one occurrence is in the reply from before the dismissal.
  await app.send(REQUEST);
  await expect(page.getByText(ANSWER)).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId('chat-composer-textarea')).toBeEnabled();
  await page.waitForTimeout(1_000);
  await expect(page.getByText(REASON)).toHaveCount(1);
  await expect(card).toHaveCount(0);
  expect(await app.domain('roles/wakeProposalsList', { roleId })).toEqual([]);
  expect(await app.installed('dismissed')).toEqual([]);
  await app.capture('side-chat-after-dismissal', page.getByText(ANSWER).last());

  // A reply with nothing but the dismissed suggestion must not bring it back as text.
  await app.send(REQUEST + '只写建议。');
  const neutral = page.getByText('这次没有新的内容要补充。');
  await expect(neutral).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('body')).not.toContainText(/安排专人跟进供应商|wake_proposals/);
  await page.reload();
  await expect(neutral).toBeVisible();
  await expect(page.getByText(ANSWER)).toHaveCount(2);
  await expect(page.getByText(REASON)).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText(/安排专人跟进供应商|wake_proposals/);
  await expect(card).toHaveCount(0);
  await app.capture('side-chat-bare-suggestion', neutral);
});
