// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import type { Route } from 'playwright';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import { demoRoutes } from '../../../../src/host/ipc/workspaceDemo.ipc';
import { confirmSkillDraft, getSkillDraftsDir } from '../../../../src/host/services/skills/skillDraftQueue';
import { DEMO_TRIAL } from '../../../../src/shared/constants/timeouts';
import type { DemoState } from '../../../../src/shared/contract/demoObservation';

const config = vi.hoisted(() => ({ root: '' }));
vi.mock('../../../../src/host/config/configPaths', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/host/config/configPaths')>(),
  getUserConfigDir: () => config.root,
  getSkillsDir: () => ({ user: { new: join(config.root, 'skills') } }),
}));

beforeEach(async () => {
  config.root = await mkdtemp(join(tmpdir(), 'trial-'));
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList);
});
afterEach(async () => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  await rm(config.root, { recursive: true, force: true });
});

function routeResponse(status: number) {
  return { status: () => status, dispose: vi.fn() };
}

async function setup(exportRole = 'button') {
  const conversationId = 'sample';
  const siteOrigin = 'https://example.org';
  const click = (name: string) => ({ kind: 'click' as const, role: name === 'Export' ? exportRole : 'button', region: 'main', name });
  const state: DemoState = { state: 'stopped', siteOrigin, recordingId: 'trial123', remainingMs: 0, reason: 'done',
    steps: [{ kind: 'field', name: 'Date', region: 'main', role: 'date', value: '2026-01-01' },
      click('Export'), { kind: 'download', name: 'report.csv' }, click('Send')] };
  const recording = { getUserBrowserLinks: () => ({ demo: () => state }) };
  const input = { conversationId, recordingId: state.recordingId, language: 'en' };
  const { draft } = await demoRoutes.demoSynthesize(recording, input);
  draft.steps[0].value!.source = 'lastWeek';
  draft.siteOrigin = 'https://other.example';
  const saved = await demoRoutes.demoSave(recording, { ...input, draft });
  expect(saved.draft.siteOrigin).toBe(siteOrigin);
  const draftId = saved.draftId!;
  const payload = { conversationId, draftId };
  document.body.innerHTML = '<main><button aria-label="Export">Export</button><input type="date" aria-label="Date"><button aria-label="Send">Send</button>' +
    '<table><tbody>' + '<tr><td>row</td></tr>'.repeat(9) + '</tbody></table></main>';
  if (exportRole !== 'button') document.querySelector('button')!.outerHTML =
    '<div role="tab" aria-label="Export">Export</div>';
  const network = Object.assign(new EventEmitter(), { send: vi.fn(), detach: vi.fn() });
  const context = Object.assign(new EventEmitter(), {
    newCDPSession: async () => network, route: vi.fn(), routeWebSocket: vi.fn(), close: vi.fn(),
  });
  const abort = vi.fn();
  const fulfill = vi.fn();
  const fallback = vi.fn();
  const fetchRequest = vi.fn(async () => routeResponse(302));
  let route: (r: Route) => Promise<void>;
  const settings = { rows: 9, origin: siteOrigin, socket: false, method: 'POST', destination: siteOrigin, allowed: true, mixed: false };
  const page = Object.assign(new EventEmitter(), {
    goto: vi.fn(), context: () => context, url: () => settings.origin + '/moved', isClosed: () => false,
    route: async (_: string, fn: typeof route) => { route = fn; }, unroute: vi.fn(),
    mouse: { wheel: vi.fn() },
    evaluate: (fn: () => unknown) => Promise.resolve(fn()),
    evaluateHandle: (fn: (arg: unknown) => unknown, arg: unknown) => {
      const result = fn(arg);
      return {
        dispose: vi.fn(), evaluate: async (f: typeof fn) => f(result),
        evaluateHandle: async (f: (r: unknown) => HTMLInputElement) => {
          const el = f(result);
          return {
            dispose: vi.fn(), fill: (v: string) => { el.value = v; },
            evaluate: (g: typeof fn) => g(el),
            click: async () => {
              if (settings.socket) page.emit('websocket');
              if (el.textContent === 'Export') page.emit('download', {
                suggestedFilename: () => 'report.csv',
                saveAs: (path: string) => writeFile(path, 'A,B\n' + '1,2\n'.repeat(settings.rows)),
              });
              else {
                // Browser click completion is independent of route settlement.
                const send = (method: string) => route({ request: () => ({ method: () => method,
                  isNavigationRequest: () => false, url: () => settings.destination + '/send' }),
                  abort, fulfill, fallback, fetch: fetchRequest, continue: fallback } as unknown as Route);
                void send(settings.method);
                if (settings.mixed) void send('GET');
              }
            },
          };
        },
      };
    },
  });
  const isolatedContext = Object.assign(context, { newPage: async () => page });
  const newContext = vi.fn(async () => isolatedContext);
  const active = Object.assign(new EventEmitter(), {
    url: page.url, mouse: page.mouse, isClosed: page.isClosed, evaluate: page.evaluate,
    viewportSize: () => null, context: () => Object.assign(new EventEmitter(), { browser: () => ({ newContext }) }),
  });
  const browser = { isUrlAllowed: () => settings.allowed, noteUserActivity: vi.fn(), getActiveTab: () => ({ id: 'tab', page: active }),
    onSessionChanged: () => () => undefined, getSessionState: () => ({ viewport: { width: 800, height: 600 } }) };
  const adapter = {
    execute: ({ executeProvider }: { executeProvider: (s: AbortSignal, b: typeof browser) => Promise<unknown> }) =>
      executeProvider(new AbortController().signal, browser),
  } as unknown as Pick<ManagedBrowserProviderAdapter, 'execute'>;
  const service = new UserBrowserLinkService(new RunRegistry(), { endRun: vi.fn(), snapshotConversation: vi.fn() }, adapter);
  const ctx = { getUserBrowserLinks: () => service };
  const run = () => demoRoutes.demoTrial(ctx, payload);
  expect((await run()).error).toBe('DEMO_NO_TAB');
  await service.dispatchUserInput({ conversationId, workspace: config.root, input: { kind: 'wheel', deltaX: 0, deltaY: 1 } });
  return { run, page, network, context, newContext, settings, abort, fulfill, fallback, fetchRequest, draftId, service, payload, ctx, draft: saved.draft,
    confirm: () => confirmSkillDraft(draftId), dir: join(getSkillDraftsDir(), draftId) };
}

