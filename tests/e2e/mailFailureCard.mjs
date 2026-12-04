/* global process, console, fetch, localStorage, window, document, getComputedStyle */
// Run with node --test after building Web and exporting NEO_MAIL_FAILURE_TRANSCRIPT
// from tests/unit/connectors/mailFailureTranscript.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';

const transcriptPath = process.env.NEO_MAIL_FAILURE_TRANSCRIPT;
const output = process.env.NEO_MAIL_FAILURE_SHOTS;
assert.ok(transcriptPath && output, 'Set NEO_MAIL_FAILURE_TRANSCRIPT and NEO_MAIL_FAILURE_SHOTS');
const transcripts = new Map(JSON.parse(await readFile(transcriptPath, 'utf8')).map((entry) => [entry.call.id, entry]));
const inbox = 'mail-inbox-denied';
const mailboxes = 'mail-mailboxes-denied';
const missing = 'mail-missing-mailbox';
const prompts = {
  zh: {
    [inbox]: '读一下收件箱最新的三封邮件',
    [mailboxes]: '列出我的邮件应用里的邮箱',
    [missing]: '读一下 Missing test mailbox 里最新的三封邮件',
  },
  en: {
    [inbox]: 'Read my three latest inbox emails',
    [mailboxes]: 'List the mailboxes in my Mail app',
    [missing]: 'Read the three latest emails in Missing test mailbox',
  },
};
const copy = {
  zh: {
    folded: '邮件未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制邮件，然后重试。',
    summary: '邮件未获授权',
    detail: '请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制邮件，然后重试。',
    missing: /^找不到指定的邮箱或账户/,
    noSummary: '暂无失败原因摘要，可展开详情查看记录',
    fallback: '这一步没有成功，展开可查看详情',
    toggle: '查看原始报错',
  },
  en: {
    folded: 'Mail is not authorized: allow Neo to control Mail in System Settings > Privacy & Security > Automation, then try again.',
    summary: 'Mail is not authorized',
    detail: 'Allow Neo to control Mail in System Settings > Privacy & Security > Automation, then try again.',
    missing: /^Mailbox or account not found/,
    noSummary: 'No failure summary is available; expand the details to inspect the record',
    fallback: 'This step did not succeed; expand for details',
    toggle: 'View original error',
  },
};

const sessionId = (locale, callId) => `${locale}-${callId}`;
let baseURL;
let browser;
let server;

