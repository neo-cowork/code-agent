import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from './fixtures/axeTest';
import { BACKGROUND_TASK_WRITE_UNCONFIRMED } from '../../src/shared/constants/agent';
import type { AgentEvent, Message, ToolCall } from '../../src/shared/contract';
import type { Task } from '../../src/shared/contract/backgroundTask';
import { getHostConnectorCopy } from '../../src/shared/i18n/hostConnectorCopy';

// Controlled web fixture verifying the unconfirmed reminder delegation card (B1/B2)
// in the real built web UI (zh & en): unconfirmed headline, check-Reminders copy,
// warning styling, View details button, no Retry button, and final assistant reply.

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

async function dismissOnboarding(page: Page, dialogTitle: string, skipLabel: string): Promise<void> {
  const onboarding = page.getByRole('dialog', { name: dialogTitle });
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
  },
} as const;

for (const language of ['zh', 'en'] as const) {
  const copy = FIXTURE[language];
  test(`unconfirmed reminder delegation card renders without failure wording or retry action (${language})`, async ({ page, request }, testInfo) => {
    const token = await acquireToken(request);
    await switchUiLanguage(request, token, language);
    await clearSessions(request, token);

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

    await page.goto('/');
    await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
    await dismissOnboarding(page, copy.onboardingTitle, copy.skipButton);
    const backToApp = page.getByRole('button', { name: '返回应用' });
    await backToApp.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
    if (await backToApp.isVisible().catch(() => false)) {
      await backToApp.click();
      await expect(backToApp).toBeHidden({ timeout: 10_000 });
    }

    const sessionId = await createCleanSession(page);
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
      toolCalls: [delegateCall],
      toolResults: [delegateCall.result!],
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
      { type: 'message', sessionId, data: finalReplyMessage },
    ]);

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

    const memberBar = page.getByTestId('session-member-bar');
    if (await memberBar.isVisible().catch(() => false)) {
      await expect(memberBar).not.toContainText(language === 'zh' ? '失败' : 'Failed');
    }

    console.log(`[reminder-unconfirmed-card] ${language} headline=${JSON.stringify(await headline.textContent())} detail=${JSON.stringify(await detail.textContent())} retryCount=${await page.getByTestId('delegation-retry').count()}`);

    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });

    const shotName = `reminder-unconfirmed-card-${language}.png`;
    const outPath = testInfo.outputPath(shotName);
    await page.screenshot({ path: outPath, animations: 'disabled', fullPage: true });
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
