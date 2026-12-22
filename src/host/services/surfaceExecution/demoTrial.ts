import { tmpdir } from 'node:os';
import type { DemoOutbound } from './demoOutbound';
import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import { basename, join, extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Browser, BrowserContext, Download, Page, Route } from 'playwright';
import { DEMO_TRIAL } from '../../../shared/constants/timeouts';
import type { DemoDraft, DemoRow, DemoTrial, TrialStep } from '../../../shared/contract/demoDraft';
import { createLogger } from '../infra/logger';
import { probeDemoTarget } from './demoTarget';

const logger = createLogger('DemoTrial');
const timeout = DEMO_TRIAL.responseMs;

export function lastWeek(date = new Date()) {
  const monday = new Date(date);
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7 - 7);
  return [0, 6].map(offset => {
    const date = new Date(monday);
    date.setDate(date.getDate() + offset);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map(n => String(n).padStart(2, '0')).join('-');
  });
}

async function fileRows(file: Download, dir: string, step: number) {
  const ext = extname(file.suggestedFilename()).toLowerCase();
  if (ext !== '.csv' && ext !== '.xlsx') return -1;
  const path = join(dir, String(step) + ext);
  await file.saveAs(path);
  const bytes = await readFile(path);
  if (ext === '.csv') {
    const papa = await import('papaparse');
    const { data, errors } = papa.default.parse<string[]>(bytes.toString('utf8'), {
      delimiter: ',', skipEmptyLines: 'greedy',
    });
    if (errors.length || data.some(row => row.length !== data[0].length)) return -1;
    return data.length - 1;
  }
  if (bytes.readUInt16LE() !== 0x4b50) return -1;
  const { read, utils } = await import('xlsx');
  const book = read(bytes, { type: 'buffer' });
  return utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, blankrows: false }).length - 1;
}

