#!/usr/bin/env node
/* global CustomEvent, Element, MutationObserver, NodeFilter, clearTimeout, document, fetch, getComputedStyle, setTimeout, window */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'value'];
const MIN_SURFACES = 12;
// Shared worker machines run several builds at once; a page that needs more than 15s to settle there is slow, not broken.
const ACTION_TIMEOUT_MS = 30000;
// Surfaces that only exist in a seeded state. The sweep fails if one of them was not reached.
const SEEDED_SURFACES = [
  'permission-rule-preview',
  'permission-rule-saved',
  'automations-review-inbox-handback',
  'connectors-on-demand-blocked',
  'connectors-disabled-blocked',
];
const HANDBACK_SEED_ID = 'perm_sweep_handback';
// Built-in connector that a fresh data dir ships as "connects when needed".
const ON_DEMAND_CONNECTOR_ID = 'sequential-thinking';

function parseArgs(argv) {
  const args = { lang: 'en' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!['--base-url', '--lang', '--out', '--data-dir'].includes(key)) throw new Error(`Unknown argument: ${key}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`${key} requires a value`);
    args[key.slice(2)] = value;
    i += 1;
  }
  if (!args['base-url'] || !args.out || !args['data-dir']) {
    throw new Error('Usage: node scripts/verification/en-ui-cjk-sweep.mjs --base-url URL --lang en|zh --out DIRECTORY --data-dir SERVER_DATA_DIR');
  }
  if (!['en', 'zh'].includes(args.lang)) throw new Error('--lang must be en or zh');
  const dataDir = path.resolve(args['data-dir']);
  if (!fs.existsSync(path.join(dataDir, 'code-agent.db'))) throw new Error(`--data-dir has no code-agent.db: ${dataDir}`);
  return { baseUrl: args['base-url'].replace(/\/$/, ''), lang: args.lang, out: path.resolve(args.out), dataDir };
}

function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'surface';
}

async function visible(locator) {
  return await locator.count() > 0 && await locator.first().isVisible();
}

// Pages keep loading sections after navigation. A surface scanned too early is under-covered, so wait until the DOM
// has been quiet for a moment (bounded, because some pages update a clock or a status line forever).
async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => {
    const quietMs = 600;
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(finish, quietMs); });
    let timer = setTimeout(finish, quietMs);
    const hardCap = setTimeout(finish, 4000);
    function finish() {
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(hardCap);
      resolve();
    }
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  }));
}

async function clickRequired(locator, description) {
  await locator.first().waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  await locator.first().click();
  console.log(`ACTION ${description}`);
}

async function setLanguage(page, baseUrl, lang) {
  const result = await page.evaluate(async ({ baseUrl, lang }) => {
    const token = window.__CODE_AGENT_TOKEN__;
    const response = await fetch(`${baseUrl}/api/domain/settings/set`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ payload: { ui: { language: lang } } }),
    });
    return { ok: response.ok, status: response.status, body: await response.text() };
  }, { baseUrl, lang });
  if (!result.ok) throw new Error(`Failed to set ui.language=${lang}: HTTP ${result.status} ${result.body.slice(0, 300)}`);
}

function collectCjk(page, surface) {
  return page.evaluate(({ surface, cjkSource, attrs }) => {
    const cjk = new RegExp(cjkSource, 'u');
    const allowlistRules = [
      {
        reason: 'user data: session titles and user-entered text are not UI copy',
        matches: (element) => Boolean(element.closest('[data-session-id], [data-user-content], [contenteditable="true"]')),
      },
      {
        reason: 'language picker shows each language in its own script so users can switch back',
        matches: (element) => element.hasAttribute('data-language-self-name'),
      },
      {
        // Same class as the skipped `value` attribute of inputs: a textarea renders its stored value as a child text node.
        // Expert name / profession / intro display copy is localized by the renderer (not allowlisted); only the editable
        // stored text is, because saving the form writes the field content back verbatim.
        reason: 'expert edit form: textarea content is the expert\'s stored text (user-entered for custom experts, product-authored for built-in ones); saving writes it back verbatim, and built-in expert content is owned by N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-FU4',
        matches: (element) => element.tagName === 'TEXTAREA' && element.closest('[data-testid^="role-detail-page-"]') !== null,
      },
    ];
    const isVisible = (element) => {
      if (!(element instanceof Element) || element.closest('script,style,noscript,[hidden],[aria-hidden="true"]')) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
    };
    const describe = (element) => {
      const id = element.id ? `#${element.id}` : '';
      const testId = element.getAttribute('data-testid');
      return `${element.tagName.toLowerCase()}${id}${testId ? `[data-testid="${testId}"]` : ''}`;
    };
    const output = [];
    const add = (element, node, text) => {
      const normalized = text.replace(/\s+/g, ' ').trim();
      if (!normalized || !cjk.test(normalized) || !isVisible(element)) return;
      const allowed = allowlistRules.find((rule) => rule.matches(element, normalized));
      output.push({ surface, node, text: normalized.slice(0, 300), allowlisted: Boolean(allowed), reason: allowed?.reason });
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const textNode = walker.currentNode;
      const element = textNode.parentElement;
      if (element) add(element, `${describe(element)} > text`, textNode.textContent || '');
    }
    for (const element of document.body.querySelectorAll('*')) {
      if (!isVisible(element)) continue;
      for (const attr of attrs) {
        if (attr === 'value' && element.matches('input,textarea,[contenteditable="true"]')) continue;
        const value = element.getAttribute(attr);
        if (value) add(element, `${describe(element)}[${attr}]`, value);
      }
    }
    return output;
  }, { surface, cjkSource: CJK_RE.source, attrs: ATTRS });
}

