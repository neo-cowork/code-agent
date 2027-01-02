import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, writeFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, afterAll, beforeAll, expect, it, vi } from 'vitest';
import { desktopDemoRoutes as routes } from '../../../src/host/ipc/workspaceDesktopDemo.ipc';
import { demoRoutes } from '../../../src/host/ipc/workspaceDemo.ipc';
import { confirmSkillDraft, getSkillDraftsDir } from '../../../src/host/services/skills/skillDraftQueue';
import { releaseCuaLock, tryAcquireCuaLock } from '../../../src/host/mcp/cuaSessionLock';
import type { DesktopSnapshot, DesktopState, DesktopStep } from '../../../src/shared/contract/desktopDemo';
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
        current = { state: 'recording', reason: '', steps: [], gaps: [], recordingId: args.recordingId };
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
      case '/v1/demo/discard': reply = current = { ...current, state: 'stopped', steps: [], gaps: [], reason: 'discarded' }; break;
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

  const expectedThree: DesktopStep[] = [
    { kind: 'cell', sheet: '销售明细', address: 'E2', value: '85' },
    { kind: 'sheet', sheet: '汇总' },
    { kind: 'copy', fileName: '季度销售-副本.xlsx' },
  ];
  const gridSummary = { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXLayoutArea', AXDescription: 'Workbook area, 汇总, Sheet 2 of 2, Used range: A1 to B2' } };
  const gridDetail = { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXLayoutArea', AXDescription: 'Workbook area, 销售明细, Sheet 1 of 2, Used range: A1 to F13' } };
  const tabSummary = { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXButton', AXIdentifier: '汇总' } };
  const editE2 = { event: 'AXValueChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '85' } };
  const moveE2 = { event: 'AXValueChanged', node: { AXRole: 'AXTextField', AXValue: 'E2' } };
  const moveE3 = { event: 'AXValueChanged', node: { AXRole: 'AXTextField', AXValue: 'E3' } };
  const savedCopy = { ...gridSummary, copy: '季度销售-副本.xlsx' };

  it('records cell, sheet and copy when unrelated unreadable controls fire in between (role, subrole and selection)', () => {
    const unreadableRole = { event: 'AXValueChanged', node: { failure: 'AXRole' } };
    const missingRole = { event: 'AXValueChanged', node: {} };
    const unreadableSubrole = { event: 'AXValueChanged', node: { AXRole: 'AXGroup', failure: 'AXSubrole' } };
    const unrelatedTextArea = { event: 'AXValueChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'OtherControl', failure: 'AXSubrole' } };
    const unrelatedSearchField = { event: 'AXValueChanged', node: { AXRole: 'AXTextField', AXSubrole: 'AXSearchField', AXIdentifier: 'OtherControl', failure: 'AXIdentifier' } };
    const startWithUnreadableSibling = { ...initial, selection: 'E2', unreadableChild: { failure: 'AXRole' } };
    const result = replay([
      startWithUnreadableSibling,
      { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '8' } },
      editE2,
      unrelatedTextArea,
      unrelatedSearchField,
      unreadableRole,
      { ...unreadableSubrole, wait: 6 },
      missingRole,
      gridDetail,
      unreadableSubrole,
      moveE3,
      tabSummary,
      unreadableRole,
      unreadableSubrole,
      gridSummary,
      panel,
      savedCopy,
    ]);
    expect(result).toMatchObject({ state: 'recording', gaps: [], steps: expectedThree });
  });

  const committedE2 = [{ ...initial, selection: 'E2' }, editE2, gridDetail, moveE3];
  it('records cell, sheet and copy when switching sheets by keyboard shortcut, deduplicating repeated grid events', () => {
    const result = replay([...committedE2, gridSummary, gridSummary, gridSummary, panel, savedCopy]);
    expect(result).toMatchObject({ state: 'recording', gaps: [], steps: expectedThree });

    const thereAndBack = replay([{ ...initial, selection: 'E2' }, gridSummary, gridSummary, gridDetail, gridDetail]);
    expect(thereAndBack).toMatchObject({
      state: 'recording',
      gaps: [],
      steps: [{ kind: 'sheet', sheet: '汇总' }, { kind: 'sheet', sheet: '销售明细' }],
    });

    const keepSheetAcrossSave = replay([
      { ...initial, selection: 'E2' },
      panel,
      { ...gridDetail, copy: '季度销售-副本.xlsx' },
      gridDetail,
      gridSummary,
    ]);
    expect(keepSheetAcrossSave).toMatchObject({
      state: 'recording',
      gaps: [],
      steps: [{ kind: 'copy', fileName: '季度销售-副本.xlsx' }, { kind: 'sheet', sheet: '汇总' }],
    });
  });

  const detailButton = { AXRole: 'AXButton', AXIdentifier: '销售明细' };
  const unreadableButton = { ...tabSummary.node, failure: 'AXIdentifier' };
  const unresolved = { ...gridSummary, tabs: [detailButton, unreadableButton] };
  const retry = { ...gridSummary, tabs: [detailButton, tabSummary.node] };
  const stop = { op: 'stop', recordingId: 'fixture' };
  const incomplete = { gaps: ['unknown-sheet'], steps: [expectedThree[0], expectedThree[2]] };

  const cancelled = [{ ...initial, begin: true, selection: 'E2' }, editE2, gridDetail];
  const timeout = { event: 'check', wait: 0.6 };
  it.each([
    ['timer', [timeout], []],
    ['tab', [tabSummary, gridSummary], [expectedThree[1]]],
    ['shortcut', [{ ...gridSummary, selection: 'A1' }], [expectedThree[1]]],
    ['save', [panel, savedCopy], [expectedThree[2]]],
    ['stop', [], []],
  ] as const)('recognizes Esc without another Name Box notification before %s', (_, events, steps) => {
    expect(replay([...cancelled, ...events, stop]).reply).toMatchObject({ reason: 'done', steps, gaps: [] });
  });

  it('requires a verified return to the original cell to infer Esc', () => {
    const typing = [{ ...initial, selection: 'E2' }, editE2];
    for (const event of [gridSummary, tabSummary, { ...gridDetail, selection: 'E3' }]) {
      expect(replay([...typing, event, stop]).gaps).toEqual(['unfinished-entry']);
    }
    for (const change of [{ selection: 'E3' }, { boxFailure: 'AXSubrole' }, { boxFailure: 'AXValue' }]) {
      expect(replay([...cancelled, { ...timeout, ...change }, stop]).gaps).toEqual(['late-commit']);
    }
    expect(replay([...typing, { ...gridDetail, focus: editE2.node }, stop]).gaps).toEqual(['unfinished-entry']);
    expect(replay([...typing, { ...gridDetail, boxFailure: 'AXRole' }, gridSummary, stop]).gaps).toEqual(['unfinished-entry']);
    expect(replay([...cancelled, timeout, moveE3])).toMatchObject({ unfinished: false, steps: [], gaps: [] });
  });

  it.each([
    ['shortcut', []],
    ['tab', [{ ...tabSummary, node: unreadableButton }]],
  ] as const)('preserves an unresolved %s switch through save and stop', (_, events) => {
    const switched = [...committedE2, ...events, unresolved];
    const saved = [...switched, panel, savedCopy];
    expect(replay(saved)).toMatchObject({ state: 'recording', ...incomplete });
    expect(replay([...saved, stop]).reply).toMatchObject({ state: 'stopped', ...incomplete });
    expect(replay([...switched, stop]).reply).toMatchObject({ gaps: incomplete.gaps, steps: [expectedThree[0]] });
    expect(replay([...switched, retry, retry, panel, savedCopy, stop]).reply)
      .toMatchObject({ gaps: [], steps: expectedThree });
  });

  it.each([false, true])('tracks the first switch after an unidentified starting grid (resume=%s)', resume => {
    const begin = { ...initial, begin: true, resume, tabs: [{ ...detailButton, failure: 'AXIdentifier' }, tabSummary.node] };
    const startEvents = resume ? [gridSummary, begin] : [begin];
    const save = [panel, savedCopy, stop];
    for (const events of [[tabSummary, gridSummary], [gridSummary], [unresolved, retry, retry]]) {
      expect(replay([...startEvents, ...events, ...save]).reply).toMatchObject({ gaps: [], steps: expectedThree.slice(1) });
    }
    expect(replay([...startEvents, unresolved, ...save]).reply)
      .toMatchObject({ gaps: ['unknown-sheet'], steps: [expectedThree[2]] });
    for (const events of [[], [{ ...gridDetail, selection: 'E2' }]]) {
      expect(replay([...startEvents, ...events, ...save]).reply).toMatchObject({ gaps: [], steps: [expectedThree[2]] });
    }
  });

  it('keeps an unreadable grid description unresolved until a readable retry', () => {
    const busy = { ...gridSummary, node: { ...gridSummary.node, failure: 'AXDescription' } };
    expect(replay([...committedE2, busy, panel, savedCopy, stop]).reply).toMatchObject(incomplete);
    expect(replay([...committedE2, busy, retry, retry, panel, savedCopy, stop]).reply)
      .toMatchObject({ gaps: [], steps: expectedThree });
  });

  it('requires a matching retry and never uses the previous sheet for an unresolved grid', () => {
    const switched = [...committedE2, unresolved];
    expect(replay([...switched, gridDetail, panel, savedCopy, stop]).reply).toMatchObject(incomplete);
    const unverified = { ...gridSummary, node: { ...gridSummary.node, AXDescription: 'Workbook area, Arbitrary, Sheet 2 of 2' } };
    expect(replay([...committedE2, unverified, panel, savedCopy, stop]).reply).toMatchObject(incomplete);
    const noGridId = { ...unresolved, node: { ...unresolved.node, failure: 'AXIdentifier' } };
    const noCopyRole = { ...savedCopy, node: { failure: 'AXRole' } };
    expect(replay([...committedE2, noGridId, panel, noCopyRole, stop]).reply).toMatchObject(incomplete);
    expect(replay([...switched, moveE2, editE2, gridDetail, moveE3, stop]).reply)
      .toMatchObject({ gaps: expect.arrayContaining(incomplete.gaps), steps: [expectedThree[0]] });
    expect(replay([...switched, panel, savedCopy, { op: 'discard', recordingId: 'fixture' }]).reply)
      .toMatchObject({ gaps: [], steps: [] });
  });

  it('accepts a verified tab or keyboard switch despite unrelated unreadable buttons', () => {
    const sibling = { AXRole: 'AXButton', failure: 'AXIdentifier' };
    const verified = { ...retry, unreadableChild: sibling };
    for (const events of [[tabSummary, unresolved], [verified], [unresolved, { event: 'AXValueChanged', node: sibling }, verified]]) {
      expect(replay([...committedE2, ...events, panel, savedCopy, stop]).reply)
        .toMatchObject({ gaps: [], steps: expectedThree });
    }
  });

  const missingDescription = {
    ...initial, begin: true, node: { ...initial.node, failure: 'AXDescription' }, tabs: [detailButton, tabSummary.node],
  };
  const missingGrid = { begin: true, selection: 'E2', node: { AXRole: 'AXToolbar' } };
  it.each([false, true])('flags an unprovable switch when the starting grid is absent (resume=%s)', resume => {
    const save = [panel, savedCopy, stop];
    for (const begin of [missingGrid, { ...missingGrid, grid: { ...initial.node, failure: 'AXRole' } }]) {
      const startEvents = [...(resume ? [gridDetail] : []), { ...begin, resume }];
      expect(replay([...startEvents, ...save]).reply).toMatchObject({ gaps: [], steps: [expectedThree[2]] });
      for (const events of [[tabSummary, gridSummary], [gridSummary, gridSummary]]) {
        expect(replay([...startEvents, ...events, ...save]).reply)
          .toMatchObject({ gaps: ['unknown-sheet'], steps: [expectedThree[2]] });
      }
    }
  });
  it.each([false, true])('blocks an unprovable first switch after a failed initial description (resume=%s)', resume => {
    const startEvents = [...(resume ? [gridDetail] : []), { ...missingDescription, resume }];
    const save = [panel, savedCopy, stop];
    for (const events of [[tabSummary, gridSummary], [gridSummary], [gridSummary, gridSummary]]) {
      expect(replay([...startEvents, ...events, ...save]).reply)
        .toMatchObject({ gaps: ['unknown-sheet'], steps: [expectedThree[2]] });
    }
    expect(replay([{ ...initial, begin: true, resume }, gridDetail, gridDetail, ...save]).reply)
      .toMatchObject({ gaps: [], steps: [expectedThree[2]] });
    expect(replay([{ ...initial, begin: true, resume }, tabSummary, gridSummary, gridSummary, ...save]).reply)
      .toMatchObject({ gaps: [], steps: expectedThree.slice(1) });
  });

  it('keeps a transient failure on a bound grid distinct from unrelated unreadable controls', () => {
    const unsafe = { ...gridSummary, node: { ...gridSummary.node, failure: 'AXSubrole' } };
    // Without focus recovery the save panel is untrusted and the document change must stop recording.
    expect(replay([...committedE2, unsafe, panel, savedCopy, stop]).reply)
      .toMatchObject({ reason: 'changed-file', gaps: ['unknown-sheet'], steps: [expectedThree[0]] });
    const recoveredPanel = { ...panel, focus: panel.node };
    for (const busy of [{ ...gridSummary, appFailure: 'AXFocusedUIElement' }, unsafe]) {
      expect(replay([...committedE2, busy, recoveredPanel, savedCopy, stop]).reply).toMatchObject(incomplete);
      expect(replay([...committedE2, busy, retry, panel, savedCopy, stop]).reply)
        .toMatchObject({ gaps: [], steps: expectedThree });
    }
  });

  it.each([missingDescription, missingGrid])('blocks a copy-only draft across save, reload and edit ($node.AXRole)', async begin => {
    const recorded = replay([begin, tabSummary, gridSummary, panel, savedCopy, stop]);
    expect(recorded.reply).toMatchObject({ gaps: ['unknown-sheet'], steps: [expectedThree[2]] });
    const key = await start();
    current = { ...recorded.reply!, recordingId: key.recordingId };
    await routes.desktopFinish({}, key);
    const input = { ...key, language: 'zh' };
    const { draft } = await routes.desktopSynthesize({}, input) as { draft: DemoDraft };
    expect(draft.hasGaps).toBe(true);
    const { draftId } = await routes.desktopSave({}, { ...input, draft }) as { draftId: string };
    const context = { getUserBrowserLinks: () => { throw new Error('web invoked'); } };
    const saved = { ...session, draftId };
    const read = await demoRoutes.demoRead(context, saved);
    expect(read.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });
    delete read.draft.hasGaps;
    const edited = await demoRoutes.demoUpdate(context, { ...saved, draft: { ...read.draft, success: 'Check copy' } });
    expect(edited.draft.hasGaps).toBe(true);
    expect(edited.readiness).toEqual(read.readiness);
    const before = requests.length;
    expect(await routes.desktopReplayTrial({}, { ...saved, values: [[]], workbook: '季度销售.xlsx' }))
      .toMatchObject({ passed: false, error: 'DEMO_NOT_READY' });
    expect(requests.slice(before)).not.toContain('/v1/demo/open');
    expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_RECORDING_GAPS' });
  });

  it('blocks trial and enabling after an unresolved switch survives saving, reloading and editing', async () => {
    const key = await start();
    const recorded = replay([...committedE2, unresolved, panel, savedCopy, stop]);
    expect(recorded.reply).toMatchObject(incomplete);
    current = { ...recorded.reply!, recordingId: key.recordingId };
    expect(await routes.desktopFinish({}, key)).toMatchObject(incomplete);
    const input = { ...key, language: 'en' };
    const { draft } = await routes.desktopSynthesize({}, input) as { draft: DemoDraft };
    expect(draft.hasGaps).toBe(true);
    draft.steps[0].value!.source = 'fixed';
    const { draftId } = await routes.desktopSave({}, { ...input, draft }) as { draftId: string };
    const context = { getUserBrowserLinks: () => { throw new Error('web invoked'); } };
    const saved = { ...session, draftId };
    const read = await demoRoutes.demoRead(context, saved);
    const blocked = { trialReady: false, missing: [{ gaps: true }] };
    expect(read.readiness).toEqual(blocked);
    delete read.draft.hasGaps;
    const edited = await demoRoutes.demoUpdate(context, { ...saved, draft: { ...read.draft, success: 'Check total' } });
    expect(edited.readiness).toEqual(blocked);
    expect(edited.draft.hasGaps).toBe(true);
    const before = requests.length;
    expect(await routes.desktopReplayTrial({}, { ...saved, values: [[], []], workbook: '季度销售.xlsx' }))
      .toMatchObject({ passed: false, error: 'DEMO_NOT_READY' });
    expect(requests.slice(before)).not.toContain('/v1/demo/open');
    expect(await confirmSkillDraft(draftId)).toEqual({ success: false, error: 'DEMO_RECORDING_GAPS' });
  });

  it('records cell, sheet and copy when focus starts outside the grid through beginObservation', () => {
    const result = replay([
      { ...missingGrid, grid: EB1[0].node },
      editE2, gridDetail, moveE3, tabSummary, gridSummary, panel, savedCopy,
    ]);
    expect(result).toMatchObject({ state: 'recording', gaps: [], steps: expectedThree });
  });

  it('reports every gap reason, keeps gaps until discard, ignores Esc, and never commits stale values in doubt', () => {
    // unknown-address (stays even after later readable Name Box move)
    const unknownAddr = replay([layout, editE2, gridDetail, moveE3, moveE2]);
    expect(unknownAddr).toMatchObject({ steps: [], gaps: ['unknown-address'] });

    // value-in-doubt: unreadable editor event after "8" never records "8"
    const editorInDoubt = replay([
      { ...initial, selection: 'E2' },
      { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '8' } },
      { event: 'AXValueChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '85', failure: 'AXSubrole' } },
      gridDetail,
      moveE3,
    ]);
    expect(editorInDoubt).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });

    // value-in-doubt: unreadable focus while editing never records "8"
    const focusInDoubt = replay([
      { ...initial, selection: 'E2' },
      { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '8' } },
      { event: 'AXFocusedUIElementChanged', node: { failure: 'AXRole' } },
      gridDetail,
      moveE3,
    ]);
    expect(focusInDoubt).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });

    // Recovery: a later readable editor event clears doubt and records the latest value
    const recovered = replay([
      { ...initial, selection: 'E2' },
      { event: 'AXFocusedUIElementChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '8' } },
      { event: 'AXValueChanged', node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '85', failure: 'AXValue' } },
      editE2,
      gridDetail,
      moveE3,
    ]);
    expect(recovered).toMatchObject({
      gaps: [],
      steps: [{ kind: 'cell', sheet: '销售明细', address: 'E2', value: '85' }],
    });

    // late-commit
    const lateCommit = replay([
      { ...initial, selection: 'E2' },
      editE2,
      gridDetail,
      { ...moveE3, wait: 0.6 },
    ]);
    expect(lateCommit).toMatchObject({ steps: [expectedThree[0]], gaps: [] });

    // unfinished-entry on save
    const saveUnfinished = replay([
      { ...initial, selection: 'E2' },
      editE2,
      panel,
      savedCopy,
    ]);
    expect(saveUnfinished).toMatchObject({
      steps: [{ kind: 'copy', fileName: '季度销售-副本.xlsx' }],
      gaps: ['unfinished-entry'],
    });

    // unfinished-entry on stop
    const stopUnfinished = replay([
      { ...initial, selection: 'E2' },
      editE2,
      { op: 'stop', recordingId: 'fixture' },
    ]);
    expect(stopUnfinished).toMatchObject({ state: 'stopped', reason: 'done', steps: [], gaps: ['unfinished-entry'] });

    // Esc is NOT a gap
    const escaped = replay([
      { ...initial, selection: 'E2' },
      editE2,
      gridDetail,
      moveE2,
    ]);
    expect(escaped).toMatchObject({ steps: [], gaps: [] });

    // Discard clears gaps
    const discarded = replay([
      layout,
      editE2,
      { op: 'discard', recordingId: 'fixture' },
    ]);
    expect(discarded).toMatchObject({ state: 'stopped', reason: 'discarded', steps: [], gaps: [] });

    // Unreadable Name Box event after typing (e.g. Esc whose AXValue/AXSubrole/AXIdentifier failed)
    // must never leave pending edit alive to be committed by a subsequent move within 0.5s.
    for (const failure of ['AXValue', 'AXSubrole', 'AXIdentifier'] as const) {
      const boxReadFail = replay([
        { ...initial, selection: 'E2' },
        editE2,
        gridDetail,
        { event: 'AXValueChanged', node: { AXRole: 'AXTextField', AXValue: 'E2', failure } },
        moveE3,
      ]);
      expect(boxReadFail).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
    }
  });

  it.each([
    { appFailure: 'AXFocusedWindow' },
    { fileFailure: 'AXDocument' },
    { appFailure: 'AXFocusedUIElement' },
  ])('records a gap and blocks trial/enable when the first editor event hits transient %o', async failure => {
    const busy = { ...editE2, ...failure };
    // Through save and stop: cell edit was dropped so gaps must carry value-in-doubt.
    const snapped = replay([
      { ...initial, selection: 'E2' },
      busy,
      gridDetail,
      moveE3,
      tabSummary,
      gridSummary,
      panel,
      savedCopy,
      { op: 'stop', recordingId: 'fixture' },
    ]);
    expect(snapped).toMatchObject({
      state: 'stopped',
      reason: 'done',
      gaps: ['value-in-doubt'],
      steps: [
        { kind: 'sheet', sheet: '汇总' },
        { kind: 'copy', fileName: '季度销售-副本.xlsx' },
      ],
    });

    // Cancellation (Esc) after transient failure is not a gap.
    expect(replay([{ ...initial, selection: 'E2' }, busy, gridDetail, moveE2]))
      .toMatchObject({ state: 'recording', steps: [], gaps: [] });
    // Normal recovery when a later readable editor event arrives before commit.
    expect(replay([{ ...initial, selection: 'E2' }, busy, editE2, gridDetail, moveE3]))
      .toMatchObject({ state: 'recording', gaps: [], steps: [{ kind: 'cell', sheet: '销售明细', address: 'E2', value: '85' }] });
    // Password field still pauses and clears pending doubt.
    expect(replay([
      { ...initial, selection: 'E2' },
      busy,
      { event: 'AXFocusedUIElementChanged', foreign: true, node: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' } },
    ])).toMatchObject({ state: 'paused', reason: 'sensitive-input', detached: true, steps: [], gaps: [] });

    // Feed the production snapshot through the draft path: warning survives save/reload/edit, trial sends no open, enable refuses.
    const key = await start();
    current = {
      ...current,
      state: 'recording',
      reason: '',
      steps: snapped.steps,
      gaps: snapped.gaps,
    };
    const stopped = await routes.desktopFinish({}, key) as DesktopSnapshot;
    expect(stopped.gaps).toEqual(['value-in-doubt']);

    const input = { ...key, language: 'zh' };
    const synthesized = await routes.desktopSynthesize({}, input) as { draft: DemoDraft; readiness: { trialReady: boolean; missing: unknown[] } };
    expect(synthesized.draft.hasGaps).toBe(true);
    expect(synthesized.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });

    const saved = await routes.desktopSave({}, { ...input, draft: synthesized.draft }) as { draftId: string; draft: DemoDraft; readiness: { trialReady: boolean; missing: unknown[] } };
    expect(saved.draft.hasGaps).toBe(true);
    const context = { getUserBrowserLinks: () => { throw new Error('web invoked'); } };
    const reloaded = await demoRoutes.demoRead(context, { ...session, draftId: saved.draftId });
    expect(reloaded.draft.hasGaps).toBe(true);
    expect(reloaded.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });

    const editedDraft = { ...reloaded.draft, success: '已更新核对说明' };
    delete editedDraft.hasGaps;
    const updated = await demoRoutes.demoUpdate(context, { ...session, draftId: saved.draftId, draft: editedDraft });
    expect(updated.draft.hasGaps).toBe(true);
    expect(updated.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });

    const openBefore = requests.filter(r => r === '/v1/demo/open').length;
    expect(await routes.desktopReplayTrial({}, {
      ...session, draftId: saved.draftId, values: [[], []], workbook: '季度销售.xlsx',
    })).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_NOT_READY' });
    expect(requests.filter(r => r === '/v1/demo/open').length).toBe(openBefore);
    expect(await confirmSkillDraft(saved.draftId)).toEqual({ success: false, error: 'DEMO_RECORDING_GAPS' });
  });

  it('blocks trial and enabling when a recording has gaps, and preserves the gap across save, read and edit', async () => {
    const key = await start();
    current = {
      ...current,
      state: 'recording',
      reason: '',
      steps: expectedThree,
      gaps: ['unknown-address'],
    };
    const stopped = await routes.desktopFinish({}, key) as DesktopSnapshot;
    expect(stopped.gaps).toEqual(['unknown-address']);

    const input = { ...key, language: 'en' };
    const synthesized = await routes.desktopSynthesize({}, input) as { draft: DemoDraft; readiness: { trialReady: boolean; missing: unknown[] } };
    expect(synthesized.draft.hasGaps).toBe(true);
    expect(synthesized.readiness).toEqual({ trialReady: false, missing: [{ source: expect.any(String) }, { gaps: true }] });

    synthesized.draft.steps[0].value!.source = 'fixed';
    const saved = await routes.desktopSave({}, { ...input, draft: synthesized.draft }) as { draftId: string; draft: DemoDraft; readiness: { trialReady: boolean; missing: unknown[] } };
    expect(saved.draft.hasGaps).toBe(true);
    expect(saved.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });

    const context = { getUserBrowserLinks: () => { throw new Error('web invoked'); } };
    const read = await demoRoutes.demoRead(context, { ...session, draftId: saved.draftId });
    expect(read.draft.hasGaps).toBe(true);
    expect(read.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });

    // Renderer cannot clear the host-owned gap flag via demoUpdate.
    const tampered = { ...read.draft };
    delete tampered.hasGaps;
    tampered.success = 'Edited success text';
    const updated = await demoRoutes.demoUpdate(context, { ...session, draftId: saved.draftId, draft: tampered });
    expect(updated.draft.hasGaps).toBe(true);
    expect(updated.readiness).toEqual({ trialReady: false, missing: [{ gaps: true }] });

    const openBefore = requests.filter(r => r === '/v1/demo/open').length;
    const trialResult = await routes.desktopReplayTrial({}, {
      ...session, draftId: saved.draftId, values: [[], [], []], workbook: '季度销售.xlsx',
    });
    expect(trialResult).toEqual({ passed: false, results: [], intercepted: 0, error: 'DEMO_NOT_READY' });
    expect(requests.filter(r => r === '/v1/demo/open').length).toBe(openBefore);

    expect(await confirmSkillDraft(saved.draftId)).toEqual({ success: false, error: 'DEMO_RECORDING_GAPS' });

    // A complete recording (gaps: []) still becomes ready once sources are chosen.
    const cleanKey = await start();
    const clean = replay([...cancelled, timeout, editE2, gridDetail, moveE3, gridSummary, panel, savedCopy]);
    expect(clean).toMatchObject({ state: 'recording', steps: expectedThree, gaps: [] });
    current = { ...current, state: 'recording', reason: '', steps: clean.steps, gaps: clean.gaps };
    await routes.desktopFinish({}, cleanKey);
    const cleanSynth = await routes.desktopSynthesize({}, { ...cleanKey, language: 'zh' }) as { draft: DemoDraft };
    expect(cleanSynth.draft.hasGaps).toBeUndefined();
    cleanSynth.draft.steps[0].value!.source = 'fixed';
    const cleanSaved = await routes.desktopSave({}, { ...cleanKey, language: 'zh', draft: cleanSynth.draft }) as {
      draftId: string; readiness: { trialReady: boolean; missing: unknown[] };
    };
    expect(cleanSaved.readiness).toEqual({ trialReady: true, missing: [] });

    // Snapshot schema requires the gaps field.
    const missingGapsKey = await start();
    dispatchEnd = () => ({ state: 'stopped', reason: 'done', steps: [], recordingId: missingGapsKey.recordingId } as unknown as DesktopSnapshot);
    try {
      await expect(routes.desktopFinish({}, missingGapsKey)).rejects.toThrow('DEMO_UNAVAILABLE');
    } finally {
      dispatchEnd = undefined;
    }
  });
}

