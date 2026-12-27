import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { desktopDemoRoutes as routes } from '../../../src/host/ipc/workspaceDesktopDemo.ipc';
import { demoRoutes } from '../../../src/host/ipc/workspaceDemo.ipc';
import { confirmSkillDraft, getSkillDraftsDir } from '../../../src/host/services/skills/skillDraftQueue';
import { releaseCuaLock, tryAcquireCuaLock } from '../../../src/host/mcp/cuaSessionLock';
import type { DesktopSnapshot, DesktopState } from '../../../src/shared/contract/desktopDemo';
import type { DemoDraft } from '../../../src/shared/contract/demoDraft';
import { DEMO_OBSERVATION } from '../../../src/shared/constants/timeouts';
import EB1 from './desktopDemo/EB1.json';
import EB2 from './desktopDemo/EB2.json';

// Exercise the real authenticated client on every OS. Only the transport
// boundary and the platform argument are substituted.
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async original => {
  const lib = await original<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>();
  return { ...lib, resolveShellBridgeClientFromEnv: () => lib.resolveShellBridgeClientFromEnv({
    CODE_AGENT_ENV_ASSIST_BRIDGE_URL: 'http://127.0.0.1:4567',
    CODE_AGENT_ENV_ASSIST_BRIDGE_TOKEN: 'fixture',
  }, 'darwin') };
});

const windowId = randomUUID();
const session = { conversationId: 'reports' };
const windows = [{ title: 'Book', fileName: '季度销售.xlsx', windowId },
  { disabled: 'wps' }, { disabled: 'numbers' }, { title: 'Book2', disabled: 'xlsx' }];
let trusted = false;
let expired = false;
let root: string;
let current: DesktopSnapshot;
let reply: unknown;
type EndCommand = { op: 'stop' | 'expire'; recordingId: string };
let dispatchEnd: ((command: EndCommand) => DesktopSnapshot | { waiting: true }) | undefined;
const requests: string[] = [];
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'excel-demo-'));
  vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', join(root, 'desktop.lock'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', root);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push(path);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture');
    const args = JSON.parse(String(init.body));
    switch (path) {
      case '/v1/demo/available': return Response.json({ available: true });
      case '/v1/passive/accessibility': return Response.json({ trusted });
      case '/v1/guide/show':
        expect(args).toEqual({ pane: 'accessibility' });
        return Response.json({ opened: true });
      case '/v1/demo/list': reply = { windows }; break;
      case '/v1/demo/start':
        current = { state: 'recording', reason: '', steps: [], recordingId: args.recordingId };
        reply = current;
        break;
      case '/v1/demo/read': reply = expired ? { error: 'DEMO_EXPIRED' } : current; break;
      case '/v1/demo/resume': reply = current = { ...current, state: 'recording', reason: '' }; break;
      case '/v1/demo/stop':
      case '/v1/demo/expire': {
        const op = path === '/v1/demo/expire' ? 'expire' : 'stop';
        if (dispatchEnd) reply = dispatchEnd({ ...args, op });
        else reply = current = { ...current, state: 'stopped', reason: op === 'expire' ? 'time-limit' : 'done' };
        break;
      }
      case '/v1/demo/discard': reply = current = { ...current, state: 'stopped', steps: [], reason: 'discarded' }; break;
      case '/v1/demo/result': return Response.json(reply);
      default: throw new Error(path);
    }
    return Response.json({ ticket: randomUUID() });
  });
});
afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function start() {
  trusted = true;
  await routes.desktopList({}, session);
  const view = await routes.desktopStart({}, { ...session, windowId }) as DesktopSnapshot;
  expect(view.state).toBe('recording');
  return { ...session, recordingId: view.recordingId };
}

it('checks the shell, guides the user to grant Neo access and refreshes disabled choices', async () => {
  expect(await routes.desktopAvailable()).toBe(true);
  expect(await routes.desktopList({}, session)).toEqual({ trusted: false, windows: [] });
  expect(requests).not.toContain('/v1/demo/list');
  expect(await routes.desktopAllow({}, session)).toBe(true);
  trusted = true;
  expect(await routes.desktopList({}, session)).toEqual({ trusted: true, windows });
  await expect(routes.desktopStart({}, { ...session, windowId: 'other' })).rejects.toThrow('DEMO_WINDOW');
});

