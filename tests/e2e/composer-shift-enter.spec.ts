import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from './fixtures/axeTest';

const assistantReply = 'The weekly report outline is ready.';

async function openComposer(page: Page, withReply: boolean): Promise<Locator> {
  await page.goto('/');
  const skip = page.getByRole('button', { name: /跳过，稍后在设置里配置|Skip for now/ });
  await skip.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  if (await skip.isVisible()) await skip.click();

  if (withReply) {
    const token = await page.evaluate(() => Reflect.get(window, '__CODE_AGENT_TOKEN__') as string);
    expect(token).toBeTruthy();
    const headers = { Authorization: `Bearer ${token}` };
    const session = await page.request.post('/api/sessions', { data: { title: 'Weekly report' }, headers });
    expect(session.ok()).toBe(true);
    const { data: { id: sessionId } } = await session.json() as { data: { id: string } };
    const now = Date.now();
    const seed = await page.request.post('/api/dev/seed-messages', {
      headers,
      data: {
        sessionId,
        messages: [
          { id: randomUUID(), role: 'user', content: 'Outline my weekly report.', timestamp: now - 1000 },
          { id: randomUUID(), role: 'assistant', content: assistantReply, timestamp: now },
        ],
      },
    });
    expect(seed.ok()).toBe(true);
    await page.locator(`[data-session-id="${sessionId}"]`).first().click();
    await expect(page.getByText(assistantReply, { exact: true })).toBeVisible();
  } else {
    await page.getByRole('button', { name: /^(新任务|New task)/ }).click();
    await expect(page.getByTestId('chat-welcome-title')).toBeVisible();
  }

  const editor = page.getByTestId('chat-composer-textarea');
  await editor.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  return editor;
}

async function readEditor(editor: Locator) {
  return editor.evaluate((root) => {
    const selection = window.getSelection();
    const caret = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const tops: Partial<Record<'A' | 'B', number>> = {};
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest('[data-composer-chip-key]')) continue;
      for (const char of ['A', 'B'] as const) {
        const offset = node.textContent?.indexOf(char) ?? -1;
        if (offset < 0 || tops[char] !== undefined) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        tops[char] = range.getBoundingClientRect().top;
      }
    }
    return {
      plain: root.getAttribute('data-plain-text'),
      whiteSpace: getComputedStyle(root).whiteSpace,
      nodes: Array.from(root.childNodes, (node) => node.nodeName === '#text' ? node.textContent : node.nodeName),
      focused: document.activeElement === root,
      caretNode: caret?.startContainer.nodeName,
      caretNodeText: caret?.startContainer.nodeType === Node.TEXT_NODE ? caret.startContainer.textContent : null,
      caretOffset: caret?.startOffset,
      caretTop: caret?.getBoundingClientRect().top,
      aTop: tops.A,
      bTop: tops.B,
      chipTop: root.querySelector('[data-composer-chip-key]')?.getBoundingClientRect().top,
    };
  });
}

async function selectInText(editor: Locator, text: string, offset: number): Promise<void> {
  await editor.evaluate((root, { text, offset }) => {
    const node = Array.from(root.childNodes).find((child) =>
      child.nodeType === Node.TEXT_NODE && child.textContent === text);
    if (!node) throw new Error(`No composer text node matching ${text}`);
    window.getSelection()?.collapse(node, offset);
  }, { text, offset });
}

const scenarios = [
  { name: 'new session', initial: 'AAA', before: 'AAA', newline: 'AAA\n', expected: 'AAA\nBBB' },
  { name: 'session with a reply', initial: 'AAA', before: 'AAA', newline: 'AAA\n', expected: 'AAA\nBBB' },
  { name: 'mid-text', initial: 'AAACCC', before: 'AAACCC', newline: 'AAA\nCCC', expected: 'AAA\nBBBCCC' },
  { name: 'after an inline chip', initial: '', before: '', newline: '\n', expected: '\nBBB' },
  { name: 'end of multiline text', initial: 'FIRSTAAA', before: 'FIRST\nAAA', newline: 'FIRST\nAAA\n', expected: 'FIRST\nAAA\nBBB' },
] as const;

