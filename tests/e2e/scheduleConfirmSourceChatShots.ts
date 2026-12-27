// 对话里建立的本地任务多一行「参考对话」后，确认卡滚动区的上限必须让这一行、完整的「在哪跑」
// 下拉框和确认按钮在初始视图里一起露出（不滚动、不改 DOM）。走
// playwright.schedule-confirm-shots.config.ts：捆绑 Chromium、固定草案，不需要模型。
import { expect, test, type Locator, type Page } from './fixtures/axeTest';
import fs from 'node:fs';
import path from 'node:path';
import { chatInputEn, chatInputZh } from '../../src/renderer/i18n/chatInput';
import { cronCenterEn, cronCenterZh } from '../../src/renderer/i18n/cronCenter';
import { scheduleConfirmEn, scheduleConfirmZh } from '../../src/renderer/i18n/scheduleConfirm';

test.setTimeout(120_000);
const SHOT_DIR = path.join(process.cwd(), 'test-results');

type Language = 'zh' | 'en';

const COPY: Record<Language, {
  newTask: string;
  command: string;
  conversationTitle: string;
  toast: string;
  currentConversation: string;
  draft: Record<string, unknown>;
}> = {
  zh: {
    newTask: '新任务',
    command: '/schedule 每天 9 点把我们刚才聊的选题再查一遍新进展',
    conversationTitle: '通讯选题编辑会',
    toast: chatInputZh.chatInputSubmit.scheduleParsingToast,
    currentConversation: scheduleConfirmZh.scheduleConfirm.sourceChatCurrent,
    draft: {
      name: '通讯选题进展',
      enabled: true,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: '把我们刚才聊的选题再查一遍新进展，最多搜索两次后直接给简短总结，不建文件' },
      restatement: { what: '通讯选题进展', notifyWhen: '任务完成或发现异常时通知' },
    },
  },
  en: {
    newTask: 'New task',
    command: '/schedule Every day at 9am check new progress on the topics we just discussed',
    conversationTitle: 'Newsletter Editorial Planning',
    toast: chatInputEn.chatInputSubmit.scheduleParsingToast,
    currentConversation: scheduleConfirmEn.scheduleConfirm.sourceChatCurrent,
    draft: {
      name: 'Newsletter topic updates',
      enabled: true,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: 'Check new progress on the topics we just discussed. Provide a summary only. Do not create or include files.' },
      restatement: { what: 'Newsletter topic updates', notifyWhen: 'Notify when the task finishes or finds something unusual' },
    },
  },
};

async function useLanguage(page: Page, language: Language): Promise<void> {
  await page.route('**/api/domain/settings/get', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data = { ...body.data, ui: { ...body.data?.ui, language } };
    await route.fulfill({ response, json: body });
  });
}

async function waitForAppReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible({ timeout: 20_000 });
  for (const name of [/信任并加载|Trust and load/, /跳过，稍后|Skip for now/, /返回应用|Return to app/]) {
    const button = page.getByRole('button', { name }).first();
    await button.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    if (await button.isVisible()) await button.click();
  }
}

