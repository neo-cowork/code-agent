// ============================================================================
// 二级页架构 E2E（批 C / PR-C1）—— 真 webServer + 真 store + 真 DOM
//
// 钉三件事（改动是布局与路由面，组件单测看不见）：
//   1. 可达：侧栏三个入口分别打开能力中心 / 资料库 / 自动化
//   2. 不接管整窗：二级页在位时**左侧边栏仍然可见可点**（这是本批的核心改动，
//      改回 fixed inset-0 会当场红）；侧栏对应行 aria-current="page"
//   3. 可返回 + 深链不死：侧栏横向切换三页互不残留；点会话回到聊天区；
//      能力中心页内 tab 深链（capability-hub-tab-*）仍可切换
// ============================================================================

import { STANDING_REFRESH_FAILURE } from '../../src/shared/artifactStandingRefresh';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { test, expect, type Page } from './fixtures/axeTest';
import { installGeometrySensor, type GeometrySensor } from './fixtures/geometrySensor';
import { waitForLayoutSettle } from './fixtures/geometryScenarios';

test.setTimeout(90_000);

const PAGES = [
  { entry: 'sidebar-capability-hub', page: 'capability-hub-page' },
  { entry: 'sidebar-capability-library', page: 'library-panel' },
  { entry: 'sidebar-capability-automation', page: 'cron-center-panel' },
] as const;

async function waitForAppReady(page: Page, sensor?: GeometrySensor): Promise<void> {
  const ssePromise = page.waitForResponse((resp) => resp.url().includes('/api/events'), { timeout: 20_000 });
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  // 首启浮层会吃掉侧栏点击：①文件夹信任 ②连接模型 onboarding ③被 onboarding「跳过」送进的设置页
  for (const name of ['信任并加载', '跳过，稍后在设置里配置', '返回应用']) {
    const btn = page.getByRole('button', { name });
    await btn.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    if (await btn.first().isVisible().catch(() => false)) {
      await btn.first().click();
      await expect(btn.first()).toBeHidden({ timeout: 10_000 });
    }
  }
  await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible({ timeout: 15_000 });
  await sensor?.markInteractive();
}

test('同事名册只在点击入口后出现在右侧，切换页面后退出', async ({ page }) => {
  await waitForAppReady(page);
  const entry = page.getByTestId('sidebar-capability-roster');
  const roster = page.getByTestId('roster-page');
  await expect(entry).toBeVisible();
  await expect(roster).toHaveCount(0);
  await expect(page.getByPlaceholder('搜索同事')).toHaveCount(0);
  await entry.click();
  await expect(entry).toHaveAttribute('aria-current', 'page');
  await expect(roster).toHaveAttribute('data-page-variant', 'inline');
  await expect(roster.getByTestId('roster-page-lead')).toBeVisible();
  const search = roster.getByRole('searchbox');
  await search.fill('万卷');
  await expect(roster.getByRole('button', { name: /万卷/ })).toBeVisible();
  await expect(roster.getByTestId('roster-page-lead')).toHaveCount(0);
  await page.getByTestId('sidebar-capability-hub').click();
  await expect(roster).toHaveCount(0);
  await expect(page.getByTestId('capability-hub-page')).toBeVisible();
});