for (const scenario of scenarios) {
  test(`Shift+Enter leaves the next text on its new line (${scenario.name})`, async ({ page, browserName }) => {
    const editor = await openComposer(page, scenario.name === 'session with a reply');
    const log = (step: string, state: Awaited<ReturnType<typeof readEditor>>) =>
      console.log(JSON.stringify({ browserName, variant: scenario.name, step, ...state }));

    log('initial', await readEditor(editor));
    for (const key of scenario.initial) {
      await page.keyboard.press(key);
      log(key, await readEditor(editor));
    }
    if (scenario.name === 'mid-text') {
      await selectInText(editor, 'AAACCC', 3);
    }
    if (scenario.name === 'end of multiline text') {
      await selectInText(editor, 'FIRSTAAA', 5);
      await page.keyboard.press('Shift+Enter');
      log('prepare multiline', await readEditor(editor));
      await selectInText(editor, 'AAA', 3);
    }
    if (scenario.name === 'after an inline chip') {
      await editor.locator('xpath=../..').locator('input[type=file]').setInputFiles({
        name: 'weekly-notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Outline for the weekly report.'),
      });
      const chip = editor.locator('[data-composer-chip-kind="file"]');
      await expect(chip).toBeVisible();
      await chip.evaluate((node) => {
        const anchor = node.nextSibling;
        if (!(anchor instanceof Text)) throw new Error('Missing editable text after chip');
        window.getSelection()?.collapse(anchor, anchor.length);
      });
    }

    const before = await readEditor(editor);
    log('before Shift+Enter', before);
    expect(before.plain).toBe(scenario.before);
    await editor.evaluate((root) => {
      function recordShiftEnter(event: KeyboardEvent) {
        if (event.target === root && event.key === 'Enter' && event.shiftKey) {
          document.removeEventListener('keydown', recordShiftEnter);
          console.info(JSON.stringify({ step: 'Shift+Enter keydown', prevented: event.defaultPrevented, trusted: event.isTrusted }));
        }
      }
      document.addEventListener('keydown', recordShiftEnter);
    });
    const keydown = page.waitForEvent('console', { predicate: (message) => message.text().includes('Shift+Enter keydown') });
    await page.keyboard.press('Shift+Enter');
    const keydownLog = (await keydown).text();
    console.log(keydownLog);
    expect(JSON.parse(keydownLog)).toMatchObject({ prevented: true, trusted: true });

    const afterNewline = await readEditor(editor);
    log('after Shift+Enter', afterNewline);
    expect(afterNewline.plain).toBe(scenario.newline);
    for (const key of 'BBB') {
      await page.keyboard.press(key);
      log(key, await readEditor(editor));
    }
    const result = await readEditor(editor);
    expect(result.plain).toBe(scenario.expected);
    const previousLineTop = result.aTop ?? result.chipTop ?? Infinity;
    expect(result.caretTop).toBeGreaterThan(previousLineTop);
    expect(result.bTop).toBeGreaterThan(previousLineTop);
    expect(result.nodes).not.toContain('BR');
    expect(result.nodes).not.toContain('DIV');
  });
}

test('Delete removes the first character after a mid-text Shift+Enter', async ({ page, browserName }) => {
  const editor = await openComposer(page, false);
  await page.keyboard.type('AAACCC');
  await selectInText(editor, 'AAACCC', 3);
  await page.keyboard.press('Shift+Enter');
  const before = await readEditor(editor);
  console.log(JSON.stringify({ browserName, step: 'before Delete', ...before }));
  expect(before.plain).toBe('AAA\nCCC');

  await page.keyboard.press('Delete');
  const after = await readEditor(editor);
  console.log(JSON.stringify({ browserName, step: 'after Delete', ...after }));
  expect(after.plain).toBe('AAA\nCC');
});