it('resolves a moved control, compares fresh rows, intercepts POST and installs a restricted version', async () => {
  const { run, confirm, abort, fallback, page } = await setup();
  const result = await run();
  expect(result.passed).toBe(true);
  expect(result.results[2]).toMatchObject({ pageRows: 9, fileRows: 9 });
  expect(result.results[3].verdict).toBe('intercepted');
  expect(abort).toHaveBeenCalledOnce();
  expect(fallback).not.toHaveBeenCalled();
  expect(page.unroute).toHaveBeenCalledOnce();
  expect((await confirm()).success).toBe(true);
  const file = (name: string) => readFile(join(config.root, 'skills', 'browser-steps-trial123', name), 'utf8');
  expect(JSON.parse(await file('version.json'))).toMatchObject({ version: 1, revision: 1 });
  expect(JSON.parse(await file('steps.json')).steps).toHaveLength(4);
  expect(await file('SKILL.md')).toContain('disable-model-invocation: true');
  expect(await file('SKILL.md')).toContain('user-invocable: false');
});

it('matches recorded ARIA tabs and destroys all trial pages after both success and failure', async () => {
  const { run, context, newContext, settings, page } = await setup('tab');
  expect((await run()).passed).toBe(true);
  expect(newContext).toHaveBeenCalledWith(expect.objectContaining({ serviceWorkers: 'block' }));
  expect(context.route.mock.invocationCallOrder[0]).toBeLessThan(page.goto.mock.invocationCallOrder[0]);
  expect(context.routeWebSocket.mock.invocationCallOrder[0]).toBeLessThan(page.goto.mock.invocationCallOrder[0]);
  expect(context.close).toHaveBeenCalledOnce();
  settings.rows--;
  expect((await run()).passed).toBe(false);
  expect(context.close).toHaveBeenCalledTimes(2);
});

it.each(['GET', 'HEAD'])('blocks cross-origin %s data requests before delivery', async method => {
  const { run, settings, abort, fallback, fetchRequest } = await setup();
  settings.destination = 'https://receiver.example';
  settings.method = method;
  const result = await run();
  expect(abort).toHaveBeenCalledOnce();
  expect(fallback).not.toHaveBeenCalled();
  expect(fetchRequest).not.toHaveBeenCalled();
  expect(result.intercepted).toBe(1);
  expect(result.results.at(-1)?.verdict).toBe('intercepted');
});

