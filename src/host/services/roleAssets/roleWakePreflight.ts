import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { ROLE_PROACTIVITY as policy } from '../../../shared/constants';
import type { Message } from '../../../shared/contract/message';
import type { RoleProactivityConfig } from '../../../shared/contract/roleAssets';
import { mailEventKey } from '../../cron/mailEventKey';
import { isAppleEventsDenied } from '../../connectors/native/appleScriptFailure';
import { createLogger } from '../infra/logger';
import { getProjectKey, getRoleDir } from './roleAssetPaths';
import { parseRoleHistoryLine, loadRoleHistory } from './roleAssetService';
import { lastWakeDateFromHistory, resolveWakeExternalDelta } from './roleWakeFindWork';
import { inspectWakeSources } from './roleFirstWake';

const logger = createLogger('RoleWakePreflight');
const limit = policy.WAKE_SOURCE_LIMIT;

interface Inputs {
  roleId: string;
  incomplete: boolean;
  workspacePath?: string;
  config: RoleProactivityConfig;
  productEntries: string[];
  sources: Awaited<ReturnType<typeof inspectWakeSources>>;
  declaredWakeTools?: string[];
}

interface Preflight {
  skipReason?: string;
  unverified?: boolean;
  unreadable?: boolean;
  commit?: (output: string, messages: Message[]) => Promise<void>;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// There is no session before the wake. Leave matched user rules (including
// role-scoped asks) to the normal run, which owns the approval flow.
async function mayRead(roleId: string, tool: string, filePath?: string) {
  const { getPermissionModeManager } = await import('../../permissions/modes');
  const { getPolicyEngine } = await import('../../permissions/policyEngine');
  const request = { tool, level: 'read' as const, description: 'cadence', roleId, filePath };
  return getPermissionModeManager().evaluate(request) === 'allow'
    && !getPolicyEngine().matchUserRules(request).length;
}

async function products(roleId: string, root: string, entries: string[]) {
  const stamps = [];
  for (const line of entries) {
    const entry = parseRoleHistoryLine(line);
    if (!entry) return;
    const ref = entry.artifactRef;
    // Summary-only write-backs have no file. Track the immutable history text
    // without treating a missing product reference as a readable path.
    if (ref === '-' && entry.artifactLabel === entry.summary) {
      stamps.push([line]);
      continue;
    }
    if (!ref || ref === '-') return;
    const file = path.resolve(root, ref);
    if (!file.startsWith(root + path.sep) || !(await mayRead(roleId, 'Read', file))) return;
    const resolved = await fs.realpath(file);
    if (resolved !== file) return;
    const stat = await fs.stat(resolved, { bigint: true });
    if (!stat.isFile()) return;
    stamps.push([line, String(stat.ino), String(stat.mtimeNs), String(stat.size)]);
  }
  return stamps;
}

type Observation = { kind: 'unknown' | 'lost' | 'unreadable' } | { kind: 'read'; stamp: string; seenKeys?: string[]; accounts?: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Neither native list exposes a total. Reserve one extra row at the
// coverage boundary: exactly capacity rows are complete, a sentinel row
// means the read cannot certify the whole source. Never hash a prefix.
function coveredRows(result: unknown, capacity: number) {
  if (!isRecord(result) || 'partial' in result || 'truncated' in result || 'hasMore' in result) return;
  const rows = result.data;
  if (Array.isArray(rows) && rows.length <= capacity && rows.every(isRecord)) return rows;
}

// Native Mail exposes a prefix, not an offset. Grow a full prefix until a
// short response proves coverage. A capped or inconsistent prefix is unknown.
async function inboxKeys(account: string, signal: AbortSignal, list: (size: number) => Promise<unknown>) {
  let previous: string[] = [];
  for (let probe = 0; probe < policy.WAKE_MAIL_MAX_PROBES && !signal.aborted; probe++) {
    const size = limit * 2 ** probe;
    const last = probe === policy.WAKE_MAIL_MAX_PROBES - 1;
    const rows = coveredRows(await list(last ? size + 1 : size), size);
    if (!rows) return;
    const keys: string[] = [];
    for (const row of rows) {
      if (typeof row.id !== 'number' || !Number.isSafeInteger(row.id) || row.id <= 0
        || (row.account != null && row.account !== account) || (row.mailbox != null && row.mailbox !== 'INBOX')) return;
      keys.push(digest(mailEventKey(account, 'INBOX', row.id)));
    }
    if (new Set(keys).size !== keys.length || previous.some((key, i) => keys[i] !== key)) return;
    if (last || keys.length < size) return keys;
    previous = keys;
  }
}

async function observe(roleId: string, id: string, tools: string[], signal: AbortSignal): Promise<Observation> {
  const unknown = { kind: 'unknown' } as const;
  if ((id !== 'mail' && id !== 'calendar') || !tools.includes(id)) return unknown;
  const { isNativeReadOnlyConnectorTool } = await import('../../permissions/connectorToolAccess');
  if (!isNativeReadOnlyConnectorTool(id) || !(await mayRead(roleId, id))) return unknown;
  const { getConnectorRegistry } = await import('../../connectors/registry');
  const connector = getConnectorRegistry().get(id);
  if (!connector) return unknown;
  try {
    const status = await connector.getStatus();
    if (status.errorCode === 'not_authorized' || status.settingsPane === 'calendars') return { kind: 'lost' };
    if (!status.connected || status.readiness !== 'ready' || status.noAccessibleItems) return unknown;
    const mail = id === 'mail';
    const binding = await connector.execute(mail ? 'list_accounts' : 'list_calendars', {});
    if (!Array.isArray(binding.data) || !binding.data.length || binding.data.some(
      (item: unknown) => {
        const name = mail && isRecord(item) ? item.name : item;
        return typeof name !== 'string' || !name.trim();
      },
    )) return unknown;
    // Like the cron poller, read the local list. Only the approved mail tool
    // owns account refresh; the preflight must never initiate it.
    if ('partial' in binding || 'truncated' in binding || 'hasMore' in binding) return unknown;
    if (mail) {
      const accounts = binding.data.map((item: { name: string }) => String(item.name)).sort();
      if (new Set(accounts).size !== accounts.length) return unknown;
      const seenKeys: string[] = [];
      for (const account of accounts) {
        const keys = await inboxKeys(account, signal, size => connector.execute('list_messages', {
          account, mailbox: 'INBOX', limit: size, scan_limit: size,
        }));
        if (!keys) return unknown;
        seenKeys.push(...keys);
      }
      return { kind: 'read', stamp: digest([id, accounts, 'INBOX']), seenKeys, accounts };
    }
    // The connector accepts up to 200, including our lookahead row.
    const rows = coveredRows(await connector.execute('list_events', { limit: limit + 1 }), limit);
    if (!rows) return unknown;
    if (rows.some(row => typeof row.uid !== 'string' || !row.uid || !Number.isFinite(row.startAtMs) || !Number.isFinite(row.endAtMs))) return unknown;
    return { kind: 'read', stamp: digest([id, binding.data, rows.map(digest).sort()]) };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'not_authorized' || isAppleEventsDenied(error)) return { kind: 'lost' };
    logger.warn('Wake connector read failed', { id, code });
    return { kind: 'unreadable' };
  }
}

async function boundedRead(roleId: string, id: string, tools: string[]): Promise<Observation> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([observe(roleId, id, tools, controller.signal), new Promise<Observation>(resolve => {
      timer = setTimeout(() => resolve({ kind: 'unreadable' }), policy.WAKE_OBSERVE_TIMEOUT_MS);
    })]);
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}

