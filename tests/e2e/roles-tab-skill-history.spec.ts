import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from './fixtures/axeTest';
import { openExpertPanel } from './rolesTabHelpers';

test.setTimeout(60_000);

test('role skill history shows the line diff and restores the saved version', async ({ page, baseURL }) => {
  const hub = await openExpertPanel(page);
  const dataDirectory = process.env.CODE_AGENT_E2E_DATA_DIR
    || path.join(os.tmpdir(), `code-agent-e2e-data-${new URL(baseURL!).port}`);
  const memoryDirectory = path.join(dataDirectory, 'roles', '溯真', 'memories');
  const suffix = randomUUID();
  const filename = `skill_weekly_${suffix}.md`;
  const index = path.join(memoryDirectory, '..', 'MEMORY.md');
  const before = await fs.readFile(index, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const receipt = async (phase: 'write' | 'restore') => {
    const output = test.info().outputPath(phase + '.json');
    await promisify(execFile)(process.execPath, [
      '--import', 'tsx', 'tests/e2e/fixtures/weeklySkill.ts', phase, suffix, output,
    ], { env: { ...process.env, CODE_AGENT_DATA_DIR: dataDirectory }, timeout: 30_000 });
    await test.info().attach(phase, { path: output, contentType: 'application/json' });
    return JSON.parse(await fs.readFile(output, 'utf8'));
  };
  try {
    const { original, overwrite, budget } = await receipt('write');
    expect(original.context.join('\n')).toContain('周五复盘项目进度。Keywords: retro, blockers');
    expect(overwrite.context.join('\n')).toContain('周一预测项目成本。Keywords: forecast, spend');
    expect(overwrite.context.join('\n')).not.toContain('retro, blockers');
    await hub.getByTestId('expert-detail-溯真').click();
    const detail = page.getByTestId('role-detail-page-溯真');
    await detail.getByTestId('role-detail-tab-records').click();
    const skill = (name: string) => detail.locator('div.rounded-lg').filter({
      has: page.getByText(name, { exact: true }),
    });
    const row = skill('团队周计划');
    const untouchedRow = skill('费用核对');
    await expect(untouchedRow.getByText('按日期整理发票。')).toBeVisible();
    await expect(untouchedRow.getByRole('button', { name: /查看改动|恢复上一版本/ })).toHaveCount(0);
    await row.getByRole('button', { name: '查看改动' }).click();
    const panel = row.locator('pre[id]');
    await expect(panel).toBeVisible();
    expect(await panel.textContent()).toBe(
      '− 标题：团队周复盘\n+ 标题：团队周计划\n− 描述：周五复盘项目进度\n+ 描述：周一预测项目成本\n' +
      '  核对本周目标。\n− 记录阻塞项和负责人。\n+ 估算下周支出。\n',
    );
    await row.screenshot({ path: test.info().outputPath('compare.png') });
    await row.getByRole('button', { name: '恢复上一版本' }).click();
    const restored = skill('团队周复盘');
    await expect(restored.getByText(/核对本周目标。\s+记录阻塞项和负责人。/)).toBeVisible();
    await expect(restored.getByText('周五复盘项目进度', { exact: true })).toBeVisible();
    await expect(restored.getByRole('button', { name: /查看改动|恢复上一版本/ })).toHaveCount(0);
    const readback = await receipt('restore');
    expect(readback.markdown).toBe(original.markdown);
    expect(readback.other).toBe(budget.markdown);
    expect(readback.context).toEqual(original.context);
    await restored.screenshot({ path: test.info().outputPath('restored.png') });
  } finally {
    await Promise.all([filename, path.join('.history', filename), `skill_budget_${suffix}.md`]
      .map(file => fs.rm(path.join(memoryDirectory, file), { force: true })));
    if (before === null) await fs.rm(index, { force: true });
    else await fs.writeFile(index, before);
  }
});
