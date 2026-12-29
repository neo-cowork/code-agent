import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DEMO_OBSERVATION as timing } from '../../../shared/constants/timeouts';
import type { DesktopState, DesktopSnapshot, WorkbookChoice } from '../../../shared/contract/desktopDemo';
import { releaseCuaLock, tryAcquireCuaLock } from '../../mcp/cuaSessionLock';
import { resolveShellBridgeClientFromEnv, type ShellBridgeClient } from '../../permissions/envAssist/shellBridge/client';
import { createLogger } from '../infra/logger';

const logger = createLogger('DesktopDemo');
const name = z.string().regex(/^[^/\\\0]+\.xlsx$/i);
const sheet = z.string().min(1).max(31).regex(/^[^/\\\0]+$/);
const gapReason = z.enum(['unknown-sheet', 'unknown-address', 'value-in-doubt', 'late-commit', 'unfinished-entry']);
const snapshot = z.object({
  recordingId: z.string().uuid(),
  state: z.enum(['recording', 'paused', 'stopped']),
  reason: z.enum(['', 'done', 'time-limit', 'interrupted', 'discarded', 'sensitive-input',
    'left-window', 'left-app', 'closed', 'changed-file', 'host-lost']),
  steps: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('cell'), sheet, address: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/), value: z.string() }),
    z.object({ kind: z.literal('sheet'), sheet }),
    z.object({ kind: z.literal('copy'), fileName: name }),
  ])),
  gaps: z.array(gapReason),
});
const title = z.string().regex(/^[^/\\\0]*$/);
const choices = z.array(z.union([
  z.object({ windowId: z.string().uuid(), title, fileName: name }),
  z.object({ disabled: z.enum(['xlsx', 'numbers', 'wps']), title: title.optional() }),
]));

type Run = {
  session: string;
  lock: string;
  deadline: number;
  renewed: number;
  timer?: NodeJS.Timeout;
  view: Exclude<DesktopState, { state: 'idle' }>;
};
let active: Run | undefined;
let selection: { session: string; windows: WorkbookChoice[] } | undefined;
const completed = new Map<string, Run['view']>();
let bridge: ShellBridgeClient | null | undefined;
let warned = false;
function client() {
  if (bridge === undefined) bridge = resolveShellBridgeClientFromEnv();
  if (!bridge) throw new Error('DEMO_UNAVAILABLE');
  return bridge;
}

async function command(op: string, payload: Record<string, string>) {
  const until = Date.now() + timing.commandMs;
  const { ticket } = await client().post<{ ticket?: string }>('/v1/demo/' + op, payload);
  if (!ticket) throw new Error('DEMO_UNAVAILABLE');
  do {
    await new Promise(resolve => setTimeout(resolve, timing.replyMs));
    const result = await client().post<{ waiting?: boolean; error?: string; windows?: unknown }>('/v1/demo/result', { ticket });
    if (result.error) throw new Error(['DEMO_PERMISSION', 'DEMO_BUSY', 'DEMO_WINDOW', 'DEMO_EXPIRED'].includes(result.error)
      ? result.error : 'DEMO_UNAVAILABLE');
    if (!result.waiting) return result;
  } while (Date.now() < until);
  throw new Error('DEMO_UNAVAILABLE');
}

// Serialize strip updates, IPC and heartbeat. Never release a new recording's
// lock from an old poll, or let concurrent starts share a reentrant owner.
let tail = Promise.resolve();
function serial<T>(operation: () => Promise<T>) {
  const result = tail.then(operation);
  tail = result.then(() => undefined, () => undefined);
  return result;
}

async function finish(run: Run, reason: DesktopSnapshot['reason']) {
  clearTimeout(run.timer);
  active = undefined;
  run.view = { ...run.view, state: 'stopped', reason, remainingMs: 0 };
  if (reason === 'discarded' || reason === 'host-lost') {
    run.view.steps = [];
    run.view.gaps = [];
    completed.delete(run.session);
  } else completed.set(run.session, run.view);
  await releaseCuaLock(run.lock);
}

