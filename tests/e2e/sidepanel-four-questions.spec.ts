import http from 'node:http';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { test, expect, type APIRequestContext, type Page } from './fixtures/axeTest';

test.setTimeout(120_000);

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/design/neo-sidepanel-four-questions-assets');

async function waitForAppReady(page: Page): Promise<void> {
  const ssePromise = page.waitForResponse(
    (resp) => resp.url().includes('/api/events'),
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  for (const name of ['关闭', '信任并加载', '跳过，稍后在设置里配置']) {
    const btn = page.getByRole('button', { name }).first();
    await btn.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
  const backToApp = page.getByRole('button', { name: '返回应用' });
  await backToApp.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
}

async function acquireToken(request: APIRequestContext): Promise<string> {
  const index = await request.get('/');
  expect(index.ok(), `GET / failed: ${index.status()}`).toBe(true);
  const match = /window\.__CODE_AGENT_TOKEN__=("(?:[^"\\]|\\.)*")/.exec(await index.text());
  expect(match, '__CODE_AGENT_TOKEN__ missing from index.html').toBeTruthy();
  return JSON.parse(match![1]) as string;
}

async function openOverviewPanel(page: Page): Promise<void> {
  const expandPanel = page.getByTestId('titlebar-expand-workbench');
  if (await expandPanel.isVisible().catch(() => false)) {
    await expandPanel.click();
  }
  const overviewTab = page.getByTestId('workbench-tab-overview');
  if (await overviewTab.isVisible().catch(() => false)) {
    await overviewTab.click();
  } else {
    const openOverview = page.getByTestId('open-workbench-view-overview');
    await openOverview.waitFor({ state: 'visible', timeout: 10_000 });
    await openOverview.click();
  }
  await expect(page.getByTestId('sidepanel-four-questions')).toBeVisible({ timeout: 10_000 });
}

async function assertZeroHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

interface LocalModelServerHandle {
  baseUrl: string;
  waitForBackgroundTurnStart: () => Promise<void>;
  waitForAbort: () => Promise<void>;
  getStats: () => {
    readToolTurnReceived: boolean;
    warmupSummaryCompleted: boolean;
    backgroundTurnReceived: boolean;
    toolResultCount: number;
    aborted: boolean;
  };
  close: () => Promise<void>;
}

/** Words only the background task's own brief carries, so the scripted model can tell the two runs apart. */
const DELEGATED_BRIEF_MARKER = '逐页读取材料并写成周报正文';

function getMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === 'object' && item !== null && 'text' in item ? String((item as { text?: unknown }).text ?? '') : ''))
      .join('\n');
  }
  return '';
}

