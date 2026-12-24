import { NUMBERS_UNAVAILABLE_REASON } from '@shared/constants/numbersErrors';
import { randomUUID } from 'node:crypto';
import { isAppleEventsDenied, runAppleScript } from '../../../connectors/native/osascript';
import type { ToolContext, ToolResult } from '../../../protocol/tools';
import { getResourceLockManager } from '../../../services/infra/resourceLockManager';
import { getFileMutationActorId } from '../file/fileMutationIdentity';
import { NUMBERS_SCRIPT } from './numbersScript';

type Args = Record<string, unknown>;
type Target = { id: string; document: string; sheet: string; table: string };
type Reply = { status: 'missing' | 'stopped' } | { status: 'invalid'; message: string }
  | { status: 'noDocument'; names: string[] } | Target | { documents: unknown[] } | { data: unknown[][] } | { operation: string };

function address(text: string) {
  const match = /^([A-Z]+)([1-9]\d*)$/i.exec(text);
  if (!match) return;
  const col = [...match[1].toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const row = Number(match[2]);
  if (Number.isSafeInteger(row) && Number.isSafeInteger(col)) return { row, col };
}

function parameters(args: Args): Args | string {
  const { operation, document, sheet, table } = args;
  if (args.file_path !== undefined) return 'Use open Numbers document names without file_path.';
  if (operation === 'list_documents') return { operation };
  if ([document, sheet, table].some(n => n !== undefined && (typeof n !== 'string' || !n.trim()))) {
    return 'Use non-empty document, sheet and table names.';
  }
  const target = { document, sheet, table, operation };
  switch (operation) {
    case 'insert_rows':
    case 'insert_columns':
    case 'delete_rows':
    case 'delete_columns': {
      const { index, count = 1 } = args;
      if (![index, count].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)) {
        return 'Use a positive one-based index and count.';
      }
      return { ...target, index, count };
    }
    case 'write':
    case 'read':
    case 'set_formula': {
      const parts = typeof args.range === 'string' ? args.range.split(':') : [];
      const start = address(parts[0] ?? '');
      const end = address(parts[1] ?? parts[0] ?? '');
      if (!start || !end || parts.length > 2 || end.row < start.row || end.col < start.col) {
        return 'Specify an A1 range within the table.';
      }
      const box = { top: start.row, left: start.col, bottom: end.row, right: end.col };
      if (operation === 'read') return { ...target, box };
      if (operation === 'set_formula') {
        if (parts.length !== 1 || typeof args.formula !== 'string' || !args.formula.startsWith('=')) {
          return 'Specify one cell and a formula starting with =.';
        }
        return { ...target, box, data: [[args.formula]] };
      }
      let data = args.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { return 'Expected a JSON matrix in data.'; }
      }
      if (!Array.isArray(data) || data.length !== end.row - start.row + 1 ||
        !data.every(row => Array.isArray(row) && row.length === end.col - start.col + 1 &&
          row.every(v => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)))) {
        return 'Match data to the range with a matrix of strings, numbers or booleans.';
      }
      return { ...target, box, data };
    }
    default: return 'Unsupported Numbers operation.';
  }
}

async function invoke(bundle: string, payload: Args, signal: AbortSignal): Promise<Reply> {
  const output = await runAppleScript([NUMBERS_SCRIPT], {
    language: 'JavaScript', permissionTarget: bundle, argv: [JSON.stringify({ bundle, ...payload })], signal,
  });
  return JSON.parse(output) as Reply;
}

// Only a category reaches the log. Messages and stderr can carry cell data.
function failureKind(error: unknown): string {
  if (error instanceof SyntaxError) return 'invalid_reply';
  const { killed, stderr } = Object(error) as { killed?: unknown; stderr?: unknown };
  if (killed === true) return 'killed';
  return /\((-\d+)\)\s*$/.exec(String(stderr))?.[1] ?? 'unknown';
}

