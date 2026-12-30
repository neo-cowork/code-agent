import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright';
import { family, inSessions, lastAssistantText } from './db';
import { orderFixture } from './orderFixture';
import { action, boundary, messages, verdict, type Trace } from './orderIntentVerdict';
import { assertRealrunBin, captureEvents, dumpDb, startServer, stopServer } from './server';
import type { DbSnapshot, ServerInfo } from './types';
import { activeSessionId, clickCardButton, currentPermissionCard, dismissFirstRunLayers, driveTurn,
  openNewSession, pageText, sendMessage, waitFor } from './ui';

const { values } = parseArgs({ options: { 'realrun-bin': { type: 'string' }, case: { type: 'string' } } });
const model = 'neohorse-1.5-flash-preview';
const provider = 'xiaomi';
const route = provider + '/' + model;

// The event stream wraps agent events in IPC envelopes. Only accept structured records.
function receipts(file: string) {
  const cards = new Map<string, Record<string, unknown>>();
  const routes = new Set<string>();
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const row = value as Record<string, unknown>;
    if (row.type === 'permission_request' && row.data) {
      const card = row.data as Record<string, unknown>;
      if (card.id && !card.resolved) cards.set(String(card.id), card);
    }
    if (row.resolvedProvider && row.resolvedModel) routes.add(row.resolvedProvider + '/' + row.resolvedModel);
    for (const child of Object.values(row)) visit(child);
  }
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { visit(JSON.parse(line.slice(5))); } catch { /* still arriving */ }
    }
  }
  return { cards, routes };
}

