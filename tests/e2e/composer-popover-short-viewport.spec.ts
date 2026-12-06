// ============================================================================
// E2E: FB-3234 / N-FIX-COMPOSER-POPOVER-CLIPPED-SHORT-VIEWPORT
// 矮窗(900x500) + composer 撑到最大高时，composer 上弹面板不再被顶出窗口：
// popover 顶边 >= 聊天区顶（TitleBar 下沿），首行 / @ 分类 tab 完整可见且
// elementFromPoint 命中、可点。1440x900 + 单行 composer 校验行为不变（cap 280/240）。
// ============================================================================

import { test, expect, type Locator, type Page } from './fixtures/axeTest';

test.setTimeout(120_000);

// 首启遮罩（信任文件夹 → 模型 onboarding → 跳过后落在设置页），出现才点。
async function dismissOverlays(page: Page): Promise<void> {
  for (const name of ['信任并加载', '跳过，稍后在设置里配置']) {
    const btn = page.getByRole('button', { name });
    await btn.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
  const backToApp = page.getByRole('button', { name: '返回应用' });
  await backToApp.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
}

async function openComposer(page: Page): Promise<Locator> {
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissOverlays(page);
  const newTask = page.getByRole('button', { name: /^(新任务|New task)/ });
  await newTask.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  if (await newTask.isVisible().catch(() => false)) await newTask.click();
  const editor = page.getByTestId('chat-composer-textarea');
  await editor.waitFor({ state: 'visible', timeout: 10_000 });
  await editor.click();
  await expect(editor).toBeFocused();
  return editor;
}

async function growComposer(page: Page, editor: Locator, lines: number): Promise<void> {
  const text = Array.from({ length: lines }, (_, i) => `draft line ${i + 1} filler`).join('\n');
  await pasteDraft(editor, text);
  const composer = page.locator('.composer-elevated');
  const box = await composer.boundingBox();
  expect(box, 'composer did not grow').toBeTruthy();
  expect(box!.height, `composer height ${box!.height} too small after ${lines} lines`).toBeGreaterThan(180);
}

async function pasteDraft(editor: Locator, text: string): Promise<void> {
  // 必须走真实 paste 路径（InputArea.onPaste → insertPlainTextAtCaret 产 '\n' 文本节点）。
  // keyboard.insertText 会让 Chromium 产 <div> 块级节点——真实用户经粘贴/Shift+Enter
  // 到不了这种结构，且会让 caret 纯文本偏移少算块边界（该行内模型按 '\n' 记账）。
  await editor.evaluate((el, t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
}

function boundaryTop(page: Page): Promise<number> {
  return page.locator('[data-composer-popover-boundary]').evaluate(
    (el) => el.getBoundingClientRect().top,
  );
}

// popover-enter 入场动画会让 boundingBox 在几毫秒内变化：分两次量出的「容器 vs 子元素」
// 可能处于不同动画帧，导致「子元素跑出容器上沿」的假性越界。等 box 连续两次读数一致再断言。
async function settledBox(el: Locator, label: string) {
  let box = await el.boundingBox();
  for (let i = 0; i < 40; i += 1) {
    await el.page().waitForTimeout(50);
    const next = await el.boundingBox();
    if (box && next && box.x === next.x && box.y === next.y && box.width === next.width && box.height === next.height) {
      return next;
    }
    box = next;
  }
  throw new Error(`${label} box did not settle`);
}

async function expectHitTestOnElement(el: Locator, label: string): Promise<void> {
  const hit = await el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!at) return 'none';
    return at === node || node.contains(at) || at.contains(node) ? 'self' : `other:${at.tagName}.${(at as HTMLElement).className}`;
  });
  expect(hit, `${label} elementFromPoint hit ${hit}`).toBe('self');
}

