// ============================================================================
// Core E2E Tests - 核心页面功能验证
// Web Server 模式下运行（无需 Tauri/Electron）
// ============================================================================

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { LEARNING_PIPELINE } from '../../src/shared/constants/memory';
import { test, expect } from './fixtures/axeTest';

// 每个测试的超时
test.setTimeout(30_000);

// ----------------------------------------------------------------------------
// 1. 页面加载
// ----------------------------------------------------------------------------
test('应用加载成功', async ({ page }) => {
  await page.goto('/');

  // 验证页面标题或根元素存在
  await expect(page.locator('body')).toBeVisible();

  // 应用主容器（bg-zinc-950）应该渲染出来
  const appContainer = page.locator('.h-screen');
  await expect(appContainer).toBeVisible();
});

// ----------------------------------------------------------------------------
// 2. 侧边栏可见
// ----------------------------------------------------------------------------
test('侧边栏显示', async ({ page }) => {
  await page.goto('/');

  // 侧边栏包含「新会话」按钮
  const newSessionBtn = page.getByRole('button', { name: '新任务' });
  await expect(newSessionBtn).toBeVisible({ timeout: 15_000 });

  // 底部账号入口在未登录时显示「登录」，已登录时显示「用户菜单」。
  await expect(
    page.getByRole('button', { name: '登录' }).or(page.getByRole('button', { name: '用户菜单' })),
  ).toBeVisible();
});

// ----------------------------------------------------------------------------
// 3. 聊天输入框可交互
// ----------------------------------------------------------------------------
test('聊天输入框可输入', async ({ page }) => {
  await page.goto('/');

  // 输入区是 contentEditable 的 div（role=textbox），不是 <input>/<textarea>：
  // toHaveValue 在它身上永远报 "Not an input element"，断言要走文本内容。
  const composer = page.locator('[data-chat-input]');
  await expect(composer).toBeVisible({ timeout: 15_000 });

  // 输入文字
  await composer.fill('你好，这是一条测试消息');
  await expect(composer).toHaveText('你好，这是一条测试消息');
});

// ----------------------------------------------------------------------------
// 4. 新建会话
// ----------------------------------------------------------------------------
test('可以新建会话', async ({ page }) => {
  await page.goto('/');

  // 点击「新会话」按钮
  const newSessionBtn = page.getByRole('button', { name: '新任务' });
  await expect(newSessionBtn).toBeVisible({ timeout: 15_000 });
  await newSessionBtn.click();

  // 空白新会话不进侧栏（只列有内容的会话），但它是当前会话、可直接输入
  await expect(page.locator('[data-current-session-id]').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });
});

test('可以从侧边栏切换会话', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('[data-current-session-id]').first()).toBeVisible({ timeout: 15_000 });

  const sessionItems = page.locator('[data-session-id]');
  const collectIds = () => sessionItems.evaluateAll((items) =>
    Array.from(new Set(items.map((item) => item.getAttribute('data-session-id')).filter(Boolean))),
  );
  let sessionIds = await collectIds();

  if (sessionIds.length < 2) {
    // 全新数据目录上启动时那条空白「新对话」不进侧栏（只列有内容的会话），
    // 所以侧栏可能是空的。用 REST 建带标题的会话（new-session.e2e.spec.ts 已验证过的同一条路），
    // SSE 会把它们推进侧栏。
    const token = await page.evaluate(() =>
      (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ as string | undefined,
    );
    expect(token, 'window.__CODE_AGENT_TOKEN__ missing — static.ts token injection broke').toBeTruthy();
    for (let i = sessionIds.length; i < 2; i += 1) {
      const response = await request.post('/api/sessions', {
        data: { title: `切会话用第 ${i + 1} 条 ${Date.now()}` },
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.ok(), `POST /api/sessions failed: ${response.status()}`).toBe(true);
    }
    await expect(sessionItems.nth(1)).toBeVisible({ timeout: 10_000 });
    sessionIds = await collectIds();
  }

  expect(sessionIds.length).toBeGreaterThanOrEqual(2);
  const currentSessionId = await page.locator('[data-current-session-id]').first().getAttribute('data-current-session-id');
  const targetSessionId = sessionIds.find((id) => id !== currentSessionId);
  expect(targetSessionId).toBeTruthy();

  await page.locator(`[data-session-id="${targetSessionId}"]`).click();
  await expect(page.locator(`[data-session-id="${targetSessionId}"]`)).toHaveAttribute('aria-current', 'true');
});