async function deliver(file: Download, dir: string, step: number, workspace: string, suffix?: string) {
  const original = file.suggestedFilename();
  const name = suffix ? original.slice(0, -extname(original).length) + ' ' + suffix + extname(original) : original;
  if (name !== basename(name) || /[\\:]/.test(name)) throw new Error('DEMO_FILE');
  const ext = extname(name);
  for (let i = 1; ; i++) {
    const target = i === 1 ? name : name.slice(0, -ext.length) + ' (' + i + ')' + ext;
    try {
      await copyFile(join(dir, String(step) + ext.toLowerCase()), join(workspace, target), constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

async function until(test: () => boolean | Promise<boolean>, gate?: DemoOutbound) {
  let end = Date.now() + timeout;
  do {
    const start = Date.now();
    const paused = gate?.waiting;
    await delay(DEMO_TRIAL.pollMs);
    if (paused || gate?.waiting) end += Date.now() - start;
    if (gate && !gate.active) return false;
    if (await test()) return true;
  } while (Date.now() < end);
  return false;
}

export function demoInputs(draft: DemoDraft, values: string[][], date?: Date) {
  const week = lastWeek(date);
  return draft.steps.map<string[]>(({ value }, i) => {
    if (!value) return [];
    if (value.source === 'ask') return values[i];
    if (value.source === 'lastWeek') return week.slice(0, value.type === 'period' ? 2 : 1);
    return value.fixed ?? (value.candidate === undefined ? [] : [value.candidate]);
  });
}

type RoutineSource = {
  browser: Browser;
  startUrl: string;
  storageState: Awaited<ReturnType<BrowserContext['storageState']>>;
};

export async function replayDemo(active: Page | RoutineSource, draft: DemoDraft, dir: string, values: string[][],
  current: () => boolean, progress: (step: number) => void, allowed: (url: string) => boolean, gate?: DemoOutbound): Promise<DemoTrial> {
  const result: DemoTrial = { passed: false, results: [], intercepted: 0 };
  const inputs = demoInputs(draft, values, gate?.routine?.date);
  if (draft.steps.some(({ kind, targets }, i) => kind === 'field' &&
      (!Array.isArray(inputs[i]) || inputs[i].length !== targets.length ||
       inputs[i].some(v => typeof v !== 'string' || !v.trim())))) return { ...result, error: 'DEMO_VALUES' };

  // Keep timers, connections, storage and popup lifetimes separate from the
  // user's tab. Never return a document that ran trial actions to live browsing.
  const tab = 'context' in active ? active : undefined;
  const browser = 'browser' in active ? active.browser : active.context().browser();
  const sample = new URL('startUrl' in active ? active.startUrl : active.url());
  const refused = { ...result, error: 'DEMO_UNSAFE' as const };
  if (!browser || !allowed(sample.href) || sample.username || sample.password || sample.origin !== draft.siteOrigin) return refused;
  gate?.bind(inputs);
  const viewport = tab?.viewportSize();
  const storageState = 'storageState' in active ? active.storageState : gate ? await active.context().storageState() : undefined;
  const context = await browser.newContext({
    storageState,
    serviceWorkers: 'block', acceptDownloads: true, viewport,
  });
  try {
    const page = await context.newPage();
    return await runSample(page, draft, dir, inputs, result, sample.href,
      gate ? current : () => current() && !!tab && !tab.isClosed() && tab.url() === sample.href, progress, tab, allowed, gate);
  } finally {
    // The context guard remains installed through destruction, even on failure.
    await context.close();
  }
}

async function runSample(page: Page, draft: DemoDraft, dir: string, inputs: string[][],
  result: DemoTrial, url: string, current: () => boolean, progress: (step: number) => void, active: Page | undefined, allowed: (url: string) => boolean, gate?: DemoOutbound) {
  const context = page.context();
  let unsafe = false;
  let closing = false;
  let pending = 0;
  let completed = 0;
  let navigations = 0;
  const downloads: Download[] = [];
  const download = (file: Download) => { downloads.push(file); };
  let click: string | undefined;
  const stop = () => { unsafe = true; gate?.cancel(); };
  const navigate = () => { navigations++; };
  const handleRequest = async (handler: Route) => {
    const req = handler.request();
    const method = req.method();
    const origin = new URL(req.url()).origin;
    if (gate && click && !['GET', 'HEAD'].includes(method)) {
      if (!current() || unsafe || req.frame().page() !== page || !allowed(req.url())) {
        stop();
        await handler.abort();
        return;
      }
      await gate.hold(handler, click);
      return;
    }
    if (['GET', 'HEAD'].includes(method) && origin === draft.siteOrigin && allowed(req.url())) {
      // A continued request's redirects bypass Playwright routing. Never follow
      // a redirect with the trial page's data outside this policy.
      try {
        const response = await handler.fetch({ maxRedirects: 0, timeout });
        try {
          if (response.status() < 300 || response.status() >= 400) {
            await handler.fulfill({ response });
            return;
          }
          if (gate?.routine && req.isNavigationRequest() && req.url() === url.split('#')[0]) gate.routine.login = true;
          stop();
        } finally {
          await response.dispose();
        }
      } catch {
        stop();
      }
    }
    result.intercepted++;
    logger.info(`intercepted method=${method} origin=${origin}`);
    await handler.abort();
  };
  const route = async (handler: Route) => {
    pending++;
    try {
      if (closing) return await handler.abort();
      await handleRequest(handler);
      completed++;
    } catch {
      stop();
      await Promise.resolve(handler.abort()).catch(() => undefined);
    } finally {
      pending--;
    }
  };
  function sameSample() {
    return !unsafe && current() && !page.isClosed() && new URL(page.url()).origin === draft.siteOrigin;
  }
  async function isolated() {
    return sameSample() && !await page.evaluate(() => !!navigator.serviceWorker?.controller);
  }
  // A DOM change or another response can race a slower fetch. Include routes
  // started during the browser check and fail closed on a stalled handler.
  async function settled() {
    if (!await isolated()) return false;
    if (pending && !await until(() => unsafe || pending === 0, gate)) return false;
    return pending === 0 && sameSample();
  }
  const folder = join(gate ? tmpdir() : dir, 'trial-' + crypto.randomUUID());
  async function run(row: DemoRow, step: number): Promise<TrialStep> {
    if (row.kind === 'download') {
      if (!await until(() => !!downloads.length || unsafe) || !downloads.length) return { step, verdict: 'noDownload' };
      const pageRows = await page.evaluate(() => Math.max(-1, ...Array.from(document.querySelectorAll('table'))
        .filter(t => t.getClientRects().length && getComputedStyle(t).visibility === 'visible')
        .map(table => Array.from(table.tBodies).flatMap(body => Array.from(body.rows))
          .filter(r => r.querySelector('td') && r.getClientRects().length && getComputedStyle(r).visibility === 'visible').length)));
      if (pageRows < 0) return { step, verdict: 'noTable' };
      const file = downloads.shift();
      if (!file) return { step, verdict: 'noDownload' };
      const count = await fileRows(file, folder, step).catch(() => -1);
      if (count < 0) return { step, verdict: 'badFile' };
      if (gate && count === pageRows && await gate.authorized() && current()) {
        const name = await deliver(file, folder, step, gate.workspace, gate.routine?.suffix);
        gate.routine?.files.push({ name, count });
      }
      return { step, pageRows, fileRows: count, verdict: count === pageRows ? 'ok' : 'mismatch' };
    }
    if (row.kind === 'navigation') {
      const target = row.targets[0];
      const ok = 'path' in target && await until(() => new URL(page.url()).pathname === target.path);
      if (ok) await page.waitForLoadState('domcontentloaded', { timeout });
      return { step, verdict: ok ? 'ok' : 'wrongPage' };
    }
    for (const [i, match] of row.targets.entries()) {
      if (!('role' in match) || !match.name || !await isolated()) return { step, verdict: 'unsafe' };
      const found = await page.evaluateHandle(probeDemoTarget, { match });
      const count = await found.evaluate(value => value?.count ?? 0);
      if (count !== 1) {
        await found.dispose();
        return { step, count, verdict: count ? 'ambiguous' : 'notFound' };
      }
      const handle = await found.evaluateHandle(value => {
        if (!value?.element) throw new Error('DEMO_UNAVAILABLE');
        return value.element;
      }).finally(() => found.dispose());
      try {
        if (!await isolated()) return { step, verdict: 'unsafe' };
        if (row.kind === 'field') {
          const text = inputs[step - 1][i];
          if (typeof text !== 'string') return { step, verdict: 'mismatch' };
          if (match.role === 'select') await handle.selectOption({ label: text }, { timeout });
          else await handle.fill(text, { timeout });
          const actual = await handle.evaluate(el => el instanceof HTMLSelectElement ?
            el.selectedOptions[0]?.text : (el as HTMLInputElement).value);
          if (actual !== text) return { step, verdict: 'mismatch' };
        } else {
          // Keep DOM contents in the page. Detect even a re-render of identical rows.
          const changes = await page.evaluateHandle(() => {
            let changed = false;
            const observer = new MutationObserver(() => { changed = true; });
            observer.observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
            return { changed: () => changed, stop: () => observer.disconnect() };
          });
          const before = completed;
          const nav = navigations;
          const files = downloads.length;
          try {
            click = row.cells.action.text;
            await handle.click({ timeout, noWaitAfter: !!gate });
            const responded = await until(async () => unsafe || completed > before || navigations > nav ||
              downloads.length > files || await changes.evaluate(watch => watch.changed()), gate);
            if (!responded) return { step, verdict: 'noResponse' };
          } finally {
            await changes.evaluate(watch => watch.stop()).catch(() => undefined);
            await changes.dispose();
          }
        }
      } finally {
        await handle.dispose();
      }
    }
    return { step, verdict: 'ok' };
  }

  const network = await context.newCDPSession(page);
  page.on('download', download).on('websocket', stop).on('framenavigated', navigate);
  context.on('page', stop).on('serviceworker', stop);
  try {
    // Page routing alone misses the initial navigation of a popup.
    await context.route('**/*', route);
    await context.routeWebSocket('**/*', socket => {
      stop();
      return socket.close();
    });
    await page.route('**/*', route);
    network.on('Network.webSocketCreated', stop);
    await network.send('Network.enable');
    await network.send('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] });
    if (!current() || (!gate && active && await active.evaluate(() => !!navigator.serviceWorker?.controller))) {
      return { ...result, error: 'DEMO_UNSAFE' as const };
    }
    if (gate && !await gate.authorized()) return result;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    if (!await settled()) return { ...result, error: 'DEMO_UNSAFE' as const };
    if (gate?.routine && (page.url() !== url || await page.locator('input[type=password]:visible').count())) {
      gate.routine.login = true;
      return result;
    }
    await mkdir(folder, { mode: 0o700 });
    for (const [index, row] of draft.steps.entries()) {
      const step = index + 1;
      if (gate && !await gate.authorized()) return result;
      progress(step);
      const blocked = result.intercepted;
      let outcome: TrialStep;
      try {
        outcome = await run(row, step);
      } catch {
        outcome = { step, verdict: 'failed' };
      }
      if (!await settled().catch(() => false)) outcome = { step, verdict: 'unsafe' };
      else if (gate && result.intercepted > blocked) outcome = { step, verdict: 'unsafe' };
      else if (row.kind === 'click' && outcome.verdict === 'ok' && result.intercepted > blocked) {
        outcome = { step, verdict: 'intercepted' };
      }
      click = undefined;
      result.results.push(outcome);
      logger.info(`step=${step} kind=${row.kind} verdict=${outcome.verdict} count=${outcome.count ?? '-'} page=${outcome.pageRows ?? '-'} file=${outcome.fileRows ?? '-'}`);
      if (outcome.verdict !== 'ok' && outcome.verdict !== 'intercepted') return result;
    }
    result.passed = true;
    return result;
  } finally {
    closing = true;
    if (gate) {
      await gate.drain();
      await rm(folder, { recursive: true, force: true });
    }
    page.off('download', download).off('websocket', stop).off('framenavigated', navigate);
    context.off('page', stop).off('serviceworker', stop);
    try {
      await page.unroute('**/*', route);
    } finally {
      await network.detach();
    }
  }
}