test.describe('composer popover 矮视口限高', () => {
  test.use({ viewport: { width: 900, height: 500 } });

  test('/ 面板：顶边不出聊天区，首行可见、命中、可点', async ({ page }, testInfo) => {
    const editor = await openComposer(page);
    await growComposer(page, editor, 30);
    await page.keyboard.press(' ');
    await page.keyboard.press('/');

    const popover = page.locator('[data-slash-command-popover]');
    await expect(popover).toBeVisible({ timeout: 10_000 });

    const pop = await settledBox(popover, 'slash popover');
    const boundary = await boundaryTop(page);
    console.log(JSON.stringify({ step: 'slash-popover', popover: pop, boundaryTop: boundary }));
    expect(pop).toBeTruthy();
    expect(pop!.y, `popover top ${pop!.y} under boundary ${boundary}`).toBeGreaterThanOrEqual(boundary);
    expect(pop!.y).toBeGreaterThanOrEqual(0);

    const firstRow = popover.locator('[data-slash-command-id]').first();
    const rowId = await firstRow.getAttribute('data-slash-command-id');
    const rowBox = await firstRow.boundingBox();
    console.log(JSON.stringify({ step: 'slash-first-row', rowId, row: rowBox, popoverTop: pop!.y }));
    expect(rowBox).toBeTruthy();
    // 第一行完整落在 popover 内（顶部不被裁）
    expect(rowBox!.y).toBeGreaterThanOrEqual(pop!.y);
    expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(pop!.y + pop!.height);
    await expectHitTestOnElement(firstRow, `first slash row ${rowId}`);

    // 列表内部滚动到顶后点击第一行：选中即关面板（handleSlashCommandSelect 先 setShowSlashPopover(false)）
    await popover.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await popover.evaluate((el) => { el.scrollTop = 0; });
    await expectHitTestOnElement(firstRow, `first slash row ${rowId} after scroll-to-top`);
    await page.screenshot({ path: testInfo.outputPath('fb3234-slash-popover-900x500.png') });
    await firstRow.click();
    await expect(popover).toBeHidden({ timeout: 10_000 });
  });

  test('@ 面板：搜索提示与分类 tab 完整可见、命中、可点', async ({ page }, testInfo) => {
    const editor = await openComposer(page);
    await growComposer(page, editor, 30);
    await page.keyboard.press('@');

    const popover = page.locator('[data-at-mention-popover]');
    await expect(popover).toBeVisible({ timeout: 10_000 });

    const pop = await settledBox(popover, '@ popover');
    const boundary = await boundaryTop(page);
    console.log(JSON.stringify({ step: 'at-popover', popover: pop, boundaryTop: boundary }));
    expect(pop).toBeTruthy();
    expect(pop!.y, `@ popover top ${pop!.y} under boundary ${boundary}`).toBeGreaterThanOrEqual(boundary);
    expect(pop!.y).toBeGreaterThanOrEqual(0);

    // 搜索提示（sticky 首行）完整可见
    const hint = popover.locator('div').first();
    const hintBox = await hint.boundingBox();
    expect(hintBox).toBeTruthy();
    expect(hintBox!.y).toBeGreaterThanOrEqual(pop!.y);
    expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(pop!.y + pop!.height);
    await expectHitTestOnElement(hint, '@ search hint');

    // 分类 tab 行（All / Library / Files / ...）完整可见、命中、可点
    const tabs = popover.locator('[role="tab"]');
    const tabCount = await tabs.count();
    expect(tabCount).toBeGreaterThanOrEqual(2);
    const tabsRow = popover.locator('[role="tablist"]');
    const tabsBox = await tabsRow.boundingBox();
    expect(tabsBox).toBeTruthy();
    expect(tabsBox!.y).toBeGreaterThanOrEqual(pop!.y);
    expect(tabsBox!.y + tabsBox!.height).toBeLessThanOrEqual(pop!.y + pop!.height);
    const firstTab = tabs.first();
    await expectHitTestOnElement(firstTab, '@ first tab');
    await page.screenshot({ path: testInfo.outputPath('fb3234-at-popover-900x500.png') });
    const secondTab = tabs.nth(1);
    await secondTab.click();
    await expect(secondTab).toHaveAttribute('aria-selected', 'true');
  });

  test('/agent 面板与 @expert 行内列表（fixture 有专家才走真触发，否则由 vitest 覆盖）', async ({ page }, testInfo) => {
    const editor = await openComposer(page);
    // 这两个触发器都要求触发词在文本开头（'/agent ' 前缀 / 行首 '@query'），
    // 与「先垫 30 行再敲」互斥——trigger 本身约束。矮空间收缩已由 vitest 打桩用例覆盖；
    // 这里走真实触发器验证顶边落在聊天区内。
    await page.keyboard.insertText('/agent ');

    const agentPopover = page.locator('[data-agent-command-autocomplete]');
    const agentOpen = await agentPopover.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false);
    if (!agentOpen) {
      console.log(JSON.stringify({ step: 'agent-command', skipped: 'fixture has no agent entries; covered by vitest render test' }));
      return;
    }
    const pop = await settledBox(agentPopover, '/agent popover');
    const boundary = await boundaryTop(page);
    console.log(JSON.stringify({ step: 'agent-command-popover', popover: pop, boundaryTop: boundary }));
    expect(pop!.y).toBeGreaterThanOrEqual(boundary);
    expect(pop!.y).toBeGreaterThanOrEqual(0);
    const firstOption = agentPopover.locator('button').first();
    await expectHitTestOnElement(firstOption, 'first /agent option');

    // @expert 行内列表：触发要求文本以 @ 开头；取 /agent 面板首个候选的 token
    const firstToken = await agentPopover.locator('button').first().locator('.font-mono').first().innerText();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect(editor).toHaveAttribute('data-plain-text', '');
    await page.keyboard.insertText(`@${firstToken.trim()}`);
    const mentionPopover = page.locator('[data-agent-mention-autocomplete]');
    const mentionOpen = await mentionPopover.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false);
    if (!mentionOpen) {
      console.log(JSON.stringify({ step: 'agent-mention', skipped: 'no mention matches; covered by vitest render test' }));
      return;
    }
    const mPop = await settledBox(mentionPopover, '@expert mention popover');
    console.log(JSON.stringify({ step: 'agent-mention-popover', popover: mPop, boundaryTop: await boundaryTop(page) }));
    expect(mPop!.y).toBeGreaterThanOrEqual(await boundaryTop(page));
    expect(mPop!.y).toBeGreaterThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath('fb3234-agent-popovers-900x500.png') });
  });
});

