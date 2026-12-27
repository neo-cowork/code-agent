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

async function verifiedLaunchPid(
  client: Client, bundle: string, reported: unknown, signal?: AbortSignal,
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
  const pid = bundle ? await verifiedLaunchPid(client, bundle, reported, signal) : undefined;
  if (pid !== undefined && pid !== reported) noteCuaLaunchCorrection(pid, bundle);
  const text = (receipt.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('');
  const corrected = text.replace(/(\bpid["']?\s*[:=]?\s*["']?)\d+/gi,
    (match, prefix: string) => pid === undefined ? match : prefix + pid);
  if (pid !== undefined && pid === reported && corrected === text) return receipt;

  const structuredContent = { ...data };
  if (pid === undefined) delete structuredContent.pid;
  else structuredContent.pid = pid;
  // Window handles from a different process cannot be attributed to the replacement.
  if (pid !== reported && Array.isArray(data?.windows) && data.windows.length) {
    structuredContent.windows = [];
    if ('window_ready' in structuredContent) structuredContent.window_ready = false;
    if (data.launch_state && typeof data.launch_state === 'object') {
      structuredContent.launch_state = { ...data.launch_state, window_ready: false };
    }
  }
  const message = pid === undefined
    ? 'Launch PID unconfirmed. Call list_apps first to confirm the running app before targeting it.'
    : corrected !== text ? corrected : `Launched app (pid ${pid})`;
  return { ...receipt, content: [{ type: 'text', text: message }], structuredContent };
}
