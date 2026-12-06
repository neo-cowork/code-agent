// ============================================================================
// E2E: N-FIX-WEB-CLIENT-FOREIGN-RUN-CARD-NOT-RENDERED
// ----------------------------------------------------------------------------
// Two connections on the same session:
// - Page A is already open on the session and subscribed to `/api/events`
//   (via `httpTransport.ensureSSE` EventSource with a per-page `clientInstanceId`
//   query parameter).
// - Connection B starts a direct turn via `POST /api/run` with
//   `E2E_SNAPSHOT_REPLAY_WRITE <targetFile>` (local fake model
//   `CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1`), which triggers an outside-workspace
//   `permission_request` approval card.
//
// Subscription/push path exercised:
// - Server `AgentRunController.emitSSE` mirrors every direct-run event onto
//   `/api/events` as an `agent:event` envelope (`broadcastSSE` +
//   `envelopeWebAgentEvent`), excluding only `originClientInstanceId` (absent
//   for bare `/api/run`, so all connected `/api/events` clients receive it),
//   while preserving `agent:permission-sync` for approval cards.
// - Without reloading, Page A receives both the turn events (`agent:event`)
//   and the approval card, clicks Allow, and the turn continues to write the
//   target file and settle.
// ============================================================================
import { test, expect, type APIRequestContext, type Page } from './fixtures/axeTest';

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

async function waitForAppReady(page: Page): Promise<void> {
  const ssePromise = page.waitForResponse(
    (response) => response.url().includes('/api/events'),
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  await dismissOverlays(page);
}

async function getAuthToken(page: Page): Promise<string> {
  const token = await page.evaluate(() =>
    (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ as string | undefined,
  );
  expect(token, 'window.__CODE_AGENT_TOKEN__ missing').toBeTruthy();
  return token!;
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

test('foreign /api/run turn and approval card appear in open page A without reload and continue after Allow', async ({
  page,
  request,
  baseURL,
}) => {
  await waitForAppReady(page);
  const token = await getAuthToken(page);
  const sessionId = await createSessionViaApi(request, token, 'foreign-run-card-mirror');
  await openSession(page, sessionId);

  const prompt = 'E2E_SNAPSHOT_REPLAY_WRITE';

  // Connection B: bare POST /api/run on the same session (no clientInstanceId)
  const runStreamPromise = fetch(`${baseURL}/api/run`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ sessionId, prompt }),
  }).then(async (res) => {
    expect(res.ok).toBe(true);
    return await res.text();
  });

  // Without reload, Page A sees BOTH the in-progress turn text (via mirrored `agent:event`)
  // and the approval card, BEFORE the turn completes, then clicks Allow.
  await expect(
    page.getByText('Writing the snapshot note through the real Write tool.').first(),
  ).toBeVisible({ timeout: 30_000 });
  const allowBtn = page.getByRole('button', { name: /允许|Allow/ }).first();
  await expect(allowBtn).toBeVisible({ timeout: 15_000 });
  await allowBtn.click();

  // The turn continues after Allow and settles on connection B
  const streamText = await runStreamPromise;
  expect(streamText).toContain('event: agent_complete');

  // Without reload, Page A renders the mirrored assistant turn completion via `/api/events`
  await expect(page.getByText('E2E snapshot replay write completed.').first()).toBeVisible({
    timeout: 15_000,
  });
});