if (process.platform === 'darwin') describe('native Excel replay', () => {
  type Native = { replies: ({ ok: boolean } | { error: string })[]; sent: string[][]; ops: string;
    bound: number; launched: boolean; token: number; compiled: boolean | null };
  const copy = () => join(root, 'native', 'excel-replay-Ab123c', 'neo-00000000-0000-4000-8000-000000000001.xlsx');
  const native = (events: unknown[]) => JSON.parse(execFileSync(join(root, 'apply'), {
    input: JSON.stringify(events), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
  })) as Native;
  const cell = { kind: 'cell', sheet: '销售明细', address: 'E2', value: '85' };
  const refused = { error: 'DEMO_REFUSED' };
  const apply = (step: unknown) => ({ op: 'apply', step });
  beforeAll(() => {
    execFileSync('clang', ['-fobjc-arc', '-fblocks', '-framework', 'Cocoa', '-framework', 'ApplicationServices',
      'tests/unit/ipc/desktopDemo/apply.m', '-o', join(root, 'apply')]);
  }, 30_000);
  beforeEach(async () => {
    await mkdir(dirname(copy()), { recursive: true, mode: 0o700 });
    await writeFile(copy(), 'fixture');
  });
  it('packs one argument and retains uncertain bindings until close succeeds', () => {
    expect(native([{ arguments: true }]).replies).toEqual([{ ok: true }]);
    const run = native([{ path: copy() }, { op: 'open', front: false, close: 'DEMO_FAILED' }, { op: 'close' }]);
    expect(run.bound).toBe(1);
    expect(run.replies[0]).toMatchObject({ error: 'DEMO_COPY_OPEN' });
  });
  it('rejects unrelated or mismatched copies before contacting Excel', () => {
    const file = join(root, 'report.xlsx');
    writeFileSync(file, 'fixture');
    expect(native([{ path: file }, { op: 'open' }]).sent).toEqual([]);
    expect(native([{ path: copy() }, { op: 'open', runId: randomUUID() }]).sent).toEqual([]);
  });
  it('has a script only for the three admitted actions: the rest is refused without being sent', () => {
    const outside = ['share', 'mail', 'print', 'macro', 'script', 'menu'].map(kind => apply({ kind }));
    const formula = ['=1+1', '+85', '@sum', '-x'].map(value => apply({ ...cell, value }));
    const run = native([{ path: copy() }, { op: 'open' }, ...outside, ...formula,
      apply({ kind: 'cell', sheet: '销售明细', address: 'E2', value: '85', extra: true }),
      apply({ kind: 'sheet', sheet: '汇总', macro: 'run' }), apply({ kind: 'copy', as: 'other.xlsx' }),
      apply({ kind: 'cell', sheet: '销售明细', address: 'E0', value: '85' }),
      apply({ kind: 'cell', sheet: '销售明细', address: 'XFE1', value: '85' }),
      apply({ kind: 'cell', sheet: '销售/明细', address: 'E2', value: '85' }),
      apply(cell), apply({ kind: 'sheet', sheet: '汇总' }), apply({ kind: 'copy' }), { op: 'close' }]);
    expect(run.token).toBe(1);
    expect(run.replies).toEqual([{ ok: true }, ...Array.from({ length: outside.length + formula.length + 6 }, () => refused),
      { ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    expect(run.ops).toBe('taken,open,state,state,cell,save,state,sheet,save,state,save,close');
    expect(run.sent.filter(call => call[0] === 'cell').map(call => call.slice(3, 6))).toEqual([['销售明细', 'E2', '85']]);
    expect(run.bound).toBe(0);
  });
  it('compiles that one script against the Excel installed here, without starting it', () => {
    const { compiled } = native([{ compile: true }]);
    // null where Excel is not installed, as on a build machine.
    expect(compiled === null || compiled).toBe(true);
    process.stdout.write('NATIVE compiled=' + JSON.stringify(compiled) + '\n');
  });
  it('activates Excel once on open from Neo, never to reclaim lost focus', () => {
    const result = native([{ path: copy() }, { op: 'open', front: false, allowActivation: true },
      { front: false }, apply(cell), { op: 'close' }]);
    expect(result).toMatchObject({ activated: true, replies: [{ ok: true }, { error: 'DEMO_WINDOW' }, { ok: true }] });
    expect(result.ops).toBe('taken,open,state,close');
  });
  it('passes Excel literal prefixes as data for entries subject to automatic conversion', () => {
    const values = ['0012', '2026-10-01', '12%', '1,200', '85', '-1.2'];
    const result = native([{ path: copy() }, { op: 'open' }, ...values.map(value => apply({ ...cell, value })), { op: 'close' }]);
    expect(result.sent.filter(call => call[0] === 'cell').map(call => call[5]))
      .toEqual(["'0012", "'2026-10-01", "'12%", "'1,200", '85', '-1.2']);
  });
  const window = { error: 'DEMO_WINDOW' };
  it.each([
    ['another workbook is in front', { focus: 'other' }, window],
    ['a file of another kind is in front', { focus: 'xls' }, { error: 'DEMO_UNIDENTIFIED' }],
    ['the bound window loses AXDocument', { missingDocument: true }, { error: 'DEMO_UNIDENTIFIED' }],
    ['no window is in front', { focus: 'none' }, window],
    ['the copy is not among the windows', { windows: 'other' }, window],
    ['another app is in front', { front: false }, window],
    ['Excel quit', { running: false }, window],
    // The copy is where it should be, but it was changed: said, not acted on.
    ['the copy was changed in Excel', { state: 'dirty' }, { ok: true, dirty: true }],
  ])('sends no step while $0', (_, event, checked) => {
    const run = native([{ path: copy() }, { op: 'open' }, event, { op: 'check' }, apply(cell), { op: 'close' }]);
    expect(run.replies).toEqual([{ ok: true }, checked, 'dirty' in checked ? { error: 'DEMO_TOUCHED' } : checked,
      { ok: true }]);
    // Identity is read before anything is sent to the workbook: a failed check reaches no state call.
    expect(run.ops).toBe('dirty' in checked ? 'taken,open,state,state,state,close' : 'taken,open,state,close');
  });
  it.each([
    ['Excel already has a workbook of that name', { op: 'open', taken: 'yes' }, 'DEMO_NAME_TAKEN', 'taken'],
    ['Automation access is not granted', { automation: -1743 }, 'DEMO_PERMISSION', ''],
    ['the interface is not readable', { trusted: false }, 'DEMO_PERMISSION', ''],
    ['the file is not an xlsx copy', { path: '/etc/hosts' }, 'DEMO_FILE', ''],
  ])('opens nothing while $0', (_, event, error, ops) => {
    const events: unknown[] = 'path' in event ? [event, { op: 'open' }] : [{ path: copy() }, event];
    if (!('op' in event) && !('path' in event)) events.push({ op: 'open' });
    const run = native(events);
    expect(run.replies).toEqual([{ error }]);
    expect(run.ops).toBe(ops);
    expect(run.bound).toBe(0);
  });
  it('keeps a binding if the reply to open is lost', () => {
    const run = native([{ path: copy() }, { op: 'open', open: 'DEMO_LOST' }]);
    expect(run.replies).toEqual([{ error: 'DEMO_LOST' }]);
    expect(run.ops).toBe('taken,open');
    expect(run.bound).toBe(1);
  });
  it('closes the copy by itself when the host stops asking', () => {
    // No request for 420 seconds. A request in between starts counting again.
    const run = native([{ path: copy() }, { op: 'open' }, { wait: 419 }, { tick: true }, { op: 'check' },
      { wait: 419 }, { tick: true }, { op: 'check' }, { wait: 421 }, { tick: true }, { op: 'check' }]);
    expect(run.replies).toEqual([{ ok: true }, { ok: true, dirty: false }, { ok: true, dirty: false },
      { error: 'DEMO_EXPIRED' }]);
    expect(run.bound).toBe(0);
    expect(run.ops).toBe('taken,open,state,state,state,close');
  });
  it('starts Excel without a document when it was not running', () => {
    const run = native([{ path: copy() }, { running: false }, { op: 'open' }, { op: 'close' }]);
    expect(run.replies).toEqual([{ ok: true }, { ok: true }]);
    expect(run.launched).toBe(true);
  });
  it('checks output names in UTF-16 units before asking Excel', () => {
    const accepted = '表'.repeat(175) + '.xlsx';
    const taken = native([{ path: copy() }, { takenNames: [accepted], op: 'open', outputName: accepted }]);
    expect(taken.replies).toEqual([{ error: 'DEMO_NAME_TAKEN' }]);
    expect(taken.ops).toBe('taken,taken');
    const tooLong = native([{ path: copy() }, { op: 'open', outputName: '📈'.repeat(88) + '.xlsx' }]);
    expect(tooLong.replies).toEqual([{ error: 'DEMO_FILE' }]);
    expect(tooLong.sent).toEqual([]);
  });

  it('checks both the copy name and result name before opening on manual runs, and only the copy on trials', () => {
    const manualOk = native([{ path: copy() }, { op: 'open', outputName: '季度销售-副本.xlsx' }, { op: 'close' }]);
    expect(manualOk.replies).toEqual([{ ok: true }, { ok: true }]);
    expect(manualOk.sent.filter(call => call[0] === 'taken').map(call => call[1]))
      .toEqual([`neo-00000000-0000-4000-8000-000000000001.xlsx`, '季度销售-副本.xlsx']);
    expect(manualOk.ops).toBe('taken,taken,open,state,close');

    const manualTaken = native([
      { path: copy() },
      { takenNames: ['季度销售-副本.xlsx'], op: 'open', outputName: '季度销售-副本.xlsx' },
    ]);
    expect(manualTaken.replies).toEqual([{ error: 'DEMO_NAME_TAKEN' }]);
    expect(manualTaken.ops).toBe('taken,taken');
    expect(manualTaken.bound).toBe(0);

    const trialOnly = native([{ path: copy() }, { op: 'open' }, { op: 'close' }]);
    expect(trialOnly.replies).toEqual([{ ok: true }, { ok: true }]);
    expect(trialOnly.sent.filter(call => call[0] === 'taken').map(call => call[1]))
      .toEqual(['neo-00000000-0000-4000-8000-000000000001.xlsx']);
    expect(trialOnly.ops).toBe('taken,open,state,close');
  });
});