test.describe('composer popover 常规视口行为不变', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('1440x900 单行 composer：/ 与 @ 面板仍按旧上限 280 展开', async ({ page }, testInfo) => {
    await openComposer(page);
    await page.keyboard.press('/');

    const slash = page.locator('[data-slash-command-popover]');
    await expect(slash).toBeVisible({ timeout: 10_000 });
    const slashMax = await slash.evaluate((el) => (el as HTMLElement).style.maxHeight);
    console.log(JSON.stringify({ step: 'normal-slash', maxHeight: slashMax }));
    expect(slashMax).toBe('280px');
    await page.screenshot({ path: testInfo.outputPath('fb3234-normal-1440x900-slash.png') });

    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('@');
    const at = page.locator('[data-at-mention-popover]');
    await expect(at).toBeVisible({ timeout: 10_000 });
    const atMax = await at.evaluate((el) => (el as HTMLElement).style.maxHeight);
    console.log(JSON.stringify({ step: 'normal-at', maxHeight: atMax }));
    expect(atMax).toBe('280px');
    await page.screenshot({ path: testInfo.outputPath('fb3234-normal-1440x900-at.png') });
  });
});

async function openProjectSession(page: Page): Promise<Locator> {
  await page.addInitScript(() => localStorage.setItem('code-agent-language', 'zh'));
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissOverlays(page);

  const auth = await page.evaluate(() =>
    (window as unknown as { __CODE_AGENT_TOKEN__: string }).__CODE_AGENT_TOKEN__,
  );
  expect(auth).toBeTruthy();
  const headers = { Authorization: `Bearer ${auth}` };

  async function create(domain: string, action: string, payload: object): Promise<string> {
    const response = await page.request.post(`/api/domain/${domain}/${action}`, { headers, data: { action, payload } });
    expect(response.ok(), await response.text()).toBe(true);
    const body = await response.json();
    expect(body.success, JSON.stringify(body)).toBe(true);
    return body.data.id as string;
  }

  const projectId = await create('project', 'createSpace', { name: '社区读书会' });
  // A populated project gives @ enough results to scroll and hit the 280px cap under mutation.
  await create('session', 'create', { projectId, title: '往期阅读安排' });
  await create('session', 'create', { projectId, title: '活动场地确认' });
  for (const [index, title] of ['往期阅读书目', '活动场地指南'].entries()) {
    await create('library', 'addItem', {
      projectId, title, kind: 'external_ref', pathOrUri: `https://example.com/book-club/${index}`, learnStatus: 'ready',
    });
  }
  const sessionId = await create('session', 'create', { projectId, title: '读书会活动清单' });
  const prompt = '帮我列一份读书会活动清单。';
  const reply = '活动前确认日期、地点和阅读书目。';
  const now = Date.now();
  const seed = await page.request.post('/api/dev/seed-messages', {
    headers,
    data: {
      sessionId,
      messages: [
        { id: `${sessionId}-user`, role: 'user', content: prompt, timestamp: now },
        { id: `${sessionId}-assistant`, role: 'assistant', content: reply, timestamp: now + 1 },
      ],
    },
  });
  expect(seed.ok(), await seed.text()).toBe(true);

  await page.getByTestId('sidebar-capability-projects').click();
  await page.getByTestId(`project-space-list-item-${projectId}`).click();
  await page.getByTestId(`project-space-activity-jump-session-${sessionId}`).click();
  const chat = page.locator(`[data-current-session-id="${sessionId}"][data-composer-popover-boundary]`);
  await expect(chat.getByText(prompt, { exact: true })).toBeVisible();
  await expect(chat.getByText(reply, { exact: true })).toBeVisible();
  // The reported session already had a model. Dismiss the setup banner from the seeded session.
  const dismiss = page.getByRole('button', { name: '关闭提示', exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  await expect(dismiss).toBeHidden();
  return chat.getByTestId('chat-composer-textarea');
}

async function measureProjectPopover(popover: Locator, selector: string, step: string) {
  await expect(popover).toBeVisible();
  const geometry = await popover.evaluate(async (el: HTMLElement, itemSelector) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished));
    const describe = (node: Element | null) => node && ({
      tag: node.tagName,
      classes: node.className,
      rect: node.getBoundingClientRect().toJSON(),
    });
    const scrolledAncestors = [];
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node.scrollTop !== 0) scrolledAncestors.push({ ...describe(node), scrollTop: node.scrollTop });
    }
    const box = el.getBoundingClientRect();
    return {
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      editor: describe(el.parentElement?.querySelector('[data-chat-input]') ?? null),
      anchor: describe(el.parentElement),
      offsetParentIsAnchor: el.offsetParent === el.parentElement,
      boundary: describe(el.parentElement?.closest('[data-composer-popover-boundary]') ?? null),
      documentScrollTop: document.scrollingElement?.scrollTop,
      scrolledAncestors,
      maxHeight: el.style.maxHeight,
      minHeight: getComputedStyle(el).minHeight,
      popover: box.toJSON(),
      top: box.top,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      items: Array.from(el.querySelectorAll(itemSelector), (item) => {
        const rect = item.getBoundingClientRect();
        const centre = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return {
          label: item.textContent?.trim(),
          top: rect.top,
          bottom: rect.bottom,
          rect: rect.toJSON(),
          hit: item.contains(centre),
        };
      }),
    };
  }, selector);
  console.log(JSON.stringify({ step, ...geometry }));
  return geometry;
}

