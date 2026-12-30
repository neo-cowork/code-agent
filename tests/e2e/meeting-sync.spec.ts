// ============================================================================
// MeetingBar sync E2E: pure-Web zero idle polling, Host SSE push monotonic
// version protection, and sessionId isolation for ended banners.
// ============================================================================

import path from 'node:path';
import { dismissFirstRunDialogs } from './firstRunDialogs';
import { test, expect } from './fixtures/axeTest';

test.setTimeout(45_000);

test('pure Web idle mode triggers zero unsolicited getMeetingStatus polls', async ({ page }) => {
  const getMeetingStatusHits: string[] = [];
  const runtimeErrors: string[] = [];

  page.on('pageerror', (err) => runtimeErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') runtimeErrors.push(msg.text());
  });
  page.on('request', (req) => {
    if (req.url().includes('/api/domain/desktop/getMeetingStatus')) {
      getMeetingStatusHits.push(req.url());
    }
  });

  await page.goto('/');
  await dismissFirstRunDialogs(page);
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 15_000 });

  // Pure Web idle mode should make zero getMeetingStatus polling requests
  await page.waitForTimeout(2_000);

  expect(getMeetingStatusHits).toEqual([]);
  expect(runtimeErrors).toEqual([]);
});

test('Host SSE push enforces monotonic version and isolates ended banner by sessionId', async ({ page, request }) => {
  const runtimeErrors: string[] = [];
  page.on('pageerror', (err) => runtimeErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') runtimeErrors.push(msg.text());
  });

  // Tap real EventSource instances so the test can push frames through the
  // production httpTransport -> createSSEEventDelivery -> ipcService.on pipeline.
  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    const sources: EventSource[] = [];
    class TappedEventSource extends NativeEventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        sources.push(this);
      }
    }
    window.EventSource = TappedEventSource as unknown as typeof EventSource;
    (window as unknown as Record<string, unknown>).__emitMeetingSse = (channel: string, args: unknown) => {
      const payload = JSON.stringify({ channel, args });
      for (const source of sources) {
        if (typeof source.onmessage === 'function') {
          source.onmessage(new MessageEvent('message', { data: payload }));
        }
      }
    };
  });

  const sseConnected = page.waitForResponse((resp) => resp.url().includes('/api/events'), { timeout: 20_000 });
  await page.goto('/');
  await sseConnected;
  await dismissFirstRunDialogs(page);
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 15_000 });

  const token = await page.evaluate(() =>
    (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ as string | undefined,
  );
  expect(token).toBeTruthy();

  const createdIds: string[] = [];
  for (const title of ['Meeting Sync Session A', 'Meeting Sync Session B']) {
    const res = await request.post('/api/sessions', {
      data: { title },
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.ok(), `POST /api/sessions failed: ${res.status()}`).toBe(true);
    const body = (await res.json()) as { data?: { id?: string }; id?: string };
    const id = body.data?.id ?? body.id;
    expect(id).toBeTruthy();
    createdIds.push(id!);
  }

  const [sessionA, sessionB] = createdIds;
  await expect(page.locator(`[data-session-id="${sessionA}"]`)).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(`[data-session-id="${sessionB}"]`)).toBeVisible({ timeout: 10_000 });

  // Activate Session A
  await page.locator(`[data-session-id="${sessionA}"]`).click();
  await expect(page.locator(`[data-session-id="${sessionA}"]`)).toHaveAttribute('aria-current', 'true');

  // Push active recording (version 2) -> recording bar renders immediately
  await page.evaluate(() => {
    const emit = (window as unknown as { __emitMeetingSse: (ch: string, args: unknown) => void }).__emitMeetingSse;
    emit('desktop:meeting-status-changed', {
      current: {
        id: 'm-e2e-1',
        title: 'Weekly Product Sync',
        startedAtMs: Date.now() - 4_000,
        endedAtMs: null,
        state: 'recording',
        endReason: null,
      },
      silenceMs: 0,
      silenceWarning: false,
      lastEnded: null,
      upcoming: null,
      epoch: 'e2e-meeting-epoch-1',
      version: 2,
    });
  });

  const recordingBar = page.getByTestId('meeting-bar');
  await expect(recordingBar).toBeVisible({ timeout: 5_000 });
  await expect(recordingBar).toContainText('Weekly Product Sync');

  // Push stale lower version (version 1, idle) -> must be ignored, recording bar remains
  await page.evaluate(() => {
    const emit = (window as unknown as { __emitMeetingSse: (ch: string, args: unknown) => void }).__emitMeetingSse;
    emit('desktop:meeting-status-changed', {
      current: null,
      silenceMs: 0,
      silenceWarning: false,
      lastEnded: null,
      upcoming: null,
      epoch: 'e2e-meeting-epoch-1',
      version: 1,
    });
  });
  await expect(recordingBar).toBeVisible();

  // Push ended state (version 3) -> ended banner binds to Session A
  await page.evaluate(() => {
    const emit = (window as unknown as { __emitMeetingSse: (ch: string, args: unknown) => void }).__emitMeetingSse;
    emit('desktop:meeting-status-changed', {
      current: null,
      silenceMs: 0,
      silenceWarning: false,
      lastEnded: {
        id: 'm-e2e-1',
        title: 'Weekly Product Sync',
        startedAtMs: Date.now() - 8_000,
        endedAtMs: Date.now(),
        state: 'ended',
        endReason: 'silence',
      },
      upcoming: null,
      epoch: 'e2e-meeting-epoch-1',
      version: 3,
    });
  });

  const endedBanner = page.getByTestId('meeting-ended');
  await expect(endedBanner).toBeVisible({ timeout: 5_000 });
  await expect(endedBanner).toContainText('Weekly Product Sync');

  const shotDir = process.env.MEETING_SYNC_SHOT_DIR;
  if (shotDir) {
    await page.screenshot({ path: path.join(shotDir, 'meeting-sync-session-a-ended.png') });
  }

  // Switch to Session B -> ended banner must NOT leak across sessions
  await page.locator(`[data-session-id="${sessionB}"]`).click();
  await expect(page.locator(`[data-session-id="${sessionB}"]`)).toHaveAttribute('aria-current', 'true');
  await expect(endedBanner).toHaveCount(0);

  if (shotDir) {
    await page.screenshot({ path: path.join(shotDir, 'meeting-sync-session-b-isolated.png') });
  }

  // Switch back to Session A -> banner remains bound only to Session A
  await page.locator(`[data-session-id="${sessionA}"]`).click();
  await expect(page.locator(`[data-session-id="${sessionA}"]`)).toHaveAttribute('aria-current', 'true');
  await expect(endedBanner).toBeVisible({ timeout: 5_000 });

  expect(runtimeErrors).toEqual([]);
});