/** 页面里走一次领域 IPC（与侧栏改名同路径），拿到刚点「新任务」进入的会话 id。 */
async function renameCurrentConversation(page: Page, title: string): Promise<string> {
  return page.evaluate(async ({ title: nextTitle }) => {
    const api = (window as unknown as {
      domainAPI?: { invoke: (d: string, a: string, p: unknown) => Promise<{ success: boolean; data?: unknown }> };
    }).domainAPI;
    if (!api) throw new Error('window.domainAPI unavailable');
    const list = await api.invoke('session', 'list', {});
    const sessions = (list.data as Array<{ id: string; updatedAt?: number }>) ?? [];
    const current = [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
    if (!current) throw new Error('No conversation to rename');
    const updated = await api.invoke('session', 'update', { sessionId: current.id, updates: { title: nextTitle } });
    if (!updated.success) throw new Error('session:update failed');
    return current.id;
  }, { title });
}

async function measureLocationSelect(card: Locator): Promise<{
  selectTop: number;
  selectBottom: number;
  clipTop: number;
  clipBottom: number;
  scrollablePx: number;
  bottomEdgeHit: boolean;
}> {
  return card.locator('[data-schedule-confirm-body]').evaluate((body) => {
    const select = body.querySelector('select');
    if (!select) throw new Error('Execution-location select missing from the confirmation body');
    const selectRect = select.getBoundingClientRect();
    const clip = body.getBoundingClientRect();
    const bottomEdgeHit = select.contains(document.elementFromPoint(
      selectRect.left + selectRect.width / 2,
      selectRect.bottom - 2,
    ));
    return {
      selectTop: selectRect.top,
      selectBottom: selectRect.bottom,
      clipTop: clip.top,
      clipBottom: clip.bottom,
      scrollablePx: body.scrollHeight - body.clientHeight,
      bottomEdgeHit,
    };
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1200, height: 800 }]) {
  for (const language of ['zh', 'en'] as const) {
    // 有标题 / 无标题两种来源对话的行高相同：1440×900 两种都走，桌面默认窗口 1200×800 各走一种。
    for (const titled of viewport.height === 900 ? [false, true] : [false]) {
      const variant = `${language} ${titled ? 'titled' : 'untitled'} ${viewport.width}×${viewport.height}`;
      test(`${variant}: reference row, whole execution-location select and confirm shown together`, async ({ page }) => {
        const copy = COPY[language];
        const labels = (language === 'zh' ? cronCenterZh : cronCenterEn).cronCenter;
        await page.setViewportSize(viewport);
        await useLanguage(page, language);
        await page.route('**/api/domain/cron/generateFromPrompt', (route) =>
          route.fulfill({ json: { success: true, data: copy.draft } }),
        );
        await waitForAppReady(page);
        await page.getByRole('button', { name: copy.newTask, exact: true }).click();
        await expect(page.locator('[data-chat-input]')).toBeVisible();
        if (titled) {
          const sessionId = await renameCurrentConversation(page, copy.conversationTitle);
          await waitForAppReady(page);
          await page.locator(`[data-session-id="${sessionId}"]`).first().click();
          await expect(page.locator('[data-chat-input]')).toBeVisible();
        }
        const input = page.locator('[data-chat-input]');
        await input.fill(copy.command);
        await input.press('Enter');
        const card = page.locator('[data-schedule-confirm]');
        await expect(card).toBeVisible();
        const referenceRow = card.locator('[data-schedule-row="sourceChat"]');
        await expect(referenceRow).toContainText(titled ? copy.conversationTitle : copy.currentConversation);
        await expect(card.locator('[data-schedule-row="estimate"]')).toBeVisible();
        // 「正在解析」提示消失后才量初始视图。
        await expect(page.getByText(copy.toast)).toHaveCount(0, { timeout: 30_000 });
        const submit = card.locator('[data-schedule-confirm-submit]');
        await expect(submit).toBeEnabled();
        await expect(card.locator('[data-schedule-confirm-body] label')).toContainText(labels.executionLocationTitle);

        const layout = await measureLocationSelect(card);
        console.log(`ASSERT ${variant}: ${JSON.stringify(layout)}`);
        expect(layout.scrollablePx, `${variant}: confirmation body must not need scrolling`).toBe(0);
        expect(layout.selectTop, `${variant}: execution-location select cut at the top`).toBeGreaterThanOrEqual(layout.clipTop);
        expect(layout.selectBottom, `${variant}: execution-location select cut by the clipping edge`).toBeLessThanOrEqual(layout.clipBottom);
        expect(layout.bottomEdgeHit, `${variant}: something covers the bottom edge of the select`).toBe(true);
        const confirmInside = await submit.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
            && rect.bottom <= window.innerHeight;
        });
        expect(confirmInside, `${variant}: confirm button must stay on screen`).toBe(true);
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        const shot = path.join(SHOT_DIR, `schedule-confirm-source-chat-${language}-${titled ? 'titled' : 'untitled'}-${viewport.height}.png`);
        await page.screenshot({ path: shot });
        console.log(`ASSERT ${variant}: screenshot=${shot}`);

        // 切到云端：参考对话行不再出现。
        await card.locator('select').selectOption('cloud');
        await expect(card.locator('select')).toHaveValue('cloud');
        await expect(referenceRow).toHaveCount(0);
        console.log(`ASSERT ${variant}: cloud draft omits the reference row`);
      });
    }
  }
}

for (const language of ['zh', 'en'] as const) {
  test(`${language}: chat draft shows the exact refresh target and confirms the binding`, async ({ page }) => {
    const copy = COPY[language];
    const caption = (language === 'zh' ? scheduleConfirmZh : scheduleConfirmEn).scheduleConfirm.targetArtifact;
    const targetArtifactPath = '/workspace/reports/tracker.md';
    const description = language === 'zh'
      ? '每天早上 08:00 更新 reports/tracker.md'
      : 'Update reports/tracker.md every morning at 08:00';
    const schedule = { type: 'cron', expression: '0 8 * * *' };
    await page.setViewportSize({ width: 1200, height: 800 });
    await useLanguage(page, language);
    await waitForAppReady(page);
    await page.getByRole('button', { name: copy.newTask, exact: true }).click();
    await expect(page.locator('[data-chat-input]')).toBeVisible();

    await page.route('**/api/domain/cron/getScheduleDraftRequest', (route) => {
      const { sessionId } = route.request().postDataJSON().payload;
      return route.fulfill({ json: { success: true, data: {
        state: 'prepared', sessionId, requestId: 'refresh-request', description, targetArtifactPath,
        draft: { ...copy.draft, schedule },
      } } });
    });
    await page.route('**/api/domain/cron/ackScheduleDraft', (route) =>
      route.fulfill({ json: { success: true, data: true } }));
    await page.route('**/api/domain/cron/createJob', (route) =>
      route.fulfill({ json: { success: true, data: { id: 'refresh-job', name: 'Tracker refresh' } } }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    const card = page.locator('[data-schedule-confirm]');
    const row = card.locator('[data-schedule-row="targetArtifact"]');
    await expect(row).toContainText(caption);
    await expect(row).toContainText(targetArtifactPath);
    await expect(card.locator('[data-schedule-row="estimate"]')).toBeVisible();
    // 桌面默认窗口里，多出的「更新文件」一行不能把后面的内容挤到要滚动才看得见。
    const scrollablePx = await card.locator('[data-schedule-confirm-body]')
      .evaluate((body) => body.scrollHeight - body.clientHeight);
    console.log(`ASSERT ${language} target file 1200×800: scrollablePx=${scrollablePx}`);
    expect(scrollablePx).toBe(0);
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `schedule-confirm-target-file-${language}-800.png`) });
    const created = page.waitForRequest('**/api/domain/cron/createJob');
    await card.locator('[data-schedule-confirm-submit]').click();
    expect((await created).postDataJSON().payload).toMatchObject({
      schedule,
      scheduleDraftRequest: { requestId: 'refresh-request' },
      metadata: { artifactRefresh: { path: targetArtifactPath, instruction: description, cadence: 'daily' } },
    });
  });
}
