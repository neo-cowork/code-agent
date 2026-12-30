import { l1WebHost, type L1Reply } from './fixtures/l1WebHost';
import { expect, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import type { AgentEvent } from '../../src/shared/contract';

// N-FIX-APPROVAL-COMMAND-CARD-DUP-EMPTY-DUMP：
// 1. bash 命令卡展开详情后命令正文只展示一次（不再叠 preview.summary 与 argsPreview）。
// 2. spawn_agent 审批卡展示子任务问句，详情展示「派出子代理（角色）：任务摘要」。
// 3. 展开详情后，超 8 行 / 400 字符的长脚本仅展示前 8 行，并提供「展开全部」。

type RendererAgentEvent = AgentEvent & { sessionId?: string };

const BASH_COMMAND = 'curl -sL https://example.com/feed.xml | head -n 20';
const LONG_SCRIPT = Array.from({ length: 42 }, (_, idx) => `echo "step-${idx + 1}-output"`).join('\n');

test.setTimeout(90_000);
test.use({ viewport: { width: 1440, height: 900 } });

async function acquireToken(request: APIRequestContext): Promise<string> {
  const index = await request.get('/');
  expect(index.ok(), `GET / failed: ${index.status()}`).toBe(true);
  const match = /window\.__CODE_AGENT_TOKEN__=("(?:[^"\\]|\\.)*")/.exec(await index.text());
  expect(match, '__CODE_AGENT_TOKEN__ missing from index.html').toBeTruthy();
  return JSON.parse(match![1]) as string;
}

