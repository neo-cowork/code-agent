// ============================================================================
// 工具授权（N-PERM-GRANT-TIERS）：session / run / 24h
// ============================================================================
// 审批卡「到这次做完为止」/「24 小时内允许」的真源。与 renderer 权限记忆
// （permissionStore，进程内存 + localStorage，host 与无人值守面看不见）不同，
// 这里归 host 持有：cron/停车审批、手机 companion 应答与设置页台账都消费同一份。
//
//   run 档：key = sessionId + tool [+ target]，只活在本进程。run 结束由
//           runFinalizer 统一清除（对话里 = 本轮任务做完；cron = 本次运行）。
//           进程重启即失效 = 下一次询问，fail-safe。
//   24h 档：key = tool [+ target]，expiresAt = grantedAt + 24h，落
//           tool_permission_grants 表（schemaToolGrants），重启不破坏承诺。
//
// 匹配 key 纪律：铸造与消费两侧的 target 都取 toolExecutor 透传的
// standingGrantTarget（external）、browserSessionGrant.target（浏览器）或 commandGrantTarget（终端/进程 24h）。
// null 只匹配 null——无 target 的
// 工具级授权绝不放大成「对任何去向都允许」。时钟注入：match/list 的 now 参数
// 缺省才是 Date.now()（调用边），测试注入同一判据。
// 本模块不注册任何 agent 可调用工具（no-self-revoke），消费方见
// preAskGrant.ts / grantLedger.ts / orchestratorPermissions.ts。

import path from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { TOOL_GRANT_TIERS } from '../../shared/constants/timeouts';
import { usesCommand24hGrant } from './commandGrantTarget';
import { getDatabase } from '../services/core/databaseService';
import { isBashToolName } from '../tools/toolNames';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('ToolGrantStore');

export type ToolGrantTier = 'session' | 'run' | '24h' | 'always';

/** 「始终允许」与 24h 档同表同键，只是到期时刻取不到；撤销走同一条。 */
const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;

export type ToolGrantListItem =
  | { tier: 'run' | 'session'; tool: string; target: string | null; sessionId: string; grantedAt: number; expiresAt: null }
  | { tier: '24h'; tool: string; target: string | null; sessionId: null; grantedAt: number; expiresAt: number }
  | { tier: 'always'; tool: string; target: string | null; sessionId: null; grantedAt: number; expiresAt: null };

interface GrantRow {
  tool_key: string;
  tool_name: string;
  target: string | null;
  granted_at: number;
  expires_at: number;
}

/** run 档内存行的存键；与 24h 档的 tool_key 同构。 */
function toolKey(tool: string, target: string | null): string {
  return target ? `${tool}\u0000${target}` : tool;
}

class ToolGrantRepository {
  private readonly upsertStmt: BetterSqlite3.Statement;
  private readonly deleteStmt: BetterSqlite3.Statement;
  private readonly listStmt: BetterSqlite3.Statement;

  constructor(db: BetterSqlite3.Database) {
    this.upsertStmt = db.prepare(`
      INSERT INTO tool_permission_grants (tool_key, tool_name, target, granted_at, expires_at)
      VALUES (@toolKey, @tool, @target, @grantedAt, @expiresAt)
      ON CONFLICT(tool_key) DO UPDATE SET
        granted_at = excluded.granted_at,
        expires_at = excluded.expires_at
    `);
    this.deleteStmt = db.prepare('DELETE FROM tool_permission_grants WHERE tool_key = ?');
    this.listStmt = db.prepare(
      'SELECT tool_key, tool_name, target, granted_at, expires_at FROM tool_permission_grants ORDER BY granted_at ASC',
    );
  }

  upsert(tool: string, target: string | null, grantedAt: number, expiresAt: number): void {
    this.upsertStmt.run({ toolKey: toolKey(tool, target), tool, target, grantedAt, expiresAt });
  }

  delete(tool: string, target: string | null): boolean {
    return this.deleteStmt.run(toolKey(tool, target)).changes > 0;
  }

  list(): GrantRow[] {
    return this.listStmt.all() as GrantRow[];
  }
}

function isExpired(expiresAt: number | null | undefined, now: number): boolean {
  return typeof expiresAt === 'number' && Number.isFinite(expiresAt) && now >= expiresAt;
}

/** run 档全部状态（sessionId → (scopeKey → (toolKey → 批准时刻))），进程内。放模块级而不是
 * 绑定对象里：db 懒绑定失败不落缓存、每次调用重试（rework r2），db 不可用期间
 * 铸的 run 档授权不跟着绑定状态一起被丢掉——run 档本就不依赖 db。 */
