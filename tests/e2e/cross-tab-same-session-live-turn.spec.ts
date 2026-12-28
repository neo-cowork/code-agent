// ============================================================================
// E2E: N-FIX-CROSS-TAB-SAME-SESSION-STALE-REPLAY
// ----------------------------------------------------------------------------
// Two browser tabs (two Playwright Pages in one BrowserContext, each with its
// own renderer clientInstanceId on `/api/events`) open the same session that
// already has a finished reply:
// - Page A sends a new turn from the composer (`[data-testid="chat-composer-textarea"]`).
// - Without reload (and without any fallback `/api/sessions/:id` snapshot reload),
//   Page B sees the same pending Write as A and settles after A approves.
//   Page B never puts the previous finished reply into the streaming state
//   or shows Stop while only
//   the old finished reply is on screen.
// ============================================================================
import { watch } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, type APIRequestContext, type Page } from './fixtures/axeTest';

// The host reads this variable at startup. Use a fresh directory outside HOME
// under the system temp root so saveFolder cannot offer a permanent grant.
async function watchNote() {
  const target = process.env.CODE_AGENT_E2E_AGENT_MODEL_WRITE_FILE?.trim();
  if (!target || !path.isAbsolute(target)) {
    throw new Error('Set CODE_AGENT_E2E_AGENT_MODEL_WRITE_FILE to an absolute path in a fresh system temp directory');
  }
  const dir = await realpath(path.dirname(target));
  const root = await realpath(tmpdir());
  const tempRoots = [root, '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp'];
  expect(tempRoots.some((prefix) => dir.startsWith(prefix + path.sep)), 'isolated system temp directory').toBe(true);
  await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });

  // Write commits a regular file by rename. Watch the parent across inode
  // replacements, ignoring staging files and rejecting in-place rewrites too.
  const events: string[] = [];
  const watcher = watch(dir, (event, name) => {
    if (name === path.basename(target)) events.push(event);
  });
  return { target, events, watcher };
}

test.setTimeout(120_000);
test.skip(
  process.env.CODE_AGENT_E2E_LOCAL_AGENT_MODEL !== '1',
  '需要 CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1（本地假模型跑真轮次，不进默认 e2e 批）',
);