test('三个二级页可达，且都不接管整窗——侧栏常驻可见', async ({ page, geometrySensor }) => {
  await waitForAppReady(page, geometrySensor);
  const sidebar = page.getByTestId('sidebar-capability-zone');

  for (const { entry, page: pageTestId } of PAGES) {
    await page.getByTestId(entry).click();
    const secondary = page.getByTestId(pageTestId);
    await expect(secondary).toBeVisible({ timeout: 15_000 });

    // 核心契约：inline 而非 fixed 整窗覆盖
    await expect(secondary).toHaveAttribute('data-page-variant', 'inline');
    // 侧栏没被盖住：仍可见，且三个入口都还点得到（横向切换就靠它们）
    await expect(sidebar).toBeVisible();
    for (const { entry: other } of PAGES) {
      await expect(page.getByTestId(other)).toBeVisible();
    }
    // 当前页在侧栏读得出来
    await expect(page.getByTestId(entry)).toHaveAttribute('aria-current', 'page');
    // 页内不再画「返回应用」——返回语义已交给侧栏
    await expect(secondary.getByTestId('full-screen-page-back')).toHaveCount(0);
  }

  // 横向切换互斥：停在自动化时，前两页已卸载
  await expect(page.getByTestId('capability-hub-page')).toHaveCount(0);
  await expect(page.getByTestId('library-panel')).toHaveCount(0);
});

test('侧栏会话列表的滚动条不挤内容轨——右轨与账号区箭头同轴的前提', async ({ page }) => {
  const geometrySensor = await installGeometrySensor(page, {
    scrollContainers: [{ selector: '[data-testid="sidebar-session-scroll"]', region: 'sidebar' }],
    rightEdgeAlignments: [{
      subject: '[data-testid="sidebar-session-scroll"]',
      siblings: ['[data-testid="sidebar-capability-zone"]'],
      maxOverhangPx: 1,
    }],
  });
  await waitForAppReady(page);
  const scroll = page.getByTestId('sidebar-session-scroll');
  await expect(scroll).toBeVisible({ timeout: 15_000 });
  const sibling = page.getByTestId('sidebar-capability-zone');
  await expect(sibling).toBeVisible({ timeout: 15_000 });

  // 全局 ::-webkit-scrollbar 是 6px 占位式滚动条。它**可以存在**（产品负责人 2026-07-28
  // 对着 Codex 拍板：滚动条要看得见，只是不能挤内容），关键是别让它把列表内的右轨
  // 相对不滚动的兄弟块左移——那正是 206 vs 212 错轴的成因。
  // 做法是侧栏根让出一条同宽窄带、列表用等宽负 margin 要回去，于是：
  //   列表**内容盒**宽度 === 不滚动兄弟块（能力区）的宽度。
  // 这条不变量对「溢出 / 不溢出」都成立，所以先强制溢出再比。
  // maxHeight 是测试夹具，必须在 markInteractive 之前落地，否则 assertClean 会把
  // 这次主动缩短记成 post-interactive layout-shift。
  const widths = await scroll.evaluate((node) => {
    const el = node as HTMLElement;
    el.style.maxHeight = '40px'; // 与会话数无关地制造溢出
    return {
      overflowing: el.scrollHeight > el.clientHeight,
      clientWidth: el.clientWidth,
      offsetWidth: el.offsetWidth,
    };
  });
  await waitForLayoutSettle(page);
  await geometrySensor.markInteractive();
  const siblingWidth = await sibling.evaluate((node) => (node as HTMLElement).offsetWidth);
  expect(widths.overflowing).toBe(true);
  // 滚动条确实还在（占了自己那条窄带），没有被藏掉
  expect(widths.offsetWidth).toBeGreaterThan(widths.clientWidth);
  // 但内容轨与兄弟块同宽 ⇒ 右轨不左移
  expect(widths.clientWidth).toBe(siblingWidth);
  await geometrySensor.assertClean();
});

