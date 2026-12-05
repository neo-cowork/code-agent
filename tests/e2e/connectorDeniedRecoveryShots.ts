import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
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
    native: zhSettingsSystem.nativeConnectors, input: chatInputZh.inputAddMenu, close: '关闭',
  },
  en: {
    ...connectorRecoveryEn, ...cronCenterEn, ...cronEditorChromeEn,
    native: enSettingsSystem.nativeConnectors, input: chatInputEn.inputAddMenu, close: 'Close',
  },
};
type Language = keyof typeof languages;

const outputDir = process.env.NEO_CONNECTOR_SHOTS_DIR ?? 'test-results/connector-denied';
const connectors = ['calendar', 'mail', 'reminders'] as const;

async function stubConnectorDenials(page: Page, language: Language) {
  const t = languages[language];
  const labels = t.native.grid.labels;
  const statuses: ConnectorStatusSummary[] = connectors.map((id) => ({
    id,
    label: labels[id],
    connected: false,
    actions: ['repair_permissions', 'disconnect', 'remove'],
    capabilities: id === 'calendar' ? ['list_events'] : id === 'mail' ? ['list_mail'] : ['list_reminders'],
    ...id === 'calendar'
      ? { readiness: 'unchecked', settingsPane: 'calendars' }
      : { readiness: 'failed', errorCode: 'not_authorized', detailCode: 'automation_not_authorized' },
  }));
  await page.route('**/api/domain/settings/get', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data = { ...body.data, ui: { ...body.data?.ui, language } };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/api/domain/connector/listStatuses', (route) =>
    route.fulfill({ json: { success: true, data: statuses } }));
  await page.route('**/api/domain/connector/listNativeInventory', (route) =>
    route.fulfill({ json: { success: true, data: statuses.map(({ id, label }) => ({ id, label, enabled: true })) } }));
  await page.route('**/api/domain/cron/listMailSources', (route) =>
    route.fulfill({ json: { success: true, data: { ok: false, reason: 'not-authorized' } } }));

  let opened = false;
  await page.route(/\/api\/domain\/connector\/open(?:Calendar|Automation)Settings$/, (route) =>
    route.fulfill({ json: { success: true, data: { opened } } }));
  return (next: boolean) => { opened = next; };
}

async function assertButton(button: Locator, label: string, shot: string) {
  await expect(button).toBeVisible();
  await expect(button).toHaveText(label);
  await expect(button).toBeInViewport();
  console.log(`ASSERT ${shot}: button=${JSON.stringify(await button.innerText())} visible=${await button.isVisible()}`);
}

async function clickSettings(page: Page, button: Locator, id: typeof connectors[number], surface: string) {
  const action = id === 'calendar' ? 'openCalendarSettings' : 'openAutomationSettings';
  const request = page.waitForRequest((req) => req.url().endsWith(`/api/domain/connector/${action}`));
  await button.click();
  const sent = await request;
  expect(sent.method()).toBe('POST');
  console.log(`IPC ${surface} ${id}: ${sent.method()} ${new URL(sent.url()).pathname}`);
}

