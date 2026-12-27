import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import { BACKGROUND_TASK_WRITE_UNCONFIRMED } from '../../src/shared/constants/agent';
import type { AgentEvent, Message, ToolCall } from '../../src/shared/contract';
import type { Task } from '../../src/shared/contract/backgroundTask';
import { getHostConnectorCopy } from '../../src/shared/i18n/hostConnectorCopy';

// Controlled web fixture verifying the unconfirmed reminder delegation card (B1/B2)
// in the real built web UI (zh & en): unconfirmed headline, check-Reminders copy,
// warning styling, View details only, final assistant reply and collapsed member bar.

type RendererAgentEvent = AgentEvent & { sessionId?: string };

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

async function dismissOnboarding(page: Page, dialogTitle: string, skipLabel: string): Promise<void> {
  const onboarding = page.getByRole('dialog', { name: dialogTitle });
  await onboarding.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
  if (await onboarding.isVisible().catch(() => false)) {
    await onboarding.getByRole('button', { name: skipLabel }).click();
  }
}

async function getBlankSessionId(page: Page): Promise<string> {
  // A fresh browser context opens a blank draft. Clicking New task again
  // can switch sessions after the events have already gone to the first one.
  const activeSession = page.locator('[data-current-session-id]');
  await expect(activeSession).toBeVisible({ timeout: 15_000 });
  await expect(activeSession.getByTestId('chat-welcome-title')).toBeVisible();
  await expect(activeSession.locator('[data-chat-input]')).toBeVisible({ timeout: 10_000 });
  const sessionId = await activeSession.getAttribute('data-current-session-id');
  expect(sessionId, 'active session id missing').toBeTruthy();
  return sessionId!;
}

const FIXTURE = {
  zh: {
    onboardingTitle: '初始化 Neo',
    skipButton: '跳过，稍后在设置里配置',
    userPrompt: '明天上午9点提醒我提交 Q1 预算报告，备注：评审前附上财务工作簿',
    handoffText: '我来帮你创建这条提醒。',
    taskTitle: '创建提醒：提交 Q1 预算报告',
    shortName: 'Q1 预算报告',
    expectedHeadlinePart: '未确认',
    forbiddenHeadlinePart: '没有完成',
    expectedDetailPart: '创建结果未确认',
    expectedViewDetails: '查看详情',
    expectedMemberStatus: '1 个代理 · 未确认',
    newTask: '新任务',
  },
  en: {
    onboardingTitle: 'Set up Neo',
    skipButton: 'Skip for now, set up later in Settings',
    userPrompt: 'Remind me tomorrow at 9am to submit the Q1 budget report with note "attach finance workbook before review"',
    handoffText: 'I will create that reminder for you.',
    taskTitle: 'Create reminder: Submit Q1 budget report',
    shortName: 'Submit Q1',
    expectedHeadlinePart: 'unconfirmed',
    forbiddenHeadlinePart: "didn't finish",
    expectedDetailPart: 'Creation result is unconfirmed',
    expectedViewDetails: 'View details',
    expectedMemberStatus: '1 agent · Unconfirmed',
    newTask: 'New task',
  },
} as const;

