// ============================================================================
// E2E: FB-3338 / N-FIX-COMPOSER-PLUS-SUBMENU-NARROW-SHIFTS-CHAT-OFFSCREEN
// 390x844 窄视口：「+」二级面板装不下右探 flyout，改 overlay 盖在菜单上，
// 且搜索框聚焦不得推祖先容器横向滚动（autoFocus → focus({preventScroll:true})）。
// 断言：悬停四个分类后 composer / 「+」的 x 与打开前一致（±1px）、「+」仍在视口内、
// 面板不出视口、document 与 textarea 全部祖先 scrollLeft === 0；
// 点菜单外关闭后布局还原；1200x800 下右探 flyout 行为不变。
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

// 入场/展开动画会让 boundingBox 在几毫秒内变化：等 box 连续两次读数一致再断言。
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

const PLUS_NAME = /^(更多输入选项|More input options)$/;
const SEARCH_NAME = /^(搜索菜单项|Search menu items)$/;
const KINDS = ['experts', 'teams', 'skills', 'connectors'] as const;

// 定位全部以 data-submenu-row 为锚（新旧代码都有），不依赖本次新增的属性——
// 这样同一份 spec 放回 origin/main 源码上也能跑红，证明测试本身承重。
const rowLoc = (page: Page, kind: string) => page.locator(`[data-submenu-row="${kind}"]`);
const panelOf = (row: Locator) => row.locator('div').first();
const menuLoc = (page: Page) => rowLoc(page, 'experts').locator('xpath=../..');

async function openAddMenu(page: Page): Promise<{ plus: Locator; menu: Locator }> {
  const plus = page.getByRole('button', { name: PLUS_NAME });
  await plus.click();
  await expect(rowLoc(page, 'skills')).toBeVisible({ timeout: 5_000 });
  return { plus, menu: menuLoc(page) };
}

async function hoverCategory(page: Page, kind: string): Promise<{ search: Locator; panel: Locator }> {
  const row = rowLoc(page, kind);
  await row.locator('button').hover();
  const search = page.getByRole('textbox', { name: SEARCH_NAME });
  await expect(search).toBeVisible({ timeout: 5_000 });
  await expect(search).toBeFocused({ timeout: 5_000 });
  const panel = panelOf(row);
  await expect(panel).toBeVisible();
  return { search, panel };
}

function ancestorScrolls(page: Page) {
  return page.evaluate(() => {
    const report = {
      scrollingElement: document.scrollingElement ? document.scrollingElement.scrollLeft : -999,
      ancestors: [] as { tag: string; scrollLeft: number }[],
    };
    let el = document.querySelector('[data-testid="chat-composer-textarea"]')?.parentElement ?? null;
    while (el) {
      const cls = typeof (el as HTMLElement).className === 'string'
        ? (el as HTMLElement).className.slice(0, 60)
        : '';
      report.ancestors.push({ tag: `${el.tagName}.${cls}`, scrollLeft: el.scrollLeft });
      el = el.parentElement;
    }
    return report;
  });
}

function expectComposerUnmoved(
  kind: string,
  before: { composer: { x: number }; plus: { x: number; width: number } },
  after: { composer: { x: number }; plus: { x: number; width: number } },
  viewportWidth: number,
) {
  expect(Math.abs(after.composer.x - before.composer.x), `${kind}: composer x shifted`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.plus.x - before.plus.x), `${kind}: "+" x shifted`).toBeLessThanOrEqual(1);
  expect(after.plus.x, `${kind}: "+" x`).toBeGreaterThanOrEqual(0);
  expect(after.plus.x + after.plus.width, `${kind}: "+" right edge`).toBeLessThanOrEqual(viewportWidth);
}