for (const language of ['zh', 'en'] as const) {
  test(`denied connector recovery from composer, connectors and mail trigger · ${language}`, async ({ page }) => {
    const t = languages[language];
    const copy = t.native;
    const label = copy.openAutomationSettings;
    const setOpened = await stubConnectorDenials(page, language);
    mkdirSync(outputDir, { recursive: true });

    await page.goto('/');
    await expect(page.getByTestId('sidebar-capability-zone')).toBeVisible();
    for (const name of [/信任并加载|Trust and load/, /跳过，稍后|Skip for now/, /返回应用|Return to app/]) {
      const button = page.getByRole('button', { name }).first();
      if (await button.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true, () => false)) {
        await button.click();
      }
    }
    const task = page.getByRole('button', { name: /^(新任务|New task)$/ }).first();
    if (await task.isVisible()) await task.click();
    const prompt = language === 'zh' ? '帮我看看明天有哪些日程' : 'What is on my calendar tomorrow?';
    await page.locator('[data-chat-input]').fill(prompt);

    for (const id of connectors) {
      await page.getByRole('button', { name: t.input.moreOptionsAria }).click();
      await page.locator('[data-submenu-row="connectors"] > button').press('Enter');
      const connector = page.getByTestId(`input-add-submenu-item-${id}`).getByRole('button').first();
      await expect(connector).toContainText(t.connectorRecovery.denied);
      await connector.press('Enter');
      const detail = page.getByRole('dialog', { name: copy.grid.labels[id] });
      const button = detail.getByRole('button', { name: label, exact: true });
      const shot = `workbench-${language}-${id}`;
      await expect(detail.getByRole('button', { name: copy.actions.probe.label, exact: true })).toBeVisible();
      await assertButton(button, label, shot);
      await page.screenshot({ path: join(outputDir, `${shot}.png`) });
      await clickSettings(page, button, id, shot);
      const error = detail.getByRole('alert');
      await expect(error).toHaveText(t.connectorRecovery.settingsUnavailable[id === 'calendar' ? 'calendars' : 'automation']);
      if (id === 'calendar') {
        await assertButton(button, label, `${shot}-unavailable`);
        await page.screenshot({ path: join(outputDir, `${shot}-unavailable.png`) });
        setOpened(true);
        await clickSettings(page, button, id, `${shot}-opened`);
        await expect(detail.getByText(t.connectorRecovery.openedFeedback)).toBeVisible();
        await assertButton(button, label, `${shot}-opened`);
        await page.screenshot({ path: join(outputDir, `${shot}-opened.png`) });
        setOpened(false);
      }
      await detail.getByRole('button', { name: t.close }).click();
    }

    await page.getByTestId('sidebar-capability-hub').click();
    await page.getByTestId('capability-hub-tab-connectors').click();
    const grid = page.getByTestId('native-connector-grid-items');
    const connectorCard = (id: typeof connectors[number]) => grid.getByTestId(`native-connector-card-${id}`);
    const settingsButton = (id: typeof connectors[number]) => connectorCard(id).getByRole('button', { name: label, exact: true });
    await connectorCard('calendar').scrollIntoViewIfNeeded();
    for (const id of connectors) await assertButton(settingsButton(id), label, `connectors-${language}-${id}`);
    await expect(connectorCard('calendar')).toContainText(copy.readiness.failed);
    await page.screenshot({ path: join(outputDir, `connectors-${language}.png`) });
    for (const id of connectors) {
      await clickSettings(page, settingsButton(id), id, `connectors-${language}`);
      const alert = connectorCard(id).getByRole('alert');
      await expect(alert).toHaveText(t.connectorRecovery.settingsUnavailable[id === 'calendar' ? 'calendars' : 'automation']);
    }
    await connectorCard('reminders').scrollIntoViewIfNeeded();
    for (const id of connectors) {
      await assertButton(settingsButton(id), label, `connectors-${language}-unavailable-${id}`);
      const alert = connectorCard(id).getByRole('alert');
      await expect(alert).toBeInViewport({ ratio: 1 });
      console.log(`ASSERT connectors-${language}-unavailable-${id}: alert=${JSON.stringify(await alert.innerText())} inViewport=true`);
    }
    await page.screenshot({ path: join(outputDir, `connectors-${language}-unavailable.png`) });

    await page.getByTestId('sidebar-capability-automation').click();
    await page.getByTestId('cron-center-panel').getByText(t.cronCenter.create, { exact: true }).click();
    const editor = page.getByRole('dialog');
    await editor.getByText(t.cronCenter.manualConfig, { exact: true }).click();
    await editor.getByText(t.editorChrome.scheduleTypeLabel, { exact: true }).locator('xpath=..').locator('select').selectOption('event-mail');
    const banner = editor.getByTestId('cron-event-mail-unavailable');
    const button = banner.getByRole('button', { name: label, exact: true });
    await button.scrollIntoViewIfNeeded();
    await assertButton(button, label, `mail-trigger-${language}`);
    await page.screenshot({ path: join(outputDir, `mail-trigger-${language}.png`) });
    await clickSettings(page, button, 'mail', `mail-trigger-${language}`);
    await expect(banner.getByRole('alert')).toHaveText(t.connectorRecovery.settingsUnavailable.automation);
    await banner.getByRole('alert').scrollIntoViewIfNeeded();
    await assertButton(button, label, `mail-trigger-${language}-unavailable`);
    await page.screenshot({ path: join(outputDir, `mail-trigger-${language}-unavailable.png`) });
  });
}