// ----------------------------------------------------------------------------
// 5. 设置面板可打开（通过 Sidebar 底部用户菜单或 TitleBar）
// ----------------------------------------------------------------------------
test('账号入口可打开登录或设置面板', async ({ page }) => {
  await page.goto('/');
  await dismissFirstRunDialogs(page);

  const loginBtn = page.getByRole('button', { name: '登录' });
  const userMenuBtn = page.getByRole('button', { name: '用户菜单' });
  await expect(loginBtn.or(userMenuBtn)).toBeVisible({ timeout: 15_000 });

  if (await userMenuBtn.isVisible().catch(() => false)) {
    await userMenuBtn.click();
    const settingsBtn = page.getByRole('menuitem', { name: '设置', exact: true });
    await expect(settingsBtn).toBeVisible({ timeout: 5_000 });
    await settingsBtn.click();
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible({ timeout: 5_000 });
    return;
  }

  if (await loginBtn.isVisible().catch(() => false)) {
    await loginBtn.click();
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole('dialog')).toContainText('登录');
    return;
  }
});

// 原名「Workbench 可打开 Skills、上下文与 MCP 设置页」。ADR-049（07-23 拍、07-27 修订）
// 把 Skills/连接器的唯一入口收进侧栏「能力中心」：workbench 的 Skills/上下文面板已下线
// （SkillsPanel 在 renderer 里已无挂载点，「打开面板」按钮在 src 里也已不存在，
// WorkbenchTabs 现在只剩 概览/文件/浏览器/终端/画布）。断言随之改测现在的入口。
test('侧栏能力中心可打开 Skills 与连接器', async ({ page }) => {
  await page.goto('/');
  await dismissFirstRunDialogs(page);
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });

  await page.getByTestId('sidebar-capability-hub').click();
  const hub = page.getByTestId('capability-hub-page');
  await expect(hub).toBeVisible({ timeout: 15_000 });

  await hub.getByTestId('capability-hub-tab-skills').click();
  // Skills 页结构为「已安装 (N) / 发现安装」子 tab；断言稳定的子 tab 标签而非 heading 文案。
  await expect(hub.getByText('发现安装')).toBeVisible({ timeout: 10_000 });
  await expect(hub.getByText(/已安装 \(\d+\)/)).toBeVisible();

  // 连接器已改为服务概览和发现分区，服务器配置收在运行状态详情里。
  await hub.getByTestId('capability-hub-tab-connectors').click();
  await expect(hub.getByRole('heading', { name: '发现更多连接', exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(hub.getByText(/^已连接 \d+\/\d+ 个连接器$/)).toBeVisible();
  await hub.getByRole('heading', { name: '运行状态与本地桥接', exact: true }).click();
  await expect(hub.getByText('服务器配置')).toBeVisible({ timeout: 10_000 });
});

// ----------------------------------------------------------------------------
// 6. TitleBar 按钮功能
// ----------------------------------------------------------------------------
test('TitleBar 按钮可点击', async ({ page }) => {
  await page.goto('/');

  // 等待 TitleBar 渲染
  const titleBar = page.locator('.h-12.flex.items-center');
  await expect(titleBar.first()).toBeVisible({ timeout: 15_000 });

  // 收起开关坐在侧栏自己头上，展开入口在 TitleBar（侧栏收起时它不存在，按钮得另有落脚点）
  const collapseBtn = page.getByTestId('sidebar-collapse');
  await expect(collapseBtn).toBeVisible();

  // 点击折叠侧边栏
  await collapseBtn.click();

  // 折叠后「新会话」按钮应该不可见
  const newSessionBtn = page.getByRole('button', { name: '新任务' });
  await expect(newSessionBtn).not.toBeVisible({ timeout: 3_000 });

  // 从 TitleBar 的展开入口再展开
  await page.getByTestId('titlebar-expand-sidebar').click();
  await expect(newSessionBtn).toBeVisible({ timeout: 3_000 });
});

// ----------------------------------------------------------------------------
// 7. 附件按钮存在
// ----------------------------------------------------------------------------
test('附件按钮可见', async ({ page }) => {
  await page.goto('/');

  const addMenuBtn = page.getByRole('button', { name: '更多输入选项' });
  await expect(addMenuBtn).toBeVisible({ timeout: 15_000 });
  await addMenuBtn.click();

  const uploadBtn = page.getByRole('button', { name: '上传图片或文件' });
  await expect(uploadBtn).toBeVisible({ timeout: 5_000 });
});

// ----------------------------------------------------------------------------
// 8. 页面无 JS 错误
// ----------------------------------------------------------------------------
test('页面无严重 JS 错误', async ({ page }) => {
  const errors: string[] = [];

  page.on('pageerror', (err) => {
    // 过滤掉已知的非致命错误（如 API 调用失败）
    if (!err.message.includes('Failed to fetch') &&
        !err.message.includes('NetworkError') &&
        !err.message.includes('AbortError')) {
      errors.push(err.message);
    }
  });

  await page.goto('/');

  // 等待页面完全加载
  await page.waitForTimeout(3_000);

  // 不应有严重的 JS 错误
  expect(errors).toEqual([]);
});

test('keeps a colliding distilled draft visible and preserves the installed skill', async ({ page, request }) => {
  await page.goto('/');
  const auth = await page.evaluate(() => (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__);
  const session = await request.post('/api/sessions', {
    headers: { Authorization: `Bearer ${auth}` },
    data: { title: 'Skill draft collision' },
  });
  expect(session.ok(), await session.text()).toBe(true);
  const sessionId: string = (await session.json()).data.id;
  const dataDir = process.env.CODE_AGENT_E2E_DATA_DIR
    || path.join(os.tmpdir(), `code-agent-e2e-data-${process.env.E2E_WEB_PORT}`);
  const name = `handwritten-workflow-${Date.now()}`;
  const id = `${name}-draft`;
  const draftDir = path.join(dataDir, LEARNING_PIPELINE.DRAFTS_DIR_NAME, id);
  const draftPath = path.join(draftDir, 'SKILL.md');
  const metaPath = path.join(draftDir, 'draft.json');
  const installedDir = path.join(dataDir, 'skills', name);
  const installedPath = path.join(installedDir, 'SKILL.md');
  const original = `---\nname: ${name}\ndescription: Handwritten instructions\n---\n\nKeep my instructions.\n`;
  try {
    await mkdir(installedDir, { recursive: true });
    await mkdir(draftDir, { recursive: true });
    await writeFile(installedPath, original);
    await writeFile(draftPath, `---\nname: ${name}\ndescription: Draft instructions\n---\n\n[IF checking invoices]\n\nDraft instructions.\n`);
    await writeFile(metaPath, JSON.stringify({
      id, name, description: 'Draft instructions', patternKey: id,
      origin: 'telemetry-distilled', toolSequence: ['Read'], occurrences: 3,
      status: 'pending', createdAt: Date.now(), sessionId,
    }));

    await page.reload();
    await dismissFirstRunDialogs(page);
    await page.locator(`[data-session-id="${sessionId}"]`).first().click();
    const card = page.getByTestId('skill-draft-card');
    await expect(card.getByRole('alert')).toContainText('已有同名技能');
    const readFiles = () => Promise.all([installedPath, draftPath, metaPath].map(file => readFile(file)));
    const before = await readFiles();
    expect(before[0].toString()).toBe(original);
    expect(before[1].toString()).toContain('Draft instructions.');
    expect(JSON.parse(before[2].toString())).toMatchObject({ id, name, status: 'pending' });
    const confirm = card.getByRole('button', { name: '采纳' });
    const confirmation = page.waitForResponse(response => response.url().endsWith('/api/skill/draft/confirm')
      && response.request().method() === 'POST'
      && response.request().postData()?.includes(id) === true);
    await confirm.click();
    const response = await confirmation;
    expect(await response.text()).toContain('SKILL_DRAFT_NAME_CONFLICT');
    expect(await response.json()).toEqual({ success: false, error: 'SKILL_DRAFT_NAME_CONFLICT' });
    await expect(card.getByRole('alert')).toContainText('已有同名技能');
    await expect(confirm).toBeEnabled();
    expect(await readFiles()).toEqual(before);
    expect(await readFile(installedPath, 'utf8')).toBe(original);
    expect(await readFile(metaPath, 'utf8')).toContain('"status":"pending"');
  } finally {
    await rm(draftDir, { recursive: true, force: true });
    await rm(installedDir, { recursive: true, force: true });
  }
});
