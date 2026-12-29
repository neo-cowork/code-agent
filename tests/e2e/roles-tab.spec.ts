// ============================================================================
// Roles E2E - 角色（专家）面板 UI 挂载验证（持久化角色资产，设计 §7/§8 验收 4 的 UI 侧）
// Web Server 模式下运行（无需 Tauri/Electron）
//
// 验证：
//   1. 侧栏「能力中心」→ 专家 tab 可进入
//   2. 预设角色卡片（溯真 / 数据分析师）渲染
//   3. 点「详情」进入角色详情：记录 tab 有 主动性 / 角色记忆 / 工作履历，
//      个性化 tab 有 角色定义编辑器
//   4. 返回列表正常
//
// 前置：webServer 启动时 installBuiltinRoles 会自动安装预设角色，
// 所以角色卡片必然存在（记忆/履历可能为空，空态也是合法渲染）。
//
// 2026-08-18 入口 + 布局迁移（ADR-049）：
//   - 原「打开面板」→ Skills 面板 → 设置弹窗「角色」tab 这条路整条已下线；
//     角色的家是侧栏「能力中心」→ 专家 tab（settingsTabs.ts 的 roles → experts 重定向同源）。
//   - 详情页从「四区块平铺」改成六个 tab（基本信息/个性化/技能/模型/安全/记录），
//     主动性 + 角色记忆 + 工作履历在「记录」，角色定义在「个性化」。
// ============================================================================

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, expect, type Page } from './fixtures/axeTest';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { WAKE_CREATE_ROLE_PREFIX } from '../../src/shared/contract/roleAssets';

test.setTimeout(60_000);

/** 打开侧栏「能力中心」→ 专家 tab */
async function openExpertPanel(page: Page) {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissFirstRunDialogs(page);

  await page.getByTestId('sidebar-capability-hub').click();
  const hub = page.getByTestId('capability-hub-page');
  await expect(hub).toBeVisible({ timeout: 15_000 });
  await hub.getByTestId('capability-hub-tab-experts').click();
  await expect(hub.getByTestId('expert-panel')).toBeVisible({ timeout: 15_000 });
  return hub;
}

test('专家面板渲染预设角色卡片', async ({ page }) => {
  const hub = await openExpertPanel(page);

  // 预设角色卡片（installBuiltinRoles 在 webServer 启动时安装，必然存在）。
  // 卡面显示的是 displayName（会改，如 数据分析师 → 知微），roleId 不会，用 testid 定位。
  await expect(hub.getByTestId('expert-card-溯真')).toBeVisible({ timeout: 15_000 });
  await expect(hub.getByTestId('expert-card-数据分析师')).toBeVisible();

  // 内置来源标记
  await expect(hub.getByTestId('expert-source-溯真')).toBeVisible();

  await page.screenshot({ path: 'screenshots/roles-tab-list.png', fullPage: false });
});

test('角色详情：记录 tab 的 主动性 / 记忆 / 履历 + 个性化 tab 的角色定义', async ({ page }) => {
  const hub = await openExpertPanel(page);

  await hub.getByTestId('expert-detail-溯真').click();
  const detail = page.getByTestId('role-detail-page-溯真');
  await expect(detail).toBeVisible({ timeout: 15_000 });

  // 记录 tab：主动性 + 角色记忆（N）+ 工作履历（记忆/履历可能为空 → 空态也算渲染成功）
  await detail.getByTestId('role-detail-tab-records').click();
  await expect(detail.getByText('主动性', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(detail.getByText(/角色记忆（\d+）/)).toBeVisible();
  await expect(detail.getByText('工作履历', { exact: true })).toBeVisible();

  // 主动性出厂默认为静默档，三档都在
  await expect(detail.getByText('静默', { exact: true })).toBeVisible();
  await expect(detail.getByText('每日简报', { exact: true })).toBeVisible();
  await expect(detail.getByText('实时介入', { exact: true })).toBeVisible();

  // 个性化 tab：角色定义正文编辑器
  await detail.getByTestId('role-detail-tab-personalization').click();
  await expect(detail.getByTestId('role-definition-body')).toBeVisible({ timeout: 10_000 });

  await page.screenshot({ path: 'screenshots/roles-tab-detail.png', fullPage: false });

  // 常驻边界：硬约束块常驻在分段芯片之上，不属于任何一段正文——它由系统强制执行，
  // 而三段正文只进提示词。断言两者同屏且各自独立可见，防止有人再把它塞回某一段里。
  await expect(detail.getByRole('heading', { name: '常驻边界' })).toBeVisible();
  await expect(detail.getByText('不允许对外发送', { exact: true })).toBeVisible();
  await expect(detail.getByTestId('role-personalization-boundary-external-sending')).toBeVisible();
  await expect(detail.getByTestId('role-personalization-save-boundary')).toBeVisible();
  // 「行为准则」段保持原义，没有被边界占用。
  await detail.getByTestId('role-personalization-segment-soul').click();
  await expect(detail.getByRole('heading', { name: '行为准则' })).toBeVisible();
  await expect(detail.getByTestId('role-personalization-soul')).toBeVisible();
  await expect(detail.getByText(/不会让工具真的被挡下来/)).toBeVisible();
  await page.screenshot({ path: 'screenshots/roles-tab-standing-boundary.png', fullPage: false });

  // 返回能力中心
  await detail.getByRole('button', { name: '能力中心' }).click();
  await expect(hub.getByTestId('expert-card-数据分析师')).toBeVisible({ timeout: 10_000 });
});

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

test('主动性开关：开启每日简报 → 立即生效并持久化', async ({ page }) => {
  const hub = await openExpertPanel(page);
  await hub.getByTestId('expert-detail-溯真').click();
  const detail = page.getByTestId('role-detail-page-溯真');
  await detail.getByTestId('role-detail-tab-records').click();
  await expect(detail.getByText('主动性', { exact: true })).toBeVisible({ timeout: 10_000 });

  // 点击「每日简报」档
  await detail.getByText('每日简报', { exact: true }).click();
  await expect(detail.getByText(/每天 09:00 醒来巡检产物/)).toBeVisible({ timeout: 10_000 });

  // 退出再进入详情 → 配置已持久化（settings 写入 + detail 反映）
  await detail.getByRole('button', { name: '能力中心' }).click();
  await hub.getByTestId('expert-detail-溯真').click();
  await detail.getByTestId('role-detail-tab-records').click();
  await expect(detail.getByText('主动性', { exact: true })).toBeVisible({ timeout: 10_000 });
  // 选中态断言走 aria-pressed，不再靠 class 名（旧断言写死 border-emerald-600/70，
  // 该类名已改成 border-badge-success/70，断言从此静默腐烂）。
  const selectedOption = detail.locator('button[aria-pressed="true"]');
  await expect(selectedOption).toHaveCount(1, { timeout: 10_000 });
  await expect(selectedOption).toContainText('每日简报');

  await page.screenshot({ path: 'screenshots/roles-tab-proactivity.png', fullPage: false });

  // 收尾：改回静默（不污染后续测试/环境）
  await detail.getByText('静默', { exact: true }).click();
  await expect(detail.locator('button[aria-pressed="true"]')).toContainText('静默', { timeout: 10_000 });
});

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