test.describe('「+」二级菜单窄视口（390x844）', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('悬停四个分类：composer/「+」不移位，面板不出视口，聚焦不滚祖先容器', async ({ page }, testInfo) => {
    await openComposer(page);
    const composer = page.locator('.composer-elevated');
    const plus = page.getByRole('button', { name: PLUS_NAME });

    const beforeComposer = await settledBox(composer, 'composer before');
    const beforePlus = await settledBox(plus, 'plus before');
    expect(beforeComposer).toBeTruthy();
    expect(beforePlus).toBeTruthy();

    await openAddMenu(page);

    for (const kind of KINDS) {
      const { search, panel } = await hoverCategory(page, kind);
      const panelBox = await settledBox(panel, `${kind} panel`);
      const afterComposer = await settledBox(composer, `${kind} composer`);
      const afterPlus = await settledBox(plus, `${kind} plus`);
      const scrolls = await ancestorScrolls(page);
      console.log(JSON.stringify({
        step: 'narrow-submenu', kind,
        beforeComposer, afterComposer, beforePlus, afterPlus,
        panel: panelBox, scrolls,
      }));
      expect(panelBox).toBeTruthy();
      expectComposerUnmoved(kind,
        { composer: beforeComposer!, plus: beforePlus! },
        { composer: afterComposer!, plus: afterPlus! },
        390);
      expect(panelBox!.x, `${kind}: panel x`).toBeGreaterThanOrEqual(0);
      expect(panelBox!.x + panelBox!.width, `${kind}: panel right edge`).toBeLessThanOrEqual(390);
      expect(scrolls.scrollingElement, `${kind}: scrollingElement.scrollLeft`).toBe(0);
      for (const ancestor of scrolls.ancestors) {
        expect(ancestor.scrollLeft, `${kind}: ancestor ${ancestor.tag} scrollLeft`).toBe(0);
      }
      // 记录「搜索框聚焦」是真的发生了（聚焦本身是这次的被测动作）
      await expect(search).toBeFocused();

      // ⑤ 截屏前断言：面板与「+」可见（技能面板开着的状态）。
      // 必须在循环内做：overlay 从下往上盖，悬停到 connectors 后 skills 行被盖住、回不去。
      if (kind === 'skills') {
        await expect(panel).toBeVisible();
        await expect(plus).toBeVisible();
        console.log('shot-assert 390x844: skills panel visible && "+" visible -> saving screenshot');
        await page.screenshot({ path: testInfo.outputPath('plus-submenu-390x844.png') });

        // ⑤ 面板内全部用户可见字符串 + 内部名泄漏审计
        const audit = await panel.evaluate((el) => {
          const items: { id: string; text: string }[] = [];
          el.querySelectorAll('[data-testid^="input-add-submenu-item-"]').forEach((row) => {
            items.push({
              id: (row.getAttribute('data-testid') || '').replace('input-add-submenu-item-', ''),
              text: (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
            });
          });
          return {
            innerTextLines: (el as HTMLElement).innerText.split('\n').map((s) => s.trim()).filter(Boolean),
            placeholder: el.querySelector('input')?.getAttribute('placeholder') ?? '',
            items,
          };
        });
        // Nome interno cru = o label exibido é o próprio id slug (ex.: "commit",
        // "docker"). O texto da linha é "C commit 创建 Git commit…" — o primeiro
        // token é a letra do avatar, o segundo é o label: basta comparar esse.
        const namingDefects = audit.items.filter(
          (item) => /^[a-z0-9._-]+$/.test(item.id) && item.text.split(' ')[1] === item.id
        );
        console.log(JSON.stringify({ step: 'panel-strings-390', ...audit }));
        console.log(`UI naming defects: ${namingDefects.length ? JSON.stringify(namingDefects) : 'none'}`);
      }
    }

    // ④a 点菜单外关闭：菜单隐藏，composer/「+」box 回到打开前。
    // 点在页面左缘 (8,400)：overlay 面板底部会盖住 composer 顶部/footer 按钮，
    // 编辑器中点不可点；左缘 x=8 在菜单(16..)/面板(34..)/composer(16..) 之外。
    await page.mouse.click(8, 400);
    await expect(rowLoc(page, 'skills')).toBeHidden({ timeout: 5_000 });
    const closedComposer = await settledBox(composer, 'composer after close');
    const closedPlus = await settledBox(plus, 'plus after close');
    console.log(JSON.stringify({ step: 'after-close', beforeComposer, closedComposer, beforePlus, closedPlus }));
    expect(closedComposer).toBeTruthy();
    expect(closedPlus).toBeTruthy();
    expect(Math.abs(closedComposer!.x - beforeComposer!.x), 'composer x after close').toBeLessThanOrEqual(1);
    expect(Math.abs(closedComposer!.y - beforeComposer!.y), 'composer y after close').toBeLessThanOrEqual(1);
    expect(Math.abs(closedPlus!.x - beforePlus!.x), '"+" x after close').toBeLessThanOrEqual(1);
    expect(Math.abs(closedPlus!.y - beforePlus!.y), '"+" y after close').toBeLessThanOrEqual(1);
  });

  test('指针在 overlay 面板上移动不切分类：行 aria-expanded 保持 true', async ({ page }) => {
    await openComposer(page);
    await openAddMenu(page);
    const { search, panel } = await hoverCategory(page, 'skills');
    // 行按钮是行的直接子元素；行内还有面板里的列表项按钮，必须限定直接子级
    const skillsRowButton = page.locator('[data-submenu-row="skills"] > button');
    await expect(skillsRowButton).toHaveAttribute('aria-expanded', 'true');

    // 指针从行上移进面板（overlay 盖住行，没有守卫会按 y 带命中别的行切走分类）
    await search.hover();
    await expect(skillsRowButton).toHaveAttribute('aria-expanded', 'true');

    const firstItem = panel.locator('[data-testid^="input-add-submenu-item-"]').first();
    const itemCount = await panel.locator('[data-testid^="input-add-submenu-item-"]').count();
    console.log(JSON.stringify({ step: 'overlay-hover', itemCount }));
    expect(itemCount, 'skills panel has no items to hover').toBeGreaterThan(0);
    await firstItem.hover();
    await expect(skillsRowButton).toHaveAttribute('aria-expanded', 'true');
  });
});