for (const { shortcut, delay } of [
  { shortcut: 'Control+f', delay: 0 },
  { shortcut: 'Control+f', delay: 50 },
  { shortcut: 'Meta+f', delay: 0 },
]) {
  test(`${shortcut} routes immediate typing to Find (delay ${delay} ms)`, async ({ page }) => {
    await openComposer(page, true);
    await page.keyboard.type('Keep this draft');
    if (!delay) {
      // Keep browser timers still across Playwright's separate keyboard commands.
      await page.clock.install();
      await page.clock.pauseAt(new Date(Date.now() + 5_000));
    }
    let typed;
    try {
      await page.keyboard.press(shortcut);
      if (delay) await page.waitForTimeout(delay);
      await page.keyboard.type('abc');
      typed = await page.evaluate(() => ({
        find: [...document.querySelectorAll('input')].find((input) => /搜索当前|Search this/i.test(input.placeholder))?.value,
        draft: document.querySelector('[data-testid="chat-composer-textarea"]')?.getAttribute('data-plain-text'),
      }));
    } finally {
      if (!delay) await page.clock.resume();
    }
    expect(typed).toEqual({ find: 'abc', draft: 'Keep this draft' });
  });
}

async function checkRewind(page: Page, reload: boolean) {
  const editor = await openComposer(page, true);
  await page.keyboard.type('Keep the unsent revision');
  await editor.locator('xpath=../..').locator('input[type=file]').setInputFiles({
    name: 'planning-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Planning notes for the report.'),
  });
  const chip = editor.locator('[data-composer-chip-kind="file"]');
  await expect(chip).toContainText('planning-notes.txt');
  const readStoredDraft = () => page.evaluate(() => {
    const current = sessionStorage.getItem('neo:last-viewed-session');
    return current ? localStorage.getItem(`neo.composerDraft.v1:${current}`) : null;
  });
  await expect.poll(readStoredDraft).toContain('planning-notes.txt');
  const original = await readStoredDraft();
  await page.getByText('Outline my weekly report.', { exact: true }).hover();
  await page.getByRole('button', { name: /回到这条提示词|Return to this prompt/ }).click();
  await page.getByRole('button', { name: /仅回退对话|Rewind conversation only/ }).click();

  const rewind = page.getByTestId('active-conversation-rewind');
  await expect(rewind).toBeVisible();
  await expect(editor).toHaveAttribute('data-plain-text', 'Keep the unsent revision');
  await expect(chip).toContainText('planning-notes.txt');
  await page.waitForTimeout(5_000);
  expect(await readStoredDraft()).toBe(original);
  if (reload) {
    await page.reload();
    await rewind.waitFor();
    await expect(rewind).toBeVisible();
    expect(await readStoredDraft()).toBe(original);
  }
  await rewind.getByRole('button').first().click();
  await expect(page.getByText(assistantReply, { exact: true })).toBeVisible();
  if (reload) {
    const restore = page.getByRole('button', { name: /放回输入框|Put it back in the input/ });
    if (await restore.isVisible()) await restore.click();
  }
  await expect(editor).toHaveAttribute('data-plain-text', 'Keep the unsent revision');
  await expect(chip).toContainText('planning-notes.txt');
  expect(await readStoredDraft()).toBe(original);
}

test('conversation-only rewind and undo leave the composer draft intact', async ({ page }) => {
  await checkRewind(page, false);
});

test('conversation-only rewind survives reload before undo with text and file', async ({ page }) => {
  test.setTimeout(120_000);
  await checkRewind(page, true);
});

test('a delayed upload stays with its original chat after empty Enter and navigation', async ({ page }) => {
  const editor = await openComposer(page, true);
  const originalId = await page.evaluate(() => sessionStorage.getItem('neo:last-viewed-session'));
  expect(originalId).toBeTruthy();
  const uploadStarted = Promise.withResolvers<void>();
  const uploadMayFinish = Promise.withResolvers<void>();
  await page.route('**/api/upload/temp', async (route) => {
    uploadStarted.resolve();
    await uploadMayFinish.promise;
    await route.continue();
  });
  let sends = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/run') sends += 1;
  });
  await editor.locator('xpath=../..').locator('input[type=file]').setInputFiles({
    name: 'delayed-notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Planning notes for later.'),
  });
  try {
    await uploadStarted.promise;
    await editor.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('composer-upload-status')).not.toHaveAttribute('data-pending-send', 'true');
    await page.getByRole('button', { name: /^(新任务|New task)/ }).click();
    await expect(page.getByTestId('chat-welcome-title')).toBeVisible();
  } finally {
    uploadMayFinish.resolve();
  }

  await expect(page.getByTestId('composer-upload-status')).toHaveCount(0);
  await expect(editor.locator('[data-composer-chip-kind="file"]')).toHaveCount(0);
  await page.locator(`[data-session-id="${originalId}"]`).first().click();
  await expect(page.getByTestId('unsent-draft-notice')).toContainText('delayed-notes.txt');
  expect(sends).toBe(0);
});

