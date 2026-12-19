// ============================================================================
// 「新邮件」触发没授权 → 打开系统设置 → 重试（N-FIX-LISTMAILSOURCES-SUCCESS-LOG-AND-COPY ②）。
//
// 对着一个已起好的隔离实例跑（neo-realrun.mjs start --lang en|zh，英文、中文各一个实例）：
//   NEO_MAIL_TRIGGER_SHOTS_URL=http://127.0.0.1:<port>（state.json 的 port）
//   NEO_MAIL_TRIGGER_SHOTS_TOKEN=<state.json 的 token>（登录用，等同桌面壳；不打印）
//   NEO_MAIL_TRIGGER_SHOTS_LANG=en|zh
//   NEO_MAIL_TRIGGER_SHOTS_DIR=<出图目录>
// 只拦原生 Mail/设置这一侧的边界响应（清单 = 测试连接器已启用；listMailSources 先回被拒；
// openAutomationSettings 回已打开；点过它之后的那次 listMailSources = 「重试」回一个虚构账号
// “Mail test”）。/schedule 草案走实例里配置的真模型（generateFromPrompt 不拦，原样记下收发）。
// 手动编辑器与 /schedule 确认卡各出两张图：提示（+ 两个按钮、账号下拉灰化）与重试后重新可选
// 的账号下拉。图上方有一条「模拟边界响应」标注条：应用页面 DOM 不动，原图 1:1 嵌进另一张
// 白底页（未加标注的原图另存 raw/）。
// ============================================================================

import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectorStatusSummary } from '../../src/shared/ipc';
import { chatInputEn, chatInputZh } from '../../src/renderer/i18n/chatInput';
import { connectorRecoveryEn, connectorRecoveryZh } from '../../src/renderer/i18n/connectorRecovery';
import { cronCenterEn, cronCenterZh } from '../../src/renderer/i18n/cronCenter';
import { cronEditorChromeEn, cronEditorChromeZh } from '../../src/renderer/i18n/cronEditorChrome';
import { enSettingsSystem } from '../../src/renderer/i18n/enSettingsSystem';
import { zhSettingsSystem } from '../../src/renderer/i18n/zhSettingsSystem';

const languages = {
  zh: {
    ...connectorRecoveryZh, ...cronCenterZh, ...cronEditorChromeZh,
    native: zhSettingsSystem.nativeConnectors,
    newTask: '新任务',
    parsingToast: chatInputZh.chatInputSubmit.scheduleParsingToast,
    label: '模拟边界响应（测试拦截回放）：listMailSources / 连接器状态 / openAutomationSettings',
  },
  en: {
    ...connectorRecoveryEn, ...cronCenterEn, ...cronEditorChromeEn,
    native: enSettingsSystem.nativeConnectors,
    newTask: 'New task',
    parsingToast: chatInputEn.chatInputSubmit.scheduleParsingToast,
    label: 'Simulated boundary responses (replayed by the test): listMailSources / connector status / openAutomationSettings',
  },
};
type Language = keyof typeof languages;

const baseURL = process.env.NEO_MAIL_TRIGGER_SHOTS_URL;
const token = process.env.NEO_MAIL_TRIGGER_SHOTS_TOKEN;
const language: Language = process.env.NEO_MAIL_TRIGGER_SHOTS_LANG === 'zh' ? 'zh' : 'en';
const outputDir = process.env.NEO_MAIL_TRIGGER_SHOTS_DIR ?? 'test-results/mail-trigger-denied';

const MAIL_TEST_ACCOUNT = 'Mail test';
const SCHEDULE_PROMPT = '/schedule When a new email arrives, draft a short summary for me without sending any replies.';
const DENIED_SOURCES = { ok: false, reason: 'not-authorized' };
const MAIL_TEST_SOURCES = { ok: true, accounts: [{ name: MAIL_TEST_ACCOUNT }], mailboxesByAccount: { [MAIL_TEST_ACCOUNT]: ['INBOX'] } };
const LABEL_HEIGHT = 36;