for (const language of ['zh', 'en'] as const) {
  const copy = FIXTURE[language];
  test(`unconfirmed reminder delegation card renders without failure wording or retry action (${language})`, async ({ page, request }, testInfo) => {
    const token = await acquireToken(request);
    await switchUiLanguage(request, token, language);

    const unconfirmedMessage = getHostConnectorCopy(language).reminders.unconfirmed;
    const taskId = `session-work-unconfirmed-fixture-${language}`;
    const delegateCallId = `delegate-reminder-fixture-${language}`;
    let activeSessionId = '';

    await page.route('**/api/domain/backgroundTasks/listTasks*', async (route) => {
      if (!activeSessionId) {
        await route.continue();
        return;
      }
      const task: Task = {
        id: taskId,
        source: 'session_command_center',
        sessionId: activeSessionId,
        toolCallId: delegateCallId,
        runId: taskId,
        title: copy.taskTitle,
        summary: unconfirmedMessage,
        status: 'failed',
        createdAt: Date.now() - 4_000,
        updatedAt: Date.now() - 1_000,
        completedAt: Date.now() - 1_000,
        events: [],
        outputRefs: [],
        failure: {
          message: unconfirmedMessage,
          reason: BACKGROUND_TASK_WRITE_UNCONFIRMED,
        },
        metadata: {
          shortName: copy.shortName,
          childRunId: taskId,
        },
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [task] }),
      });
    });

    const eventsReady = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/events');
    await page.goto('/');
    await eventsReady;
    await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
    await dismissOnboarding(page, copy.onboardingTitle, copy.skipButton);
    const backToApp = page.getByRole('button', { name: '返回应用' });
    await backToApp.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
    if (await backToApp.isVisible().catch(() => false)) {
      await backToApp.click();
      await expect(backToApp).toBeHidden({ timeout: 10_000 });
    }

    const newTask = page.getByTestId('sidebar-new-task');
    await expect(newTask).toBeVisible({ timeout: 15_000 });
    await expect(newTask).toHaveText(copy.newTask);
    const sessionId = await getBlankSessionId(page);
    activeSessionId = sessionId;

    const now = Date.now();
    const delegateCall: ToolCall = {
      id: delegateCallId,
      name: 'delegate_task',
      arguments: {
        title: copy.taskTitle,
        short_name: copy.shortName,
        prompt: copy.userPrompt,
      },
      result: {
        toolCallId: delegateCallId,
        success: true,
        output: 'accepted',
        metadata: {
          sessionTask: {
            outcome: 'accepted',
            tasks: [{ taskId, shortName: copy.shortName }],
          },
        },
      },
    };
    const poll: ToolCall = {
      id: `poll-${taskId}`, name: 'task_status', arguments: {},
      result: {
        toolCallId: `poll-${taskId}`, success: true, output: copy.shortName,
        metadata: { sessionTask: { outcome: 'status', tasks: [{ shortName: copy.shortName, status: 'running' }] } },
      },
    };
    const taskResult: Message = {
      id: `session-task-result-${taskId}`, role: 'system', timestamp: now - 1_000, content: unconfirmedMessage,
      metadata: { backgroundTaskResult: {
        source: 'agent-result', taskId, shortName: copy.shortName, status: 'unverified',
        unconfirmedWrite: true, summary: unconfirmedMessage,
      } },
    };
    const userMessage: Message = {
      id: `fixture-user-${language}`,
      role: 'user',
      content: copy.userPrompt,
      timestamp: now - 3_000,
    };
    const handoffMessage: Message = {
      id: `fixture-handoff-${language}`,
      role: 'assistant',
      content: copy.handoffText,
      timestamp: now - 2_000,
      toolCalls: [delegateCall, poll],
      toolResults: [delegateCall.result!, poll.result!],
    };
    const finalReplyMessage: Message = {
      id: `session-write-unconfirmed-${taskId}`,
      role: 'assistant',
      content: unconfirmedMessage,
      timestamp: now - 500,
    };

    await emitAgentEvents(request, token, [
      { type: 'message', sessionId, data: userMessage },
      { type: 'message', sessionId, data: handoffMessage },
      {
        type: 'background_task_ledger_changed',
        sessionId,
        data: { taskId, sessionId, status: 'failed', updatedAt: now - 1_000 },
      },
      { type: 'message', sessionId, data: taskResult },
      { type: 'message', sessionId, data: finalReplyMessage },
      { type: 'agent_complete', sessionId, data: null },
    ]);

    // The card repeats this text. Check the independent final reply and
    // member summary in the finished turn before opening its folded steps.
    const reply = page.locator('[data-trace-node-type="assistant_text"]').last()
      .getByText(unconfirmedMessage, { exact: true });
    await expect(reply).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('composer-stop-button')).toHaveCount(0);
    const memberBar = page.getByTestId('session-member-bar-collapsed');
    await expect(memberBar).toContainText(`${copy.expectedMemberStatus} · ${copy.shortName}`);
    await expect(memberBar).not.toContainText(language === 'zh' ? '失败' : 'Failed');
    await expect(page.getByTestId('turn-failure-retry-button')).toHaveCount(0);
    const expand = page.getByTitle(language === 'zh' ? '展开本轮' : 'Expand this turn', { exact: true });
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await expand.click();
    // The poll and delegation are grouped inside the turn.
    await page.getByTestId('tool-group-head-label').click();

    const headline = page.getByTestId('delegation-headline');
    await expect(headline).toBeVisible({ timeout: 15_000 });
    await expect(headline).toContainText(copy.expectedHeadlinePart);
    await expect(headline).not.toContainText(copy.forbiddenHeadlinePart);

    const detail = page.getByTestId('delegation-failure');
    await expect(detail).toBeVisible({ timeout: 15_000 });
    await expect(detail).toContainText(copy.expectedDetailPart);
    await expect(detail).toHaveClass(/text-badge-warning/);

    await expect(page.getByTestId('unconfirmed-warning-icon')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('delegation-retry')).toHaveCount(0);
    await expect(page.getByTestId('delegation-view-details')).toHaveText(copy.expectedViewDetails);

    const statusRow = page.getByTestId('tool-call-row-task_status');
    await expect(statusRow).toContainText(copy.shortName);
    await expect(statusRow).toContainText(language === 'zh' ? '未确认' : 'Unconfirmed');
    await expect(statusRow).not.toContainText(language === 'zh' ? '进行中' : 'Running');
    const prompt = page.getByTestId('user-message-content');
    await expect(prompt).toHaveText(copy.userPrompt);
    await expect(headline).toHaveText(`${copy.taskTitle} · ${copy.expectedHeadlinePart}`);
    await expect(detail).toHaveText(unconfirmedMessage);
    const actions = page.getByTestId('delegation-failed-actions').getByRole('button');
    await expect(actions).toHaveText([copy.expectedViewDetails]);

    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });

    for (const surface of [prompt, headline, detail, actions, statusRow, reply, memberBar]) {
      await expect(surface).toBeVisible();
      await expect(surface).toBeInViewport({ ratio: 1 });
    }
    console.log(`[reminder-unconfirmed-card] ${language} ${JSON.stringify({
      prompt: await prompt.innerText(),
      headline: await headline.innerText(),
      detail: await detail.innerText(),
      actions: await actions.allInnerTexts(),
      retryCount: await page.getByTestId('delegation-retry').count(),
      status: await statusRow.innerText(),
      reply: await reply.innerText(),
      memberBar: await memberBar.innerText(),
    })}`);

    const shotName = `reminder-unconfirmed-card-${language}.png`;
    const outPath = testInfo.outputPath(shotName);
    await page.screenshot({
      path: outPath,
      animations: 'disabled',
      mask: [
        page.getByTestId('sidebar-session-scroll'),
        page.getByRole('button', { name: language === 'zh' ? '用户菜单' : 'Account menu', exact: true }),
      ],
      maskColor: '#34363b',
    });
    await testInfo.attach(shotName, { path: outPath, contentType: 'image/png' });
    const extraDir = process.env.REMINDER_CARD_SHOT_DIR;
    if (extraDir) {
      fs.mkdirSync(extraDir, { recursive: true });
      fs.copyFileSync(outPath, path.join(extraDir, shotName));
    }
  });
}

test.afterAll(async ({ request }) => {
  const token = await acquireToken(request);
  await switchUiLanguage(request, token, 'zh');
});
