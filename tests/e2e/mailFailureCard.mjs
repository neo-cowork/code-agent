/* global process, console, fetch, localStorage, window, document, getComputedStyle */
// Run with node --test after building Web and exporting the resolver transcripts from
// tests/unit/connectors/mailFailureTranscript.test.ts. NEO_MAIL_FAILURE_TRANSCRIPT is either one JSON file,
// replayed for both renderer languages, or a directory holding <host language>.json.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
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
const languages = ['zh', 'en'];
const transcripts = new Map();
for (const language of languages) {
  const file = (await stat(transcriptPath)).isDirectory() ? path.join(transcriptPath, `${language}.json`) : transcriptPath;
  for (const entry of JSON.parse(await readFile(file, 'utf8'))) transcripts.set(`${language}:${entry.call.id}`, entry);
}
const resultOf = (language, callId) => {
  const entry = transcripts.get(`${language}:${callId}`);
  assert.ok(entry, `No ${language} transcript for ${callId}`);
  return entry;
};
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
    missing: '找不到指定的邮箱或账户：请在邮件应用中检查对应账户和邮箱是否存在后重试。',
    reconnect: '这次还没读到所需数据，请在能力中心 > 连接器重新连接后再试。',
    noSummary: '暂无失败原因摘要，可展开详情查看记录',
    fallback: '这一步没有成功，展开可查看详情',
    toggle: '查看原始报错',
  },
  en: {
    folded: 'Mail is not authorized: allow Neo to control Mail in System Settings > Privacy & Security > Automation, then try again.',
    summary: 'Mail is not authorized',
    detail: 'Allow Neo to control Mail in System Settings > Privacy & Security > Automation, then try again.',
    missing: 'Mailbox or account not found: check that the account and mailbox exist in Mail, then try again.',
    reconnect: 'I could not retrieve the data. Reconnect in Capability Hub > Connectors and try again.',
    noSummary: 'No failure summary is available; expand the details to inspect the record',
    fallback: 'This step did not succeed; expand for details',
    toggle: 'View original error',
  },
};
// Text written for the model must never reach the card, folded or expanded.
const MODEL_GUIDANCE = /Translate only that sentence|Model guidance|Capability Hub|能力中心/;

