import type Database from 'better-sqlite3';
import type { ChannelAccount } from '../../../shared/contract/channel';
import { feishuReportTarget } from '../../channels/feishu/reportTarget';
import { reportTarget as telegramReportTarget } from '../../channels/telegram/reportTarget';

export interface UnattendedFeishuDmTarget {
  accountId: string;
  chatId: string;
  senderId: string;
  targetHash: string;
  /** Set when an expert's own chat choice picked this target; it stops being valid once that choice changes. */
  binding?: { role: string; generation: string };
}

type UnattendedPrivateChatNoSendReason =
  | 'matched_telegram_chat'
  | 'chat_revoked'
  | 'result_channel_not_private_chat'
  | 'result_person_not_confirmed'
  | 'multiple_confirmed_chats'
  | 'no_confirmed_chat';

export type UnattendedPrivateChatResolution =
  | {
    ok: true;
    target: UnattendedFeishuDmTarget;
    matchedBy: 'role_binding' | 'result_channel' | 'single_confirmed_chat';
  }
  | {
    ok: false;
    reason: UnattendedPrivateChatNoSendReason;
  };

export interface ChannelLookup {
  getAccount?: (id: string) => ChannelAccount | undefined;
  getActiveChannel?: (id: string) => unknown;
}

interface ReportDmRow {
  target: string;
  account: string;
  chat: string;
  sender: string | null;
}

interface ValidatedDm {
  target: string;
  account: string;
  chat: string;
  sender: string | null;
  platform: 'feishu' | 'telegram';
  accountName: string;
}

interface ActiveTargetMatcher {
  status?: string;
  matchesReportTarget?: (...args: string[]) => boolean;
}

/** Validate a stored role_report_dm row against current channel account config. */
export function computeConfiguredReportTarget(
  entry: ChannelAccount | undefined,
  accountId: string,
  chat: string,
  sender?: string | null,
): { target: string; platform: 'feishu' | 'telegram' } | null {
  if (!entry?.enabled) return null;
  if (entry.type === 'telegram' && entry.config.type === 'telegram') {
    const target = !sender || sender === chat ? telegramReportTarget(accountId, entry.config, chat) : null;
    return target ? { target, platform: 'telegram' } : null;
  }
  if (entry.type === 'feishu' && entry.config.type === 'feishu') {
    const target = sender ? feishuReportTarget(accountId, entry.config, chat, sender) : null;
    return target ? { target, platform: 'feishu' } : null;
  }
  return null;
}

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
  );
}

function parseResultChannel(raw: string): { accountRef: string; chatId: string } | null {
  const trimmed = raw.trim();
  const sep = trimmed.indexOf(':');
  if (sep <= 0) return null;
  const accountRef = trimmed.slice(0, sep).trim();
  const chatId = trimmed.slice(sep + 1).trim();
  if (!accountRef || !chatId) return null;
  return { accountRef, chatId };
}

function isActiveChannelIncompatible(
  channelManager: ChannelLookup,
  row: ReportDmRow,
  platform: 'feishu' | 'telegram',
): boolean {
  const active = channelManager.getActiveChannel?.(row.account) as ActiveTargetMatcher | undefined;
  if (active?.status !== 'connected' || typeof active.matchesReportTarget !== 'function') {
    return false;
  }
  if (platform === 'feishu') {
    return !row.sender || !active.matchesReportTarget(row.chat, row.target, row.sender);
  }
  return !active.matchesReportTarget(row.chat, row.target);
}

function toFeishuTarget(dm: ValidatedDm): UnattendedFeishuDmTarget | null {
  if (dm.platform !== 'feishu' || !dm.sender) return null;
  return {
    accountId: dm.account,
    chatId: dm.chat,
    senderId: dm.sender,
    targetHash: dm.target,
  };
}

/** A chat ID, or for Feishu the person's open ID (`ou_…`, which scheduled results also accept), names a private chat. */
function namesDm(row: { chat: string; sender: string | null }, recipient: string): boolean {
  return row.chat === recipient || (recipient.startsWith('ou_') && row.sender === recipient);
}