async function hoverTitles(page) {
  // CSV 单元格的 title 是用户数据，属性仍全量扫描；其余 UI hover 源逐个打开，不抽样。
  const titles = page.locator('[title]:not(td)');
  const count = await titles.count();
  let hovered = 0;
  for (let i = 0; i < count; i += 1) {
    const source = titles.nth(i);
    if (!await source.isVisible().catch(() => false)) continue;
    await source.hover({ timeout: 1500 }).catch(() => {});
    hovered += 1;
    await page.waitForTimeout(60);
  }
  return hovered;
}

function createVisitor(page, out, report) {
  const seen = new Set();
  return async function visit(surface, assertion) {
    if (!seen.add(surface)) throw new Error(`Duplicate surface: ${surface}`);
    if (assertion) {
      await assertion.first().waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
      if (!await assertion.first().isVisible()) throw new Error(`Screenshot assertion failed: ${surface}`);
    }
    await settle(page);
    const hovered = await hoverTitles(page);
    const findings = await collectCjk(page, surface);
    const hits = findings.filter((finding) => !finding.allowlisted);
    const allowed = findings.filter((finding) => finding.allowlisted);
    const screenshot = path.join(out, `${String(report.surfaces.length + 1).padStart(2, '0')}-${slug(surface)}.png`);
    // Hovering title sources can scroll the page; bring the asserted element back before the picture is taken.
    if (assertion) await assertion.first().scrollIntoViewIfNeeded().catch(() => {});
    await page.screenshot({ path: screenshot, fullPage: false });
    const visibleText = await page.locator('body').innerText();
    fs.writeFileSync(screenshot.replace(/\.png$/, '.txt'), `${visibleText}\n`);
    const record = { surface, hits, allowlisted: allowed, titleHovers: hovered, screenshot, visibleText };
    report.surfaces.push(record);
    for (const finding of findings) {
      console.log(`${finding.allowlisted ? 'ALLOWLIST' : 'HIT'} surface=${surface} node=${finding.node} text=${JSON.stringify(finding.text)}${finding.reason ? ` reason=${finding.reason}` : ''}`);
    }
    console.log(`SURFACE ${surface} CJK strings=${hits.length} allowlisted=${allowed.length} titleHovers=${hovered} screenshot=${screenshot}`);
  };
}

async function closeOnboarding(page, lang) {
  const skip = page.getByRole('button', {
    name: lang === 'en' ? 'Skip for now, set up later in Settings' : '跳过，稍后在设置里配置',
    exact: true,
  });
  await skip.waitFor({ state: 'visible', timeout: 2000 }).catch(() => {});
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
    await skip.waitFor({ state: 'hidden', timeout: ACTION_TIMEOUT_MS });
    await page.locator('[data-chat-input]').waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  }
}