function unavailable(reason: string): ToolResult<string> {
  return { ok: false, code: 'NUMBERS_UNAVAILABLE', error: reason, meta: { reason } };
}

function noDocument(names: string[]): ToolResult<string> {
  const documents = JSON.stringify(names);
  return {
    ok: false, code: 'NUMBERS_NO_OPEN_DOCUMENT', meta: { documents },
    error: names.length
      ? 'Open the intended Numbers document first and specify a unique name. Open documents: ' + names.join(', ')
      : 'No Numbers documents are open. Open the intended document first.',
  };
}

function result(reply: Reply): ToolResult<string> {
  if (!('status' in reply)) return { ok: true, output: JSON.stringify(reply) };
  if (reply.status === 'invalid') return { ok: false, code: 'INVALID_ARGS', error: reply.message };
  if (reply.status === 'missing') return unavailable(NUMBERS_UNAVAILABLE_REASON.missing);
  return noDocument(reply.status === 'noDocument' ? reply.names : []);
}

export async function executeNumbers(args: Args, ctx: ToolContext): Promise<ToolResult<string>> {
  if (process.platform !== 'darwin') return unavailable(NUMBERS_UNAVAILABLE_REASON.platform);
  const payload = parameters(args);
  if (typeof payload === 'string') return { ok: false, code: 'INVALID_ARGS', error: payload };
  const mutation = payload.operation !== 'list_documents' && payload.operation !== 'read';
  const actor = getFileMutationActorId(ctx);
  if (mutation && !actor) return { ok: false, code: 'MISSING_AGENT_IDENTITY', error: 'Numbers edits require an agent identity.' };
  const { document, sheet, table } = payload;
  let installed = false;
  let editing = false;
  try {
    for (const bundle of ['com.apple.Numbers', 'com.apple.iWork.Numbers']) {
      const reply = await invoke(bundle, mutation ? { operation: 'resolve', document, sheet, table } : payload, ctx.abortSignal);
      if ('status' in reply && reply.status === 'missing') continue;
      installed = true;
      if ('status' in reply && reply.status === 'stopped') continue;
      if (!mutation || !('id' in reply) || !reply.id) {
        if (mutation && !('status' in reply)) throw new Error('Missing Numbers document identity');
        return result(reply);
      }
      // The manager allows re-entry by holder. Distinguish concurrent calls by the same agent.
      const holder = actor + ':' + randomUUID();
      const key = 'numbers/' + bundle + '/' + encodeURIComponent(reply.id);
      const locks = getResourceLockManager();
      const lock = await locks.acquire(holder, key, 'exclusive');
      if (!lock.acquired) return { ok: false, code: 'LOCK_FAILED', error: 'Another edit is in progress in this Numbers document.' };
      try {
        if (ctx.abortSignal.aborted) return { ok: false, code: 'ABORTED', error: 'aborted' };
        editing = true;
        return result(await invoke(bundle, { ...payload, ...reply }, ctx.abortSignal));
      } finally {
        locks.release(holder, key);
      }
    }
    return installed ? noDocument([]) : unavailable(NUMBERS_UNAVAILABLE_REASON.missing);
  } catch (error) {
    if (ctx.abortSignal.aborted) {
      return { ok: false, code: 'ABORTED', error: editing
        ? 'Numbers editing was stopped. Some changes may already be in the document. Check it before retrying.'
        : 'aborted' };
    }
    // execFile's message can include all cell data. Prefer stderr and never echo the command.
    const diagnostic = error && typeof error === 'object' && 'stderr' in error ? error.stderr : error;
    if (isAppleEventsDenied(diagnostic)) {
      return { ok: false, code: 'NUMBERS_AUTOMATION_DENIED',
        error: 'Allow Neo to control Numbers in System Settings > Privacy & Security > Automation.' };
    }
    ctx.logger.warn('Numbers automation failed', { operation: payload.operation, editing, kind: failureKind(error) });
    return { ok: false, code: 'EXECUTION_FAILED', error: 'Numbers could not confirm the operation. Check the document before retrying.' };
  }
}