async function signIn(page: Page): Promise<void> {
  if (!baseURL || !token) throw new Error('需要 NEO_MAIL_TRIGGER_SHOTS_URL 与 NEO_MAIL_TRIGGER_SHOTS_TOKEN（隔离实例 state.json 的 port / token）');
  await page.addInitScript((value) => {
    Object.defineProperty(window, '__CODE_AGENT_TOKEN__', { value, writable: false });
  }, token);
}

async function waitForAppReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible({ timeout: 60_000 });
  for (const name of [/信任并加载|Trust and load/, /跳过，稍后|Skip for now/, /返回应用|Return to app/]) {
    const button = page.getByRole('button', { name }).first();
    await button.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => undefined);
    if (await button.isVisible().catch(() => false)) await button.click();
  }
}

/** 截图 + 上方标注条；返回给调用方打印断言行用。 */
async function shootLabeled(page: Page, name: string): Promise<void> {
  const raw = await page.screenshot({ type: 'png' });
  mkdirSync(join(outputDir, 'raw'), { recursive: true });
  writeFileSync(join(outputDir, 'raw', `${name}.png`), raw);
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width: 1440, height: 900 + LABEL_HEIGHT });
    await sheet.setContent(
      `<body style="margin:0;background:#fff">
        <div style="box-sizing:border-box;height:${LABEL_HEIGHT}px;padding:0 16px;font:600 15px/${LABEL_HEIGHT}px -apple-system,Helvetica,Arial,sans-serif;background:#fff3cd;color:#663c00;border-bottom:2px solid #e0a800">${languages[language].label}</div>
        <img style="display:block;width:1440px;height:900px" src="data:image/png;base64,${raw.toString('base64')}">
      </body>`,
    );
    await sheet.screenshot({ path: join(outputDir, `${name}.png`) });
  } finally {
    await sheet.close();
  }
}

/**
 * 只拦 Mail/设置边界。被拒一直持续到用户点过「打开系统设置」；之后第一次 listMailSources
 * （界面上只有「重试」会再调它）回虚构账号。每条拦截的请求/响应与真模型的 generateFromPrompt
 * 收发都原样打一行 NET，并落 trace-<surface>-<lang>.jsonl。
 */
function stubMailBoundary(page: Page, surface: string) {
  const lines: string[] = [];
  const record = (line: string) => { lines.push(line); console.log(line); };
  const mail: ConnectorStatusSummary = {
    id: 'mail', label: languages[language].native.grid.labels.mail, connected: false,
    actions: ['repair_permissions', 'disconnect', 'remove'], capabilities: ['list_mail'],
    readiness: 'failed', errorCode: 'not_authorized', detailCode: 'automation_not_authorized',
  };
  let listCalls = 0;
  let settingsCalls = 0;
  let listCallsBeforeSettings = Number.POSITIVE_INFINITY;

  page.on('response', async (response) => {
    if (!new URL(response.url()).pathname.endsWith('/api/domain/cron/generateFromPrompt')) return;
    record(`NET ${language} ${surface} generateFromPrompt(live, not intercepted) status=${response.status()} req=${response.request().postData()} res=${await response.text()}`);
  });
  page.route('**/api/domain/connector/listStatuses', (route) =>
    route.fulfill({ json: { success: true, data: [mail] } }));
  page.route('**/api/domain/connector/listNativeInventory', (route) =>
    route.fulfill({ json: { success: true, data: [{ id: 'mail', label: mail.label, enabled: true }] } }));
  page.route('**/api/domain/cron/listMailSources', async (route) => {
    listCalls += 1;
    const data = listCalls > listCallsBeforeSettings ? MAIL_TEST_SOURCES : DENIED_SOURCES;
    const body = { success: true, data };
    await route.fulfill({ json: body });
    const sent = JSON.stringify(body);
    record(`NET ${language} ${surface} listMailSources #${listCalls} (simulated) req=${route.request().postData()} res=${sent}`);
  });
  page.route(/\/api\/domain\/connector\/openAutomationSettings$/, async (route) => {
    settingsCalls += 1;
    listCallsBeforeSettings = listCalls;
    const body = { success: true, data: { opened: true } };
    await route.fulfill({ json: body });
    const sent = JSON.stringify(body);
    record(`NET ${language} ${surface} openAutomationSettings #${settingsCalls} (simulated) req=${route.request().postData()} res=${sent}`);
  });
  return {
    lines,
    surface,
    save: () => {
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(join(outputDir, `trace-${surface}-${language}.jsonl`), `${lines.join('\n')}\n`);
    },
  };
}