const sessionId = (language, callId) => `${language}-${callId}`;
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
    for (const language of languages) {
      for (const [callId, prompt] of Object.entries(prompts[language])) {
        const { call, result } = resultOf(language, callId);
        const id = sessionId(language, callId);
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
    for (const row of db.prepare('SELECT id, title, status FROM sessions ORDER BY id').all()) {
      console.log(JSON.stringify({ sqliteSession: row }));
    }
    const rows = db.prepare(
      'SELECT id, session_id, role, tool_calls, tool_results, visibility, is_meta FROM messages WHERE tool_results IS NOT NULL ORDER BY id',
    ).all();
    for (const row of rows) {
      const [result] = JSON.parse(row.tool_results);
      assert.deepEqual(result, resultOf(row.session_id.slice(0, 2), result.toolCallId).result);
      console.log(JSON.stringify({ sqliteRow: row }));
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

async function open(page, language, theme, callId) {
  await page.goto(baseURL);
  await page.evaluate(async ({ language, theme }) => {
    localStorage.setItem('code-agent-language', language);
    // Match the onboarding Skip action in this fresh browser profile.
    localStorage.setItem('code-agent-model-onboarding-skipped', '1');
    await window.domainAPI.invoke('settings', 'set', {
      ui: { language, theme, disclosureLevel: 'standard' },
    });
  }, { language, theme });
  await page.reload();
  const session = page.locator(`[data-session-id="${sessionId(language, callId)}"]`).first();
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
  await expect(page.getByText(prompts[language][callId], { exact: true }).last()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  const head = page.getByTestId('tool-group-head-label');
  if (!await head.isVisible()) {
    const trace = page.getByRole('button', { expanded: false, name: /用时|Took|步骤|Steps|Work|过程/i }).last();
    if (await trace.isVisible()) await trace.click();
  }
  await expect(head).toBeVisible();
  return head;
}

async function capture(page, callId, language, theme, state, text) {
  const file = `${callId}-${language}-${theme}-${state}.png`;
  console.log(JSON.stringify({ callId, language, theme, state, visible: text, screenshot: file }));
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

async function contrast(element) {
  return element.evaluate((node) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const styles = getComputedStyle(node);
    const backgrounds = [];
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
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

async function assertReadable(element, { callId, language, theme, part }) {
  const colors = await contrast(element);
  console.log(JSON.stringify({ callId, language, theme, part, ...colors }));
  assert.ok(colors.ratio >= 4.5, `${part} contrast ${colors.ratio}:1 in ${theme}; expected at least 4.5:1`);
}

async function assertRawError(page, callId, language, theme) {
  const text = copy[language];
  const raw = page.getByTestId('tool-raw-error-content');
  await expect(raw).toHaveCount(0);
  const toggle = page.getByTestId('tool-raw-error-toggle');
  await expect(toggle).toHaveText(text.toggle);
  await dismissSetup(page);
  // The control that reveals the original error must itself be readable before it is clicked.
  await assertReadable(toggle, { callId, language, theme, part: 'raw error toggle' });
  await toggle.click();
  await expect(raw).toBeVisible();
  await expect(raw).toHaveText(resultOf(language, callId).result.error);
  await expect(raw).not.toContainText(MODEL_GUIDANCE);
  await expect(page.getByText(text.reconnect, { exact: true })).toHaveCount(0);
  await assertReadable(raw, { callId, language, theme, part: 'raw error' });
  await capture(page, callId, language, theme, 'raw', await raw.innerText());
}

async function assertAbsentCopy(page, language) {
  for (const text of [copy[language].reconnect, copy[language].noSummary, copy[language].fallback]) {
    await expect(page.getByText(text, { exact: true })).toHaveCount(0);
  }
}

for (const [language, theme] of [['zh', 'dark'], ['zh', 'light'], ['en', 'dark'], ['en', 'light']]) {
  test(`${language} ${theme} missing-mailbox folded copy and raw contrast`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(7000);
    try {
      const head = await open(page, language, theme, missing);
      const folded = page.getByText(copy[language].missing, { exact: true }).first();
      await expect(folded).toBeVisible();
      await assertAbsentCopy(page, language);
      await capture(page, missing, language, theme, 'folded', await folded.innerText());
      await expand(page, head);
      await assertRawError(page, missing, language, theme);
    } finally {
      await page.context().close();
    }
  });

  for (const callId of [inbox, mailboxes]) {
    test(`${language} ${theme} ${callId} authorization card`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
      page.setDefaultTimeout(7000);
      try {
        const head = await open(page, language, theme, callId);
        const folded = page.getByText(copy[language].folded, { exact: true });
        await expect(folded).toBeVisible();
        await assertAbsentCopy(page, language);
        await capture(page, callId, language, theme, 'folded', await folded.innerText());
        await expand(page, head);
        // The details panel is a sibling of the row header, so the page is its scope.
        const summary = page.getByText(copy[language].summary, { exact: true });
        const detail = page.getByText(copy[language].detail, { exact: true });
        const toggle = page.getByTestId('tool-raw-error-toggle');
        // First level: the reason and the System Settings next step are readable before any raw details open.
        await expect(summary).toBeVisible();
        await expect(detail).toBeVisible();
        await expect(toggle).toHaveText(copy[language].toggle);
        await expect(page.getByTestId('tool-raw-error-content')).toHaveCount(0);
        await assertAbsentCopy(page, language);
        await assertReadable(summary, { callId, language, theme, part: 'authorization summary' });
        await assertReadable(detail, { callId, language, theme, part: 'authorization next step' });
        await capture(page, callId, language, theme, 'expanded', `${await summary.innerText()}\n${await detail.innerText()}`);
        await assertRawError(page, callId, language, theme);
      } finally {
        await page.context().close();
      }
    });
  }
}