const SESSION_FALLBACK_SCOPE = '__session__';
const runs = new Map<string, Map<string, Map<string, number>>>();
// Session grants survive turn finalization, but never process/database replacement.
const sessions = new Map<string, Map<string, number>>();
const resetListeners = new Set<() => void>();

export function registerToolGrantResetListener(listener: () => void): void {
  resetListeners.add(listener);
}

let repo: ToolGrantRepository | null = null;
let boundDb: BetterSqlite3.Database | null = null;
/** 是否发生过任何绑定（含显式 null）。false = 从未绑定 → 懒解析，失败不置位（下次重试）。 */
let bindAttempted = false;

export function bindToolGrantDatabase(db: BetterSqlite3.Database | null, fresh = false): void {
  if (!fresh && bindAttempted && boundDb === db) return;
  // 重绑（fresh 或换 db）沿用既有语义：run 档随旧 store 一起作废。首次绑定不动——
  // 此前 db 不可用期间铸的 run 档照常活到 run 结束。
  if (fresh || bindAttempted) {
    runs.clear();
    sessions.clear();
    for (const listener of resetListeners) listener();
  }
  boundDb = db;
  repo = db ? new ToolGrantRepository(db) : null;
  bindAttempted = true;
}

/** 懒绑定（对齐 appGrantStore.currentStore）：失败不缓存，下次调用再试——
 * db 晚一拍可用时 24h 档不再永久 no-op。db=null → 只剩 run 档内存桶。 */