it('refuses contention, survives chat finalization, renews, times out and releases', async () => {
  trusted = true;
  await routes.desktopList({}, session);
  await tryAcquireCuaLock('other');
  await expect(routes.desktopStart({}, { ...session, windowId })).rejects.toThrow('DEMO_BUSY');
  await releaseCuaLock('other');
  const key = await start();
  await expect(routes.desktopStart({}, { ...session, windowId })).rejects.toThrow('DEMO_BUSY');
  expect(await releaseCuaLock(session.conversationId)).toBe(false);
  expect((await tryAcquireCuaLock('other')).kind).toBe('blocked');
  const before = JSON.parse(await readFile(join(root, 'desktop.lock'), 'utf8'));
  vi.useFakeTimers();
  try {
    // The first heartbeat was already scheduled on real time. Resume
    // reschedules it on this clock; advance wall time past a renewal.
    vi.setSystemTime(Date.now() + DEMO_OBSERVATION.hostSilenceMs + 1);
    const resume = routes.desktopResume({}, key);
    await vi.waitFor(async () => {
      expect(JSON.parse(await readFile(join(root, 'desktop.lock'), 'utf8')).lastUsedAt).toBeGreaterThan(before.acquiredAt);
    });
    await vi.advanceTimersByTimeAsync(DEMO_OBSERVATION.refreshMs);
    await resume;
    vi.setSystemTime(Date.now() + DEMO_OBSERVATION.limitMs);
    await vi.advanceTimersByTimeAsync(2 * DEMO_OBSERVATION.refreshMs);
    vi.useRealTimers();
    await vi.waitFor(async () => {
      expect(await routes.desktopState({}, session)).toMatchObject({ state: 'stopped', reason: 'time-limit' });
    });
    expect(requests).toContain('/v1/demo/expire');
    expect(current.reason).toBe('time-limit');
    expect((await tryAcquireCuaLock('other')).kind).toBe('acquired');
    await releaseCuaLock('other');
    await routes.desktopDiscard({}, key);
  } finally { vi.useRealTimers(); }
});

it('isolates sessions and discards all steps', async () => {
  const key = await start();
  current.steps = [{ kind: 'sheet', sheet: '汇总' }];
  expect(await routes.desktopState({}, { conversationId: 'another' })).toEqual({ state: 'idle' });
  expect(await routes.desktopDiscard({}, key)).toEqual({ state: 'idle' });
  expect(current.steps).toEqual([]);
  expect(await releaseCuaLock(session.conversationId)).toBe(false);
});