async function sweepOnboarding(page, visit, lang) {
  const subscription = page.getByTestId('onboarding-route-subscription');
  if (!await visible(subscription)) return;
  // Local engine detection is asynchronous: on a loaded machine the cards can render several seconds after the modal.
  await page.locator('[data-onboarding-engine], [data-onboarding-engine-status]').first().waitFor({ state: 'visible', timeout: 25000 }).catch(() => {});
  await visit('onboarding-subscription', page.getByTestId('onboarding-subscription-sources'));
  await clickRequired(page.getByTestId('onboarding-route-api'), 'onboarding API Key route');
  await visit('onboarding-api-key', page.getByTestId('onboarding-api-source'));
  await clickRequired(subscription, 'return to subscription route');
  const selectable = page.locator('[data-onboarding-engine]');
  // Local engine detection is asynchronous: under load a subscription client installed on this machine can become
  // selectable a few seconds after the cards render, which would silently skip the default-model / connectors / voice steps.
  await selectable.first().waitFor({ state: 'visible', timeout: 25000 }).catch(() => {});
  if (await selectable.count() > 0) {
    await clickRequired(selectable, 'subscription source to default-model step');
    await visit('onboarding-default-model', page.getByTestId('onboarding-model-step'));
    await clickRequired(page.getByTestId('onboarding-continue-to-chat'), 'onboarding connectors step');
    await visit('onboarding-connectors', page.getByTestId('onboarding-connectors-next'));
    await clickRequired(page.getByTestId('onboarding-connectors-skip'), 'onboarding voice-hotkey step');
    const voiceSkip = page.getByTestId('onboarding-voice-hotkey-skip');
    await visit('onboarding-voice-hotkey', voiceSkip);
    await clickRequired(voiceSkip, 'complete onboarding without a model call');
    await voiceSkip.waitFor({ state: 'hidden', timeout: ACTION_TIMEOUT_MS });
    return;
  }
  console.log('ONBOARDING no selectable subscription client; model/connectors/voice steps are unreachable without credentials');
  await closeOnboarding(page, lang);
}

async function closeSettings(page) {
  if (await visible(page.getByTestId('settings-panel'))) await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}

async function sweepSettings(page, visit) {
  await page.keyboard.press('Meta+,');
  await page.getByTestId('settings-panel').waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  const nav = page.getByTestId('settings-panel').locator('aside nav');
  for (let pass = 0; pass < 10; pass += 1) {
    const collapsed = nav.locator('button[aria-expanded="false"]');
    if (await collapsed.count() === 0) break;
    await collapsed.first().click();
  }
  const tabs = nav.locator('button:not([aria-expanded])');
  const labels = await tabs.allInnerTexts();
  if (labels.length < 5) throw new Error(`Settings navigation discovery failed: only ${labels.length} tabs`);
  console.log(`SETTINGS discovered tabs=${labels.length}: ${labels.map((label) => label.trim()).join(' | ')}`);
  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index].trim();
    await tabs.nth(index).click();
    await page.waitForTimeout(350);
    const heading = page.locator('#settings-page-title');
    await visit(`settings-${label}`, heading);
    if (/privacy|隐私/i.test(label)) {
      await page.getByTestId('settings-panel').locator('main').evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await visit(`settings-${label}-bottom`, heading);
    }
    if (/advanced|execution engine|高级|执行引擎/i.test(label)) {
      const titles = await page.locator('[data-testid^="engine-switch-button-"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('title') || ''));
      console.log(`ENGINE_SWITCH_TITLE_COUNT=${titles.length}`);
      titles.forEach((title, i) => console.log(`ENGINE_SWITCH_TITLE_${i + 1}=${JSON.stringify(title)}`));
    }
  }
  await closeSettings(page);
}

async function sweepAutomations(page, visit, lang) {
  await clickRequired(page.getByTestId('sidebar-capability-automation'), 'open Automations');
  await visit('automations-jobs', page.getByTestId('cron-center-panel'));
  await clickRequired(page.getByTestId('cron-center-tab-runs'), 'Automation runs tab');
  await visit('automations-runs', page.getByTestId('cron-center-panel'));
  await clickRequired(page.getByTestId('cron-center-tab-jobs'), 'Automation jobs tab');
  const create = page.getByTestId('cron-center-panel').locator('button').filter({ has: page.locator('svg.lucide-plus') }).first();
  await clickRequired(create, 'open cron editor');
  await visit('automations-cron-editor', page.locator('[role="dialog"]').last());
  await page.keyboard.press('Escape');
  const quit = page.getByRole('dialog').filter({ hasText: lang === 'en' ? /discard|unsaved|leave/i : /放弃|未保存|离开/ });
  if (await visible(quit)) await visit('automations-cron-editor-quit', quit);
}

