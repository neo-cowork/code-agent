// ============================================================================
// E2E: FB-3308（并入 FB-3317）/ N-FIX-COMPOSER-SELECT-ALL-DELETE-KEEPS-INLINE-CHIPS
// 真实 Chromium（jsdom 没有原生撤销栈）：composer 里有文字 + 附件 chip（「+」菜单上传 txt）+
// skill chip（/ + Enter 选内置 skill）。
// - ⌘A + Backspace：文字和两颗 chip 一起清掉，placeholder 出现，发送键不可用，不剩挂载点；
// - 紧接着 ⌘Z：文字和两颗 chip 按原顺序回来（各一颗，不重复）；⌘⇧Z 重做再清掉，⌘Z 又回来；
// - 对照 ⌘A + 粘贴：文字被替换，两颗 chip 保留（#3819 / #3830）；
// - ⌘A + ⌘X 剪切：同删除，⌘Z 还原。
// ============================================================================

import { test, expect, type Locator, type Page } from './fixtures/axeTest';

test.setTimeout(120_000);
test.use({ viewport: { width: 1440, height: 900 } });

const DRAFT_HEAD = 'Summarize the meeting notes ';
const DRAFT_TAIL = ' into three bullets for the team';
const NOTES = 'Ship the fix on Friday. Mia owns the QA pass. Leo drafts the release note.';
const SKILL_ID = 'meeting-summary';

// 首启遮罩（信任文件夹 → 模型 onboarding → 跳过后落在设置页），出现才点。
// （与 composer-popover-short-viewport.spec.ts 同一份）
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

    // 对照：⌘A + 粘贴（真实 paste 路径：InputArea.onPaste → insertPlainTextAtCaret）
    await page.keyboard.press('ControlOrMeta+a');
    await editor.evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, 'List the open action items only');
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