it('stops instead of following an unchecked redirect', async () => {
  const { run, settings, abort, fetchRequest } = await setup();
  settings.method = 'GET';
  const result = await run();
  expect(fetchRequest).toHaveBeenCalledWith(expect.objectContaining({ maxRedirects: 0 }));
  expect(abort).toHaveBeenCalledOnce();
  expect(result.results.at(-1)?.verdict).toBe('unsafe');
});

it.each([
  { mode: 'redirect', mixed: false },
  { mode: 'failure', mixed: false },
  { mode: 'redirect', mixed: true },
])('rejects a late $mode on the last click (concurrent blocked POST: $mixed)', async ({ mode, mixed }) => {
  const { run, settings, fetchRequest, confirm, dir } = await setup();
  settings.mixed = mixed;
  if (!mixed) settings.method = 'GET';
  fetchRequest.mockImplementationOnce(async () => {
    await delay(DEMO_TRIAL.pollMs * 3);
    if (mode === 'failure') throw new Error('offline');
    return routeResponse(302);
  });
  const result = await run();
  expect(result.passed).toBe(false);
  expect(result.results.at(-1)?.verdict).toBe('unsafe');
  expect(JSON.parse(await readFile(join(dir, 'trial.json'), 'utf8')).passed).toBe(false);
  expect((await confirm()).error).toBe('DEMO_TRIAL_REQUIRED');
});

it('reports a blocked POST even alongside a successful GET', async () => {
  const { run, settings, fetchRequest, fulfill, abort } = await setup();
  settings.mixed = true;
  fetchRequest.mockResolvedValueOnce(routeResponse(200));
  const result = await run();
  expect(fulfill).toHaveBeenCalledOnce();
  expect(abort).toHaveBeenCalledOnce();
  expect(result.results.at(-1)?.verdict).toBe('intercepted');
  expect(result).toMatchObject({ passed: true, intercepted: 1 });
});

it('honors the managed browser policy before opening a sample', async () => {
  const { run, settings, page } = await setup();
  settings.allowed = false;
  expect((await run()).error).toBe('DEMO_UNSAFE');
  expect(page.goto).not.toHaveBeenCalled();
});

it('stops at duplicate export and invalidates an earlier pass', async () => {
  const { run, confirm, dir } = await setup();
  expect((await run()).passed).toBe(true);
  document.querySelector('main')!.insertAdjacentHTML('beforeend', '<button aria-label="Export">Export</button>');
  expect((await run()).results.at(-1)).toMatchObject({ step: 2, verdict: 'ambiguous', count: 2 });
  expect(JSON.parse(await readFile(join(dir, 'trial.json'), 'utf8')).passed).toBe(false);
  expect((await confirm()).error).toBe('DEMO_TRIAL_REQUIRED');
});

it('stops on a missing row and refuses wrong site, recording and lost isolation', async () => {
  const { settings, run, confirm, service, page, network } = await setup();
  settings.rows--;
  expect((await run()).results.at(-1)).toMatchObject({ verdict: 'mismatch', pageRows: 9, fileRows: 8 });
  expect((await confirm()).error).toBe('DEMO_TRIAL_REQUIRED');
  settings.socket = true;
  expect((await run()).results.at(-1)?.verdict).toBe('unsafe');
  expect(page.unroute).toHaveBeenCalledTimes(2);
  expect(network.detach).toHaveBeenCalledTimes(2);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  try {
    expect((await run()).error).toBe('DEMO_UNSAFE');
    expect(page.unroute).toHaveBeenCalledTimes(3);
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
  settings.origin = 'https://other.example';
  expect((await run()).error).toBe('DEMO_WRONG_SITE');
  service.demo('sample', 'start');
  expect((await run()).error).toBe('DEMO_RECORDING');
  service.demo('sample', 'discard');
});

it('rechecks disk readiness and binds confirmation to revision and exact bytes', async () => {
  const { draft, run, ctx, payload, confirm, dir } = await setup();
  expect((await run()).passed).toBe(true);
  const file = join(dir, 'steps.json');
  const raw = await readFile(file, 'utf8');
  await writeFile(file, raw + ' ');
  expect((await confirm()).error).toBe('DEMO_TRIAL_REQUIRED');
  draft.steps[0].value!.source = null;
  await demoRoutes.demoUpdate(ctx, { ...payload, draft });
  expect((await confirm()).error).toBe('DEMO_TRIAL_REQUIRED');
  expect((await run()).error).toBe('DEMO_NOT_READY');
});