function expectProjectItemsInViewport(geometry: Awaited<ReturnType<typeof measureProjectPopover>>, label: string) {
  expect.soft(geometry.top, `${label} popover top`).toBeGreaterThanOrEqual(0);
  for (const item of geometry.items) {
    expect.soft(item.top, `${item.label} top`).toBeGreaterThanOrEqual(0);
    expect.soft(item.bottom, `${item.label} bottom`).toBeLessThanOrEqual(420);
    expect.soft(item.hit, `${item.label} elementFromPoint hit`).toBe(true);
  }
}

test('project session at 1024x420 keeps @ tabs and / commands clickable after a 60-line paste', async ({ page }, testInfo) => {
  const editor = await openProjectSession(page);
  await page.setViewportSize({ width: 1024, height: 420 });
  await editor.click();
  const line = '虚构社区读书会活动草稿，仅作输入栏排版测试。';
  const draft = `${Array<string>(60).fill(line).join('\n')}\n`;
  await pasteDraft(editor, draft);
  await expect(editor).toHaveAttribute('data-plain-text', draft);
  expect((await editor.boundingBox())?.height).toBeCloseTo(200, 0);

  const at = page.locator('[data-at-mention-popover]');
  const tabSelector = '[role="tab"]';
  const tabs = at.locator(tabSelector);
  await page.keyboard.press('@');
  await expect(tabs).toHaveText(['全部', '资料库', '文件', '历史会话', '产物']);
  await expect(at.getByText('活动场地指南', { exact: true })).toBeAttached();
  await expect(at.getByText('往期阅读安排', { exact: true })).toBeAttached();
  const tallAt = await measureProjectPopover(at, tabSelector, 'project-tall-at');
  expect(tallAt.viewport).toEqual({ width: 1024, height: 420, devicePixelRatio: 1 });
  expectProjectItemsInViewport(tallAt, '@ tall draft');
  expect(tallAt.scrollHeight).toBeGreaterThan(tallAt.clientHeight);
  if (tallAt.items.every(({ hit }) => hit)) {
    console.log('Screenshot project-tall-at: all five tabs visible and hit-tested');
    await page.screenshot({ path: testInfo.outputPath('project-tall-at.png') });
    await at.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const scrolledAt = await measureProjectPopover(at, tabSelector, 'project-at-scrolled');
    expect(scrolledAt.scrollTop).toBeGreaterThan(0);
    expectProjectItemsInViewport(scrolledAt, '@ scrolled');
    for (const [index, item] of scrolledAt.items.entries()) {
      expect(Math.abs(item.top - tallAt.items[index]!.top)).toBeLessThanOrEqual(6);
    }
    await at.evaluate((element) => { element.scrollTop = 0; });
    // The selected category persists across openings. End on All for the short-draft comparison.
    for (const tab of (await tabs.all()).reverse()) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }
  }

  await page.keyboard.press('Escape');
  await expect(at).toBeHidden();
  await page.keyboard.press('Backspace');
  await expect(editor).toHaveAttribute('data-plain-text', draft);

  const slash = page.locator('[data-slash-command-popover]');
  const commandSelector = '[data-slash-command-id="doctor"], [data-slash-command-id="model"]';
  const commands = slash.locator(commandSelector);
  await page.keyboard.press('/');
  await expect(commands.nth(0)).toContainText(/系统诊断\s*\/doctor/);
  await expect(commands.nth(1)).toContainText(/模型\s*\/model/);
  const tallSlash = await measureProjectPopover(slash, commandSelector, 'project-tall-slash');
  expectProjectItemsInViewport(tallSlash, '/ tall draft');
  expect(tallSlash.scrollHeight).toBeGreaterThan(tallSlash.clientHeight);
  if (tallSlash.items.every(({ hit }) => hit)) {
    console.log('Screenshot project-tall-slash: /doctor and /model visible and hit-tested');
    await page.screenshot({ path: testInfo.outputPath('project-tall-slash.png') });
    // Trial clicks run Playwright's pointer checks without executing either command.
    for (const command of await commands.all()) await command.click({ trial: true });
  }

  await page.keyboard.press('Escape');
  await expect(slash).toBeHidden();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await pasteDraft(editor, `${line} `);
  expect((await editor.boundingBox())?.height).toBeLessThan(60);
  await page.keyboard.press('@');
  await expect(at.getByText('活动场地指南', { exact: true })).toBeAttached();
  const shortAt = await measureProjectPopover(at, tabSelector, 'project-short-at');
  expectProjectItemsInViewport(shortAt, '@ short draft');
  await page.keyboard.press('Escape');
  await expect(at).toBeHidden();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('/');
  const shortSlash = await measureProjectPopover(slash, commandSelector, 'project-short-slash');
  expectProjectItemsInViewport(shortSlash, '/ short draft');

  // The current build keeps both controls just below the chat boundary as the draft shrinks.
  // The forced 280px cap can place the controls behind the title bar at FB-3307’s coordinates.
  for (const [short, tall, items] of [[shortAt, tallAt, shortAt.items], [shortSlash, tallSlash, shortSlash.items.slice(0, 1)]] as const) {
    expect(short.clientHeight).toBeGreaterThan(tall.clientHeight);
    for (const [index, item] of items.entries()) {
      expect(Math.abs(item.top - tall.items[index]!.top)).toBeLessThanOrEqual(6);
      expect(Math.abs(item.bottom - tall.items[index]!.bottom)).toBeLessThanOrEqual(6);
    }
  }
});