/**
 * True when a result recipient is a person rather than a group: a Feishu open ID or a positive Telegram
 * chat ID always is. A Feishu chat ID says nothing by itself, so ask the record of chats that proved to be
 * private; it outlives the confirmed row, which goes when the chat is revoked. Pairings approved before that
 * record existed still count.
 */
function namesPerson(db: Database.Database, recipient: string): boolean {
  if (recipient.startsWith('ou_') || Number(recipient) > 0) return true;
  if (hasTable(db, 'role_report_private_chat')
    && db.prepare('SELECT 1 FROM role_report_private_chat WHERE chat = ?').get(recipient)) return true;
  return hasTable(db, 'pending_approvals') && Boolean(db
    .prepare(`SELECT 1 FROM pending_approvals
      WHERE kind = 'channel_pairing' AND status = 'approved' AND json_extract(payload_json, '$.chatId') = ? LIMIT 1`)
    .get(recipient));
}

/**
 * Re-check that a previously selected Feishu private chat is still confirmed in SQLite, still the
 * expert's chosen chat when a binding picked it, and still allowed by the active Feishu channel
 * (`matchesReportTarget`).
 */
export function isConfirmedFeishuDmAllowed(
  db: Database.Database | null,
  channelManager: ChannelLookup,
  target: UnattendedFeishuDmTarget,
): boolean {
  if (!db || !hasTable(db, 'role_report_dm')) return false;
  const row = db
    .prepare('SELECT target, account, chat, sender FROM role_report_dm WHERE target = ?')
    .get(target.targetHash) as ReportDmRow | undefined;
  if (
    row?.account !== target.accountId
    || row.chat !== target.chatId
    || row.sender !== target.senderId
  ) {
    return false;
  }
  if (target.binding) {
    const binding = hasTable(db, 'role_report_binding')
      ? db.prepare('SELECT target, generation FROM role_report_binding WHERE role = ?')
        .get(target.binding.role) as { target: string; generation: string } | undefined
      : undefined;
    if (binding?.target !== target.targetHash || binding.generation !== target.binding.generation) return false;
  }
  const entry = channelManager.getAccount?.(target.accountId);
  if (entry?.type !== 'feishu' || entry.config.type !== 'feishu' || entry.config.useWebSocket !== true) {
    return false;
  }
  const configured = computeConfiguredReportTarget(entry, row.account, row.chat, row.sender);
  if (configured?.platform !== 'feishu' || configured.target !== row.target) {
    return false;
  }
  const active = channelManager.getActiveChannel?.(target.accountId) as ActiveTargetMatcher | undefined;
  if (!active || typeof active.matchesReportTarget !== 'function') return false;
  return active.matchesReportTarget(target.chatId, target.targetHash, target.senderId);
}

/**
 * Choose the confirmed private chat for an unattended task, heartbeat, or expert wake.
 * Precedence (first match wins):
 *   (a) expert (`roleId`) bound chat in `role_report_binding`
 *   (b) job `resultChannel` (`<account type or name>:<chat id or Feishu open ID>`) naming a confirmed private chat
 *   (c) exactly one confirmed private chat exists across Feishu and Telegram combined
 *   (d) otherwise send nothing, returning a distinct reason code without chat or sender IDs.
 * A `resultChannel` that names a group falls through to (c) on purpose: it says where results go, while
 * approvals only ever go to a chat the user confirmed in Neo. One that names a person whose chat is not
 * (or no longer) confirmed sends nothing: another person must not get that approval instead.
 * If the matched chat is Telegram, returns `matched_telegram_chat` (never sends).
 */
