// Standalone companion to the queue's verify-scale.mjs.
// After build:web and build:renderer run node tests/e2e/relayScale.mjs [glm].
import process from 'node:process';
import console from 'node:console';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import { relayScaleFixture } from '../main/ipc/relayScaleFixture.ts';
const { data, selectable, source } = relayScaleFixture();
console.log(source);
expect(data).toHaveLength(490);
fs.mkdirSync('.reports/relay-scale', { recursive: true });
const glm = process.argv.includes('glm');
const provider = glm ? 'custom-glm' : 'custom-neutral';
const expected = glm ? selectable.filter((id) => /^~?z-ai\//.test(id)) : selectable;
if (glm) expect(expected).toHaveLength(26);
const target = glm ? expected.find((id) => id.startsWith('~z-ai/')) : 'openrouter/auto-code';
expect(target).toBeTruthy();
const model = expected.find((id) => id !== target);
let offline = false;
const relay = createServer((req, res) => {
  if (req.url !== '/v1/models') {
    res.writeHead(404);
    res.end();
    return;
  }
  console.log(req.url, offline ? 'offline' : 'live');
  if (offline) {
    res.writeHead(503);
    res.end();
    return;
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ data }));
});
relay.listen(0, '127.0.0.1');
await once(relay, 'listening');
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const url = 'http://127.0.0.1:' + port;
const dir = fs.mkdtempSync('.reports/relay-scale/' + provider);
const child = spawn(process.execPath, ['dist/web/webServer.cjs'], {
  env: {
    ...process.env,
    WEB_HOST: '127.0.0.1',
    WEB_PORT: String(port),
    CODE_AGENT_E2E: '1',
    CODE_AGENT_ENABLE_DEV_API: 'true',
    CODE_AGENT_KEYCHAIN_DISABLED: '1',
    CODE_AGENT_SKIP_CLOUD_SESSION_LIST: '1',
    CODE_AGENT_DATA_DIR: process.cwd() + '/' + dir,
    CODE_AGENT_RENDERER_HOT_UPDATE: 'false',
    NODE_ENV: 'production',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (log += d));
let browser;
try {
  for (let i = 0; i < 150 && !log.includes('"token":"'); i++) await delay(100);
  const token = log.match(/"token":"([^"]+)"/)?.[1];
  if (!token) throw Error('Web server startup timed out');
  async function domain(action, payload) {
    const resp = await globalThis.fetch(url + '/api/domain/settings/' + action, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ payload }),
    });
    const body = await resp.json();
    if (!body.success) throw Error(JSON.stringify(body.error));
    return body.data;
  }
  await domain('set', {
    settings: {
      models: {
        default: provider,
        defaultProvider: provider,
        providers: {
          [provider]: {
            enabled: true,
            displayName: provider,
            protocol: 'openai',
            baseUrl: 'http://127.0.0.1:' + relay.address().port + '/v1',
            apiKey: 'fixture',
            model,
            models: { [model]: { enabled: true, label: model } },
          },
        },
      },
    },
  });
  expect((await domain('get')).models.providers[provider]?.apiKeyConfigured).toBe(true);
  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROME_PATH || '/usr/bin/chromium',
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
  page.setDefaultTimeout(15000);
  await page.goto(url);
  const trigger = page.locator('[aria-label="切换模型"]');
  const options = page.locator('[data-model-option-id]');
  const panel = page.locator('[data-model-provider="' + provider + '"]');
  const rows = panel.locator(
    'div.flex.flex-wrap.items-center.justify-between > div.min-w-0.flex-1 > div:first-child > span:first-child',
  );
  async function expandUnverified() {
    const summary = panel.locator('[data-testid="provider-models-unverified"]:not([open]) > summary');
    if (await summary.isVisible()) await summary.click();
  }
  async function check(surface, list, ids) {
    await expect(list).toHaveCount(ids.length, { timeout: 15000 });
    const actual = await list.evaluateAll((a) => a.map((x) => x.dataset.modelOptionId ?? x.textContent));
    const missing = ids.filter((x) => !actual.includes(x)),
      unexpected = actual.filter((x) => !ids.includes(x));
    console.log(
      provider,
      surface,
      actual.length,
      'missing',
      missing,
      'unexpected',
      unexpected,
    );
    if (missing.length || unexpected.length || actual.length !== ids.length) throw Error('list mismatch');
  }
  for (const mode of ['live', 'expired']) {
    console.log(mode);
    if (mode === 'expired') {
      await page.getByText('返回应用', { exact: true }).click();
      await panel.waitFor({ state: 'hidden' });
      offline = true;
      const file = dir + '/live-model-catalog.json';
      const disk = JSON.parse(fs.readFileSync(file));
      const entry = disk.entries[provider];
      entry.fetchedAt = 1;
      if (!glm)
        entry.models.push(
          ...data
            .filter((m) => !expected.includes(m.id))
            .map(({ id }) => ({ id, label: id, capabilities: ['general'] })),
        );
      fs.writeFileSync(file, JSON.stringify(disk));
      await page.reload();
      await trigger.waitFor();
    }
    await trigger.click();
    await check('picker', options, expected);
    const input = page.locator('[data-model-search-input]');
    console.log('search lyria');
    await input.fill('lyria');
    await page.getByText('无匹配模型', { exact: true }).waitFor();
    await check('picker', options, []);
    console.log('search', target);
    await input.fill(target);
    await check('picker', options, [target]);
    await page.screenshot({ path: dir + '/' + mode + '-picker.png' });
    await options.first().click();
    // The trigger humanizes IDs while the option can display a raw ID.
    if (source === 'synthetic') await expect(trigger).toHaveText(glm ? '~z Ai/latest' : 'Openrouter/auto Code');
    await trigger.click();
    await expect(page.locator('[data-model-option-id="' + target + '"]')).toHaveClass(/text-badge-accent/);
    await trigger.click();
    console.log('selected', await trigger.innerText());
    await page.screenshot({ path: dir + '/' + mode + '-selected.png' });
    await page.locator('[aria-label="用户菜单"]').click();
    await page.getByText('设置', { exact: true }).last().click();
    await panel.waitFor();
    if (!offline) await panel.getByTestId('provider-models-refresh').click();
    if (!offline) await panel.getByTestId('provider-models-refresh-status').waitFor();
    await expandUnverified();

    await check('settings', rows, expected);
    const query = panel.getByPlaceholder('搜索模型…');
    console.log('search lyria');
    await query.fill('lyria');
    await panel.getByText('没有匹配模型', { exact: true }).waitFor();
    await check('settings', rows, []);
    console.log('search', target);
    await query.fill(target);
    await check('settings', rows, [target]);
    await expandUnverified();
    await rows.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: dir + '/' + mode + '-settings.png' });
    console.log(dir);
  }
} finally {
  await browser?.close();
  child.kill();
  relay.close();
}