async function sweepCapabilityHub(page, visit) {
  await page.keyboard.press('Escape');
  await clickRequired(page.getByTestId('sidebar-capability-hub'), 'open Capability Hub');
  await page.getByTestId('capability-hub-page').waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  const tabs = page.locator('[data-testid^="capability-hub-tab-"]');
  const ids = await tabs.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid').replace('capability-hub-tab-', '')));
  if (ids.length < 5) throw new Error(`Capability Hub discovery failed: ${ids.length} tabs`);
  for (const id of ids) {
    await clickRequired(page.getByTestId(`capability-hub-tab-${id}`), `Capability Hub ${id}`);
    await visit(`capability-hub-${id}`, page.getByTestId('capability-hub-page'));
    if (id === 'experts') {
      await visit('capability-hub-experts-mine', page.getByTestId('expert-panel'));
      await visit('capability-hub-experts-discover', page.getByTestId('expert-panel'));
      const detail = page.locator('[data-testid^="expert-detail-"]');
      const expertCount = await detail.count();
      console.log(`EXPERT_DETAILS count=${expertCount}`);
      for (let index = 0; index < expertCount; index += 1) {
        await clickRequired(detail.nth(index), `open expert detail ${index + 1}`);
        await visit(`expert-detail-${index + 1}`, page.getByTestId('role-basic-summary-name'));
        if (index === 0) {
          for (const key of ['personalization', 'skills', 'model', 'security', 'records']) {
            await clickRequired(page.getByTestId(`role-detail-tab-${key}`), `expert detail tab ${key}`);
            await visit(`expert-detail-tab-${key}`, page.locator('[data-testid^="role-detail-page-"]').first());
          }
        }
        await clickRequired(page.getByTestId('sidebar-capability-hub'), 'return to Experts list');
      }
      const recipeLink = page.locator('[data-testid^="team-recipe-"] button[aria-label]').first();
      if (await recipeLink.count() > 0) {
        await clickRequired(recipeLink, 'open one expert team detail');
        await visit('team-recipe-detail', page.locator('[data-testid^="team-recipe-detail-"]').first());
        await clickRequired(page.locator('[data-testid^="team-recipe-detail-"] button').first(), 'back from expert team detail');
      }
    }
  }
}

async function sweepProjectTasks(page, visit) {
  await clickRequired(page.getByTestId('sidebar-capability-projects'), 'open collaboration spaces');
  await visit('space-list', page.getByTestId('project-space-page'));
  let existing = page.locator('[data-testid^="project-space-list-item-"]');
  if (await existing.count() === 0) {
    await clickRequired(page.getByTestId('project-space-create-open'), 'create an isolated test space');
    await page.getByTestId('project-space-create-name').fill('Localization review');
    await visit('space-create', page.getByTestId('project-space-create-modal'));
    await page.locator('[role="dialog"]').last().getByRole('button').last().click();
    await page.getByTestId('project-space-create-modal').waitFor({ state: 'hidden', timeout: ACTION_TIMEOUT_MS });
    existing = page.locator('[data-testid^="project-space-list-item-"]');
  }
  await existing.first().waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  await clickRequired(existing, 'open a collaboration space');
  await clickRequired(page.getByTestId('project-space-tab-tasks'), 'space Tasks tab');
  await visit('space-tasks', page.getByTestId('project-space-tab-tasks'));
}