test.describe('「+」二级菜单常规视口（1200x800）行为不变', () => {
  test.use({ viewport: { width: 1200, height: 800 } });

  test('右探 flyout：面板左缘不越过菜单右缘，composer 不动', async ({ page }, testInfo) => {
    await openComposer(page);
    const composer = page.locator('.composer-elevated');
    const { plus, menu } = await openAddMenu(page);

    const { panel } = await hoverCategory(page, 'skills');
    const menuBox = await settledBox(menu, 'menu');
    const panelBox = await settledBox(panel, 'skills panel @1200');
    const composerBox = await settledBox(composer, 'composer @1200');
    console.log(JSON.stringify({ step: 'flyout-1200', menu: menuBox, panel: panelBox, composer: composerBox }));
    expect(menuBox).toBeTruthy();
    expect(panelBox).toBeTruthy();
    // 右探 flyout 不变：面板左缘在菜单右缘（含）之右
    expect(panelBox!.x, 'panel left edge should be at or right of menu right edge')
      .toBeGreaterThanOrEqual(menuBox!.x + menuBox!.width);
    expect(composerBox).toBeTruthy();
    expect(composerBox!.x).toBeGreaterThanOrEqual(0);

    await expect(panel).toBeVisible();
    await expect(plus).toBeVisible();
    console.log('shot-assert 1200x800: skills panel visible && "+" visible -> saving screenshot');
    await page.screenshot({ path: testInfo.outputPath('plus-submenu-1200x800.png') });
  });
});

const categoryButton = (page: Page, kind: string) => rowLoc(page, kind).locator(':scope > button');

async function dwell(page: Page, kind: string) {
  const button = categoryButton(page, kind);
  await button.hover();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const panel = panelOf(rowLoc(page, kind));
  await expect(panel).toBeVisible();
  return panel;
}

const uploadButton = (page: Page) =>
  menuLoc(page).getByRole('button', { name: /^(上传图片或文件|Upload images or files)$/ });