test('点会话回到聊天区，二级页让位', async ({ page, geometrySensor }) => {
  await waitForAppReady(page, geometrySensor);

  const newTaskBtn = page.getByTestId('sidebar-new-task');
  await expect(newTaskBtn).toBeVisible({ timeout: 15_000 });
  await newTaskBtn.click();
  const chat = page.locator('[data-current-session-id]').first();
  await expect(chat).toBeVisible({ timeout: 15_000 });

  // A new task can be an unlisted draft. Open a listed home and remember its
  // sidebar row before the secondary page unmounts ChatView.
  await page.getByTestId('sidebar-capability-roster').click();
  await page.getByTestId('roster-page').getByRole('button', { name: /万卷/ }).click();
  await expect(chat).toHaveAttribute('data-current-session-id', /.+/);
  const home = await chat.getAttribute('data-current-session-id');
  const activeSession = page.getByTestId(`sidebar-session-${home}`);
  await expect(activeSession).toBeVisible({ timeout: 15_000 });

  await page.getByTestId('sidebar-capability-hub').click();
  await expect(page.getByTestId('capability-hub-page')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-chat-input]')).toHaveCount(0);

  // 点的是**当前**会话（switchSession 早退分支）——照样必须回得来
  await activeSession.click();
  await expect(chat).toHaveAttribute('data-current-session-id', home!);
  await expect(page.getByTestId('capability-hub-page')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });
});

test('能力中心页内 tab 深链仍可切换', async ({ page, geometrySensor }) => {
  await waitForAppReady(page, geometrySensor);
  await page.getByTestId('sidebar-capability-hub').click();
  await expect(page.getByTestId('capability-hub-page')).toBeVisible({ timeout: 15_000 });

  for (const tab of ['skills', 'connectors', 'experts']) {
    const tabBtn = page.getByTestId(`capability-hub-tab-${tab}`);
    await expect(tabBtn).toBeVisible({ timeout: 10_000 });
    await tabBtn.click();
    await expect(tabBtn).toHaveAttribute('aria-selected', 'true');
  }
});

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

test('900px roster tabs through the lead and every expert, opens with Enter and preserves the first draft', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/');
  await dismissFirstRunDialogs(page);
  await page.getByTestId('titlebar-expand-sidebar').click();
  const entry = page.getByTestId('sidebar-capability-roster');
  const roster = page.getByTestId('roster-page');
  const experts = roster.locator('button[data-testid^="roster-page-"]:not([data-testid="roster-page-lead"])');
  const input = page.getByTestId('chat-composer-textarea');
  const chat = page.locator('[data-current-session-id]');
  await entry.click();
  await expect(experts.nth(1)).toBeVisible();
  const first = await experts.first().getAttribute('data-testid');
  await experts.first().click();
  await expect(chat).toHaveAttribute('data-current-session-id', /.+/);
  const home = await chat.getAttribute('data-current-session-id');
  const draft = '明天再核对会议纪要 — draft 42';
  await input.fill(draft);
  await expect(input).toHaveAttribute('data-plain-text', draft);

  await entry.click();
  await expect(experts.nth(1)).toBeVisible();
  await roster.getByRole('searchbox').focus();
  // Group toggles and chat expanders are tab stops between the person rows.
  const people = roster.locator('button[data-testid^="roster-page-"]');
  await expect(people.first()).toHaveAttribute('data-testid', 'roster-page-lead');
  const count = await people.count();
  const stops = await roster.getByRole('button').count();
  let visited = 0;
  for (let i = 0; i < stops && visited < count; i++) {
    await page.keyboard.press('Tab');
    if (await people.nth(visited).evaluate(row => row === document.activeElement)) visited++;
  }
  expect(visited).toBe(count);
  await expect(experts.last()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(roster).toHaveCount(0);
  await expect(chat).toHaveAttribute('data-current-session-id', /.+/);
  await expect(chat).not.toHaveAttribute('data-current-session-id', home!);
  await expect(input).toHaveAttribute('data-plain-text', '');
  await expect(page.getByTestId('unsent-draft-put-back')).toHaveCount(0);

  await entry.click();
  await roster.getByTestId(first!).click();
  await expect(chat).toHaveAttribute('data-current-session-id', home!);
  const restore = page.getByTestId('unsent-draft-put-back');
  await expect(input.and(page.locator(`[data-plain-text="${draft}"]`)).or(restore)).toBeVisible();
  if (await restore.isVisible()) await restore.click();
  await expect(input).toHaveAttribute('data-plain-text', draft);
});