async function stopServer() {
  if (server?.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
}

async function startServer(home, data, port, logPath) {
  const fd = openSync(logPath, 'w');
  try {
    server = spawn(process.execPath, ['dist/web/webServer.cjs'], {
      stdio: ['ignore', fd, fd],
      env: {
        ...process.env,
        HOME: home,
        CODE_AGENT_HOME: home,
        CODE_AGENT_DATA_DIR: data,
        WEB_HOST: '127.0.0.1',
        WEB_PORT: String(port),
        CODE_AGENT_NOTIFICATION_DRY_RUN: '1',
        CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE: '1',
        CODE_AGENT_ENABLE_DEV_API: 'true',
      },
    });
  } finally {
    closeSync(fd);
  }
  console.log(JSON.stringify({ webServerPid: server.pid, logPath }));
  for (let attempt = 0; attempt < 120 && server.exitCode === null; attempt++) {
    if (await fetch(`${baseURL}/api/health`).then((r) => r.ok).catch(() => false)) return;
    await delay(500);
  }
  assert.fail(`Web build failed to start. See ${logPath}`);
}

function seed(dbPath, workspace) {
  const db = new DatabaseSync(dbPath);
  try {
    const insertSession = db.prepare(
      "INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at, working_directory, status) VALUES (?, ?, 'xiaomi', 'fixture', ?, ?, ?, 'idle')",
    );
    const insertMessage = db.prepare(
      "INSERT INTO messages (id, session_id, role, content, timestamp, tool_calls, tool_results, visibility, is_meta) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0)",
    );
    let time = Date.now() - 60_000;
    db.exec('BEGIN');
    for (const locale of Object.keys(prompts)) {
      for (const [callId, prompt] of Object.entries(prompts[locale])) {
        const { call, result } = transcripts.get(callId);
        const id = sessionId(locale, callId);
        assert.equal(result.toolCallId, call.id);
        const calls = JSON.stringify([call]);
        const results = JSON.stringify([result]);
        insertSession.run(id, prompt, time, time + 3, workspace);
        insertMessage.run(`${id}-user`, id, 'user', prompt, time++, null, null);
        insertMessage.run(`${id}-call`, id, 'assistant', '', time++, calls, null);
        insertMessage.run(`${id}-result`, id, 'tool', results, time++, null, results);
        insertMessage.run(`${id}-end`, id, 'assistant', '', time++, null, null);
      }
    }
    db.exec('COMMIT');
    const rows = db.prepare('SELECT session_id, tool_results FROM messages WHERE tool_results IS NOT NULL').all();
    for (const { session_id: id, tool_results: results } of rows) {
      const [result] = JSON.parse(results);
      assert.deepEqual(result, transcripts.get(result.toolCallId).result);
      console.log(JSON.stringify({ sessionId: id, tool_results: [result] }));
    }
  } finally {
    db.close();
  }
}

before(async () => {
  await mkdir(output, { recursive: true });
  const run = await mkdtemp(path.join(output, 'web-'));
  const home = path.join(run, 'neo-home');
  const data = path.join(run, 'neo-data');
  const workspace = path.join(run, 'Mail');
  for (const dir of [home, data, workspace]) await mkdir(dir);
  for (const dir of [home, data]) {
    for (const stamp of ['.last-db-backup', '.last-integrity-check', '.last-vacuum']) {
      await writeFile(path.join(dir, stamp), String(Date.now()));
    }
  }
  let port;
  for (let candidate = 8300; candidate < 8400; candidate++) {
    const probe = createServer().listen(candidate, '127.0.0.1');
    if (await once(probe, 'listening').then(() => true).catch(() => false)) {
      await new Promise((resolve) => probe.close(resolve));
      port = candidate;
      break;
    }
  }
  assert.ok(port, 'No free Web test port from 8300 to 8399');
  baseURL = `http://127.0.0.1:${port}`;
  await startServer(home, data, port, path.join(run, 'server-init.log'));
  await stopServer();
  seed(path.join(data, 'code-agent.db'), workspace);
  await startServer(home, data, port, path.join(run, 'server.log'));
  assert.deepEqual((await readdir(data)).filter((name) => name.includes('.backup-')), []);
  browser = await chromium.launch({ channel: 'chrome' });
});

after(async () => {
  await browser?.close();
  await stopServer();
});

async function dismissSetup(page) {
  for (const name of [/先不启用|暂不启用|Don't enable|Not now/i, /^关闭$|^Close$/i, /^跳过|^Skip/i]) {
    const button = page.getByRole('button', { name }).first();
    if (await button.isVisible()) await button.click();
  }
}

async function open(page, locale, theme, callId) {
  await page.goto(baseURL);
  await page.evaluate(async ({ locale, theme }) => {
    localStorage.setItem('code-agent-language', locale);
    // Match the onboarding Skip action in this fresh browser profile.
    localStorage.setItem('code-agent-model-onboarding-skipped', '1');
    await window.domainAPI.invoke('settings', 'set', {
      ui: { language: locale, theme, disclosureLevel: 'standard' },
    });
  }, { locale, theme });
  await page.reload();
  const session = page.locator(`[data-session-id="${sessionId(locale, callId)}"]`).first();
  await dismissSetup(page);
  if (!await session.isVisible()) {
    const more = page.getByText(/展开全部 \d+ 条|Show all \d+/).first();
    if (await more.isVisible()) await more.click();
  }
  await expect(session).toBeVisible({ timeout: 10_000 });
  await session.click({ timeout: 10_000 });
  const collapse = page.getByRole('button', { name: /收起侧栏|Collapse sidebar/ }).first();
  if (await collapse.isVisible()) await collapse.click();
  await expect(page.locator('[data-chat-input]')).toBeVisible();
  await dismissSetup(page);
  await expect(page.getByText(prompts[locale][callId], { exact: true }).last()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const head = page.getByTestId('tool-group-head-label');
  if (!await head.isVisible()) {
    const trace = page.getByRole('button', { expanded: false, name: /用时|Took|步骤|Steps|Work|过程/i }).last();
    if (await trace.isVisible()) await trace.click();
  }
  await expect(head).toBeVisible();
  return head;
}

async function capture(page, callId, locale, theme, state, text) {
  const file = `${callId}-${locale}-${theme}-${state}.png`;
  console.log(JSON.stringify({ callId, locale, theme, state, visible: text, screenshot: file }));
  if (!process.env.NEO_MAIL_FAILURE_NO_SCREENSHOTS) {
    await page.screenshot({ path: path.join(output, file) });
  }
}

async function expand(page, head) {
  const group = head.locator('xpath=ancestor::button[1]');
  await dismissSetup(page);
  if (await group.getAttribute('aria-expanded') === 'false') await head.click();
  const row = page.getByTestId('tool-call-row-mail');
  await expect(row).toBeVisible();
  await dismissSetup(page);
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
}

async function contrast(raw) {
  return raw.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const styles = getComputedStyle(element);
    const backgrounds = [];
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      backgrounds.unshift(getComputedStyle(ancestor).backgroundColor);
    }
    context.fillStyle = 'white';
    context.fillRect(0, 0, 1, 1);
    for (const background of backgrounds) {
      context.fillStyle = background;
      context.fillRect(0, 0, 1, 1);
    }
    const effectiveBackground = [...context.getImageData(0, 0, 1, 1).data];
    context.fillStyle = styles.color;
    context.fillRect(0, 0, 1, 1);
    const effectiveForeground = [...context.getImageData(0, 0, 1, 1).data];
    const luminance = (color) => color.slice(0, 3).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const [low, high] = [luminance(effectiveForeground), luminance(effectiveBackground)].sort((a, b) => a - b);
    return {
      foreground: styles.color,
      background: styles.backgroundColor,
      backgrounds,
      effectiveBackground,
      effectiveForeground,
      ratio: (high + 0.05) / (low + 0.05),
    };
  });
}