it('releases the desktop lock if the shell never returns the expiry result', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const key = await start();
  try {
    dispatchEnd = () => {
      vi.setSystemTime(Date.now() + DEMO_OBSERVATION.commandMs);
      return { waiting: true };
    };
    vi.setSystemTime(Date.now() + DEMO_OBSERVATION.limitMs);
    await vi.waitFor(async () => {
      expect(await routes.desktopState({}, session)).toEqual({ state: 'idle' });
      await expect(readFile(join(root, 'desktop.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    }, { timeout: 3000 });
    expect(requests.slice(-3)).toEqual(['/v1/demo/expire', '/v1/demo/result', '/v1/demo/discard']);
    await expect(routes.desktopSynthesize({}, key)).rejects.toThrow('DEMO_STOPPED_REQUIRED');
  } finally {
    dispatchEnd = undefined;
    vi.useRealTimers();
    await routes.desktopDiscard({}, key).catch(() => undefined);
  }
});

it('forgets previously polled steps and releases the lock on shell expiry', async () => {
  const key = await start();
  current.steps = [{ kind: 'sheet', sheet: '汇总' }];
  await vi.waitFor(async () => expect(await routes.desktopState({}, session)).toMatchObject({ steps: current.steps }),
    { timeout: 3000 });
  expired = true;
  try {
    await vi.waitFor(async () => {
      expect(await routes.desktopState({}, session)).toEqual({ state: 'idle' });
      // finish clears the session before the asynchronous lock removal completes.
      await expect(readFile(join(root, 'desktop.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    }, { timeout: 2000 });
    await expect(routes.desktopSynthesize({}, key)).rejects.toThrow('DEMO_STOPPED_REQUIRED');
    expect((await tryAcquireCuaLock('other')).kind).toBe('acquired');
  } finally {
    expired = false;
    await releaseCuaLock('other');
    await routes.desktopDiscard({}, key).catch(() => undefined);
  }
});

if (process.platform === 'darwin') {
  const replay = (events: unknown[]) => JSON.parse(execFileSync(join(root, 'replay'), {
    input: JSON.stringify(events), encoding: 'utf8',
  })) as DesktopSnapshot & { detached: boolean; unfinished: boolean; displayReason: string; reply: DesktopSnapshot | null };
  beforeAll(() => {
    execFileSync('clang', ['-fobjc-arc', '-framework', 'Cocoa', '-framework', 'ApplicationServices',
      'tests/unit/ipc/desktopDemo/replay.m', '-o', join(root, 'replay')]);
  }, 30_000);

  it.each([
    ['host expires first', 'host', 'time-limit'],
    ['shell expires first', 'shell', 'time-limit'],
    ['Done in Neo just before the limit', 'card', 'done'],
    ['Done on the strip before the expiry poll', 'strip', 'done'],
  ] as const)('agrees with the native strip when %s', async (_, first, reason) => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    const key = await start();
    let shell: ReturnType<typeof replay> | undefined;
    try {
      dispatchEnd = command => {
        const strip = first === 'strip'
          ? [{ op: 'stop', recordingId: key.recordingId, remainingMs: 1 }] : [];
        shell = replay([...strip, { ...command, remainingMs: first === 'shell' ? 0 : 1 }]);
        if (!shell.reply) throw new Error('Missing native reply');
        return shell.reply;
      };
      const manual = first === 'card';
      vi.setSystemTime(now + DEMO_OBSERVATION.limitMs - (manual ? 1 : 0));
      if (manual) await routes.desktopFinish({}, key);
      await vi.waitFor(async () => {
        expect(await routes.desktopState({}, session)).toMatchObject({ state: 'stopped' });
      }, { timeout: 3000 });
      expect(shell).toMatchObject({ state: 'stopped', detached: true, reason, displayReason: reason });
      expect(await routes.desktopState({}, session)).toMatchObject({ reason, remainingMs: 0 });
    } finally {
      dispatchEnd = undefined;
      vi.useRealTimers();
      await routes.desktopDiscard({}, key);
    }
  });

  it.each([['EB1', EB1], ['EB2', EB2]] as const)('%s goes through the native reducer, IPC and the real draft queue', async (_, events) => {
    const key = await start();
    current = { ...current, ...replay([...events]) };
    const result = await routes.desktopFinish({}, key) as DesktopState;
    expect(result).toMatchObject({ state: 'stopped', steps: [
      { kind: 'cell', address: 'E2', sheet: '销售明细', value: '85' },
      { kind: 'sheet', sheet: '汇总' }, { kind: 'sheet', sheet: '销售明细' },
      { kind: 'copy', fileName: '季度销售-副本.xlsx' },
    ] });
    const input = { ...key, language: 'en' };
    const { draft } = await routes.desktopSynthesize({}, input) as { draft: DemoDraft };
    expect(draft.steps[0].value?.source).toBeNull();
    expect(draft.steps[0].cells.action).toEqual({ origin: 'inferred', text: 'Fill in E2 on sheet 销售明细' });
    expect(draft.success).toContain('季度销售-副本.xlsx');
    draft.steps[0].value!.source = 'fixed';
    draft.steps[0].cells.after.text = 'Check total';
    draft.steps.splice(1, 1);
    const { draftId } = await routes.desktopSave({}, { ...input, draft }) as { draftId: string };
    const context = { getUserBrowserLinks: () => { throw new Error('web invoked'); } };
    const read = await demoRoutes.demoRead(context, { ...session, draftId });
    expect(read.draft.desktopSource).toEqual({ appId: 'com.microsoft.Excel', fileName: '季度销售.xlsx' });
    expect(read.draft.steps).toHaveLength(3);
    expect(read.draft.steps[0].cells.after).toEqual({ text: 'Check total', origin: 'edited' });
    expect(read.draft.steps[0].value?.source).toBe('fixed');
    // Ready for a trial: the texts are chosen and the copy is saved last. Enabling still needs the trial.
    expect(read.readiness).toEqual({ missing: [], trialReady: true });
    expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_TRIAL_REQUIRED' });
    expect(await readFile(join(getSkillDraftsDir(), draftId, 'steps.json'), 'utf8')).not.toContain('file://');
  });

  it.each([
    ['left-window', { otherWindow: true, node: {}, event: 'AXFocusedWindowChanged' }],
    ['left-app', { otherApp: true, node: {}, event: 'check' }],
    ['closed', { node: { AXRole: 'AXWindow' }, event: 'AXUIElementDestroyed' }],
    ['time-limit', { elapsed: true }],
  ] as const)('retains prior steps and ignores later input after %s', async (reason, stop) => {
    const key = await start();
    const end = replay([...EB1, stop, ...EB2]);
    expect(end).toMatchObject({ state: 'stopped', reason, detached: true });
    expect(end.steps).toHaveLength(4);
    current = { ...current, ...end };
    await vi.waitFor(async () => {
      expect(await routes.desktopState({}, session)).toMatchObject({ state: 'stopped', reason, steps: end.steps });
    }, { timeout: 3000 });
    await routes.desktopDiscard({}, key);
  });

  const edit = EB1.slice(0, EB1.findIndex(row => row.node.AXValue === '85') + 1);
  it('detaches on a secure field before classifying a foreign panel and wipes the pending edit', async () => {
    const key = await start();
    const paused = replay([...edit, { event: 'AXFocusedUIElementChanged', foreign: true,
      node: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' } }]);
    expect(paused).toMatchObject({ state: 'paused', reason: 'sensitive-input', detached: true, steps: [] });
    expect(paused.unfinished).toBeFalsy();
    current = { ...current, ...paused };
    await vi.waitFor(async () => expect(await routes.desktopState({}, session)).toMatchObject({ state: 'paused' }), { timeout: 3000 });
    expect(await routes.desktopResume({}, key)).toMatchObject({ state: 'recording' });
    await routes.desktopDiscard({}, key);
  });
  it('drops an unconfirmed edit on Esc, rejects unknown panels, changed documents and silence', () => {
    const esc = { event: 'AXValueChanged', node: { AXRole: 'AXTextField', AXValue: 'E2' } };
    expect(replay(edit).unfinished).toBeTruthy();
    expect(replay([...edit, esc]).steps).toEqual([]);
    expect(replay([...edit, { event: 'AXSheetCreated', node: { AXRole: 'AXSheet' } }]).reason).toBe('left-window');
    expect(replay([...edit, { event: 'AXSheetCreated', foreign: true,
      node: { AXRole: 'AXSheet', AXIdentifier: 'save-panel' } }]).reason).toBe('left-window');
    expect(replay([...edit, { ...esc, copy: 'other.xlsx' }]).reason).toBe('changed-file');
    expect(replay([...EB1, { silence: true }])).toMatchObject({ detached: true, reason: 'host-lost', steps: [] });
  });

  const layout = { event: 'AXFocusedUIElementChanged', node: EB1[0].node };
  const editor = { event: 'AXValueChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '85' } };
  const move = { event: 'AXValueChanged', node: { AXRole: 'AXTextField', AXValue: 'A2' } };
  const initial = { ...EB1[0], selection: 'A1' };
  const panel = { event: 'AXSheetCreated', node: { AXRole: 'AXSheet', AXIdentifier: 'save-panel' } };
  const copy = { ...layout, copy: 'quarter.xlsx' };
  const cell = { kind: 'cell', address: 'A1', value: '85', sheet: '销售明细' };
  it('seeds the active address at start and after resetting for resume', () => {
    for (const resume of [false, true]) {
      expect(replay([{ ...initial, resume }, editor, layout, move]).steps).toEqual([cell]);
    }
    expect(replay([layout, editor, layout, move]).steps).toEqual([]);
  });
  it('reads the same selection again when the active sheet changes', () => {
    const tab = { event: layout.event, node: { AXRole: 'AXButton', AXIdentifier: '汇总' } };
    const next = { event: layout.event, node: { AXRole: 'AXLayoutArea', AXDescription: '表格，汇总，2' } };
    expect(replay([initial, tab, next, editor, next, move]).steps).toEqual([
      { kind: 'sheet', sheet: '汇总' }, { ...cell, sheet: '汇总' },
    ]);
  });
  it('keeps a nested replacement confirmation inside the save panel', () => {
    const nested = { event: panel.event, node: { AXRole: 'AXSheet' }, nested: true };
    expect(replay([panel, nested, copy]).steps).toEqual([{ kind: 'copy', fileName: copy.copy }]);
    const dialog = { ...nested, node: { AXRole: 'AXWindow', AXSubrole: 'AXDialog' } };
    expect(replay([panel, dialog, copy]).steps).toEqual([{ kind: 'copy', fileName: copy.copy }]);
    expect(replay([{ ...dialog, nested: false }]).reason).toBe('left-window');
    expect(replay([nested, { ...copy, copy: 'second.xlsx' }, copy]).reason).toBe('changed-file');
  });
  it('keeps a slow save bound but clears the save signal on editing', () => {
    expect(replay([panel, layout, { ...copy, wait: 2.5 }]).steps).toEqual([{ kind: 'copy', fileName: copy.copy }]);
    expect(replay([panel, editor, copy]).reason).toBe('changed-file');
  });
  it.each([{ appFailure: 'AXFocusedWindow' }, { fileFailure: 'AXDocument' }, { appFailure: 'AXFocusedUIElement' }])(
    'skips a transient read failure and bounds repeated failures %o', failure => {
      const busy = { ...editor, ...failure };
      expect(replay([initial, busy, layout, move])).toMatchObject({ state: 'recording', steps: [] });
      expect(replay([initial, busy, { ...busy, wait: 6 }])).toMatchObject({ state: 'stopped', reason: 'interrupted' });
    });
  it('rejects input when the secure subrole cannot be read', () => {
    const unsafe = { ...editor, node: { ...editor.node, failure: 'AXSubrole' } };
    expect(replay([initial, { ...move, node: { ...move.node, AXValue: 'A1' } }, unsafe, layout, move]).steps).toEqual([]);
  });
}