test('blank chat claims isolate a second context and a second page across reload', async ({ page, browser, baseURL }) => {
  const editor = await openComposer(page, false);
  await page.keyboard.type('Keep this in the first chat');
  const mem = (target: Page) => target.evaluate(() => sessionStorage.getItem('neo:last-viewed-session'));
  const originalId = await mem(page);
  expect(originalId).toBeTruthy();
  const otherContext = await browser.newContext({ baseURL });
  try {
    const sameContextPage = await page.context().newPage();
    const otherContextPage = await otherContext.newPage();
    const used = new Set([originalId]);
    for (const second of [sameContextPage, otherContextPage]) {
      const refusal = second.waitForResponse(async (response) =>
        response.url().endsWith('/api/domain/session/claimBlankSession')
        && (await response.json() as { data?: boolean }).data === false);
      const creation = second.waitForResponse((response) => response.url().endsWith('/api/domain/session/create') && response.ok());
      await second.goto('/');
      await refusal;
      await creation;
      await expect.poll(async () => {
        const id = await mem(second);
        return id !== null && !used.has(id);
      }).toBe(true);
      const allocated = await mem(second);
      used.add(allocated);
      await second.reload();
      await expect.poll(() => mem(second)).toBe(allocated);
    }
    await expect(editor).toHaveAttribute('data-plain-text', 'Keep this in the first chat');
  } finally {
    await otherContext.close();
  }
});

test('five refreshes and five New task clicks keep one blank chat', async ({ page }) => {
  test.setTimeout(120_000);
  await openComposer(page, false);
  const id = await page.evaluate(() => sessionStorage.getItem('neo:last-viewed-session'));
  expect(id).toBeTruthy();
  let creates = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/domain/session/create')) creates += 1;
  });
  const waitForClaim = () => page.waitForResponse(async (response) =>
    response.url().endsWith('/api/domain/session/claimBlankSession')
    && response.request().postDataJSON()?.payload?.sessionId === id
    && (await response.json() as { data?: boolean }).data === true);
  for (let i = 0; i < 5; i += 1) {
    // Listen in the new document. A pending renewal from the old one loses
    // its response body when Chromium commits the navigation.
    await page.reload({ waitUntil: 'commit' });
    await waitForClaim();
    await expect(page.getByTestId('chat-welcome-title')).toBeVisible();
  }
  for (let i = 0; i < 5; i += 1) {
    const claim = waitForClaim();
    await page.getByRole('button', { name: /^(新任务|New task)/ }).click();
    await claim;
    await expect(page.getByRole('button', { name: /^(新任务|New task)/ })).toBeEnabled();
  }
  expect(creates).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem('neo:last-viewed-session'))).toBe(id);
});

test('closing and reopening five times restores the same blank chat and draft', async ({ context, page }) => {
  test.setTimeout(120_000);
  const draft = '请给秋日登山活动想个名字';
  const current = (tab: Page) => tab.evaluate(() => sessionStorage.getItem('neo:last-viewed-session'));
  // Reserve the fixture page for the final reopen and its accessibility and geometry checks.
  let tab = await context.newPage();
  await openComposer(tab, false);
  await tab.keyboard.insertText(draft);
  const id = await current(tab);
  expect(id).toBeTruthy();
  await expect.poll(() => tab.evaluate(key => localStorage.getItem(key), `neo.composerDraft.v1:${id}`)).toContain(draft);
  for (let i = 0; i < 5; i++) {
    await tab.close();
    tab = i === 4 ? page : await context.newPage();
    await tab.goto('/');
    await tab.getByTestId('chat-composer-textarea').waitFor();
    await expect.poll(() => current(tab)).toBe(id);
    const notice = tab.getByTestId('unsent-draft-notice');
    await expect(notice).toContainText(draft);
    if (i === 4) {
      await notice.getByRole('button', { name: /放回输入框|Put it back in the input/ }).click();
      await expect(tab.getByTestId('chat-composer-textarea')).toHaveAttribute('data-plain-text', draft);
    }
  }
});