async function emitAgentEvents(
  request: APIRequestContext,
  token: string,
  events: RendererAgentEvent[],
): Promise<void> {
  const response = await request.post('/api/dev/emit-agent-events', {
    data: { events },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(
    response.ok(),
    `emit-agent-events failed: ${response.status()} ${await response.text()}`,
  ).toBe(true);
}

async function switchUiLanguage(
  request: APIRequestContext,
  token: string,
  language: 'zh' | 'en',
): Promise<void> {
  const current = await request.get('/api/settings', { headers: { Authorization: `Bearer ${token}` } });
  expect(current.ok(), `GET /api/settings failed: ${current.status()}`).toBe(true);
  const settings = (await current.json()) as { ui?: Record<string, unknown> };
  const updated = await request.put('/api/settings', {
    data: { ...settings, ui: { ...(settings.ui ?? {}), language } },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(updated.ok(), `PUT /api/settings failed: ${updated.status()} ${await updated.text()}`).toBe(true);
}

async function clearSessions(request: APIRequestContext, token: string): Promise<void> {
  const list = await request.get('/api/sessions', { headers: { Authorization: `Bearer ${token}` } });
  expect(list.ok(), `GET /api/sessions failed: ${list.status()}`).toBe(true);
  const body = (await list.json()) as { data?: Array<{ id?: string }> };
  for (const session of body.data ?? []) {
    if (typeof session.id !== 'string') continue;
    const removed = await request.delete(`/api/sessions/${session.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(removed.ok(), `DELETE /api/sessions/${session.id} failed: ${removed.status()}`).toBe(true);
  }
}

async function dismissOnboarding(page: Page, skipLabel: string): Promise<void> {
  const onboarding = page.getByRole('dialog', { name: '初始化 Neo' });
  await onboarding.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  if (await onboarding.isVisible().catch(() => false)) {
    await onboarding.getByRole('button', { name: skipLabel }).click();
  }
}

async function createCleanSession(page: Page): Promise<string> {
  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();
  const activeSession = page.locator('[data-current-session-id]').first();
  await expect(activeSession).toBeVisible({ timeout: 15_000 });
  const sessionId = await activeSession.getAttribute('data-current-session-id');
  expect(sessionId, 'active session id missing').toBeTruthy();
  await expect(page.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });
  return sessionId!;
}

async function prepareSession(page: Page, request: APIRequestContext): Promise<{ token: string; sessionId: string }> {
  const token = await acquireToken(request);
  await switchUiLanguage(request, token, 'zh');
  await clearSessions(request, token);
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissOnboarding(page, '跳过，稍后在设置里配置');
  const backToApp = page.getByRole('button', { name: '返回应用' });
  await backToApp.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
  const sessionId = await createCleanSession(page);
  return { token, sessionId };
}

/** 卡上只有问句、内容和两个按钮，没有折叠区。 */
async function expectTwoButtonCard(page: Page): Promise<void> {
  const card = page.getByTestId('permission-card');
  await expect(card.getByRole('button', { name: '允许', exact: true })).toHaveCount(1);
  await expect(card.getByRole('button', { name: '不允许', exact: true })).toHaveCount(1);
  await expect(card.getByRole('button', { name: /更多选项|本次任务|24 小时/ })).toHaveCount(0);
}

test('bash 命令审批卡：命令文本只渲染一次', async ({ page, request }, testInfo) => {
  const { token, sessionId } = await prepareSession(page, request);
  const turnId = `bash-card-${Date.now()}`;
  const requestId = `bash-card-req-${Date.now()}`;

  await emitAgentEvents(request, token, [
    { type: 'turn_start', sessionId, data: { turnId } },
    { type: 'stream_chunk', sessionId, data: { turnId, content: '正在拉取站点订阅源。' } },
    {
      type: 'permission_request',
      sessionId: 'global',
      data: {
        id: requestId,
        sessionId,
        forceConfirm: true,
        type: 'command',
        tool: 'Bash',
        argsPreview: BASH_COMMAND,
        details: {
          command: BASH_COMMAND,
          preview: {
            type: 'command',
            summary: BASH_COMMAND,
          },
        },
        timestamp: Date.now(),
      },
    },
  ]);

  const permissionCard = page.getByTestId('permission-card');
  await expect(permissionCard).toBeVisible({ timeout: 15_000 });
  await expectTwoButtonCard(page);
  await expect(permissionCard).toContainText(BASH_COMMAND, { timeout: 15_000 });
  await emitAgentEvents(request, token, [
    { type: 'stream_chunk', sessionId, data: { turnId, content: '等待确认。' } },
  ]);
  const textContent = (await permissionCard.textContent()) ?? '';
  expect(textContent.split(BASH_COMMAND).length - 1).toBe(1);

  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.screenshot({
    path: testInfo.outputPath('approval-card-bash.png'),
    animations: 'disabled',
    fullPage: true,
  });
});

test('spawn_agent 审批卡：显示子任务问句与子代理角色+任务摘要', async ({ page, request }, testInfo) => {
  const { token, sessionId } = await prepareSession(page, request);
  const turnId = `spawn-card-${Date.now()}`;
  const requestId = `spawn-card-req-${Date.now()}`;
  const summaryText = '派出子代理（数据分析师）：汇总本周销售日报并输出关键异常指标';

  await emitAgentEvents(request, token, [
    { type: 'turn_start', sessionId, data: { turnId } },
    { type: 'stream_chunk', sessionId, data: { turnId, content: '正在准备派出子代理分析数据。' } },
    {
      type: 'permission_request',
      sessionId: 'global',
      data: {
        id: requestId,
        sessionId,
        forceConfirm: true,
        type: 'command',
        tool: 'spawn_agent',
        details: {
          preview: {
            type: 'generic',
            summary: summaryText,
          },
        },
        timestamp: Date.now(),
      },
    },
  ]);

  const permissionCard = page.getByTestId('permission-card');
  await expect(permissionCard).toBeVisible({ timeout: 15_000 });
  await expect(permissionCard).toContainText('启动子任务', { timeout: 15_000 });
  await expect(permissionCard).toContainText('允许启动这个子任务？');
  await expectTwoButtonCard(page);
  await expect(permissionCard).toContainText(summaryText, { timeout: 15_000 });
  await emitAgentEvents(request, token, [
    { type: 'stream_chunk', sessionId, data: { turnId, content: '等待确认。' } },
  ]);

  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.screenshot({
    path: testInfo.outputPath('approval-card-spawn-agent.png'),
    animations: 'disabled',
    fullPage: true,
  });
});

test('42 行长脚本审批卡：默认折叠前 8 行并提供展开全部按钮', async ({ page, request }, testInfo) => {
  const { token, sessionId } = await prepareSession(page, request);
  const turnId = `long-script-card-${Date.now()}`;
  const requestId = `long-script-req-${Date.now()}`;

  await emitAgentEvents(request, token, [
    { type: 'turn_start', sessionId, data: { turnId } },
    { type: 'stream_chunk', sessionId, data: { turnId, content: '准备运行批量检查脚本。' } },
    {
      type: 'permission_request',
      sessionId: 'global',
      data: {
        id: requestId,
        sessionId,
        forceConfirm: true,
        type: 'command',
        tool: 'Bash',
        details: {
          command: LONG_SCRIPT,
          preview: {
            type: 'command',
            summary: LONG_SCRIPT.slice(0, 200),
          },
        },
        timestamp: Date.now(),
      },
    },
  ]);

  const permissionCard = page.getByTestId('permission-card');
  await expect(permissionCard).toBeVisible({ timeout: 15_000 });
  await expectTwoButtonCard(page);
  await expect(permissionCard).toContainText('共 42 行，仅展示前 8 行', { timeout: 15_000 });
  await expect(permissionCard).toContainText('step-8-output', { timeout: 15_000 });
  await expect(permissionCard).not.toContainText('step-9-output');
  await emitAgentEvents(request, token, [
    { type: 'stream_chunk', sessionId, data: { turnId, content: '等待确认。' } },
  ]);

  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.screenshot({
    path: testInfo.outputPath('approval-card-long-script.png'),
    animations: 'disabled',
    fullPage: true,
  });
});

test.describe('L1 command decisions', () => {
  const write = 'git config --file l1.ini alias.inspect status';
  const remote = 'git config --file l1.ini remote.sample.url ./offline';
  // Both operations target a disposable file, never the repository's Git config.
  test.use({ baseURL: l1WebHost(({ tools, results }): L1Reply => {
    if (tools.includes('delegate_task') && !results.length) {
      return { name: 'delegate_task', args: {
        title: '检查交付', short_name: '检查交付', lane_key: 'l1', submission_key: 'l1', prompt: '请检查本次交付。',
      } };
    }
    if (tools.includes('Bash') && results.length < 2 && !results.some(result => /denied by user/i.test(result))) {
      return { name: 'Bash', args: { command: results.length ? remote : write } };
    }
    return '本轮检查已结束。';
  }) });

  async function decide(page: Page, command: string, decision: 'allow' | 'deny', sessionId: string) {
    const card = page.getByTestId('permission-card');
    await expect(card).toContainText(command, { timeout: 20_000 });
    await expectTwoButtonCard(page);
    const headers = { Authorization: `Bearer ${await acquireToken(page.request)}` };
    const pending = async () => {
      const snapshot = await page.request.get('/api/agent/list-pending-permissions', { headers });
      expect(snapshot.ok()).toBe(true);
      return await snapshot.json() as { id: string; sessionId: string; details: { command?: string } }[];
    };
    const active = (await pending()).find(item => item.sessionId === sessionId && item.details.command === command);
    expect(active?.id).toBeTruthy();
    const reply = page.waitForResponse((response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/agent/permission-response');
    await card.getByRole('button', { name: decision === 'allow' ? '允许' : '不允许', exact: true }).click();
    const response = await reply;
    expect(response.ok()).toBe(true);
    const payload = response.request().postDataJSON();
    // 'allow' is single-request. Reject session/run/standing grants or extra rule arguments.
    expect(payload).toEqual([active?.id, decision, sessionId]);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, data: { requestId: payload[0], sessionId } });
    expect((await pending()).map(item => item.id)).not.toContain(payload[0]);
    await expect(card.filter({ hasText: command })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/已在其他设备处理|Error:|\bat \S+ \(.*:\d+:\d+\)|UNKNOWN_REQUEST/);
    return payload[0] as string;
  }

  async function startTurn(page: Page, request: APIRequestContext) {
    const token = await acquireToken(request);
    await switchUiLanguage(request, token, 'zh');
    await page.goto('/');
    const sessionId = await createCleanSession(page);
    const composer = page.locator('[data-chat-input]');
    await composer.fill('请检查本次交付。');
    await composer.press('Enter');
    return sessionId;
  }

  test('F06 deny roundtrip clears the active permission request', async ({ page, request }) => {
    const sessionId = await startTurn(page, request);
    await decide(page, write, 'deny', sessionId);
    await expect(page.getByTestId('permission-card')).toBeHidden();
  });

  test('F07 command-scoped allow leaves a different Bash command gated', async ({ page, request }) => {
    const sessionId = await startTurn(page, request);
    const allowed = await decide(page, write, 'allow', sessionId);
    const denied = await decide(page, remote, 'deny', sessionId);
    expect(denied).not.toEqual(allowed);
    await expect(page.getByTestId('permission-card')).toBeHidden();
  });
});