async function startLocalOpenAIModelServer(pageFiles: string[], options: { delegate?: boolean } = {}): Promise<LocalModelServerHandle> {
  let readToolTurnReceived = false;
  let warmupSummaryCompleted = false;
  let backgroundTurnReceived = false;
  let toolResultCount = 0;
  let aborted = false;

  let resolveBackgroundTurn: (() => void) | null = null;
  const backgroundTurnPromise = new Promise<void>((resolve) => {
    resolveBackgroundTurn = resolve;
  });

  let resolveAbort: (() => void) | null = null;
  const abortPromise = new Promise<void>((resolve) => {
    resolveAbort = resolve;
  });

  const activeTimers = new Set<ReturnType<typeof setInterval>>();
  const activeResponses = new Set<http.ServerResponse>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: {
        stream?: boolean;
        tools?: unknown[];
        messages?: Array<{ role?: string; content?: unknown }>;
      } = {};
      try {
        body = JSON.parse(rawBody) as typeof body;
      } catch {
        body = {};
      }

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const toolResults = messages.filter((m) => m.role === 'tool');
      const userMessages = messages.filter((m) => m.role === 'user');
      const latestUser = userMessages.length > 0 ? getMessageText(userMessages[userMessages.length - 1].content) : '';

      // Auxiliary requests (auto-title / summary / routing without tools) return immediately
      if (!hasTools) {
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({
            id: 'chatcmpl-aux',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { role: 'assistant', content: '后台整理三页网页周报' }, finish_reason: null }],
          })}\n\n`);
          res.write(`data: ${JSON.stringify({
            id: 'chatcmpl-aux',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
          })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            id: 'chatcmpl-aux',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content: '后台整理三页网页周报' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
          }));
        }
        return;
      }

      const isDelegatedRun = options.delegate === true
        && userMessages.some((m) => getMessageText(m.content).includes(DELEGATED_BRIEF_MARKER));
      if (options.delegate && !isDelegatedRun) {
        // Foreground: hand the report to a background task once, then close the turn.
        const handOver = toolResults.length === 0;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-delegate',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              content: handOver ? '' : '周报已交给后台整理。',
              ...(handOver ? {
                tool_calls: [{
                  index: 0,
                  id: 'call_delegate_report',
                  type: 'function',
                  function: {
                    name: 'delegate_task',
                    arguments: JSON.stringify({
                      title: '把三个网页整理成周报',
                      short_name: '网页周报',
                      lane_key: 'weekly-report',
                      submission_key: 'weekly-report-1',
                      prompt: `${DELEGATED_BRIEF_MARKER}。材料：${pageFiles.join('、')}`,
                    }),
                  },
                }],
              } : {}),
            },
            finish_reason: null,
          }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-delegate',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: handOver ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 18_200, completion_tokens: 120, total_tokens: 18_320 },
        })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Background weekly-report synthesis: stream progress and hold until the user clicks Stop
      if (isDelegatedRun || warmupSummaryCompleted || latestUser.includes('后台把这 3 个网页整理成周报')) {
        backgroundTurnReceived = true;
        resolveBackgroundTurn?.();

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        activeResponses.add(res);

        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-bg-stream',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              content: '正在后台整合 3 份网页周报内容，生成本周进展、风险项与下周计划…',
            },
            finish_reason: null,
          }],
        })}\n\n`);

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) {
            res.write(': keepalive\n\n');
          }
        }, 400);
        activeTimers.add(keepAlive);

        const onClose = () => {
          clearInterval(keepAlive);
          activeTimers.delete(keepAlive);
          activeResponses.delete(res);
          if (!res.writableEnded) {
            aborted = true;
            resolveAbort?.();
          }
        };
        // `req` also closes once its body has been read, so only the response tells us the client left.
        res.on('close', onClose);
        return;
      }

      // Turn 1 Step 1: call Read on all 3 local weekly-report pages to populate fileReads & real context breakdown
      if (toolResults.length === 0) {
        readToolTurnReceived = true;
        const toolCalls = pageFiles.map((filePath, index) => ({
          index,
          id: `call_read_page_${index + 1}`,
          type: 'function',
          function: {
            name: 'Read',
            arguments: JSON.stringify({ file_path: filePath, offset: 1, limit: 120 }),
          },
        }));

        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-turn1-read',
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              content: '正在读取工作区中的 3 份周报网页材料…',
              tool_calls: toolCalls,
            },
            finish_reason: null,
          }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-turn1-read',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 18_200, completion_tokens: 180, total_tokens: 18_380 },
        })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Turn 1 Step 2: finish Turn 1 with real usage so ContextAssembly publishes live non-zero contextHealth
      warmupSummaryCompleted = true;
      toolResultCount = toolResults.length;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({
        id: 'chatcmpl-turn1-done',
        object: 'chat.completion.chunk',
        choices: [{
          index: 0,
          delta: {
            role: 'assistant',
            content: '已读取 3 份网页周报（研发、产品、设计），要点已载入当前上下文。你可以继续让我后台生成完整周报。',
          },
          finish_reason: null,
        }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: 'chatcmpl-turn1-done',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 28_400, completion_tokens: 220, total_tokens: 28_620 },
      })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    waitForBackgroundTurnStart: () => backgroundTurnPromise,
    waitForAbort: () => abortPromise,
    getStats: () => ({
      readToolTurnReceived,
      warmupSummaryCompleted,
      backgroundTurnReceived,
      toolResultCount,
      aborted,
    }),
    close: async () => {
      for (const timer of activeTimers) clearInterval(timer);
      activeTimers.clear();
      for (const response of activeResponses) {
        if (!response.writableEnded) response.end();
      }
      activeResponses.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('side panel stays closed by default (#2837), renders 4 sections with plain Chinese units at 1200px & 390px, and pauses a scheduled job', async ({ page }) => {
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  await page.setViewportSize({ width: 1200, height: 800 });
  await waitForAppReady(page);

  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });

  // Secondary panel MUST stay closed by default (#2837)
  await expect(page.getByTestId('titlebar-expand-workbench')).toBeVisible();
  await expect(page.getByTestId('sidepanel-four-questions')).toHaveCount(0);

  // Create a real scheduled task through the live host CronService
  const createResult = await page.evaluate(async () => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<{ success: boolean; data?: { id?: string }; error?: { message?: string } }> };
    }).domainAPI;
    if (!api) return { success: false, error: { message: 'domainAPI missing' } };
    return api.invoke('cron', 'createJob', {
      name: '每周三页周报汇总',
      enabled: true,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * 1' },
      action: { type: 'agent', agentType: 'default', prompt: 'Summarize the weekly 3-page report' },
    });
  });
  expect(createResult.success, `cron createJob failed: ${createResult.error?.message}`).toBe(true);

  // Reload once so the session hydrates its initial 0 / 12.8万 词元 contextHealth deterministically
  await waitForAppReady(page);
  // Secondary panel MUST remain closed by default (#2837) after reload too
  await expect(page.getByTestId('titlebar-expand-workbench')).toBeVisible();
  await expect(page.getByTestId('sidepanel-four-questions')).toHaveCount(0);

  // Open side panel at 1200px (zh)
  await openOverviewPanel(page);
  await expect(page.getByTestId('sidepanel-section-environment')).toBeVisible();
  await expect(page.getByTestId('sidepanel-section-context')).toBeVisible();
  await expect(page.getByTestId('sidepanel-section-connectors')).toBeVisible();
  await expect(page.getByTestId('sidepanel-local-ops-entry')).toBeVisible();
  await expect(page.getByTestId('sidepanel-section-background')).toBeVisible();
  await expect(page.getByTestId('sidepanel-scheduled-job-item').filter({ hasText: '每周三页周报汇总' })).toBeVisible({ timeout: 10_000 });

  // G1: Context capacity in zh MUST show plain Chinese units (0 / 12.8万 词元, zero Token / k / M)
  const capacityLocator = page.getByTestId('sidepanel-context-capacity');
  await expect(capacityLocator).toBeVisible({ timeout: 10_000 });
  const zhCapacity = await capacityLocator.innerText();
  expect(zhCapacity).toContain('词元');
  expect(zhCapacity).toContain('12.8万');
  expect(zhCapacity).not.toMatch(/\bToken\b|\d+(?:\.\d+)?[kM]\b/i);

  const zhText = await page.getByTestId('sidepanel-four-questions').innerText();
  expect(zhText).not.toMatch(/\b(Token|stdio|sse|cua-driver|mcp__)\b/i);
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-1200-zh.png') });

  // Resize to 390px (zh) and verify zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('sidepanel-four-questions')).toBeVisible();
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-390-zh.png') });

  // Pause the scheduled task inline
  await page.setViewportSize({ width: 1200, height: 800 });
  const jobRow = page.getByTestId('sidepanel-scheduled-job-item').filter({ hasText: '每周三页周报汇总' });
  await expect(jobRow).toBeVisible({ timeout: 10_000 });
  await jobRow.getByTestId('sidepanel-scheduled-job-stop').click();
  await expect(jobRow).toHaveCount(0, { timeout: 10_000 });

  // R3: Creating a new scheduled job while the side panel is ALREADY OPEN must appear live without reopening or reloading
  const liveCreateResult = await page.evaluate(async () => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<{ success: boolean; data?: { id?: string }; error?: { message?: string } }> };
    }).domainAPI;
    if (!api) return { success: false, error: { message: 'domainAPI missing' } };
    return api.invoke('cron', 'createJob', {
      name: '面板打开后新建的定时巡检',
      enabled: true,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 10 * * 2' },
      action: { type: 'agent', agentType: 'default', prompt: 'Check status every Tuesday' },
    });
  });
  expect(liveCreateResult.success, `live cron createJob failed: ${liveCreateResult.error?.message}`).toBe(true);
  const liveJobRow = page.getByTestId('sidepanel-scheduled-job-item').filter({ hasText: '面板打开后新建的定时巡检' });
  await expect(liveJobRow).toBeVisible({ timeout: 10_000 });
  await liveJobRow.getByTestId('sidepanel-scheduled-job-stop').click();
  await expect(liveJobRow).toHaveCount(0, { timeout: 10_000 });

  // Switch to English and preserve English formatting at 1200px & 390px
  await page.evaluate(async () => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<unknown> };
    }).domainAPI;
    await api?.invoke('settings', 'set', { ui: { language: 'en' } });
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await waitForAppReady(page);
  await openOverviewPanel(page);
  const enText = await page.getByTestId('sidepanel-four-questions').innerText();
  expect(enText).toContain('Environment');
  expect(enText).toContain('Context');
  expect(enText).toContain('Local Operations');
  expect(enText).toContain('Background tasks');
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-1200-en.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('sidepanel-four-questions')).toBeVisible();
  await assertZeroHorizontalOverflow(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-390-en.png') });

  // Restore zh for subsequent tests
  await page.evaluate(async () => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<unknown> };
    }).domainAPI;
    await api?.invoke('settings', 'set', { ui: { language: 'zh' } });
  });
});

/** Point the app at the scripted model, then open a session bound to a real folder. */
async function openBoundSession(
  page: Page,
  request: APIRequestContext,
  modelBaseUrl: string,
  workspaceDir: string,
  title: string,
): Promise<{ token: string; sessionId: string }> {
  // With this switch on, the server answers from its built-in model and never calls ours.
  expect(process.env.CODE_AGENT_E2E_LOCAL_AGENT_MODEL, 'This spec brings its own scripted model: unset CODE_AGENT_E2E_LOCAL_AGENT_MODEL').not.toBe('1');
  const token = await acquireToken(request);
  const headers = { Authorization: `Bearer ${token}` };
  const currentSettingsResp = await request.get('/api/settings', { headers });
  expect(currentSettingsResp.ok()).toBe(true);
  const currentSettings = (await currentSettingsResp.json()) as {
    ui?: Record<string, unknown>;
    onboarding?: Record<string, unknown>;
    models?: { providers?: Record<string, unknown> };
  };
  const updateSettingsResp = await request.put('/api/settings', {
    headers,
    data: {
      ...currentSettings,
      ui: { ...(currentSettings.ui ?? {}), language: 'zh' },
      onboarding: { ...(currentSettings.onboarding ?? {}), completedAt: Date.now() },
      models: {
        ...(currentSettings.models ?? {}),
        default: 'openai',
        providers: {
          ...(currentSettings.models?.providers ?? {}),
          openai: { enabled: true, apiKey: 'e2e-local-stub-key', model: 'gpt-4o', baseUrl: modelBaseUrl },
        },
      },
    },
  });
  expect(updateSettingsResp.ok(), `PUT /api/settings failed: ${await updateSettingsResp.text()}`).toBe(true);

  const createSessionResp = await request.post('/api/sessions', { headers, data: { title, workingDirectory: workspaceDir } });
  expect(createSessionResp.ok(), `POST /api/sessions failed: ${await createSessionResp.text()}`).toBe(true);
  const sessionId = ((await createSessionResp.json()) as { data?: { id?: string } }).data?.id;
  expect(sessionId).toBeTruthy();

  await page.setViewportSize({ width: 1200, height: 800 });
  await waitForAppReady(page);
  const sessionItem = page.locator(`[data-session-id="${sessionId}"]`).first();
  await expect(sessionItem).toBeVisible({ timeout: 15_000 });
  await sessionItem.click();
  await expect(sessionItem).toHaveAttribute('aria-current', 'true', { timeout: 10_000 });
  return { token, sessionId: sessionId! };
}

test('work handed over in chat shows up in the side panel and stops in place', async ({ page, request }) => {
  const workspaceDir = path.join(os.tmpdir(), 'neo-sidepanel-demo', 'handed-over');
  await mkdir(workspaceDir, { recursive: true });
  const pageFile = path.join(workspaceDir, 'page-1.html');
  await writeFile(pageFile, '<html><body><h1>研发周报</h1></body></html>');
  const modelServer = await startLocalOpenAIModelServer([pageFile], { delegate: true });
  try {
    const { sessionId } = await openBoundSession(page, request, modelServer.baseUrl, workspaceDir, '三个网页的周报');
    await openOverviewPanel(page);
    const composer = page.locator('[data-testid="chat-composer-textarea"]');
    await composer.fill('后台把这 3 个网页整理成周报，好了告诉我');
    await composer.press('Enter');
    await modelServer.waitForBackgroundTurnStart();

    const row = page.getByTestId('sidepanel-bg-task-item');
    await expect(row).toHaveCount(1, { timeout: 15_000 });
    await expect(row).toHaveAttribute('data-status', 'running');
    await expect(row).toContainText('网页周报');
    const status = row.getByTestId('sidepanel-bg-task-status');
    await expect(status).toHaveText(/[1-9]\d*秒/, { timeout: 10_000 });
    expect(await row.innerText()).not.toMatch(/delegate_task|session-work|running/i);
    expect(await row.innerText()).not.toContain(sessionId);

    // The words must never run under the Stop button.
    const stop = row.getByTestId('sidepanel-bg-task-stop');
    const [statusBox, stopBox] = [await status.boundingBox(), await stop.boundingBox()];
    expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(stopBox!.x);
    await assertZeroHorizontalOverflow(page);

    expect(modelServer.getStats().aborted).toBe(false);
    await stop.click();
    await modelServer.waitForAbort();
    await expect(row).toHaveAttribute('data-status', 'stopped', { timeout: 15_000 });
    await expect(status).toHaveText('已停止');
    await expect(stop).toHaveCount(0);
  } finally {
    await modelServer.close();
    await rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('live 3-page weekly-report background task + scheduled task: populated bound folder, Chinese context breakdown, and working in-place Stop', async ({
  page,
  request,
}) => {
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  const workspaceDir = path.join(os.tmpdir(), 'neo-sidepanel-demo', 'weekly-reports');
  await mkdir(workspaceDir, { recursive: true });

  const pageFiles = [
    path.join(workspaceDir, 'page-1-engineering.html'),
    path.join(workspaceDir, 'page-2-product.html'),
    path.join(workspaceDir, 'page-3-design.html'),
  ];
  await Promise.all([
    writeFile(pageFiles[0], '<html><body><h1>研发周报（第 1 页）</h1><p>完成侧边栏四问题重组与上下文中文词元格式化，单测全部通过。</p></body></html>'),
    writeFile(pageFiles[1], '<html><body><h1>产品周报（第 2 页）</h1><p>非程序员用户可用性回访：侧栏 4 区块首屏可读性显著提升。</p></body></html>'),
    writeFile(pageFiles[2], '<html><body><h1>设计周报（第 3 页）</h1><p>完成 1200px 与 390px 窄屏无横向滚动验收与本机操作常驻入口规范。</p></body></html>'),
  ]);

  const modelServer = await startLocalOpenAIModelServer(pageFiles);
  let createdJobId: string | undefined;

  try {
    const { token, sessionId } = await openBoundSession(page, request, modelServer.baseUrl, workspaceDir, '后台整理三页网页周报');

    // Create an enabled scheduled task alongside the live background report
    const createJobResult = await page.evaluate(async () => {
      const api = (window as unknown as {
        domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<{ success: boolean; data?: { id?: string }; error?: { message?: string } }> };
      }).domainAPI;
      if (!api) return { success: false, error: { message: 'domainAPI missing' } };
      return api.invoke('cron', 'createJob', {
        name: '每周三页周报汇总',
        enabled: true,
        scheduleType: 'cron',
        schedule: { type: 'cron', expression: '0 9 * * 1' },
        action: { type: 'agent', agentType: 'default', prompt: '每周一 9 点汇总三页周报' },
      });
    });
    expect(createJobResult.success, `cron createJob failed: ${createJobResult.error?.message}`).toBe(true);
    createdJobId = createJobResult.data?.id;

    // Open the side panel
    await openOverviewPanel(page);

    const composer = page.locator('[data-testid="chat-composer-textarea"]');
    await expect(composer).toBeVisible({ timeout: 10_000 });

    // Turn 1: read all 3 weekly-report pages from the bound folder so Context populates real non-zero usage & breakdown
    await composer.fill('先帮我读取文件夹里的 3 份网页周报材料，确认要点');
    await composer.press('Enter');
    await expect(page.getByText('已读取 3 份网页周报（研发、产品、设计）').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="composer-stop-button"]')).toBeHidden({ timeout: 15_000 });

    // Verify Q2 now shows real non-zero capacity & itemized plain Chinese breakdown
    const contextSummary = page.getByTestId('sidepanel-context-summary');
    await expect(contextSummary).not.toContainText('0% 已用', { timeout: 15_000 });
    const contextCapacity = page.getByTestId('sidepanel-context-capacity');
    await expect(contextCapacity).toContainText('词元');
    expect(await contextCapacity.innerText()).not.toMatch(/\bToken\b|\d+(?:\.\d+)?[kM]\b/i);

    const contextBreakdown = page.getByTestId('sidepanel-context-breakdown');
    await expect(contextBreakdown).toBeVisible({ timeout: 15_000 });
    const breakdownText = await contextBreakdown.innerText();
    expect(breakdownText).toContain('词元');
    expect(breakdownText).not.toMatch(/\bToken\b|\d+(?:\.\d+)?[kM]\b/i);

    // Turn 2: launch the live background 3-page weekly-report synthesis task
    await composer.fill('后台把这 3 个网页整理成周报，好了告诉我');
    await composer.press('Enter');
    await modelServer.waitForBackgroundTurnStart();

    // Move the actively running session to background via real host API
    const moveResp = await request.post('/api/background/move-to-background', {
      headers: { Authorization: `Bearer ${token}` },
      data: { sessionId },
    });
    expect(moveResp.ok(), `move-to-background failed: ${await moveResp.text()}`).toBe(true);

    // Verify all 4 sections answer the user's 4 questions with live, non-idle data
    const envFolder = page.getByTestId('sidepanel-env-folder');
    await expect(envFolder).toContainText('neo-sidepanel-demo/weekly-reports', { timeout: 10_000 });

    const bgRow = page.getByTestId('sidepanel-bg-session-item').filter({ hasText: '后台整理三页网页周报' });
    await expect(bgRow).toBeVisible({ timeout: 15_000 });
    await expect(bgRow).toHaveAttribute('data-status', 'running');
    await expect(bgRow.getByTestId('sidepanel-bg-session-stop')).toBeVisible();

    const scheduledRow = page.getByTestId('sidepanel-scheduled-job-item').filter({ hasText: '每周三页周报汇总' });
    await expect(scheduledRow).toBeVisible({ timeout: 10_000 });
    await expect(scheduledRow.getByTestId('sidepanel-scheduled-job-next')).toContainText('下次运行');

    // No English Token / transport / raw ID leaks anywhere in the side panel
    const livePanelText = await page.getByTestId('sidepanel-four-questions').innerText();
    expect(livePanelText).not.toMatch(/\b(Token|stdio|sse|cua-driver|mcp__)\b/i);
    expect(livePanelText).not.toContain(sessionId);
    await assertZeroHorizontalOverflow(page);

    // Let the live elapsed timer tick so progress/elapsed activity is visibly advancing
    await expect(bgRow.getByTestId('sidepanel-bg-session-status')).not.toHaveText('0秒', { timeout: 5_000 });

    // Capture the live running state
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-live-running-zh.png') });

    // Click inline Stop on the running background task and verify REAL cancellation + stopped state
    expect(modelServer.getStats().aborted).toBe(false);
    await bgRow.getByTestId('sidepanel-bg-session-stop').click();
    await modelServer.waitForAbort();
    await expect(bgRow).toHaveAttribute('data-status', 'stopped', { timeout: 15_000 });
    await expect(bgRow.getByTestId('sidepanel-bg-session-status')).toHaveText('已停止', { timeout: 10_000 });
    await expect(bgRow.getByTestId('sidepanel-bg-session-stop')).toHaveCount(0);
    await expect(bgRow.getByTestId('sidepanel-bg-session-clear')).toBeVisible();
    // Stopping the report must leave the schedule alone.
    await expect(scheduledRow.getByTestId('sidepanel-scheduled-job-next')).toContainText('下次运行');

    // Capture the actual stopped state
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'sidepanel-live-stopped-zh.png') });

    const summary = {
      envFolder: await envFolder.innerText(),
      contextSummary: await contextSummary.innerText(),
      contextCapacity: await contextCapacity.innerText(),
      contextBreakdownLines: breakdownText.split('\n').map((line) => line.trim()).filter(Boolean),
      scheduledNextRun: await scheduledRow.getByTestId('sidepanel-scheduled-job-next').innerText(),
      stoppedRowStatus: await bgRow.getAttribute('data-status'),
      stoppedRowSubline: await bgRow.getByTestId('sidepanel-bg-session-status').innerText(),
      modelServerStats: modelServer.getStats(),
    };
    console.log('[SIDEPANEL_LIVE_RUN_SUMMARY]', JSON.stringify(summary));
  } finally {
    if (createdJobId) {
      await page.evaluate(async (jobId) => {
        const api = (window as unknown as {
          domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<unknown> };
        }).domainAPI;
        await api?.invoke('cron', 'deleteJob', { jobId });
      }, createdJobId).catch(() => {});
    }
    await modelServer.close();
    await rm(workspaceDir, { recursive: true, force: true }).catch(() => {});
  }
});

async function measureFinalFolderNameLayout(page: Page, expectedLeaf: string) {
  return page.evaluate((leaf) => {
    const folderEl = document.querySelector('[data-testid="sidepanel-env-folder"]');
    const sectionEl = document.querySelector('[data-testid="sidepanel-section-environment"]');
    if (!folderEl || !sectionEl) {
      return { ok: false as const, reason: 'missing folder or environment section' };
    }
    const rowEl = folderEl.parentElement;
    if (!rowEl) {
      return { ok: false as const, reason: 'missing folder row element' };
    }
    const iconEl = rowEl.querySelector('svg');
    const folderRect = folderEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const sectionRect = sectionEl.getBoundingClientRect();
    const iconRect = iconEl ? iconEl.getBoundingClientRect() : null;

    const walker = document.createTreeWalker(folderEl, NodeFilter.SHOW_TEXT);
    let leafNode: Text | null = null;
    let leafStart = -1;
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node.textContent ?? '';
      const idx = text.lastIndexOf(leaf);
      if (idx >= 0) {
        leafNode = node as Text;
        leafStart = idx;
      }
    }
    if (!leafNode || leafStart < 0) {
      return { ok: false as const, reason: `final folder name "${leaf}" not found in folder element` };
    }

    const range = document.createRange();
    range.setStart(leafNode, leafStart);
    range.setEnd(leafNode, leafStart + leaf.length);
    const leafRect = range.getBoundingClientRect();
    const leafParent = leafNode.parentElement;
    const leafClippedByOwnBox = leafParent ? leafParent.scrollWidth > leafParent.clientWidth + 1 : true;
    const insideFolderBounds = leafRect.width > 0
      && leafRect.left >= folderRect.left - 1
      && leafRect.right <= folderRect.right + 1
      && leafRect.top >= folderRect.top - 1
      && leafRect.bottom <= folderRect.bottom + 1;
    const insideRowBounds = leafRect.left >= rowRect.left - 1 && leafRect.right <= rowRect.right + 1;
    const insideSectionBounds = folderRect.right <= sectionRect.right + 1 && leafRect.right <= sectionRect.right + 1;
    const overlapsIcon = iconRect
      ? !(leafRect.right <= iconRect.left + 1
        || leafRect.left >= iconRect.right - 1
        || leafRect.bottom <= iconRect.top + 1
        || leafRect.top >= iconRect.bottom - 1)
      : false;
    const controls = Array.from(sectionEl.querySelectorAll('button, a, input, [role="button"]'));
    const overlapsControl = controls.some((ctrl) => {
      const r = ctrl.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      return !(leafRect.right <= r.left + 1
        || leafRect.left >= r.right - 1
        || leafRect.bottom <= r.top + 1
        || leafRect.top >= r.bottom - 1);
    });

    return {
      ok: true as const,
      title: folderEl.getAttribute('title'),
      text: folderEl.textContent,
      leafRect: {
        left: Math.round(leafRect.left),
        right: Math.round(leafRect.right),
        width: Math.round(leafRect.width),
      },
      folderRect: {
        left: Math.round(folderRect.left),
        right: Math.round(folderRect.right),
        width: Math.round(folderRect.width),
      },
      rowRect: {
        left: Math.round(rowRect.left),
        right: Math.round(rowRect.right),
        width: Math.round(rowRect.width),
      },
      leafClippedByOwnBox,
      insideFolderBounds,
      insideRowBounds,
      insideSectionBounds,
      overlapsIcon,
      overlapsControl,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  }, expectedLeaf);
}

test('environment folder row keeps the final folder name visible without clipping or overlap at 1200px and 390px for long and short paths (zh/en)', async ({
  page,
  request,
}) => {
  const shotPhase = process.env.SIDEPANEL_FOLDER_SHOT_PHASE;
  if (shotPhase) {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  }
  const baseTmp = path.join(os.tmpdir(), 'neo-sidepanel-folder-vis');
  const longParent = 'neo-sidepanel-long-parent-workspace-archive-2026-q4-deliverables';
  const shortParent = 'weekly-demo';
  const cases = [
    { key: 'long-zh', lang: 'zh' as const, leaf: '周报资料', dir: path.join(baseTmp, longParent, '周报资料'), expectedTitle: `${longParent}/周报资料`, title: '长路径中文周报' },
    { key: 'short-zh', lang: 'zh' as const, leaf: '周报资料', dir: path.join(baseTmp, shortParent, '周报资料'), expectedTitle: `${shortParent}/周报资料`, title: '短路径中文周报' },
    { key: 'long-en', lang: 'en' as const, leaf: 'Reports', dir: path.join(baseTmp, longParent, 'Reports'), expectedTitle: `${longParent}/Reports`, title: 'Long path EN reports' },
    { key: 'short-en', lang: 'en' as const, leaf: 'Reports', dir: path.join(baseTmp, shortParent, 'Reports'), expectedTitle: `${shortParent}/Reports`, title: 'Short path EN reports' },
  ];

  await Promise.all(cases.map((c) => mkdir(c.dir, { recursive: true })));
  const token = await acquireToken(request);
  const headers = { Authorization: `Bearer ${token}` };
  const createdSessionIds: string[] = [];
  const failures: string[] = [];

  try {
    const sessionByKey = new Map<string, string>();
    for (const c of cases) {
      const resp = await request.post('/api/sessions', {
        headers,
        data: { title: c.title, workingDirectory: c.dir },
      });
      expect(resp.ok(), `POST /api/sessions failed for ${c.key}: ${await resp.text()}`).toBe(true);
      const id = ((await resp.json()) as { data?: { id?: string } }).data?.id;
      expect(id).toBeTruthy();
      sessionByKey.set(c.key, id!);
      createdSessionIds.push(id!);
    }

    const initSettingsResp = await request.get('/api/settings', { headers });
    expect(initSettingsResp.ok()).toBe(true);
    const initSettings = (await initSettingsResp.json()) as { ui?: Record<string, unknown> };
    const putZhResp = await request.put('/api/settings', {
      headers,
      data: { ...initSettings, ui: { ...(initSettings.ui ?? {}), language: 'zh' } },
    });
    expect(putZhResp.ok(), 'PUT /api/settings failed for zh').toBe(true);

    await page.setViewportSize({ width: 1200, height: 800 });
    await waitForAppReady(page);

    for (const lang of ['zh', 'en'] as const) {
      if (lang === 'en') {
        await page.evaluate(async () => {
          const api = (window as unknown as {
            domainAPI?: { invoke: (domain: string, action: string, payload?: unknown) => Promise<unknown> };
          }).domainAPI;
          await api?.invoke('settings', 'set', { ui: { language: 'en' } });
        });
        await expect(page.getByTestId('sidepanel-section-environment')).toContainText('Environment', { timeout: 10_000 });
      }

      for (const c of cases.filter((item) => item.lang === lang)) {
        const sessionId = sessionByKey.get(c.key)!;
        await page.setViewportSize({ width: 1200, height: 800 });
        const sessionItem = page.locator(`[data-session-id="${sessionId}"]`).first();
        await expect(sessionItem).toBeVisible({ timeout: 15_000 });
        await sessionItem.click();
        await expect(sessionItem).toHaveAttribute('aria-current', 'true', { timeout: 10_000 });
        await openOverviewPanel(page);
        await expect(page.getByTestId('sidepanel-env-folder')).toContainText(c.leaf, { timeout: 10_000 });

        for (const viewport of [
          { width: 1200, height: 800, label: '1200' },
          { width: 390, height: 844, label: '390' },
        ]) {
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          await expect(page.getByTestId('sidepanel-env-folder')).toBeVisible({ timeout: 10_000 });
          if (shotPhase) {
            await page.screenshot({
              path: path.join(SCREENSHOT_DIR, `folder-path-${shotPhase}-${c.key.replace(`-${lang}`, '')}-${viewport.label}-${lang}.png`),
            });
          }
          const layout = await measureFinalFolderNameLayout(page, c.leaf);
          if (!layout.ok) {
            failures.push(`${c.key}@${viewport.label}: ${layout.reason}`);
            continue;
          }
          if (layout.title !== c.expectedTitle) {
            failures.push(`${c.key}@${viewport.label}: tooltip mismatch got=${layout.title} expected=${c.expectedTitle}`);
          }
          if (layout.leafClippedByOwnBox || !layout.insideFolderBounds || !layout.insideRowBounds || !layout.insideSectionBounds) {
            failures.push(
              `${c.key}@${viewport.label}: final folder "${c.leaf}" clipped outside visible row bounds `
              + `(leaf=${JSON.stringify(layout.leafRect)}, folder=${JSON.stringify(layout.folderRect)}, `
              + `row=${JSON.stringify(layout.rowRect)}, clipped=${layout.leafClippedByOwnBox})`,
            );
          }
          if (layout.overlapsIcon || layout.overlapsControl) {
            failures.push(`${c.key}@${viewport.label}: final folder "${c.leaf}" overlaps icon/control`);
          }
          if (layout.scrollWidth > layout.innerWidth) {
            failures.push(`${c.key}@${viewport.label}: horizontal overflow ${layout.scrollWidth} > ${layout.innerWidth}`);
          }
        }
      }
    }

    expect(failures, failures.join('\n')).toEqual([]);
  } finally {
    const restoreResp = await request.get('/api/settings', { headers }).catch(() => null);
    if (restoreResp?.ok()) {
      const restoreBody = (await restoreResp.json()) as { ui?: Record<string, unknown> };
      await request.put('/api/settings', {
        headers,
        data: { ...restoreBody, ui: { ...(restoreBody.ui ?? {}), language: 'zh' } },
      }).catch(() => {});
    }
    for (const id of createdSessionIds) {
      await request.delete(`/api/sessions/${id}`, { headers }).catch(() => {});
    }
    await rm(baseTmp, { recursive: true, force: true }).catch(() => {});
  }
});
