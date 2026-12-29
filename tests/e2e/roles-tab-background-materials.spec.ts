import { test, expect } from './fixtures/axeTest';
import { openExpertPanel } from './rolesTabHelpers';

test.setTimeout(60_000);

test('角色详情可以添加和删除背景资料', async ({ page }) => {
  const hub = await openExpertPanel(page);
  await hub.getByTestId('expert-detail-溯真').click();
  const detail = page.getByTestId('role-detail-page-溯真');
  const section = detail.locator('section').filter({ has: page.getByRole('heading', { name: '背景资料' }) });
  const add = section.getByRole('button', { name: '添加资料' });
  const save = section.getByRole('button', { name: '保存', exact: true });
  for (const [kind, title, value] of [
    ['链接', '运输入口', 'https://example.org/dispatch'],
    ['文本笔记', '装箱说明', '按托盘分组。'],
  ]) {
    await add.click();
    await section.getByRole('button', { name: kind, exact: true }).click();
    await section.getByLabel('标题', { exact: true }).fill(title);
    await section.getByLabel(kind, { exact: true }).fill(value);
    await save.click();
    await expect(section.getByRole('button', { name: '删除 ' + title })).toBeVisible();
  }
  await add.click();
  await detail.getByRole('button', { name: '本地文件' }).click();
  await detail.getByLabel('本地文件', { exact: true }).setInputFiles({
    name: 'role-material-fixture.md', mimeType: 'text/markdown', buffer: Buffer.from('Private to this role.'),
  });
  await detail.getByRole('button', { name: '保存', exact: true }).click();
  await expect(section.getByRole('button', { name: '删除 role-material-fixture.md' })).toBeVisible();
  await expect(detail.getByText('role-material-fixture.md', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: '能力中心' }).click();
  await hub.getByTestId('expert-detail-溯真').click();
  await expect(section.getByRole('listitem')).toHaveCount(3);
  for (const title of ['运输入口', '装箱说明']) {
    await section.getByRole('button', { name: '删除 ' + title }).click();
    await expect(section.getByText(title, { exact: true })).toHaveCount(0);
  }
  await detail.getByRole('button', { name: '删除 role-material-fixture.md' }).click();
  await expect(detail.getByText('role-material-fixture.md', { exact: true })).toHaveCount(0);
});