const settingsRequest = (page: Page) => page.waitForResponse((response) => response.url().endsWith('/api/domain/connector/openAutomationSettings'));
const mailSourcesRequest = (page: Page) => page.waitForResponse((response) => response.url().endsWith('/api/domain/cron/listMailSources'));

/** 提示条逐字 = 下游口径 + 两个按钮 + 账号下拉灰化；点系统设置 → 点重试 → 浏览器实际收到的两份响应。 */
async function denyThenRecover(page: Page, surface: string, banner: Locator, accountSelect: Locator, deniedShot: string, retryShot: string, afterPick: () => Promise<void>) {
  const t = languages[language];
  await expect(banner.locator('p')).toHaveText(t.connectorRecovery.mailTriggerDenied, { timeout: 15_000 });
  await expect(banner.getByRole('button')).toHaveText([t.native.openAutomationSettings, t.cronCenter.eventMailRetry]);
  await expect(accountSelect).toBeDisabled();
  const settingsButton = banner.getByRole('button', { name: t.native.openAutomationSettings, exact: true });
  const retryButton = banner.getByRole('button', { name: t.cronCenter.eventMailRetry, exact: true });
  console.log(`ASSERT ${deniedShot}: guidance=${JSON.stringify(await banner.locator('p').innerText())} buttons=${JSON.stringify(await banner.getByRole('button').allInnerTexts())}`);
  console.log(`ASSERT ${deniedShot}: settingsButton.visible=${await settingsButton.isVisible()} retryButton.visible=${await retryButton.isVisible()} accountSelect.disabled=${await accountSelect.isDisabled()}`);
  await banner.scrollIntoViewIfNeeded();
  await shootLabeled(page, deniedShot);

  const settingsResponse = settingsRequest(page);
  await settingsButton.click();
  const settings = await settingsResponse;
  console.log(`NET ${language} ${surface} openAutomationSettings received: ${settings.request().method()} ${new URL(settings.url()).pathname} status=${settings.status()} req=${settings.request().postData()} res=${await settings.text()}`);

  const retryResponse = mailSourcesRequest(page);
  await retryButton.click();
  const retried = await retryResponse;
  console.log(`NET ${language} ${surface} listMailSources after Retry received: ${retried.request().method()} ${new URL(retried.url()).pathname} status=${retried.status()} req=${retried.request().postData()} res=${await retried.text()}`);

  await expect(accountSelect).toBeEnabled({ timeout: 15_000 });
  await expect(accountSelect.locator('option')).toHaveText([t.cronCenter.eventMailAccountPlaceholder, MAIL_TEST_ACCOUNT]);
  await expect(page.getByTestId('cron-event-mail-unavailable')).toHaveCount(0);
  await accountSelect.selectOption({ label: MAIL_TEST_ACCOUNT });
  await afterPick();
  console.log(`ASSERT ${retryShot}: accountSelect.disabled=${await accountSelect.isDisabled()} options=${JSON.stringify(await accountSelect.locator('option').allInnerTexts())} selected=${JSON.stringify(await accountSelect.locator('option:checked').innerText())} bannerCount=${await page.getByTestId('cron-event-mail-unavailable').count()}`);
  await accountSelect.scrollIntoViewIfNeeded();
  await shootLabeled(page, retryShot);
}

