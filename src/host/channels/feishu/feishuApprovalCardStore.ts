import type Database from 'better-sqlite3';
import { INTERACTION_TIMEOUTS } from '../../../shared/constants';
import type { ToolApprovalPayload } from '../../../shared/contract/pendingApproval';

type FeishuApprovalCardRouteKind = 'unattended_dm' | 'channel';
type FeishuApprovalCardSendState = 'pending' | 'ambiguous' | 'sent' | 'failed' | 'closed';

/** What the approval decides on beyond its target: how much folder access and why, or who a reply or mail reaches. */
export type FeishuApprovalCardFacts = Pick<
  ToolApprovalPayload,
  'requestedAccess' | 'accessReason' | 'replyDestination' | 'mailRecipients'
> & {
  /** The host knows who this reaches but the card cannot show it exactly, so it must not be approved from here. */
  recipientsNotShown?: boolean;
};

export interface FeishuApprovalCardRow {
  approvalId: string;
  sessionId: string | null;
  accountId: string;
  chatId: string;
  senderId: string | null;
  targetHash: string | null;
  /** The expert whose chat choice picked this chat, and that choice's generation. */
  bindingRole: string | null;
  bindingGeneration: string | null;
  routeKind: FeishuApprovalCardRouteKind;
  tool: string;
  taskName: string | null;
  actionLabel: string | null;
  argsPreview: string | null;
  facts: FeishuApprovalCardFacts | null;
  riskClass: string | null;
  noButtons: boolean;
  isRoleWake: boolean;
  messageId: string | null;
  sendState: FeishuApprovalCardSendState;
  finalState: string | null;
  retryAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface InsertFeishuApprovalCardInput {
  approvalId: string;
  sessionId: string | null;
  accountId: string;
  chatId: string;
  senderId: string | null;
  targetHash: string | null;
  bindingRole?: string | null;
  bindingGeneration?: string | null;
  routeKind: FeishuApprovalCardRouteKind;
  tool: string;
  taskName?: string | null;
  actionLabel?: string | null;
  argsPreview?: string | null;
  facts?: FeishuApprovalCardFacts | null;
  riskClass?: string | null;
  noButtons?: boolean;
  isRoleWake?: boolean;
  messageId?: string | null;
  sendState?: FeishuApprovalCardSendState;
}

type RawCardRow = {
  approval_id: string;
  session_id: string | null;
  account_id: string;
  chat_id: string;
  sender_id: string | null;
  target_hash: string | null;
  binding_role: string | null;
  binding_generation: string | null;
  route_kind: string;
  tool: string;
  task_name: string | null;
  action_label: string | null;
  args_preview: string | null;
  facts_json: string | null;
  risk_class: string | null;
  no_buttons: number;
  is_role_wake: number;
  message_id: string | null;
  send_state: string;
  final_state: string | null;
  retry_at: number;
  created_at: number;
  updated_at: number;
};

const ensuredDbs = new WeakSet<Database.Database>();

function mapRow(row: RawCardRow): FeishuApprovalCardRow {
  return {
    approvalId: row.approval_id,
    sessionId: row.session_id,
    accountId: row.account_id,
    chatId: row.chat_id,
    senderId: row.sender_id,
    targetHash: row.target_hash,
    bindingRole: row.binding_role,
    bindingGeneration: row.binding_generation,
    routeKind: row.route_kind === 'unattended_dm' ? 'unattended_dm' : 'channel',
    tool: row.tool,
    taskName: row.task_name,
    actionLabel: row.action_label,
    argsPreview: row.args_preview,
    facts: row.facts_json ? JSON.parse(row.facts_json) as FeishuApprovalCardFacts : null,
    riskClass: row.risk_class,
    noButtons: row.no_buttons === 1,
    isRoleWake: row.is_role_wake === 1,
    messageId: row.message_id,
    sendState: row.send_state as FeishuApprovalCardSendState,
    finalState: row.final_state,
    retryAt: Number(row.retry_at) || 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function ensureFeishuApprovalCardTable(db: Database.Database): void {
  if (ensuredDbs.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS feishu_approval_cards (
      approval_id TEXT PRIMARY KEY,
      session_id TEXT,
      account_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      sender_id TEXT,
      target_hash TEXT,
      binding_role TEXT,
      binding_generation TEXT,
      route_kind TEXT NOT NULL,
      tool TEXT NOT NULL,
      task_name TEXT,
      action_label TEXT,
      args_preview TEXT,
      facts_json TEXT,
      risk_class TEXT,
      no_buttons INTEGER NOT NULL DEFAULT 0,
      is_role_wake INTEGER NOT NULL DEFAULT 0,
      message_id TEXT,
      send_state TEXT NOT NULL,
      final_state TEXT,
      retry_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feishu_approval_cards_send_state
      ON feishu_approval_cards(send_state, retry_at);
    CREATE INDEX IF NOT EXISTS idx_feishu_approval_cards_open
      ON feishu_approval_cards(send_state, final_state);
  `);
  ensuredDbs.add(db);
}

export function insertFeishuApprovalCard(
  db: Database.Database,
  input: InsertFeishuApprovalCardInput,
  now: number = Date.now(),
): boolean {
  ensureFeishuApprovalCardTable(db);
  const info = db
    .prepare(`
      INSERT OR IGNORE INTO feishu_approval_cards (
        approval_id, session_id, account_id, chat_id, sender_id, target_hash,
        binding_role, binding_generation, route_kind, tool, task_name, action_label, args_preview, facts_json, risk_class,
        no_buttons, is_role_wake, message_id, send_state, final_state, retry_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
    `)
    .run(
      input.approvalId,
      input.sessionId,
      input.accountId,
      input.chatId,
      input.senderId,
      input.targetHash,
      input.bindingRole ?? null,
      input.bindingGeneration ?? null,
      input.routeKind,
      input.tool,
      input.taskName ?? null,
      input.actionLabel ?? null,
      input.argsPreview ?? null,
      input.facts ? JSON.stringify(input.facts) : null,
      input.riskClass ?? null,
      input.noButtons ? 1 : 0,
      input.isRoleWake ? 1 : 0,
      input.messageId ?? null,
      input.sendState ?? 'pending',
      now,
      now,
    );
  return info.changes > 0;
}

/** Record the send attempt as ambiguous BEFORE crossing the network so crashes or uncertain results never resend. */
export function claimFeishuApprovalCardForSend(
  db: Database.Database,
  approvalId: string,
  now: number = Date.now(),
): boolean {
  ensureFeishuApprovalCardTable(db);
  const info = db
    .prepare(`
      UPDATE feishu_approval_cards
         SET send_state = 'ambiguous', updated_at = ?
       WHERE approval_id = ? AND send_state = 'pending'
    `)
    .run(now, approvalId);
  return info.changes === 1;
}

export function markFeishuApprovalCardSent(
  db: Database.Database,
  approvalId: string,
  messageId: string,
  now: number = Date.now(),
): void {
  ensureFeishuApprovalCardTable(db);
  db.prepare(`
    UPDATE feishu_approval_cards
       SET send_state = 'sent', message_id = ?, retry_at = 0, updated_at = ?
     WHERE approval_id = ?
  `).run(messageId, now, approvalId);
}

export function markFeishuApprovalCardRetryPending(
  db: Database.Database,
  approvalId: string,
  retryAt: number,
  now: number = Date.now(),
): void {
  ensureFeishuApprovalCardTable(db);
  db.prepare(`
    UPDATE feishu_approval_cards
       SET send_state = 'pending', retry_at = ?, updated_at = ?
     WHERE approval_id = ? AND send_state = 'ambiguous'
  `).run(retryAt, now, approvalId);
}

export function markFeishuApprovalCardFailed(
  db: Database.Database,
  approvalId: string,
  now: number = Date.now(),
): void {
  ensureFeishuApprovalCardTable(db);
  db.prepare(`
    UPDATE feishu_approval_cards
       SET send_state = 'failed', retry_at = 0, updated_at = ?
     WHERE approval_id = ?
  `).run(now, approvalId);
}

export function markFeishuApprovalCardClosedWithoutSend(
  db: Database.Database,
  approvalId: string,
  now: number = Date.now(),
): void {
  ensureFeishuApprovalCardTable(db);
  db.prepare(`
    UPDATE feishu_approval_cards
       SET send_state = 'closed', retry_at = 0, updated_at = ?
     WHERE approval_id = ? AND send_state = 'pending'
  `).run(now, approvalId);
}

export function markFeishuApprovalCardFinalState(
  db: Database.Database,
  approvalId: string,
  finalState: string,
  now: number = Date.now(),
): void {
  ensureFeishuApprovalCardTable(db);
  db.prepare(`
    UPDATE feishu_approval_cards
       SET final_state = ?, updated_at = ?
     WHERE approval_id = ?
  `).run(finalState, now, approvalId);
}

export function getFeishuApprovalCard(
  db: Database.Database,
  approvalId: string,
): FeishuApprovalCardRow | null {
  ensureFeishuApprovalCardTable(db);
  const row = db
    .prepare('SELECT * FROM feishu_approval_cards WHERE approval_id = ?')
    .get(approvalId) as RawCardRow | undefined;
  return row ? mapRow(row) : null;
}

export function listPendingFeishuApprovalCards(
  db: Database.Database,
  now: number = Date.now(),
): FeishuApprovalCardRow[] {
  ensureFeishuApprovalCardTable(db);
  const rows = db
    .prepare(`
      SELECT * FROM feishu_approval_cards
       WHERE send_state = 'pending' AND retry_at <= ?
       ORDER BY created_at ASC
    `)
    .all(now) as RawCardRow[];
  return rows.map(mapRow);
}

const NON_FINAL_CARD_STATES = new Set([
  'timeout_actionable',
  'draft_saved_actionable',
  'continuation_waiting',
  'continuation_running',
]);

export function isFeishuApprovalCardFinalState(finalState: string | null): boolean {
  return finalState !== null && !NON_FINAL_CARD_STATES.has(finalState);
}

export function listOpenSentFeishuApprovalCards(
  db: Database.Database,
  now: number = Date.now(),
): FeishuApprovalCardRow[] {
  ensureFeishuApprovalCardTable(db);
  const rows = db
    .prepare(`
      SELECT * FROM feishu_approval_cards
       WHERE send_state = 'sent'
         AND (
           final_state IS NULL
           OR final_state IN ('timeout_actionable', 'draft_saved_actionable', 'continuation_waiting', 'continuation_running')
         )
         AND message_id IS NOT NULL
         AND created_at > ?
       ORDER BY created_at ASC
    `)
    .all(now - INTERACTION_TIMEOUTS.FEISHU_CARD_PATCH_WINDOW_MS) as RawCardRow[];
  return rows.map(mapRow);
}
