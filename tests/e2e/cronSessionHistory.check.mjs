// Against a running isolated web build with three manual runs (latest write denied):
// node tests/e2e/cronSessionHistory.check.mjs <realrun directory> [screenshot directory]
import assert from 'node:assert/strict';
import console from 'node:console';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const [instance, output] = process.argv.slice(2);
const state = JSON.parse(await readFile(path.join(instance, 'state.json'), 'utf8'));
const db = new DatabaseSync(path.join(state.dataDir, 'code-agent.db'), { readOnly: true });
const latest = db.prepare('SELECT session_id FROM cron_executions ORDER BY started_at DESC LIMIT 1').get();
db.close();
assert(latest?.session_id, 'expected a cron session');
if (output) await mkdir(output, { recursive: true });

async function check(page, width) {
  const byId = (id) => page.getByTestId(id);
  await page.goto(`http://127.0.0.1:${state.port}/`);
  await page.locator(`[data-session-id="${latest.session_id}"]`).first().click();
  await byId('cron-run-status').getByRole('button', { name: /^(运行记录|Run history)$/ }).click();
  const scroll = byId('cron-center-scroll');
  const detail = byId('cron-job-detail');
  const first = detail.locator('tbody tr').first();
  const action = byId('cron-exec-detail-open-session');
  const badge = byId('cron-exec-detail-permission-denied');
  await badge.waitFor();
  await scroll.evaluate(async (node) => {
    await node.ownerDocument.fonts.ready;
    await new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)));
  });
  const bounds = await scroll.evaluate(node => {
    const header = node.previousElementSibling.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return { header: header.top, top: Math.max(header.bottom, rect.top), bottom: Math.min(rect.bottom, globalThis.innerHeight), scroll: node.scrollTop };
  });
  console.log(width, latest.session_id, bounds);
  assert.equal(bounds.header, 0);
  assert(bounds.scroll > 0);
  assert(await first.evaluate(row => row.classList.contains('bg-zinc-800/80')), 'latest run selected');

  async function visible(locator, name) {
    assert(await locator.isVisible(), name);
    const box = await locator.boundingBox();
    console.log(name, box);
    assert(box.y >= bounds.top && box.y + box.height <= bounds.bottom, name + ' outside page scroller');
    assert(box.x >= 0 && box.x + box.width <= width, name + ' outside window');
    assert(await locator.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      return [rect.left + 2, rect.left + rect.width / 2, rect.right - 2]
        .every(x => node.contains(node.ownerDocument.elementFromPoint(x, y)));
    }), name + ' clipped or covered');
  }
  async function capture(kind) {
    await visible(action, 'open session');
    await visible(badge, await badge.innerText());
    if (output) await page.screenshot({ path: path.join(output, `${width}-${kind}.png`) });
  }
  const row = await first.boundingBox();
  assert(row && row.y >= bounds.top && row.y + row.height <= bounds.bottom, 'selected row outside page scroller');
  await visible(first.locator('td').first(), 'selected row status');
  await capture('window');
  const advanced = byId('cron-detail-advanced');
  await advanced.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await advanced.locator('summary').click();
  const cards = advanced.locator(':scope > div > div');
  assert.equal(await cards.count(), 5);
  for (const card of await cards.all()) await visible(card, 'advanced card');
  await capture('advanced');
  const runs = byId('cron-center-tab-runs');
  await runs.click();
  await byId('cron-runs-workbench').waitFor();
  assert.equal(await runs.getAttribute('aria-selected'), 'true');
  console.log('PASS', state.language, width, 'selected row, session action, badge, five cards, runs tab');
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const [width, height] of [[1280, 720], [1440, 900]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.addInitScript(token => Object.defineProperty(globalThis, '__CODE_AGENT_TOKEN__', { value: token, writable: false }), state.token);
    await check(page, width);
    await page.close();
  }
} finally {
  await browser.close();
}
