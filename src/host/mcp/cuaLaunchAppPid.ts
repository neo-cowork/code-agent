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

async function runningPids(
  client: Client, bundle: string, reported: unknown, signal?: AbortSignal,
): Promise<Set<number>> {
  const apps = await driverSnapshot(client, signal);
  if (signal?.aborted) return new Set();
  try {
    const live = await runningBundlePids(bundle, signal);
    if (signal?.aborted) return new Set();
    if (typeof reported === 'number' && !live.has(reported)) forgetCuaAppIdentity(reported, bundle);
    for (const app of apps ?? []) {
      if (app.bundle_id === bundle && typeof app.pid === 'number' && !live.has(app.pid)) {
        forgetCuaAppIdentity(app.pid, bundle);
      }
    }
    return live;
  } catch {
    return new Set();
  }
}

export async function reconcileCuaLaunchAppPid(
  server: string, tool: string, args: Record<string, unknown>,
  receipt: Receipt, client: Client, signal?: AbortSignal,
): Promise<Receipt | null> {
  if (server !== CUA_DRIVER_SERVER_NAME || tool !== 'launch_app' || receipt.isError) return receipt;
  if (signal?.aborted) return null;
  const raw = receipt.structuredContent;
  const data = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : undefined;
  const bundle = args.bundle_id ?? data?.bundle_id;
  const reported = data?.pid;
  const live = typeof bundle === 'string' && bundle.trim()
    ? await runningPids(client, bundle.trim(), reported, signal) : new Set<number>();
  if (signal?.aborted) return null;
  // With multiple instances only a verified original PID disambiguates the target.
  const pid = typeof reported === 'number' && live.has(reported)
    ? reported : live.size === 1 ? [...live][0] : undefined;
  if (pid !== undefined && pid !== reported && typeof bundle === 'string') {
    noteCuaLaunchCorrection(pid, bundle.trim());
  }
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