test(`editor: mail trigger denied → System Settings → Retry · ${language}`, async ({ page }) => {
  const t = languages[language];
  const boundary = stubMailBoundary(page, 'editor');
  await signIn(page);
  await waitForAppReady(page);

  await page.getByTestId('sidebar-capability-automation').click();
  await expect(page.getByTestId('cron-center-panel')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('cron-center-panel').getByText(t.cronCenter.create, { exact: true }).click();
  const editor = page.getByRole('dialog');
  await expect(editor).toBeVisible({ timeout: 10_000 });
  await editor.getByText(t.cronCenter.manualConfig, { exact: true }).click();
  const scheduleType = editor.getByText(t.editorChrome.scheduleTypeLabel, { exact: true }).locator('xpath=..').locator('select');
  await expect(scheduleType).toBeVisible({ timeout: 10_000 });
  const deniedResponse = mailSourcesRequest(page);
  await scheduleType.selectOption('event-mail');
  const denied = await deniedResponse;
  console.log(`NET ${language} editor listMailSources (first load) received: ${denied.request().method()} ${new URL(denied.url()).pathname} status=${denied.status()} req=${denied.request().postData()} res=${await denied.text()}`);

  const banner = editor.getByTestId('cron-event-mail-unavailable');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await denyThenRecover(page, 'editor', banner, editor.locator('#cron-event-mail-account'), `mail-trigger-denied-editor-${language}`, `mail-trigger-retry-editor-${language}`, async () => {
    // 手动草稿的预算是空的（框里的 0.5 是占位）：像用户一样填上，确认能接着往下建任务。
    await editor.locator('#cron-event-mail-budget').fill('0.5');
    await expect(editor.getByTestId('cron-event-mail-validation')).toHaveCount(0);
    console.log(`ASSERT mail-trigger-retry-editor-${language}: budget=${JSON.stringify(await editor.locator('#cron-event-mail-budget').inputValue())} validationCount=${await editor.getByTestId('cron-event-mail-validation').count()}`);
  });
  boundary.save();
});

test(`/schedule card: mail trigger denied → System Settings → Retry · ${language}`, async ({ page }) => {
  const t = languages[language];
  const boundary = stubMailBoundary(page, 'card');
  await signIn(page);
  await waitForAppReady(page);

  await page.getByRole('button', { name: t.newTask, exact: true }).click();
  const input = page.locator('[data-chat-input]');
  await expect(input).toBeVisible();
  const deniedResponse = mailSourcesRequest(page);
  await input.fill(SCHEDULE_PROMPT);
  await input.press('Enter');

  const card = page.locator('[data-schedule-confirm]');
  await expect(card).toBeVisible({ timeout: 120_000 });
  const denied = await deniedResponse;
  console.log(`NET ${language} card listMailSources (first load) received: ${denied.request().method()} ${new URL(denied.url()).pathname} status=${denied.status()} req=${denied.request().postData()} res=${await denied.text()}`);

  const banner = card.getByTestId('cron-event-mail-unavailable');
  await expect(banner).toBeVisible({ timeout: 15_000 });
  // 「正在解析…」提示条会盖住卡片：等它自己收起再截。
  await expect(page.getByText(t.parsingToast)).toHaveCount(0, { timeout: 30_000 });
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const accountSelect = card.locator('#cron-event-mail-account');
  await denyThenRecover(page, 'card', banner, accountSelect, `mail-trigger-denied-card-${language}`, `mail-trigger-retry-card-${language}`, async () => {
    await expect(card.locator('[data-schedule-row="mail"]')).toContainText(MAIL_TEST_ACCOUNT);
    console.log(`ASSERT mail-trigger-retry-card-${language}: mailRow=${JSON.stringify(await card.locator('[data-schedule-row="mail"]').innerText())}`);
  });
  boundary.save();
  // 只验到「能选账号」：取消确认卡，不建任务。
  await card.locator('[data-schedule-confirm-cancel]').click();
});