async function update(run: Run, op: 'start' | 'read' | 'resume' | 'stop' | 'discard', windowId?: string) {
  const { recordingId } = run.view;
  clearTimeout(run.timer);
  // The host clock starts before the shell's. Expiry must reach the strip
  // as such, while an earlier Done on the strip must survive a late poll.
  const action = Date.now() >= run.deadline && op !== 'discard' ? 'expire' : op;
  try {
    if (Date.now() - run.renewed >= timing.hostSilenceMs) {
      if ((await tryAcquireCuaLock(run.lock)).kind !== 'acquired') throw new Error('DEMO_BUSY');
      run.renewed = Date.now();
    }
    const next = snapshot.parse(await command(action, windowId ? { recordingId, windowId } : { recordingId }));
    if (next.recordingId !== recordingId) throw new Error('DEMO_UNAVAILABLE');
    if (next.gaps.length && (next.state === 'stopped' || next.gaps.join(',') !== run.view.gaps.join(','))) {
      logger.warn('desktop_demo:recording_gaps', { gaps: next.gaps, steps: next.steps.length });
    }
    run.view = { ...next, source: run.view.source, remainingMs: Math.max(0, run.deadline - Date.now()) };
    if (next.state === 'stopped') {
      await finish(run, next.reason);
    } else {
      run.timer = setTimeout(() => {
        void serial(async () => {
          if (active === run) await update(run, 'read');
        }).catch(() => { /* update logs a sanitized reason and releases the lock. */ });
      }, Math.min(timing.refreshMs, run.view.remainingMs));
      run.timer.unref?.();
    }
  } catch (error) {
    const code = error instanceof Error && /^DEMO_(PERMISSION|BUSY|WINDOW|EXPIRED)$/.test(error.message)
      ? error.message : error instanceof z.ZodError ? 'DEMO_INVALID_SNAPSHOT' : 'DEMO_UNAVAILABLE';
    logger.warn('desktop_demo:command_failed', { op: action, code });
    // A missing reply can also mean the shell cleared an expired recording.
    // Never expose cached steps after losing contact with the shell.
    if (code === 'DEMO_EXPIRED') {
      await finish(run, 'host-lost');
      return;
    }
    // Best effort even when the start acknowledgement was lost. The shell
    // also expires independently if the bridge has gone away.
    await client().post('/v1/demo/discard', { recordingId }).catch(() => undefined);
    await finish(run, op === 'start' || op === 'discard' ? 'discarded' : 'host-lost');
    throw new Error(error instanceof Error && /^DEMO_(PERMISSION|BUSY|WINDOW)$/.test(error.message)
      ? error.message : 'DEMO_UNAVAILABLE', { cause: error });
  }
}

function state(session: string): DesktopState {
  return active?.session === session ? active.view : completed.get(session) ?? { state: 'idle' };
}

export const desktopDemo = {
  state,
  async available() {
    try {
      if ((await client().post<{ available: boolean }>('/v1/demo/available')).available) return true;
    } catch { /* Missing or older shells do not offer the menu entry. */ }
    if (!warned) logger.info('desktop_demo:hidden no_usable_shell');
    warned = true;
    return false;
  },
  list(session: string) {
    return serial(async () => {
      if (active) throw new Error('DEMO_BUSY');
      selection = undefined;
      const { trusted } = await client().post<{ trusted: boolean }>('/v1/passive/accessibility');
      if (trusted !== true) return { trusted: false, windows: [] };
      const parsed = choices.safeParse((await command('list', {})).windows);
      if (!parsed.success) throw new Error('DEMO_UNAVAILABLE');
      selection = { session, windows: parsed.data };
      return { trusted: true, windows: selection.windows };
    });
  },
  start(session: string, windowId?: string) {
    return serial(async () => {
      if (active || completed.has(session)) throw new Error('DEMO_BUSY');
      const choice = selection?.session === session && selection.windows.find(w => !w.disabled && w.windowId === windowId);
      if (!choice || choice.disabled) throw new Error('DEMO_WINDOW');
      const recordingId = randomUUID();
      const lock = 'excel-demo:' + randomUUID();
      if ((await tryAcquireCuaLock(lock)).kind !== 'acquired') throw new Error('DEMO_BUSY');
      selection = undefined;
      active = { session, lock, deadline: Date.now() + timing.limitMs, renewed: Date.now(),
        view: { recordingId, source: { appId: 'com.microsoft.Excel', fileName: choice.fileName },
          state: 'recording', reason: '', steps: [], gaps: [], remainingMs: timing.limitMs } };
      await update(active, 'start', choice.windowId);
      return state(session);
    });
  },
  control(session: string, op: 'resume' | 'stop' | 'discard', recordingId?: string) {
    return serial(async () => {
      const current = state(session);
      if (current.state === 'idle' || current.recordingId !== recordingId) throw new Error('DEMO_STALE');
      if (active?.session === session) await update(active, op);
      else if (op === 'discard') completed.delete(session);
      return state(session);
    });
  },
};