export function resolveUnattendedPrivateChatTarget(input: {
  db: Database.Database | null;
  channelManager: ChannelLookup;
  roleId?: string | null;
  resultChannel?: string | null;
}): UnattendedPrivateChatResolution {
  const { db, channelManager } = input;
  if (!db || typeof channelManager.getAccount !== 'function' || !hasTable(db, 'role_report_dm')) {
    return { ok: false, reason: 'no_confirmed_chat' };
  }

  const allRows = db
    .prepare('SELECT target, account, chat, sender FROM role_report_dm')
    .all() as ReportDmRow[];

  const validChats: ValidatedDm[] = [];
  const validByTarget = new Map<string, ValidatedDm>();
  const revokedRows: ReportDmRow[] = [];

  for (const row of allRows) {
    const entry = channelManager.getAccount(row.account);
    const configured = computeConfiguredReportTarget(entry, row.account, row.chat, row.sender);
    const feishuWsOk = configured?.platform !== 'feishu'
      || (entry?.config.type === 'feishu' && entry.config.useWebSocket === true);
    if (
      !entry
      || configured?.target !== row.target
      || !feishuWsOk
      || isActiveChannelIncompatible(channelManager, row, configured.platform)
    ) {
      revokedRows.push(row);
      continue;
    }
    const validated: ValidatedDm = {
      target: row.target,
      account: row.account,
      chat: row.chat,
      sender: row.sender,
      platform: configured.platform,
      accountName: entry.name,
    };
    validChats.push(validated);
    validByTarget.set(row.target, validated);
  }

  // (a) Expert with a bound chat
  const roleId = input.roleId?.trim();
  if (roleId && hasTable(db, 'role_report_binding')) {
    const binding = db
      .prepare('SELECT target, generation FROM role_report_binding WHERE role = ?')
      .get(roleId) as { target: string; generation: string } | undefined;
    if (binding) {
      const boundDm = validByTarget.get(binding.target);
      if (!boundDm) {
        return { ok: false, reason: 'chat_revoked' };
      }
      if (boundDm.platform === 'telegram') {
        return { ok: false, reason: 'matched_telegram_chat' };
      }
      const feishuTarget = toFeishuTarget(boundDm);
      if (!feishuTarget) {
        return { ok: false, reason: 'chat_revoked' };
      }
      return {
        ok: true,
        target: { ...feishuTarget, binding: { role: roleId, generation: binding.generation } },
        matchedBy: 'role_binding',
      };
    }
  }

  // (b) Job resultChannel naming a confirmed private chat
  const rawResultChannel = input.resultChannel?.trim();
  let unmatchedResultChannel = false;
  if (rawResultChannel) {
    const parsed = parseResultChannel(rawResultChannel);
    if (parsed) {
      const matches = validChats.filter((dm) => (
        namesDm(dm, parsed.chatId)
        && (dm.platform === parsed.accountRef || dm.accountName === parsed.accountRef)
      ));
      if (matches.length === 1) {
        const match = matches[0];
        if (match.platform === 'telegram') {
          return { ok: false, reason: 'matched_telegram_chat' };
        }
        const feishuTarget = toFeishuTarget(match);
        if (!feishuTarget) {
          return { ok: false, reason: 'chat_revoked' };
        }
        return { ok: true, target: feishuTarget, matchedBy: 'result_channel' };
      }
      if (matches.length > 1) {
        return { ok: false, reason: 'multiple_confirmed_chats' };
      }
      const revokedMatch = revokedRows.some((row) => {
        if (!namesDm(row, parsed.chatId)) return false;
        const entry = channelManager.getAccount?.(row.account);
        return !entry || entry.type === parsed.accountRef || entry.name === parsed.accountRef;
      });
      if (revokedMatch) {
        return { ok: false, reason: 'chat_revoked' };
      }
      if (namesPerson(db, parsed.chatId)) {
        return { ok: false, reason: 'result_person_not_confirmed' };
      }
    }
    unmatchedResultChannel = true;
  }

  // (c) Exactly one confirmed private chat across Feishu and Telegram combined
  if (validChats.length === 1) {
    const sole = validChats[0];
    if (sole.platform === 'telegram') {
      return { ok: false, reason: 'matched_telegram_chat' };
    }
    const feishuTarget = toFeishuTarget(sole);
    if (!feishuTarget) {
      return { ok: false, reason: 'chat_revoked' };
    }
    return { ok: true, target: feishuTarget, matchedBy: 'single_confirmed_chat' };
  }

  // (d) Otherwise send nothing, logging a distinct reason code without IDs
  if (unmatchedResultChannel) {
    return { ok: false, reason: 'result_channel_not_private_chat' };
  }
  if (validChats.length > 1) {
    return { ok: false, reason: 'multiple_confirmed_chats' };
  }
  if (revokedRows.length > 0) {
    return { ok: false, reason: 'chat_revoked' };
  }
  return { ok: false, reason: 'no_confirmed_chat' };
}
