import type { Client } from '@modelcontextprotocol/client';
import { MCP_TIMEOUTS } from '../../shared/constants';
import { forgetCuaAppIdentity } from './cuaNarration';
import { runningBundlePids } from './cuaRunningApps';
import { noteCuaLaunchCorrection, parseCuaAppRecords } from '../permissions/cuaAppTarget';
import { CUA_DRIVER_SERVER_NAME } from './types';

type Receipt = Awaited<ReturnType<Client['callTool']>>;

// A driver snapshot may be stale in either direction. Use its rows only to
// retire obsolete narration entries, never to narrow the OS instance set.
async function driverSnapshot(client: Client, signal?: AbortSignal) {
  try {
    const result = await client.callTool({ name: 'list_apps', arguments: {} }, {
      timeout: MCP_TIMEOUTS.TOOL_RETRY, signal,
    });
    return result.isError ? null : parseCuaAppRecords({ structured: result.structuredContent, output: null }, 'apps');
  } catch {
    return null;
  }
}

// PID mentions are consistency checks, never a source of process identity.
// A window row or a later targeting hint may be the only stale reference.
function referencedPids(text: string, data?: Record<string, unknown>) {
  const pids = new Set(Array.from(text.matchAll(/\bpid["']?\s*[:=]?\s*["']?(\d+)/gi), match => Number(match[1])));
  for (const structured of [data, data?.launch_state]) {
    const windows = parseCuaAppRecords({ structured, output: null }, 'windows');
    for (const row of windows ?? []) {
      if (typeof row.pid === 'number') pids.add(row.pid);
      else if (typeof row.pid === 'string' && /^\d+$/.test(row.pid)) pids.add(Number(row.pid));
    }
  }
  return pids;
}

async function verifiedLaunchPid(
  client: Client, bundle: string, reported: unknown, references: Set<number>, signal?: AbortSignal,
): Promise<number | undefined> {
  if (signal?.aborted) return;
  const apps = await driverSnapshot(client, signal);
  if (signal?.aborted) return;
  try {
    const { pids: live, complete } = await runningBundlePids(bundle, signal);
    if (signal?.aborted) return;
    const original = typeof reported === 'number' && live.has(reported) ? reported : undefined;
    // An incomplete scan can prove membership, but cannot disprove it or establish uniqueness.
    if (!complete) return original;
    if (typeof reported === 'number' && !live.has(reported)) forgetCuaAppIdentity(reported, bundle);
    for (const pid of references) {
      if (!live.has(pid)) forgetCuaAppIdentity(pid, bundle);
    }
    for (const app of apps ?? []) {
      if (app.bundle_id === bundle && typeof app.pid === 'number' && !live.has(app.pid)) {
        forgetCuaAppIdentity(app.pid, bundle);
      }
    }
    return original ?? (live.size === 1 ? [...live][0] : undefined);
  } catch {
    return undefined;
  }
}

export function isMacCuaLaunch(server: string, tool: string): boolean {
  return process.platform === 'darwin' && server === CUA_DRIVER_SERVER_NAME && tool === 'launch_app';
}

function withoutLaunchWindows(data: Record<string, unknown>) {
  const copy = { ...data };
  delete copy.window_id;
  if ('windows' in copy) copy.windows = [];
  if ('window_ready' in copy) copy.window_ready = false;
  return copy;
}

export async function reconcileCuaLaunchAppPid(
  server: string, tool: string, args: Record<string, unknown>,
  receipt: Receipt, client: Client, signal?: AbortSignal,
): Promise<Receipt> {
  if (!isMacCuaLaunch(server, tool) || receipt.isError) return receipt;
  const raw = receipt.structuredContent;
  const data = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : undefined;
  const requested = args.bundle_id ?? data?.bundle_id;
  const bundle = typeof requested === 'string' ? requested.trim() : '';
  const reported = data?.pid;
  const text = (receipt.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('');
  const references = referencedPids(text, data);
  const pid = bundle ? await verifiedLaunchPid(client, bundle, reported, references, signal) : undefined;
  if (pid !== undefined && pid === reported && [...references].every(value => value === pid)) return receipt;

  // Window handles belong to the original process. Rebuild the summary so
  // inline handles and additional text blocks cannot survive a PID change.
  const structuredContent = withoutLaunchWindows(data ?? {});
  const state = data?.launch_state;
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    structuredContent.launch_state = withoutLaunchWindows(state as Record<string, unknown>);
  }
  let message: string;
  if (pid === undefined) {
    delete structuredContent.pid;
    message = 'Launch PID unconfirmed. Call list_apps first to confirm the running app before targeting it.';
  } else {
    noteCuaLaunchCorrection(pid, bundle);
    structuredContent.pid = pid;
    const name = typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : 'app';
    const background = /\(pid \d+\) in background\b/.test(text);
    message = `Launched ${name} (pid ${pid})${background ? ' in background' : ''}`;
  }
  return { ...receipt, content: [{ type: 'text', text: message }], structuredContent };
}