function ensureRepoBound(): void {
  if (bindAttempted) return;
  try {
    const db = getDatabase().getDb();
    if (!db) {
      logger.warn('toolGrantStore: database not initialised yet; 24h tier skipped this call, will retry', {
        hasDb: false,
      });
      return;
    }
    bindToolGrantDatabase(db);
  } catch (error) {
    logger.warn('toolGrantStore: lazy database bind failed; 24h tier skipped this call, will retry', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function mintRun(sessionId: string, tool: string, target: string | null, grantedAt: number, scopeKey?: string): void {
  if (!sessionId) return;
  const scope = scopeKey || SESSION_FALLBACK_SCOPE;
  let sessionScopes = runs.get(sessionId);
  if (!sessionScopes) {
    sessionScopes = new Map();
    runs.set(sessionId, sessionScopes);
  }
  let bucket = sessionScopes.get(scope);
  if (!bucket) {
    bucket = new Map();
    sessionScopes.set(scope, bucket);
  }
  bucket.set(toolKey(tool, target), grantedAt);
}

/** run 档优先（更窄）；两档 target 都要求精确一致（null 只匹配 null）。 */
function match(
  sessionId: string | null | undefined,
  tool: string,
  target: string | null,
  now: number,
  commandTarget?: string | null,
  scopeKey?: string,
): ToolGrantTier | null {
  const key = toolKey(tool, target);
  const scope = scopeKey || SESSION_FALLBACK_SCOPE;
  if (sessionId && runs.get(sessionId)?.get(scope)?.has(key)) return 'run';
  if (sessionId && sessions.get(sessionId)?.has(key)) return 'session';
  // The null-target legacy rows remain in the ledger but are no longer usable as 24h grants.
  const timedTarget = usesCommand24hGrant(tool) ? commandTarget || undefined : target;
  if (timedTarget === undefined) return null;
  const timedKey = toolKey(tool, timedTarget);
  const hit = repo?.list().find(
    (row) => row.tool_key === timedKey && !isExpired(row.expires_at, now),
  );
  if (!hit) return null;
  return hit.expires_at === NEVER_EXPIRES ? 'always' : '24h';
}

/** 台账消费：run 档全列（按 (sessionId, tool, target) 合并为一行）；24h 档未过期的才列。 */
function listGrants(now: number): ToolGrantListItem[] {
  const items: ToolGrantListItem[] = [];
  for (const [sessionId, sessionScopes] of runs) {
    const mergedByToolKey = new Map<string, number>();
    for (const bucket of sessionScopes.values()) {
      for (const [key, grantedAt] of bucket) {
        const prev = mergedByToolKey.get(key);
        if (prev === undefined || grantedAt > prev) mergedByToolKey.set(key, grantedAt);
      }
    }
    for (const [key, grantedAt] of mergedByToolKey) {
      const { tool, target } = splitToolKey(key);
      items.push({ tier: 'run', tool, target, sessionId, grantedAt, expiresAt: null });
    }
  }
  for (const [sessionId, bucket] of sessions) {
    for (const [key, grantedAt] of bucket) {
      items.push({ tier: 'session', ...splitToolKey(key), sessionId, grantedAt, expiresAt: null });
    }
  }
  for (const row of repo?.list() ?? []) {
    if (isExpired(row.expires_at, now)) continue;
    const base = { tool: row.tool_name, target: row.target, sessionId: null, grantedAt: row.granted_at };
    items.push(row.expires_at === NEVER_EXPIRES
      ? { ...base, tier: 'always', expiresAt: null }
      : { ...base, tier: '24h', expiresAt: row.expires_at });
  }
  return items;
}

function revokeRun(sessionId: string, tool: string, target: string | null): boolean {
  const sessionScopes = runs.get(sessionId);
  if (!sessionScopes) return false;
  const key = toolKey(tool, target);
  let removed = false;
  for (const [scope, bucket] of sessionScopes) {
    if (bucket.delete(key)) {
      removed = true;
      if (bucket.size === 0) sessionScopes.delete(scope);
    }
  }
  if (sessionScopes.size === 0) runs.delete(sessionId);
  return removed;
}

function splitToolKey(key: string): { tool: string; target: string | null } {
  const separator = key.indexOf('\u0000');
  if (separator === -1) return { tool: key, target: null };
  return { tool: key.slice(0, separator), target: key.slice(separator + 1) };
}

export function mintToolRunGrant(
  sessionId: string,
  tool: string,
  target: string | null = null,
  grantedAt: number = Date.now(),
  scopeKey?: string,
): void {
  mintRun(sessionId, tool, target, grantedAt, scopeKey);
}

export function mintTool24hGrant(tool: string, target: string | null = null, grantedAt: number = Date.now()): void {
  ensureRepoBound();
  repo?.upsert(tool, target, grantedAt, grantedAt + TOOL_GRANT_TIERS.TIER_24H_MS);
}

/** 改文件的几个工具共用一条「存到这个文件夹」授权；命令单独一条。 */
function folderGrantTool(tool: string): string {
  return isBashToolName(tool) ? 'Bash' : 'Write';
}

export function mintFolderGrant(tool: string, folder: string, now?: number): void {
  mintToolAlwaysGrant(folderGrantTool(tool), folder, now);
}

/** 授权文件夹本身和它里面的子文件夹都算。 */
export function matchFolderGrant(tool: string, folder: string): boolean {
  for (let current = folder; ; current = path.dirname(current)) {
    if (matchToolGrant(undefined, folderGrantTool(tool), current) === 'always') return true;
    if (path.dirname(current) === current) return false;
  }
}

export function mintToolAlwaysGrant(tool: string, target: string | null = null, grantedAt: number = Date.now()): void {
  ensureRepoBound();
  repo?.upsert(tool, target, grantedAt, NEVER_EXPIRES);
}

/** 命中返回档位（ledgerReason 用 tool_grant:<tier>）；不命中 null。 */
export function matchToolGrant(
  sessionId: string | null | undefined,
  tool: string,
  target: string | null = null,
  now: number = Date.now(),
  commandTarget?: string | null,
  scopeKey?: string,
): ToolGrantTier | null {
  ensureRepoBound();
  return match(sessionId, tool, target, now, commandTarget, scopeKey);
}

export function listToolGrants(now: number = Date.now()): ToolGrantListItem[] {
  ensureRepoBound();
  return listGrants(now);
}

export function revokeToolRunGrant(sessionId: string, tool: string, target: string | null = null): boolean {
  return revokeRun(sessionId, tool, target);
}

export function revokeTool24hGrant(tool: string, target: string | null = null): boolean {
  ensureRepoBound();
  return repo?.delete(tool, target) ?? false;
}

/** run/scope 结束清 run 档；传 scopeKey 仅清该作用域，缺省则整会话清空（fail-closed / 测试清理）。 */
export function clearToolRunGrants(sessionId: string, scopeKey?: string): void {
  if (!scopeKey) {
    runs.delete(sessionId);
    return;
  }
  const sessionScopes = runs.get(sessionId);
  if (!sessionScopes) return;
  sessionScopes.delete(scopeKey);
  if (sessionScopes.size === 0) runs.delete(sessionId);
}

export function mintToolSessionGrant(sessionId: string, tool: string, target: string, grantedAt: number = Date.now()): void {
  if (!sessionId || !target) return;
  ensureRepoBound();
  const bucket = sessions.get(sessionId) ?? new Map<string, number>();
  bucket.set(toolKey(tool, target), grantedAt);
  sessions.set(sessionId, bucket);
}

export function revokeToolSessionGrant(sessionId: string, tool: string, target: string): boolean {
  return sessions.get(sessionId)?.delete(toolKey(tool, target)) ?? false;
}