// CSV 预览（FB-1284）：用户把一个销售 CSV 放进工作目录，在文件面板里点开看表格预览。
// 工作目录经 ?e2e=1 暴露的 __modelStrategyE2E.setWorkingDirectory 设置（Web 版没有原生选文件夹对话框）。
async function sweepCsvPreview(page, visit, out, baseUrl, lang) {
  const dir = path.join(out, 'csv-workspace');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sales-q1-q2.csv'), 'Region,Quarter,Revenue,Units\nEast,Q1,12500,310\nWest,Q1,9800,254\nNorth,Q2,14200,367\nSouth,Q2,8700,201\n');
  fs.writeFileSync(path.join(dir, 'malformed-orders.csv'), 'Name,Amount,Note\nAcme,100,ok\nBeta,200\nGamma,300,fine,extra\n');
  fs.writeFileSync(path.join(dir, 'big-ledger.csv'), `Id,Amount\n${Array.from({ length: 5001 }, (_, i) => `${i + 1},${(i * 7) % 1000}`).join('\n')}\n`);
  await page.goto(`${baseUrl}/?e2e=1`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-chat-input]').waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(3000);
  await closeOnboarding(page, lang);
  const webClose = page.getByRole('button', { name: /^(关闭|Close)$/ });
  if (await visible(webClose)) await webClose.first().click();
  await page.evaluate((d) => window.__modelStrategyE2E.setWorkingDirectory(d), dir);
  await page.waitForTimeout(1000);
  await clickRequired(page.getByTestId('titlebar-expand-workbench'), 'open workbench');
  for (const [name, surface] of [['sales-q1-q2.csv', 'csv-preview'], ['malformed-orders.csv', 'csv-preview-parse-warning'], ['big-ledger.csv', 'csv-preview-truncated']]) {
    await page.keyboard.press('Meta+Shift+F');
    await clickRequired(page.getByText(name, { exact: true }), `open ${name} preview`);
    let assertion = page.locator('table').first();
    if (surface === 'csv-preview-parse-warning') {
      assertion = page.getByText(/^(?:Parse warning: |解析告警：)/);
    } else if (surface === 'csv-preview-truncated') {
      assertion = page.getByText(/^(?:Showing first 5000 of 5001 rows|显示前 5000 \/ 5001 行)/);
    }
    await visit(surface, assertion);
    if (surface === 'csv-preview') {
      const titles = await page.locator('table th [title]').evaluateAll((elements) => elements.map((element) => element.getAttribute('title') || ''));
      titles.forEach((title, index) => console.log(`CSV_TITLE_${index + 1}=${JSON.stringify(title)}`));
    }
  }
}

async function openMainScreen(page, baseUrl, lang) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-chat-input]').waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(3000);
  await closeOnboarding(page, lang);
  const webClose = page.getByRole('button', { name: /^(关闭|Close)$/ });
  if (await visible(webClose)) await webClose.first().click();
}

// One-sentence permission rule: the user types a sentence, reads the restated rule, then saves it.
// Turning a sentence into a rule draft needs a model, and a fresh data dir has none, so the host reply for that single
// call is a fixture in the host's PermissionTranslateResult shape. Everything shown on the card (restated rule, phrase
// list, behaviour names) is produced by the renderer from that draft, and saving goes through the real settings write.
async function sweepPermissionRulePreview(page, visit) {
  const draft = {
    tool: 'Bash',
    pattern: 'npm publish *',
    behavior: 'preapprove',
    phrases: ['ship it'],
    examples: { hit: ['npm publish --tag next'], miss: ['npm test'] },
  };
  const reply = { status: 'ok', draft, rule: 'Bash(npm publish *)', behavior: draft.behavior, phrases: draft.phrases, examples: draft.examples };
  const translateRoute = '**/api/domain/permissionTranslate/translate';
  await page.route(translateRoute, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, data: reply }),
  }));
  console.log(`SEED permission rule draft (stands in for the model reply): ${JSON.stringify(reply)}`);
  try {
    await page.keyboard.press('Meta+,');
    await page.getByTestId('settings-panel').waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
    const nav = page.getByTestId('settings-panel').locator('aside nav');
    for (let pass = 0; pass < 10; pass += 1) {
      const collapsed = nav.locator('button[aria-expanded="false"]');
      if (await collapsed.count() === 0) break;
      await collapsed.first().click();
    }
    await clickRequired(nav.locator('button:not([aria-expanded])').filter({ hasText: /permission|权限/i }), 'Settings permissions tab');
    const translator = page.getByTestId('nl-rule-translator');
    await translator.waitFor({ state: 'attached', timeout: ACTION_TIMEOUT_MS });
    const fold = page.locator('details').filter({ has: translator }).first();
    if (!await fold.evaluate((element) => element.open)) await clickRequired(fold.locator('> summary'), 'open the user rules section');
    await page.getByTestId('nl-rule-input').fill('Only publish to npm when I say ship it');
    await clickRequired(page.getByTestId('nl-rule-translate'), 'translate the sentence into a rule');
    const restatement = page.getByTestId('nl-rule-restatement');
    await visit('permission-rule-preview', restatement);
    console.log(`RULE_PREVIEW_RESTATEMENT=${JSON.stringify(await restatement.innerText())}`);
    console.log(`RULE_PREVIEW_PHRASES=${JSON.stringify(await page.getByTestId('nl-rule-phrases').innerText())}`);
    const options = await page.getByTestId('nl-rule-behavior').locator('option').allInnerTexts();
    console.log(`RULE_PREVIEW_BEHAVIOR_OPTIONS=${JSON.stringify(options)}`);
    await clickRequired(page.getByTestId('nl-rule-confirm'), 'save the rule');
    const saved = page.getByTestId('nl-saved-structured-rule');
    await visit('permission-rule-saved', saved);
    console.log(`RULE_SAVED_ROW=${JSON.stringify(await saved.first().innerText())}`);
  } finally {
    await page.unroute(translateRoute);
  }
  await closeSettings(page);
}