// ============================================================================
// FB-3308（并入 FB-3317）/ N-FIX-COMPOSER-SELECT-ALL-DELETE-KEEPS-INLINE-CHIPS
// 真实 Chromium（jsdom 没有原生撤销栈）：composer 里有文字 + 附件 chip（「+」菜单上传 txt）+
// skill chip（/ + Enter 选内置 skill）。
// - ⌘A + Backspace：文字和两颗 chip 一起清掉，placeholder 出现，发送键不可用，不剩挂载点；
// - 紧接着 ⌘Z：文字和两颗 chip 按原顺序回来（各一颗，不重复）；⌘⇧Z 重做再清掉，⌘Z 又回来；
// - 对照 ⌘A + 粘贴：文字被替换，两颗 chip 保留（#3819 / #3830）；
// - ⌘A + ⌘X 剪切：同删除，⌘Z 还原。
// ============================================================================

const DRAFT_HEAD = 'Summarize the meeting notes ';
const DRAFT_TAIL = ' into three bullets for the team';
const NOTES = 'Ship the fix on Friday. Mia owns the QA pass. Leo drafts the release note.';
const SKILL_ID = 'meeting-summary';

/** 编辑区子节点的阅读顺序：文字段与 chip 挂载点（kind），零宽光标锚点不计。 */
function readLayout(editor: Locator): Promise<string[]> {
  return editor.evaluate((root) => Array.from(root.childNodes).flatMap((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replaceAll('​', '');
      return text ? [`text:${text}`] : [];
    }
    const key = (node as HTMLElement).getAttribute?.('data-composer-chip-key');
    return key ? [`chip:${key.split(':')[0]}`] : [];
  }).reduce<string[]>((acc, item) => {
    const last = acc[acc.length - 1];
    if (item.startsWith('text:') && last?.startsWith('text:')) acc[acc.length - 1] = last + item.slice(5);
    else acc.push(item);
    return acc;
  }, []));
}

