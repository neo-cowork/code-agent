import type { Client } from '@modelcontextprotocol/client';
import { MCP_TIMEOUTS } from '../../shared/constants';
import { runningBundlePids } from './cuaRunningApps';
import { parseCuaAppRecords } from '../permissions/cuaAppTarget';
import { CUA_DRIVER_SERVER_NAME } from './types';

type Receipt = Awaited<ReturnType<Client['callTool']>>;

// Read the same driver's macOS process snapshot as the permission resolver.
// Never reuse a pre-launch snapshot or let a failed read replay the launch.
async function runningPids(client: Client, bundle: string, signal?: AbortSignal): Promise<Set<number>> {
  const pids = new Set<number>();
  try {
    const result = await client.callTool({ name: 'list_apps', arguments: {} }, {
      timeout: MCP_TIMEOUTS.TOOL_RETRY, signal,
    });
    if (result.isError) return pids;
    const apps = parseCuaAppRecords({ structured: result.structuredContent, output: null }, 'apps');
    const verified = await runningBundlePids(bundle, signal);
    for (const { bundle_id: bundleId, running, pid } of apps ?? []) {
      if (bundleId === bundle && (running === true || running === undefined)
        && typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 && verified.has(pid)) {
        pids.add(pid);
      }
    }
  } catch {
    return new Set();
  }
  return pids;
}

export async function reconcileCuaLaunchAppPid(
  server: string, tool: string, args: Record<string, unknown>,
  receipt: Receipt, client: Client, signal?: AbortSignal,
): Promise<Receipt> {
  if (server !== CUA_DRIVER_SERVER_NAME || tool !== 'launch_app' || receipt.isError) return receipt;
  const raw = receipt.structuredContent;
  const data = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : undefined;
  const bundle = args.bundle_id ?? data?.bundle_id;
  const live = typeof bundle === 'string' && bundle.trim()
    ? await runningPids(client, bundle.trim(), signal) : new Set<number>();
  const reported = data?.pid;
  // With multiple instances only a verified original PID disambiguates the target.
  const pid = typeof reported === 'number' && live.has(reported)
    ? reported : live.size === 1 ? [...live][0] : undefined;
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