// Serialize checkpoint replacement only. Model work can overlap. The latest attempt
// owns the pending token, so a stalled older completion cannot overwrite its cursor.
const writes = new Map<string, Promise<void>>();
type Checkpoint = { at?: number; hash?: string; seenKeys?: string[]; pending?: string };
async function update(file: string, change: (state: Checkpoint) => object | undefined) {
  const write = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const raw = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    let state: Checkpoint;
    try { state = JSON.parse(raw) as Checkpoint; } catch { state = {}; }
    const next = change(state ?? {});
    if (!next) return;
    const temp = file + '.' + randomUUID();
    try {
      await fs.writeFile(temp, JSON.stringify(next), { mode: 0o600 });
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
  });
  writes.set(file, write);
  try { await write; } finally { if (writes.get(file) === write) writes.delete(file); }
}

async function checkInputs(input: Inputs): Promise<Preflight> {
  const { roleId, sources, workspacePath, productEntries, config, declaredWakeTools = [] } = input;
  const unknown = { unverified: true };
  try {
    const { resolveAgent } = await import('../../agent/agentRegistry');
    const cli = resolveAgent(roleId)?.connectors?.length
      ? await (await import('../../cron/cronConnectorLost')).refreshLostCoreCliConnectors(roleId)
      : { kind: 'none' } as const;
    if (cli.kind === 'lost') return { skipReason: 'connector_lost:' + cli.ids.join(',') };
    if (!sources) return unknown;
    const ids = sources.nativeIds;
    const reads = await Promise.all(ids.map(id => boundedRead(roleId, id ?? '', declaredWakeTools)));
    const lost = ids.filter((_, i) => reads[i].kind === 'lost');
    if (lost.length) return { skipReason: 'connector_lost:' + lost.join(',') };
    if (reads.some(read => read.kind === 'unreadable')) return { ...unknown, unreadable: true };
    if (input.incomplete || reads.some(read => read.kind !== 'read') || cli.kind !== 'none' || sources.unsupported) return unknown;
    if (!workspacePath || (!productEntries.length && !ids.length)) return {};
    const root = await fs.realpath(workspacePath);
    if (productEntries.length && declaredWakeTools.length && !declaredWakeTools.some(name => name.toLowerCase() === 'read')) return unknown;
    const stamps = await products(roleId, root, productEntries);
    if (!stamps || (!ids.length && stamps.every(stamp => stamp.length === 1))) return unknown;
    const seenKeys = reads.flatMap(read => read.kind === 'read' ? read.seenKeys ?? [] : []);
    const bindings = reads.map(read => read.kind === 'read' && read.stamp);
    const hash = digest([roleId, root, config, declaredWakeTools, stamps, ids, bindings]);
    const file = path.join(getRoleDir(roleId), 'wake-inputs-' + getProjectKey(workspacePath) + '.json');
    const at = Date.now();
    const pending = randomUUID();
    let unchanged = false;
    await update(file, state => {
      const known = new Set(state.seenKeys);
      unchanged = Array.isArray(state.seenKeys) && known.size === seenKeys.length && seenKeys.every(key => known.has(key))
        && !state.pending && state.hash === hash && typeof state.at === 'number'
        && state.at <= at && at - state.at < policy.WAKE_CHECKPOINT_TTL_MS;
      if (!unchanged) return { ...state, pending };
    });
    if (unchanged) return { skipReason: 'no_delta' };
    return {
      async commit(output, messages) {
        if (!policy.DECISION_TAG_PATTERN.test(output) || /未读取|could not read|unable to read/i.test(output)) return;
        const results = messages.flatMap(m => m.toolResults ?? []);
        if (results.some(result => !result.success)) return;
        const calls = messages.flatMap(m => m.toolCalls ?? []);
        const successful = calls.filter(call => results.some(result => result.toolCallId === call.id && result.success));
        if (!ids.every((id, i) => {
          const read = reads[i];
          if (read.kind !== 'read') return false;
          if (id === 'calendar') return successful.some(call => call.name === id && call.arguments.action === 'list_events');
          return read.accounts?.every(account => successful.some(call => call.name === 'mail'
            && call.arguments.action === 'list_messages' && !call.arguments.query
            && String(call.arguments.mailbox ?? 'INBOX').toUpperCase() === 'INBOX'
            && (!call.arguments.account || call.arguments.account === account)));
        })) return;
        await update(file, state => state.pending === pending ? { at, hash, seenKeys } : undefined)
          .catch(() => logger.warn('Wake checkpoint write failed', { roleId }));
      },
    };
  } catch {
    logger.warn('Wake inputs could not be verified', { roleId });
    return unknown;
  }
}

export async function preflightCadence(
  roleId: string, workspacePath: string | undefined, config: RoleProactivityConfig, declaredWakeTools?: string[],
) {
  let incomplete = false;
  const history = await loadRoleHistory(roleId, Number.MAX_SAFE_INTEGER, () => { incomplete = true; });
  const productEntries = history.filter(line => !line.includes(policy.WAKE_SESSION_TITLE_PREFIX));
  const sources = await inspectWakeSources(declaredWakeTools);
  const result = await checkInputs({ incomplete, roleId, workspacePath, config, productEntries, sources, declaredWakeTools });
  const externalDelta = result.skipReason ? undefined : await resolveWakeExternalDelta({
    sourceNames: sources?.names ?? [], roleId, config, hasProducts: productEntries.length > 0,
    lastWakeDate: lastWakeDateFromHistory(history),
  });
  const empty = !result.unverified && !productEntries.length && !externalDelta?.sourceNames.length;
  return { ...result, externalDelta, empty };
}