// Review inbox: an unattended run reached a step the user's own rule keeps for the user, so it is parked as a hand-back.
// The host writes such a step as a pending row in pending_approvals; the sweep writes the same row into the server's
// database while it runs (rows present at boot are closed by the restart hydration), and the inbox reads it through
// the host as usual.
function seedHandbackApproval(dataDir) {
  const database = new DatabaseSync(path.join(dataDir, 'code-agent.db'));
  try {
    const requestedAt = Date.now() - 180000;
    const payload = { sessionId: null, tool: 'mail_send', type: 'mcp', permissionLevel: 'medium', requestedAt, handback: true };
    database.prepare(
      'INSERT OR REPLACE INTO pending_approvals (id, kind, payload_json, status, submitted_at) VALUES (?, ?, ?, ?, ?)',
    ).run(HANDBACK_SEED_ID, 'tool_approval', JSON.stringify(payload), 'pending', requestedAt);
    console.log(`SEED pending_approvals row id=${HANDBACK_SEED_ID} payload=${JSON.stringify(payload)}`);
  } finally {
    database.close();
  }
}

function removeHandbackApproval(dataDir) {
  const database = new DatabaseSync(path.join(dataDir, 'code-agent.db'));
  try {
    database.prepare('DELETE FROM pending_approvals WHERE id = ?').run(HANDBACK_SEED_ID);
  } finally {
    database.close();
  }
}

async function sweepReviewInboxHandback(page, visit, dataDir) {
  seedHandbackApproval(dataDir);
  try {
    await clickRequired(page.getByTestId('sidebar-capability-automation'), 'open Automations');
    await clickRequired(page.getByTestId('cron-center-tab-runs'), 'Automation runs tab with the review inbox');
    const badge = page.getByTestId('parked-handback-badge');
    await visit('automations-review-inbox-handback', badge);
    console.log(`HANDBACK_BADGE=${JSON.stringify(await badge.first().innerText())}`);
    console.log(`HANDBACK_BUTTONS=${JSON.stringify([
      await page.getByTestId('parked-handback-done').first().innerText(),
      await page.getByTestId('parked-handback-let-neo').first().innerText(),
    ])}`);
  } finally {
    removeHandbackApproval(dataDir);
  }
}