async function checkDock(page: Page, kind: string) {
  const panel = await dwell(page, kind);
  const box = await settledBox(panel, kind);
  await expect(panel.getByRole('textbox', { name: SEARCH_NAME })).toBeInViewport({ ratio: 1 });
  const menu = menuLoc(page);
  await expect(uploadButton(page)).toBeInViewport();
  const actions = await menu.locator(':scope > [data-testid="input-add-memory-row"], :scope > button')
    .evaluateAll((elements) => elements.map((action) => {
      const { left, top, width, height } = action.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return { label: (action as HTMLElement).innerText, top, hit: action.contains(hit) };
    }));
  console.log(JSON.stringify({ step: 'main-actions', kind, box, actions }));
  expect(actions.length).toBeGreaterThanOrEqual(3);
  for (const action of actions) {
    expect(box.y + box.height, kind + ' bottom vs ' + action.label).toBeLessThanOrEqual(action.top);
    expect(action.hit, action.label).toBe(true);
  }
  const rows = await page.locator('[data-submenu-row]').evaluateAll((elements) => elements.map((row) => {
    const { left, top, width, height } = row.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return {
      kind: row.getAttribute('data-submenu-row'), left, top, width, height,
      hit: hit?.closest('[data-submenu-row]')?.getAttribute('data-submenu-row'),
      buttonHit: row.querySelector(':scope > button')?.contains(hit),
    };
  }));
  console.log(JSON.stringify({ step: 'dock', viewport: page.viewportSize(), kind, box, rows }));
  expect(rows.map((row) => row.kind)).toEqual([...KINDS]);
  expect(box.y + box.height, kind + ' bottom vs Experts top').toBeLessThanOrEqual(rows[0].top);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  for (const row of rows) {
    expect(row.hit).toBe(row.kind);
    expect(row.buttonHit).toBe(true);
    expect(row.top).toBeGreaterThanOrEqual(box.y + box.height);
  }
  return panel;
}

for (const height of [844, 667]) {
  test(`dock 390x${height} keeps all category centers clickable`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height });
    await openComposer(page);
    await openAddMenu(page);
    for (const kind of ['skills', 'experts', 'teams', 'connectors']) {
      const panel = await checkDock(page, kind);
      await uploadButton(page).hover();
      await expect(panel).toBeVisible();
      await panel.hover();
      await expect(categoryButton(page, kind)).toHaveAttribute('aria-expanded', 'true');
    }
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), uploadButton(page).click()]);
    expect(chooser.isMultiple()).toBe(true);
    console.log(JSON.stringify({ step: 'upload', height, fileChooser: true }));
    await page.mouse.click(8, 400);
  });
}

test.describe('FB-3720 narrow category navigation', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('all ordered hover pairs stay in one menu', async ({ page }) => {
    await openComposer(page);
    const { plus } = await openAddMenu(page);
    for (const from of KINDS) {
      for (const to of KINDS) {
        if (from === to) continue;
        await dwell(page, from);
        await dwell(page, to);
        await expect(plus).toHaveAttribute('aria-expanded', 'true');
        for (const kind of KINDS) await expect(categoryButton(page, kind)).toBeInViewport();
        console.log(JSON.stringify({
          step: 'pair', from, to, expanded: await categoryButton(page, to).getAttribute('aria-expanded'),
          visible: await page.locator('[data-submenu-row]:visible').count(),
        }));
      }
    }
    await plus.click();
  });

  test('crossing Teams and Experts into Skills preserves the list', async ({ page }, testInfo) => {
    await openComposer(page);
    await openAddMenu(page);
    const panel = await checkDock(page, 'skills');
    const first = panel.locator('[data-testid^="input-add-submenu-item-"]').first();
    await expect(first).toBeVisible();
    const before = await first.innerText();
    const row = await settledBox(rowLoc(page, 'skills'), 'skills');
    const box = await settledBox(panel, 'panel');
    const x = row.x + row.width / 2;
    await page.mouse.move(x, row.y + row.height / 2);
    await page.mouse.move(x, box.y + box.height / 2, { steps: 10 });
    await page.waitForTimeout(250);
    await expect(categoryButton(page, 'skills')).toHaveAttribute('aria-expanded', 'true');
    await expect(first).toBeVisible();
    expect(await first.innerText()).toBe(before);
    console.log(JSON.stringify({ step: 'path', steps: 10, before, after: await first.innerText(),
      expanded: await categoryButton(page, 'skills').getAttribute('aria-expanded') }));
    await expect(panel).toBeVisible();
    console.log('shot-assert 390x844 docked: Skills items visible, four row centers hit');
    await page.screenshot({ path: testInfo.outputPath('plus-submenu-390x844-docked.png') });
    await page.mouse.move(8, 400);
    await expect(panel).toBeHidden();
    await dwell(page, 'teams');
    await page.keyboard.press('Escape');
    await expect(panelOf(rowLoc(page, 'teams'))).toBeHidden();
  });
});
