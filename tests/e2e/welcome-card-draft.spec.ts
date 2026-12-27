// 欢迎页示例卡 × 真实键盘草稿（N-FIX-WELCOME-CARD-DRAFT-EMPTY-SESSION / FB-581）
// 组件单测只能用 handle.setDraft 填草稿；这里用 page.keyboard.type 打进 contenteditable，
// 覆盖「真实输入 → latestValueRef → hasDraftOccupancy」这条单测够不到的链路。
import { test, expect, type Page } from './fixtures/axeTest';

test.setTimeout(60_000);

const CARDS = [
  { key: 'meeting-notes', title: /整理一份会议纪要|Write up meeting minutes/, promptHead: /把下面这段会议速记整理成正式会议纪要|Turn this raw meeting scribble/ },
  { key: 'weekly-report', title: /写一份本周工作周报|status report/i, promptHead: /帮我把这周的工作要点写成一份|Turn this week/ },
  { key: 'sales-data', title: /分析一组销售数据|Analyze a sales spreadsheet/, promptHead: /分析下面这份月度销售数据|Analyze this monthly sales dataset/ },
  { key: 'competitor-brief', title: /搜一份竞品简报|Research a competitor brief/, promptHead: /写一份竞品简报|Write a competitor brief/ },
] as const;
const DRAFT = 'draft XY77 keep test';
const NO_MODEL_NOTICE = /No API Key for .+ yet|尚未配置 API Key/;

async function openFreshWelcome(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  // 引导弹层按线上语言设置渲染（按钮可能是中文或英文），firstRunDialogs 只认中文，这里中英都认。
  const skip = page.getByRole('button', { name: /跳过，稍后在设置里配置|Skip for now/ });
  await skip.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await page.getByRole('button', { name: /^(新任务|New task)/ }).click();
  await expect(page.getByTestId('chat-welcome-title')).toBeVisible({ timeout: 10_000 });
}

// 「不建会话」的判据：当前会话 id 不变。侧栏行数不能用：空白会话一旦有草稿，
// 侧栏会按设计显示这一行（草稿例外），行数会 +1 但并没有新建会话。
const sessionCount = (page: Page) => page.locator('[data-current-session-id]').first().getAttribute('data-current-session-id');
const composerText = (page: Page) => page.getByTestId('chat-composer-textarea').innerText();

for (const card of CARDS) {
  test(`有草稿时点「${card.key}」卡：不建会话、草稿保留、模板空行追加、输入框聚焦`, async ({ page }) => {
    await openFreshWelcome(page);
    const composer = page.getByTestId('chat-composer-textarea');
    await composer.click();
    await page.keyboard.type(DRAFT);
    await expect(composer).toContainText(DRAFT);

    const before = await sessionCount(page);
    const urlBefore = page.url();
    await page.getByRole('button', { name: card.title }).click();

    await expect(composer).toContainText(DRAFT);
    // 没配模型的 e2e 环境里，误走 onSend 会被拦下并弹「先配置一个模型」提示（也会跳去设置页）——
    // 草稿路径下它绝不能出现，这是「没有调用 onSend」的可观测证据。
    await page.waitForTimeout(1_000);
    await expect(page.locator('body')).not.toContainText(NO_MODEL_NOTICE);
    await expect(composer).toBeFocused();
    const text = await composerText(page);
    expect(text.startsWith(DRAFT)).toBe(true);
    expect(text.slice(DRAFT.length).startsWith('\n\n')).toBe(true);
    expect(text.length).toBeGreaterThan(DRAFT.length + 20);
    expect(text).toMatch(card.promptHead);
    await expect(page.getByTestId('chat-welcome-title')).toBeVisible();
    expect(await sessionCount(page)).toBe(before);
    expect(page.url()).toBe(urlBefore);
    console.log(`[draft:${card.key}] sessions ${before}->${await sessionCount(page)} composer=${JSON.stringify(text.slice(0, 40))}`);
  });

  test(`空输入框点「${card.key}」卡：只填充输入框，不发送、不建会话`, async ({ page }) => {
    await openFreshWelcome(page);
    const before = await sessionCount(page);
    await page.getByRole('button', { name: card.title }).click();
    // 误走 onSend 会在没配模型的 e2e 环境里弹「先配置一个模型」提示；填充路径绝不能出现。
    await page.waitForTimeout(1_000);
    await expect(page.locator('body')).not.toContainText(NO_MODEL_NOTICE);
    await expect(page.getByTestId('chat-composer-textarea')).toBeFocused();
    expect(await composerText(page)).toMatch(card.promptHead);
    await expect(page.getByTestId('chat-welcome-title')).toBeVisible();
    expect(await sessionCount(page)).toBe(before);
    console.log(`[empty:${card.key}] filled composer, no send (sessions ${before}->${await sessionCount(page)})`);
  });
}

// N-TEACH-DEMO-SKILL-FU1-DESKTOP-OBSERVE 返修：Excel 选窗卡 + 草稿卡在 1440x900 下把首页挤到
// 约 300px，下排示例被裁掉且滚不到。Excel 卡要有桌面壳才出现，这里用窗口高度造出同样矮的首页。
/** 每段文字逐个检查四角：先不滚动，再允许用户能做到的滚动。返回首页高度与读不到的文字。 */
async function unreadable(page: Page) {
  return page.evaluate((patterns) => {
    const titles = patterns.map((pattern) => new RegExp(pattern, 'i'));
    const home = document.querySelector('[data-testid="chat-welcome-title"]')?.closest('.overflow-hidden');
    if (!home) throw new Error('home pane not found');
    const texts = [...home.querySelectorAll('button')]
      .filter((card) => titles.some((title) => title.test(card.textContent ?? '')))
      .flatMap((card) => [...card.querySelectorAll('div')].filter((node) => !node.children.length && node.textContent?.trim()));
    const shown = (node: Element) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      return [[box.left + 2, box.top + 2], [box.right - 2, box.top + 2], [box.left + 2, box.bottom - 2], [box.right - 2, box.bottom - 2]]
        .every(([x, y]) => node.contains(document.elementFromPoint(x, y)));
    };
    const still = texts.filter((node) => !shown(node)).map((node) => node.textContent);
    // scrollIntoView 连 overflow:hidden 都能滚，用户不能；只认真正可滚的容器。
    const scrollable = [...home.querySelectorAll('*')].some((node) =>
      ['auto', 'scroll'].includes(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight);
    const scrolled = scrollable
      ? texts.filter((node) => { node.scrollIntoView({ block: 'center' }); return !shown(node); }).map((node) => node.textContent)
      : still;
    return { height: home.clientHeight, count: texts.length, still, scrolled };
  }, CARDS.map((card) => card.title.source));
}

test('首页被挤矮时，四张示例卡仍能读全', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFreshWelcome(page);
  const around = 900 - (await unreadable(page)).height;
  const squeeze = async (height: number) => {
    await page.setViewportSize({ width: 1440, height: height + around });
    await expect.poll(async () => (await unreadable(page)).height).toBe(height);
    return unreadable(page);
  };

  // 295 / 260：英文界面下选窗卡、选窗卡加重试提示，各叠一张草稿卡时首页剩下的高度。
  for (const height of [420, 295, 260]) {
    expect.soft(await squeeze(height), `${height}px`).toEqual({ height, count: 8, still: [], scrolled: [] });
  }
  // 再矮就放不下了：必须能滚到每一段文字。
  const tiny = await squeeze(120);
  expect(tiny.still.length).toBeGreaterThan(0);
  expect(tiny).toMatchObject({ count: 8, scrolled: [] });
});