async function assertRawError(page, callId, locale, theme) {
  const toggle = page.getByTestId('tool-raw-error-toggle');
  await expect(toggle).toHaveText(copy[locale].toggle);
  await expect(toggle).toBeVisible();
  const raw = page.getByTestId('tool-raw-error-content');
  await expect(raw).toBeHidden();
  await dismissSetup(page);
  await toggle.click();
  await expect(raw).toBeVisible();
  await expect(raw).toHaveText(transcripts.get(callId).result.error);
  const colors = await contrast(raw);
  console.log(JSON.stringify({ callId, locale, theme, ...colors }));
  assert.ok(colors.ratio >= 4.5, `Raw error contrast ${colors.ratio}:1 in ${theme}; expected at least 4.5:1`);
  await capture(page, callId, locale, theme, 'raw', await raw.innerText());
}

for (const [locale, theme] of [['zh', 'dark'], ['en', 'light']]) {
  test(`${locale} ${theme} missing-mailbox folded copy and raw contrast`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(7000);
    try {
      const head = await open(page, locale, theme, missing);
      const folded = page.getByText(copy[locale].missing).first();
      await expect(folded).toBeVisible();
      await capture(page, missing, locale, theme, 'folded', await folded.innerText());
      await expand(page, head);
      await assertRawError(page, missing, locale, theme);
    } finally {
      await page.context().close();
    }
  });

  for (const callId of [inbox, mailboxes]) {
    test(`${locale} ${theme} ${callId} authorization card`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
      page.setDefaultTimeout(7000);
      try {
        const head = await open(page, locale, theme, callId);
        const folded = page.getByText(copy[locale].folded, { exact: true });
        const result = transcripts.get(callId).result;
        // When dispatch supplies a display override, capture the regression without dropping that field.
        const actual = result.userMessage
          ? locale === 'zh'
            ? result.userMessage
            : 'I could not retrieve the data. Reconnect in Capability Hub > Connectors and try again.'
          : copy[locale].folded;
        const visible = page.getByText(actual, { exact: true }).first();
        await expect(visible).toBeVisible();
        await expect(page.getByText(copy[locale].noSummary, { exact: true })).toBeHidden();
        await expect(page.getByText(copy[locale].fallback, { exact: true })).toBeHidden();
        await capture(page, callId, locale, theme, 'folded', await visible.innerText());
        await expand(page, head);
        const toggle = page.getByTestId('tool-raw-error-toggle');
        if (result.userMessage) {
          const details = page.getByText(actual, { exact: true }).last();
          await expect(details).toBeVisible();
          await expect(toggle).toBeHidden();
          await capture(page, callId, locale, theme, 'expanded', await details.innerText());
        }
        if (!result.userMessage || process.env.NEO_MAIL_FAILURE_STRICT === '1') {
          const checks = await Promise.allSettled([
            expect(folded).toBeVisible({ timeout: 1500 }),
            expect(page.getByText(copy[locale].summary, { exact: true })).toBeVisible({ timeout: 1500 }),
            expect(page.getByText(copy[locale].detail, { exact: true })).toBeVisible({ timeout: 1500 }),
            expect(toggle).toBeVisible({ timeout: 1500 }),
          ]);
          const failures = checks.filter((check) => check.status === 'rejected');
          assert.equal(failures.length, 0, failures.map(({ reason }) => reason.message).join('\n'));
          await capture(page, callId, locale, theme, 'expanded', copy[locale].detail);
          await assertRawError(page, callId, locale, theme);
        }
      } finally {
        await page.context().close();
      }
    });
  }
}