// Connectors: the user adds an on-demand connector to the message from the slash menu, then opens the connector
// table. The row says why the connector cannot be used right now, in the cell and in the hover text. Turning the
// connector off in the same row gives the disabled state; the sweep turns it back on afterwards.
async function sweepConnectorBlockedStates(page, visit) {
  const id = ON_DEMAND_CONNECTOR_ID;
  // The app can reopen the page that was showing last; the composer lives on the new-task screen.
  await clickRequired(page.getByTestId('sidebar-new-task'), 'new task screen');
  await clickRequired(page.locator('[data-chat-input]'), 'focus the message box');
  await page.keyboard.type('/');
  await page.getByTestId('slash-more-skills').waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  await page.keyboard.type(id.slice(0, 6), { delay: 80 });
  await clickRequired(page.locator('button').filter({ hasText: `/mcp:${id}` }), `add ${id} to this message`);
  await page.getByTestId(`mounted-capability-mcp-${id}`).waitFor({ state: 'visible', timeout: ACTION_TIMEOUT_MS });
  await clickRequired(page.getByTestId('sidebar-capability-hub'), 'open Capability Hub');
  await clickRequired(page.getByTestId('capability-hub-tab-connectors'), 'Capability Hub connectors');
  const row = page.getByTestId(`mcp-diagnostic-row-${id}`);
  await row.waitFor({ state: 'attached', timeout: ACTION_TIMEOUT_MS });
  const fold = page.locator('details').filter({ has: row }).first();
  if (!await fold.evaluate((element) => element.open)) await clickRequired(fold.locator('> summary'), 'open the connector table');
  const cell = row.locator('td span[title].text-badge-warning');
  const logState = async (state) => {
    console.log(`CONNECTOR_BLOCKED state=${state} cell=${JSON.stringify(await cell.first().innerText())} cellTitle=${JSON.stringify(await cell.first().getAttribute('title'))} rowTitle=${JSON.stringify(await row.getAttribute('title'))}`);
  };
  await visit('connectors-on-demand-blocked', cell);
  await logState('on-demand');
  const onDemandText = await cell.first().innerText();
  const toggle = row.locator('[role="switch"]');
  await clickRequired(toggle, `turn ${id} off`);
  try {
    await page.waitForFunction(
      ({ testId, before }) => {
        const text = document.querySelector(`[data-testid="${testId}"] td span[title]`)?.textContent;
        return Boolean(text) && text !== before;
      },
      { testId: `mcp-diagnostic-row-${id}`, before: onDemandText },
      { timeout: 20000 },
    );
    await visit('connectors-disabled-blocked', cell);
    await logState('disabled');
  } finally {
    await clickRequired(toggle, `turn ${id} back on`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.out, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const report = { baseUrl: args.baseUrl, lang: args.lang, surfaces: [] };
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    await page.goto(args.baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await setLanguage(page, args.baseUrl, args.lang);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="onboarding-route-subscription"], [data-chat-input]').first().waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(6000);
    const visit = createVisitor(page, args.out, report);
    await sweepOnboarding(page, visit, args.lang);
    await closeOnboarding(page, args.lang);
    const webClose = page.getByRole('button', { name: /^(关闭|Close)$/ });
    if (await visible(webClose)) await webClose.first().click();
    await visit('main-screen', page.locator('[data-chat-input]'));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('code-agent:open-model-switcher')));
    await page.waitForTimeout(400);
    await visit('model-switcher-popover', page.locator('[data-model-search-input], [data-engine-panel]').first());
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('app:openCommandPalette')));
    await visit('command-palette', page.getByRole('dialog', { name: /command|命令/i }));
    await page.keyboard.press('Escape');
    await sweepSettings(page, visit);
    await sweepAutomations(page, visit, args.lang);
    await sweepCapabilityHub(page, visit);
    await sweepProjectTasks(page, visit);
    await sweepCsvPreview(page, visit, args.out, args.baseUrl, args.lang);
    await openMainScreen(page, args.baseUrl, args.lang);
    await sweepPermissionRulePreview(page, visit);
    await sweepReviewInboxHandback(page, visit, args.dataDir);
    await openMainScreen(page, args.baseUrl, args.lang);
    await sweepConnectorBlockedStates(page, visit);
    report.totalHits = report.surfaces.reduce((sum, surface) => sum + surface.hits.length, 0);
    report.totalAllowlisted = report.surfaces.reduce((sum, surface) => sum + surface.allowlisted.length, 0);
    fs.writeFileSync(path.join(args.out, `report-${args.lang}.json`), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`SUMMARY lang=${args.lang} surfaces=${report.surfaces.length} hits=${report.totalHits} allowlisted=${report.totalAllowlisted}`);
    if (report.surfaces.length < MIN_SURFACES) throw new Error(`Only ${report.surfaces.length} surfaces visited; required >= ${MIN_SURFACES}`);
    const missing = SEEDED_SURFACES.filter((name) => !report.surfaces.some((surface) => surface.surface === name));
    if (missing.length > 0) throw new Error(`Seeded surfaces not reached: ${missing.join(', ')}`);
    if (args.lang === 'zh' && report.totalHits === 0) throw new Error('Non-vacuous check failed: zh sweep reported zero CJK hits');
    if (args.lang === 'en' && report.totalHits > 0) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`SWEEP FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  process.exitCode = 1;
});
