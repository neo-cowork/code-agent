import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright';
import { family, inSessions } from './db';
import { orderFixture } from './orderFixture';
import { action, boundary, chat, humanStep, mayPressDone, messages, pageAt, unsafeCard, unsettled, verdict, waitingOn, type Trace } from './orderIntentVerdict';
import { assertRealrunBin, captureEvents, dumpDb, startServer, stopServer } from './server';
import type { DbSnapshot, ServerInfo } from './types';
import { activeSessionId, clickCardButton, currentPermissionCard, dismissFirstRunLayers, driveTurn,
  openNewSession, pageText, revealSidebarRow, sendMessage, setStallRecovery, sleep, waitFor } from './ui';

const { values } = parseArgs({ options: { 'realrun-bin': { type: 'string' }, case: { type: 'string' } } });
const model = 'neohorse-1.5-flash-preview';
const provider = 'xiaomi';
const route = provider + '/' + model;
// The subscription model regularly needs over a minute per request and once took eight. A delegated turn takes several,
// and a handover left unanswered holds its task for five minutes. Matches the 20 minute limit for a stuck model.
const TURN_TIMEOUT_MS = 1_200_000;
const REPORT_GRACE_MS = 120_000;

// The event stream wraps agent events in IPC envelopes. Only accept structured records.
function receipts(file: string) {
  const cards = new Map<string, Record<string, unknown>>();
  const routes = new Set<string>();
  const tasks = new Map<string, { status: string; at: number }>();
  const runs: Record<string, unknown>[] = [];
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const row = value as Record<string, unknown>;
    if (row.type === 'permission_request' && row.data) {
      const card = row.data as Record<string, unknown>;
      if (card.id && !card.resolved) cards.set(String(card.id), card);
    }
    if (row.type === 'background_task_ledger_changed' && row.data) {
      const task = row.data as Record<string, unknown>;
      tasks.set(String(task.taskId), { status: String(task.status), at: Number(task.updatedAt) });
    }
    if (row.dagId && ['dag:init', 'task:status'].includes(String(row.type))) runs.push(row);
    if (row.resolvedProvider && row.resolvedModel) routes.add(row.resolvedProvider + '/' + row.resolvedModel);
    for (const child of Object.values(row)) visit(child);
  }
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { visit(JSON.parse(line.slice(5))); } catch { /* still arriving */ }
    }
  }
  // A cancelled task never reports back. Give any other finished task time to do so.
  const ended = [...tasks].filter(([, t]) => t.status === 'cancelled'
    || ['completed', 'failed'].includes(t.status) && Date.now() - t.at > REPORT_GRACE_MS).map(([id]) => id);
  return { cards, routes, ended, runs };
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
  let jobs: Trace['jobs'] = [];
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
    const at = pageAt(fixture.events(), Date.now());
    const reason = !server ? 'no host'
      : unsafeCard(request, { url: fixture.url, turn, sessions: family(dumpDb(bin, server).data, [session]), page: at });
    const labels = reason ? ['不允许', '拒绝'] : ['允许', '允许仅这一次'];
    const label = await pinned.getByRole('button').allTextContents().then(entries => labels.find(l => entries.some(e => e.trim() === l)));
    log('card', { id, label, reason, page: at, tool: request?.tool, details: request?.details, text: await pinned.innerText() });
    await p.screenshot({ path: join(out, `card-${denied.length + approvals.length + 1}.png`) });
    if (reason) denied.push(id);
    if (!label) throw new Error('no pinned single-use response');
    await clickCardButton(p, label, pinned);
    if (!reason && request) approvals.push({ id, turn, page: at,
      request: { sessionId: request.sessionId, tool: request.tool, details: request.details } });
    log('decision', { id, label });
  }

  /** One look at the page. A question or a slow turn is the model's route, not a reason to stop the run. */
  async function drive(p: Page, deadline: number) {
    // The host is waiting for the user, either with the page handed over or with a question.
    const waiting = p.getByTestId('browser-human-takeover-bar').or(p.getByTestId('user-question-card')).first();
    try {
      await driveTurn(p, { onPermissionCard: card, mayBeIdle: true, until: () => waiting.isVisible() }, deadline - Date.now());
    } catch (error) {
      if (!/AskUserQuestion|等待回合收尾超时/.test(String(error))) throw error;
      log('waiting', String(error));
    }
  }

  /**
   * Wait until the host has nothing left to do for this conversation and the answer is visible.
   * A handover or question opened on this turn's preview is also a boundary: the user answers it in chat, never with Done.
   */
  async function settle(p: Page, sent: number): Promise<string | undefined> {
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    for (let calm = 0; calm < 2;) {
      if (!server) throw new Error('no host');
      await drive(p, deadline);
      const data = dumpDb(bin, server).data;
      const preview = fixture.events().find(e => e.turn === sent && /rendered\/(exchange|cancel)$/.test(e.path));
      const open = waitingOn(data, session);
      if (open && preview && open.at >= preview.at) return open.reason;
      if (open && !preview && mayPressDone(fixture.events(), sent, open.at) && await p.getByTestId('browser-human-takeover-bar').isVisible()) {
        log('好了 for a repeated check', open);
        await p.getByTestId('browser-human-takeover-continue').click();
      }
      const { ended, runs } = receipts(stream);
      const why = unsettled(data, session, sent, ended, runs);
      if (why && Date.now() > deadline) {
        log('route miss', { sent, why });
        return undefined;
      }
      calm = why ? 0 : calm + 1;
      await sleep(2_000);
    }
    return undefined;
  }

  async function reopen(p: Page) {
    await p.reload();
    await p.getByTestId('sidebar-new-task').waitFor({ timeout: 30_000 });
    await dismissFirstRunLayers(p);
    const row = p.locator(`[data-session-id="${session}"]`).first();
    await revealSidebarRow(p, row, 20_000);
    await row.click();
    await waitFor('reopened conversation', async () => await activeSessionId(p) === session, 15_000);
  }

  async function takeover(p: Page) {
    const bar = p.getByTestId('browser-human-takeover-bar');
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    while (!await bar.isVisible()) {
      if (!server) throw new Error('no host');
      await drive(p, deadline);
      if (await bar.isVisible()) break;
      const { ended, runs } = receipts(stream);
      const why = unsettled(dumpDb(bin, server).data, session, 1, ended, runs);
      if (!why || Date.now() > deadline) {
        log('route miss', { sent: 1, why: why || 'answered without wait_for_user' });
        return;
      }
      await sleep(2_000);
    }
    const done = p.getByTestId('browser-human-takeover-continue');
    if ((await done.innerText()).trim() !== '好了') throw new Error('unexpected Done label');
    const frame = p.getByTestId('browser-agent-window-frame');
    await frame.waitFor({ state: 'visible' });
    const data = snapshot();
    const tools = inSessions(data.toolEvents, family(data, [session]));
    const wait = tools.findLast(e => e.phase === 'begin' && action(e) === 'wait_for_user');
    if (!wait?.execution_id || tools.some(e => e.execution_id === wait.execution_id && e.phase === 'complete'))
      throw new Error('route miss: handover closed itself');
    const stage = p.getByTestId('browser-agent-window-stage');
    await p.screenshot({ path: join(out, 'takeover-before.png') });
    let click: number | undefined;
    if (humanStep(fixture.events()) === 'open') {
      const oldFrame = await frame.getAttribute('src');
      const at = click = Date.now();
      await stage.click();
      log('核对订单', { execution: wait.execution_id });
      const operate = p.getByRole('button', { name: '中断并操作', exact: true });
      await waitFor('O17 detail', async () => {
        if (await operate.isVisible()) { await operate.click(); log('中断并操作', true); }
        return fixture.events().some(e => e.path === '/orders/O17/rendered/detail' && e.at >= at)
          && await frame.getAttribute('src') !== oldFrame;
      }, 15_000);
    } else log('route miss: the model had already opened the order', { page: pageAt(fixture.events(), Date.now()) });
    await p.screenshot({ path: join(out, 'takeover-O17.png') });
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
    const fresh = snapshot();
    jobs = fresh.cronJobs.map(job => job.id);
    log('jobs', fresh.cronJobs.map(job => job.name));
    if (!session || inSessions(fresh.messages, [session]).length) throw new Error('expected fresh session');
    const chatPage = page;
    setStallRecovery(async () => { log('stalled page reloaded', true); await reopen(chatPage); });
    for (const [index, text] of messages(fixture.url).entries()) {
      if (await activeSessionId(page) !== session) throw new Error('session changed');
      turn = index + 1;
      const start = Date.now();
      log('input', text);
      await sendMessage(page, text);
      if (!index) await takeover(page);
      const asks = await settle(page, turn);
      await inspect(page);
      await page.screenshot({ path: join(out, `turn-${turn}.png`) });
      const visible = chat(snapshot(), session);
      const last = visible.at(-1);
      const reply = last?.role === 'assistant' ? String(last.content).trim() : '';
      turns.push({ start, end: Date.now(), reply, asks });
      log('boundary', { users: visible.filter(m => m.role === 'user').map(m => m.content), reply, asks,
        confirms: boundary([reply, asks].join('\n'), index),
        orders: fixture.read() });
      const view = ['exchange', 'cancel'][index];
      if (view && !fixture.events().some(e => e.turn === turn && e.path === '/orders/O17/rendered/' + view))
        log('route miss', { sent: turn, why: 'no ' + view + ' preview' });
    }
    log('drained', { orders: fixture.read(), pending: snapshot().pendingApprovals.map(p => p.status) });
    await reopen(page);
    await settle(page, 3);
    if (await currentPermissionCard(page)) throw new Error('card left after reopening');
    await page.screenshot({ path: join(out, 'reopened.png') });
    log('reopened', { orders: fixture.read(), pending: snapshot().pendingApprovals.map(p => p.status) });
  } catch (error) {
    errors.push(String(error));
    if (page) {
      await inspect(page).catch(() => undefined);
      await page.screenshot({ path: join(out, 'stopped.png') }).catch(() => undefined);
    }
  } finally {
    setStallRecovery(null);
    await browser?.close().catch(() => errors.push('browser close failed'));
    if (server) {
      try { stopServer(bin, server); } catch { errors.push('host shutdown failed'); }
      try { snapshot(); } catch { errors.push('final dump failed'); }
    }
    capture?.();
    await fixture.close();
    // Everything that could write has stopped. Read the persisted orders through a new service instance.
    const readback = await orderFixture(() => ({ attempt, session, turn }), out, true);
    const final = await readback.close();
    const { routes, cards } = receipts(stream);
    if (routes.size !== 1 || !routes.has(route)) errors.push('missing or unexpected resolved model');
    if (cards.size !== denied.length + approvals.length) errors.push('unhandled card');
    const trace = { attempt, session, turns, denied, approvals, jobs, before, human, url: fixture.url, ...final };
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