/** 草稿：文字 + skill chip（/ + Enter 选内置 skill）+ 文字 + 附件 chip（「+」菜单的上传入口，补在末尾）。 */
async function draftWithChips(page: Page, editor: Locator): Promise<void> {
  await page.keyboard.insertText(DRAFT_HEAD);
  await page.keyboard.type(`/${SKILL_ID}`);
  const skillRow = page.locator(`[data-slash-command-popover] [data-slash-command-id="skill:${SKILL_ID}"]`);
  await expect(skillRow).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Enter');
  await expect(editor.locator('[data-composer-chip-key^="skill:"]')).toHaveCount(1, { timeout: 10_000 });
  await page.keyboard.insertText(DRAFT_TAIL);
  const upload = page.getByRole('button', { name: '更多输入选项' }).locator('xpath=following-sibling::input[@type="file"]');
  await upload.setInputFiles({ name: 'meeting-notes.txt', mimeType: 'text/plain', buffer: Buffer.from(NOTES) });
  await expect(editor.locator('[data-composer-chip-key^="file:"]')).toHaveCount(1, { timeout: 10_000 });
  // 上传后焦点可能留在菜单：只 focus 不点击，免得点中 chip 的移除按钮
  await editor.focus();
  await expect(editor).toBeFocused();
}

async function expectChips(editor: Locator, count: 0 | 1): Promise<void> {
  await expect(editor.locator('[data-composer-chip-key^="file:"]')).toHaveCount(count);
  await expect(editor.locator('[data-composer-chip-key^="skill:"]')).toHaveCount(count);
  await expect(editor.locator('[data-composer-chip-key]')).toHaveCount(count * 2);
  if (count === 1) {
    await expect(editor.getByRole('group', { name: 'meeting-notes.txt' })).toBeVisible();
    await expect(editor.locator('[data-inline-chip="skill"]')).toBeVisible();
  }
}

function sendButton(page: Page): Locator {
  return page.getByRole('button', { name: '发送消息' });
}