async function dismissOverlays(page: Page): Promise<void> {
  for (const name of ['关闭', '信任并加载', '跳过，稍后在设置里配置']) {
    const btn = page.getByRole('dialog').getByRole('button', { name }).first();
    await btn.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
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

async function waitForAppReady(page: Page): Promise<string> {
  let clientInstanceId = '';
  const ssePromise = page.waitForResponse(
    (response) => {
      if (!response.url().includes('/api/events')) return false;
      try {
        clientInstanceId = new URL(response.url()).searchParams.get('clientInstanceId') ?? '';
      } catch {
        clientInstanceId = '';
      }
      return true;
    },
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  await dismissOverlays(page);
  await expect(page.locator('[data-testid="chat-composer-textarea"]')).toBeVisible({ timeout: 15_000 });
  return clientInstanceId;
}

async function acquireToken(request: APIRequestContext): Promise<string> {
  const index = await request.get('/');
  expect(index.ok(), `GET / failed: ${index.status()}`).toBe(true);
  const match = /window\.__CODE_AGENT_TOKEN__=("(?:[^"\\]|\\.)*")/.exec(await index.text());
  expect(match, '__CODE_AGENT_TOKEN__ missing from index.html').toBeTruthy();
  return JSON.parse(match![1]) as string;
}

async function configureE2eModelSettings(request: APIRequestContext, token: string): Promise<void> {
  const current = await request.get('/api/settings', { headers: { Authorization: `Bearer ${token}` } });
  expect(current.ok(), `GET /api/settings failed: ${current.status()}`).toBe(true);
  const settings = (await current.json()) as {
    models?: { default?: string; providers?: Record<string, unknown> };
    onboarding?: Record<string, unknown>;
  };
  const updated = await request.put('/api/settings', {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      ...settings,
      onboarding: { ...(settings.onboarding ?? {}), completedAt: Date.now() },
      models: {
        ...(settings.models ?? {}),
        default: 'openai',
        providers: {
          ...(settings.models?.providers ?? {}),
          // Keep ancillary quick-model requests on loopback as well.
          openai: { enabled: true, apiKey: 'e2e-placeholder', model: 'gpt-4o', baseUrl: 'http://127.0.0.1:1/v1' },
        },
      },
    },
  });
  expect(updated.ok(), `PUT /api/settings failed: ${updated.status()} ${await updated.text()}`).toBe(true);
}

async function createSessionViaApi(request: APIRequestContext, token: string, title: string): Promise<string> {
  const response = await request.post('/api/sessions', {
    data: { title },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `create session failed: ${response.status()} ${await response.text()}`).toBe(true);
  const body = await response.json();
  expect(body.data?.id).toBeTruthy();
  return body.data.id as string;
}

async function openSession(page: Page, sessionId: string): Promise<void> {
  const item = page.locator(`[data-session-id="${sessionId}"]`).first();
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.click();
  await expect(item).toHaveAttribute('aria-current', 'true', { timeout: 10_000 });
}

test('second tab on the same session shows the new user bubble and reply live without marking the finished old reply as generating', async ({
  page: pageA,
  request,
}) => {
  const note = await watchNote();
  try {
    await verifyLiveTurn(pageA, request, note);
  } finally {
    note.watcher.close();
  }
});

async function verifyLiveTurn(pageA: Page, request: APIRequestContext, note: Awaited<ReturnType<typeof watchNote>>) {
  const context = pageA.context();
  const token = await acquireToken(request);
  await configureE2eModelSettings(request, token);

  const instanceIdA = await waitForAppReady(pageA);
  const pageB = await context.newPage();
  const instanceIdB = await waitForAppReady(pageB);
  expect(instanceIdA).toBeTruthy();
  expect(instanceIdB).toBeTruthy();
  expect(instanceIdB).not.toBe(instanceIdA);

  const sessionId = await createSessionViaApi(request, token, 'cross-tab-same-session-live-turn');
  await openSession(pageA, sessionId);

  // Turn 1: send in Page A to establish a finished reply on the session
  const firstPrompt = 'First baseline turn for cross-tab sync';
  const composerA = pageA.locator('[data-testid="chat-composer-textarea"]');
  await composerA.fill(firstPrompt);
  await composerA.press('Enter');

  const firstReplyText = 'E2E real agent replay eval smoke completed.';
  await expect(pageA.getByText(firstReplyText).first()).toBeVisible({ timeout: 30_000 });
  await expect(pageA.locator('[data-testid="composer-stop-button"]')).toBeHidden({ timeout: 15_000 });
  await expect(pageA.locator('[data-testid="turn-reply-actions"]').first()).toBeVisible({ timeout: 15_000 });

  // Open the same finished session in Page B
  await openSession(pageB, sessionId);
  await expect(pageB.getByText(firstPrompt).first()).toBeVisible({ timeout: 15_000 });
  await expect(pageB.getByText(firstReplyText).first()).toBeVisible({ timeout: 15_000 });
  await expect(pageB.locator('[data-testid="turn-reply-actions"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(pageB.locator('[data-testid="composer-stop-button"]')).toBeHidden();

  const bNavigations: string[] = [];
  const bSnapshotReads: string[] = [];
  pageB.on('framenavigated', (frame) => {
    if (frame === pageB.mainFrame()) bNavigations.push(frame.url());
  });
  pageB.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === `/api/sessions/${sessionId}`) {
      bSnapshotReads.push('session_snapshot_read');
    }
  });

  // Watch Page B's DOM continuously during Turn 2:
  // 1) Turn Card #0 (the finished old reply) must NEVER enter streaming state
  //    (must never lose turn-reply-actions or gain .streaming-text / generating indicator).
  // 2) Composer Stop button must NEVER appear while only Turn Card #0 is on screen.
  await pageB.evaluate((oldPrompt) => {
    const win = window as unknown as Record<string, unknown>;
    const violations: string[] = [];
    win.__crossTabViolations = violations;

    const check = () => {
      const cards = Array.from(document.querySelectorAll('[class*="group/turncard"]'));
      const firstCard = cards[0];
      if (!firstCard?.textContent?.includes(oldPrompt)) {
        violations.push('old_turn_missing_or_replaced');
      }
      if (firstCard) {
        if (!firstCard.querySelector('[data-testid="turn-reply-actions"]')) {
          violations.push('old_turn_lost_reply_actions');
        }
        if (firstCard.querySelector('.streaming-text')) {
          violations.push('old_turn_gained_streaming_text');
        }
        if (firstCard.querySelector('[aria-label="生成中"], [aria-label="Generating"], [data-testid="streaming-preparation-indicator"]')) {
          violations.push('old_turn_gained_generating_indicator');
        }
      }
      const stopBtn = document.querySelector('[data-testid="composer-stop-button"]');
      if (stopBtn && cards.length < 2) {
        violations.push('stop_shown_with_only_old_turn');
      }
    };

    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    win.__crossTabObserver = observer;
  }, firstPrompt);

  // Turn 2: Page A sends from the composer (pauses mid-turn on outside-workspace Write approval
  // so Page B can be verified both mid-turn and after completion, without any page reload).
  const secondPrompt = 'Second tab live user bubble check E2E_SNAPSHOT_REPLAY_WRITE';
  await composerA.fill(secondPrompt);
  await composerA.press('Enter');

  const pages = [pageA, pageB];
  const turnCards = pages.map((page) => page.locator('[class*="group/turncard"]'));
  const slots = pages.map((page) => page.getByTestId('decision-slot'));
  const approvals = slots.map((slot) => slot.getByTestId('permission-card'));
  const allowButtons = approvals.map((card) => card.getByRole('button', { name: /^(允许|Allow)$/ }));
  const previewName = /^(?:在右栏预览 临时文件（e2e-snapshot-replay-note\.txt）|Open preview for temporary file \(e2e-snapshot-replay-note\.txt\))$/;
  const preamble = 'Writing the snapshot note through the real Write tool.';
  const secondReplyDone = 'E2E snapshot replay write completed.';

  for (const [index, page] of pages.entries()) {
    const cards = turnCards[index];
    await expect(cards).toHaveCount(2, { timeout: 15_000 });
    const liveTurn = cards.filter({ hasText: secondPrompt });
    await expect(liveTurn.getByText(secondPrompt, { exact: true })).toBeVisible();
    const progress = liveTurn.getByTestId('tool-call-row-Write');
    await expect(progress).toBeVisible({ timeout: 15_000 });
    await expect(progress.getByText(/^(待确认|Approval needed)$/)).toBeVisible();
    await expect(progress.getByTestId('tool-header-open-preview'), `tab ${index + 1} pending Write target`)
      .toHaveAccessibleName(previewName);
    await expect(liveTurn.getByLabel(/请处理审批卡|please review the approval card/i)).toBeVisible();
    await expect(page.getByText(secondReplyDone)).toHaveCount(0);

    await expect(approvals[index]).toBeVisible();
    await expect(approvals[index].getByTestId('permission-card-face')
      .getByText(/^(允许写入|Allow writing) e2e-snapshot-replay-note[.]txt(?:[（(?？ ]|$)/i)).toBeVisible();
    await expect(allowButtons[index]).toBeVisible();
    await expect(allowButtons[index]).toBeEnabled();
  }

  // The mirrored tool-only message omits the preamble. The model and projection
  // unit checks pin its source content and authoritative ordered parts separately.
  await expect(pageB.getByText(preamble, { exact: true })).toHaveCount(0);

  await expect(slots[0]).toHaveAttribute('data-permission-request-id', /\S+/);
  const requestId = await slots[0].getAttribute('data-permission-request-id');
  await expect(slots[1]).toHaveAttribute('data-permission-request-id', requestId!);
  expect(note.events, 'no write before approval').toEqual([]);
  await expect(lstat(note.target)).rejects.toMatchObject({ code: 'ENOENT' });
  await allowButtons[0].click();

  for (const [index, page] of pages.entries()) {
    const cards = turnCards[index];
    const oldTurn = cards.filter({ hasText: firstPrompt });
    const newTurn = cards.filter({ hasText: secondPrompt });
    await expect(newTurn.getByText(secondReplyDone)).toBeVisible({ timeout: 15_000 });
    await expect(oldTurn.getByText(firstReplyText)).toBeVisible();
    await expect(newTurn.getByTestId('turn-reply-actions')).toBeVisible();
    await expect(oldTurn.getByTestId('turn-reply-actions')).toBeVisible();
    await expect(page.getByTestId('composer-stop-button')).toBeHidden({ timeout: 15_000 });
    await expect(approvals[index]).toHaveCount(0);
    await expect(cards).toHaveCount(2);
    await expect(page.getByText(firstReplyText)).toHaveCount(1);
    await expect(page.getByText(secondReplyDone)).toHaveCount(1);
  }
  expect(await readFile(note.target, 'utf8')).toBe('E2E_SNAPSHOT_REPLAY_WRITE_PAYLOAD\n');
  await expect.poll(() => note.events.length).toBeGreaterThan(0);
  expect(note.events, 'exactly one atomic Write to the approved note').toEqual(['rename']);
  expect(bNavigations, 'tab B main-frame navigations').toEqual([]);
  expect(bSnapshotReads, 'tab B session snapshot reads').toEqual([]);

  const violations = await pageB.evaluate(() => {
    const win = window as unknown as {
      __crossTabObserver?: MutationObserver;
      __crossTabViolations?: string[];
    };
    win.__crossTabObserver?.disconnect();
    return win.__crossTabViolations && Array.from(new Set(win.__crossTabViolations));
  });
  expect(violations, 'tab B old turn stayed settled throughout').toEqual([]);

  await pageB.close();
}