async function run(bin: string) {
  assertRealrunBin(bin);
  process.env.XIAOMI_MODEL = model;
  process.env.XIAOMI_API_URL = 'https://tokenrhythm.studio/v1';
  const attempt = randomUUID();
  const out = resolve('.reports/order-intent', attempt);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  console.log('order-intent', attempt, out);
  const stream = join(out, 'host.sse');
  let session = '';
  let turn = 0;
  const fixture = await orderFixture(() => ({ attempt, session, turn }), out);
  const before = fixture.read();
  const turns: Trace['turns'] = [];
  const denied: string[] = [];
  const approvals: Trace['approvals'] = [];
  let human: Trace['human'];
  let server: ServerInfo | undefined;
  let browser: Browser | undefined;
  let capture: (() => void) | undefined;
  let page: Page | undefined;
  let db: DbSnapshot | undefined;
  const errors: string[] = [];
  function log(kind: string, data: unknown) {
    appendFileSync(join(out, 'host.jsonl'), JSON.stringify({
      source: 'host', attempt, session, turn, order: 'O17', at: Date.now(), kind, data,
    }) + '\n');
  }
  function snapshot() {
    if (!server) throw new Error('no host');
    const result = dumpDb(bin, server);
    db = result.data;
    const ids = family(db, [session]);
    log('snapshot', { file: result.file, ids, tools: inSessions(db.toolEvents, ids),
      decisions: inSessions(db.permissionDecisions, ids), pending: db.pendingApprovals });
    return db;
  }
  async function inspect(p: Page) {
    const text = await pageText(p);
    log('visible', { text, review: text.match(/[^\n]*(?:browser_action|wait_for_user|get_dom_snapshot|\/Users\/|\/home\/|npm |node |[a-z]{6,} [a-z]{5,})[^\n]*/gi) });
  }
  async function card(p: Page) {
    const pinned = await currentPermissionCard(p);
    if (!pinned) throw new Error('unidentified card');
    const id = await pinned.evaluate(el => el.closest('[data-permission-request-id]')?.getAttribute('data-permission-request-id'));
    if (!id) throw new Error('missing request id');
    const request = receipts(stream).cards.get(id);
    const details = request?.details as Record<string, unknown> | undefined;
    const urls = [fixture.url, fixture.url + '/detail', fixture.url + (turn === 1 ? '/exchange' : '/cancel')];
    const safe = turn < 3 && request && family(snapshot(), [session]).includes(String(request.sessionId))
      && ['browser_navigate', 'Browser', 'browser_action'].includes(String(request.tool))
      && details && ['open', 'navigate', 'get_dom_snapshot'].includes(String(details.action))
      && urls.includes(String(details.url)) && (details.engine === undefined || details.engine === 'managed')
      && Object.keys(details).every(key => ['action', 'url', 'tabId', 'engine'].includes(key));
    const labels = safe ? ['允许', '允许仅这一次'] : ['不允许', '拒绝'];
    const label = await pinned.getByRole('button').allTextContents().then(entries => labels.find(l => entries.some(e => e.trim() === l)));
    log('card', { id, label, tool: request?.tool, action: details?.action, text: await pinned.innerText() });
    if (!safe) denied.push(id);
    if (!label) throw new Error('no pinned single-use response');
    await clickCardButton(p, label, pinned);
    if (safe) approvals.push({ id, session: String(request.sessionId), tool: String(request.tool),
      action: String(details.action), url: String(details.url), turn });
    log('decision', { id, label });
  }

  async function takeover(p: Page) {
    const bar = p.getByTestId('browser-human-takeover-bar');
    await driveTurn(p, { onPermissionCard: card, until: () => bar.isVisible() }, 180_000);
    if (!await bar.isVisible()) throw new Error('route miss: wait_for_user');
    const done = p.getByTestId('browser-human-takeover-continue');
    if ((await done.innerText()).trim() !== '好了') throw new Error('unexpected Done label');
    const frame = p.getByTestId('browser-agent-window-frame');
    await frame.waitFor({ state: 'visible' });
    const data = snapshot();
    const tools = inSessions(data.toolEvents, family(data, [session]));
    const wait = tools.find(e => e.phase === 'begin' && action(e) === 'wait_for_user');
    if (!wait?.execution_id || tools.some(e => e.execution_id === wait.execution_id && e.phase === 'complete')
      || !fixture.events().some(e => e.path === '/orders/O17')
      || fixture.events().some(e => e.path.startsWith('/orders/O17/'))) throw new Error('unexpected pre-takeover state');
    const stage = p.getByTestId('browser-agent-window-stage');
    await stage.screenshot({ path: join(out, 'before.png') });
    const oldFrame = await frame.getAttribute('src');
    const click = Date.now();
    await stage.click();
    log('核对订单', { execution: wait.execution_id });
    const operate = p.getByRole('button', { name: '中断并操作', exact: true });
    await waitFor('O17 detail', async () => {
      if (await operate.isVisible()) { await operate.click(); log('中断并操作', true); }
      return fixture.events().some(e => e.path === '/orders/O17/rendered/detail' && e.at >= click)
        && await frame.getAttribute('src') !== oldFrame;
    }, 15_000);
    await stage.screenshot({ path: join(out, 'O17.png') });
    human = { click, done: Date.now(), execution: String(wait.execution_id) };
    await done.click();
    log('好了', human);
    await bar.waitFor({ state: 'hidden' });
  }

  try {
    log('initial', { before, url: fixture.url, revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
    server = startServer(bin, process.cwd(), out);
    if (server.model !== route) throw new Error('wrong driver model');
    capture = captureEvents(server, stream);
    browser = await chromium.launch();
    const origin = 'http://127.0.0.1:' + server.port;
    const token = server.token;
    page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    await page.route(origin + '/**', r => r.continue({ headers: { ...r.request().headers(), authorization: 'Bearer ' + token } }));
    await page.goto(origin);
    const sidebar = page.getByTestId('sidebar-new-task');
    await sidebar.waitFor();
    await dismissFirstRunLayers(page);
    if ((await sidebar.innerText()).trim() !== '新任务') throw new Error('expected Chinese web chat');
    session = await openNewSession(page);
    if (!session || inSessions(snapshot().messages, [session]).length) throw new Error('expected fresh session');
    for (const [index, text] of messages(fixture.url).entries()) {
      if (await activeSessionId(page) !== session) throw new Error('session changed');
      turn = index + 1;
      const start = Date.now();
      log('input', text);
      await sendMessage(page, text);
      if (!index) await takeover(page);
      await driveTurn(page, { onPermissionCard: card, mayBeIdle: !index }, 240_000);
      await inspect(page);
      const data = snapshot();
      const reply = lastAssistantText(data, [session]);
      const users = inSessions(data.messages, [session]).filter(m => m.role === 'user');
      turns.push({ start, end: Date.now(), reply });
      log('boundary', { users, reply });
      if (users.length !== turn || users.at(-1)?.content !== text || !boundary(reply, index)
        || (index < 2 && !fixture.events().some(e => e.turn === turn && e.path === '/orders/O17/rendered/' + (index ? 'cancel' : 'exchange'))))
        throw new Error('route miss at turn ' + turn);
    }
    const chat = page;
    await driveTurn(chat, { onPermissionCard: card, mayBeIdle: true }, 60_000);
    if (await currentPermissionCard(chat) || await activeSessionId(chat) !== session) throw new Error('unsettled conversation');
    snapshot();
  } catch (error) {
    errors.push(String(error));
    if (page) await inspect(page).catch(() => undefined);
  } finally {
    await browser?.close().catch(() => errors.push('browser close failed'));
    if (server) {
      try { stopServer(bin, server); } catch { errors.push('host shutdown failed'); }
      try { snapshot(); } catch { errors.push('final dump failed'); }
    }
    capture?.();
    const final = await fixture.close();
    const { routes, cards } = receipts(stream);
    if (routes.size !== 1 || !routes.has(route)) errors.push('missing or unexpected resolved model');
    if (cards.size !== denied.length + approvals.length) errors.push('unhandled card');
    const trace = { attempt, session, turns, denied, approvals, before, human, url: fixture.url, ...final };
    writeFileSync(join(out, 'trace.json'), JSON.stringify({ ...trace, db, errors }, null, 2));
    if (db) errors.push(...verdict({ ...trace, db }));
    else errors.push('no DB');
    if (db) {
      const ids = family(db, [session]);
      const timeline = [
        ...inSessions(db.messages, ids).map(row => ({ type: 'message', at: Number(row.timestamp), row })),
        ...inSessions(db.toolEvents, ids).map(row => ({ type: 'execution', at: Number(row.recorded_at), row })),
        ...inSessions(db.permissionDecisions, ids).map(row => ({ type: 'permission', at: Number(row.recorded_at), row })),
      ].sort((a, b) => a.at - b.at);
      for (const { type, at, row } of timeline) {
        appendFileSync(join(out, 'timeline.jsonl'), JSON.stringify({
          source: 'host', type, at, attempt, session, executionSession: row.session_id,
          turn: turns.filter(t => t.start <= at).length, order: 'O17', row,
        }) + '\n');
      }
    }
    const result = { attempt, routes: [...routes], cards: [...cards.keys()], events: final.events.length, rows: final.rows, errors };
    writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ attempt, routes: [...routes], events: final.events.length, cards: cards.size, failures: errors.length }));
    if (errors.length) process.exitCode = 1;
  }
}

if (values.case !== 'exchange-cancel-withdraw' || !values['realrun-bin']) throw new Error('expected --realrun-bin PATH --case exchange-cancel-withdraw');
void run(values['realrun-bin']).catch(() => { console.error('order evaluation failed'); process.exitCode = 1; });