test.describe('FB-3308 composer 全选删除连同内联 chip', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('⌘A + Backspace 清空文字与附件 / skill chip，⌘Z 原位还原；⌘A + 粘贴保留 chip', async ({ page }, testInfo) => {
    const editor = await openComposer(page);
    await draftWithChips(page, editor);

    const draftLayout = await readLayout(editor);
    console.log(JSON.stringify({ step: 'draft', layout: draftLayout, plain: await editor.getAttribute('data-plain-text') }));
    await expectChips(editor, 1);
    await expect(sendButton(page)).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('fb3308-1-draft-with-chips.png') });

    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect(editor).toHaveAttribute('data-plain-text', '');
    await expectChips(editor, 0);
    await expect(sendButton(page)).toBeDisabled();
    await expect(page.getByText('今天帮你做些什么？ @ 引用对话文件，/ 调用技能与指令')).toBeVisible();
    console.log(JSON.stringify({ step: 'after-select-all-backspace', layout: await readLayout(editor), sendDisabled: await sendButton(page).isDisabled() }));
    await page.screenshot({ path: testInfo.outputPath('fb3308-2-after-backspace.png') });

    await page.keyboard.press('ControlOrMeta+z');
    await expectChips(editor, 1);
    await expect(editor).toHaveAttribute('data-plain-text', `${DRAFT_HEAD}${DRAFT_TAIL}`);
    expect(await readLayout(editor)).toEqual(draftLayout);
    await expect(sendButton(page)).toBeEnabled();
    console.log(JSON.stringify({ step: 'after-undo', layout: await readLayout(editor) }));
    await page.screenshot({ path: testInfo.outputPath('fb3308-3-after-undo.png') });

    // ⌘⇧Z 重放那次删除：chip 再次随文字清掉；再 ⌘Z 又回来
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(editor).toHaveAttribute('data-plain-text', '');
    await expectChips(editor, 0);
    await expect(sendButton(page)).toBeDisabled();
    await page.keyboard.press('ControlOrMeta+z');
    await expectChips(editor, 1);
    expect(await readLayout(editor)).toEqual(draftLayout);
    console.log(JSON.stringify({ step: 'after-redo-undo', layout: await readLayout(editor) }));

    // 对照：⌘A + 粘贴（真实 paste 路径，同上方 pasteDraft）
    await page.keyboard.press('ControlOrMeta+a');
    await pasteDraft(editor, 'List the open action items only');
    await expect(editor).toHaveAttribute('data-plain-text', 'List the open action items only');
    await expectChips(editor, 1);
    await expect(sendButton(page)).toBeEnabled();
    console.log(JSON.stringify({ step: 'after-select-all-paste', layout: await readLayout(editor) }));
  });

  test('⌘A + ⌘X 剪切：文字与两颗 chip 一起剪走，⌘Z 还原', async ({ page }) => {
    const editor = await openComposer(page);
    await draftWithChips(page, editor);
    const draftLayout = await readLayout(editor);

    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+x');
    await expect(editor).toHaveAttribute('data-plain-text', '');
    await expectChips(editor, 0);
    await expect(sendButton(page)).toBeDisabled();

    await page.keyboard.press('ControlOrMeta+z');
    await expectChips(editor, 1);
    expect(await readLayout(editor)).toEqual(draftLayout);
    console.log(JSON.stringify({ step: 'cut-then-undo', layout: await readLayout(editor) }));
  });

  test('部分选区只框文字：chip 保留', async ({ page }) => {
    const editor = await openComposer(page);
    await draftWithChips(page, editor);
    // 光标放到开头，Shift+→ 只框住开头的「Summarize 」（不含任何 chip）
    await editor.evaluate((root) => {
      const range = document.createRange();
      range.setStart(root, 0);
      range.collapse(true);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    for (let i = 0; i < 'Summarize '.length; i += 1) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Backspace');
    await expect(editor).toHaveAttribute('data-plain-text', `${DRAFT_HEAD.slice('Summarize '.length)}${DRAFT_TAIL}`);
    await expectChips(editor, 1);
    await expect(sendButton(page)).toBeEnabled();
    console.log(JSON.stringify({ step: 'partial-selection', layout: await readLayout(editor) }));
  });
});
