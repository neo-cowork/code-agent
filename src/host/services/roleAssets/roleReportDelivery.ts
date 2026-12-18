import type { EventEmitter } from 'node:events';
import type Database from 'better-sqlite3';
import { readReport, reportBody, reportDigest } from './roleReportSource';
import { randomUUID } from 'node:crypto';
import { ROLE_PROACTIVITY as limits } from '../../../shared/constants';
import { ROLE_REPORT_COPY } from '../../../shared/i18n/roleWakeNotificationCopy';
import type { RoleReportSettings, RoleWakeDecision } from '../../../shared/contract/roleAssets';
import type { ChannelMessage } from '../../../shared/contract/channel';
import type { ChannelManager } from '../../channels/channelManager';
import { FeishuChannel } from '../../channels/feishu/feishuChannel';
import { feishuReportTarget } from '../../channels/feishu/reportTarget';
import { TelegramChannel } from '../../channels/telegram/telegramChannel';
import { reportTarget as telegramReportTarget } from '../../channels/telegram/reportTarget';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { createLogger } from '../infra/logger';

const log = createLogger('RoleReportDelivery');
type Pair = { account: string; chat: string; target: string; sender: string | null };
type Binding = Pair & { role: string; generation: string };
type Report = Binding & { report: string; body: string; ref?: string; receipts: string };
type Channels = Pick<ChannelManager, 'getAccount' | 'getActiveChannel'> & Pick<EventEmitter, 'on' | 'off'>;
type ReportReceipt = number | string;
type ReportSendResult =
  | { state: 'sent'; messageId: ReportReceipt }
  | { state: 'pending'; retry?: number }
  | { state: 'failed' }
  | { state: 'ambiguous' };
type ActiveReportAdapter = {
  channel: TelegramChannel | FeishuChannel;
  partLength: number;
  send: (text: string, ref?: string) => Promise<ReportSendResult>;
};

function firstPart(body: string, end: number) {
  if (body.length <= end) return body;
  const paragraph = body.lastIndexOf('\n', end - 1);
  return body.slice(0, paragraph > 0 ? paragraph + 1 : end - Number(/[\uD800-\uDBFF]/.test(body[end - 1])));
}

export class RoleReportDelivery {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private db: Database.Database, private channels: Channels) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS role_report_dm(target TEXT PRIMARY KEY, account TEXT, chat TEXT, sender TEXT);
      CREATE TABLE IF NOT EXISTS role_report_binding(role TEXT PRIMARY KEY, target TEXT, generation TEXT);
      CREATE TABLE IF NOT EXISTS role_report_outbox(
        report TEXT PRIMARY KEY, target TEXT, generation TEXT, role TEXT, body TEXT, state TEXT,
        followup_run TEXT, receipts TEXT DEFAULT '[]', retry_at INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS role_report_action(
        ref TEXT PRIMARY KEY, report TEXT UNIQUE REFERENCES role_report_outbox(report) ON DELETE CASCADE,
        message TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS role_report_queue ON role_report_outbox(state,target);
    `);
    const dmColumns = db.prepare('PRAGMA table_info(role_report_dm)').all() as Array<{ name: string }>;
    if (!dmColumns.some(col => col.name === 'sender')) {
      db.exec('ALTER TABLE role_report_dm ADD COLUMN sender TEXT');
    }
  }

  start() {
    this.channels.on('message', this.observe);
    this.channels.on('accounts_changed', this.refresh);
    this.timer = setInterval(this.refresh, limits.REPORT_RETRY_MS);
    this.timer.unref();
    this.refresh();
  }

  stop() {
    this.channels.off('message', this.observe);
    this.channels.off('accounts_changed', this.refresh);
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private adapter(pair: Pair): ActiveReportAdapter | null {
    const channel = this.channels.getActiveChannel(pair.account);
    if (channel instanceof TelegramChannel) {
      if ((pair.sender && pair.sender !== pair.chat) || !channel.matchesReportTarget(pair.chat, pair.target)) {
        return null;
      }
      return {
        channel,
        partLength: limits.TELEGRAM_PART_LENGTH,
        send: (text, ref) => channel.sendReportPart(pair.chat, pair.target, text, ref),
      };
    }
    if (channel instanceof FeishuChannel) {
      const sender = pair.sender;
      if (!sender || !channel.matchesReportTarget(pair.chat, pair.target, sender)) {
        return null;
      }
      return {
        channel,
        partLength: limits.FEISHU_PART_LENGTH,
        send: (text, ref) => channel.sendReportPart(pair.chat, pair.target, sender, text, ref),
      };
    }
    return null;
  }

  private configured(account: string, chat: string, sender?: string | null) {
    const entry = this.channels.getAccount(account);
    if (!entry?.enabled) return null;
    if (entry.type === 'telegram' && entry.config.type === 'telegram') {
      return !sender || sender === chat ? telegramReportTarget(account, entry.config, chat) : null;
    }
    if (entry.type === 'feishu' && entry.config.type === 'feishu') {
      return sender ? feishuReportTarget(account, entry.config, chat, sender) : null;
    }
    return null;
  }

  private observe = (account: string, message: ChannelMessage) => {
    try {
      const chat = message.context.chatId;
      const sender = message.sender.id;
      if (message.channelId !== account || message.ingressAuth !== 'paired' || message.sender.isBot
        || message.context.chatType !== 'p2p' || !chat || !sender) return;
      const target = this.configured(account, chat, sender);
      if (target && this.adapter({ account, chat, target, sender })) {
        const result = this.db.prepare('INSERT OR IGNORE INTO role_report_dm(target,account,chat,sender) VALUES(?,?,?,?)')
          .run(target, account, chat, sender);
        const platform = this.channels.getAccount(account)?.type;
        if (result.changes > 0 && (platform === 'feishu' || platform === 'telegram')) {
          log.info('Private chat confirmed for role reports', { platform });
        }
      }
    } catch { log.warn('Private chat confirmation failed'); }
  };

  private refresh = () => {
    try {
      this.db.transaction(() => {
        for (const pair of this.pairs()) {
          if (this.configured(pair.account, pair.chat, pair.sender) === pair.target) continue;
          this.db.prepare("UPDATE role_report_outbox SET state='revoked',body=NULL WHERE target=? AND state='pending'").run(pair.target);
          this.db.prepare('DELETE FROM role_report_binding WHERE target=?').run(pair.target);
          this.db.prepare('DELETE FROM role_report_dm WHERE target=?').run(pair.target);
        }
      }).immediate();
      void this.flush();
    } catch { log.warn('Report settings refresh failed'); }
  };

  private pairs() {
    return this.db.prepare('SELECT target,account,chat,sender FROM role_report_dm').all() as Pair[];
  }

  private binding(role: string) {
    return this.db.prepare('SELECT b.role,b.target,b.generation,d.account,d.chat,d.sender FROM role_report_binding b JOIN role_report_dm d USING(target) WHERE b.role=?')
      .get(role) as Binding | undefined;
  }

  settings(role: string): RoleReportSettings {
    const channelNames = ROLE_REPORT_COPY[getHostUiLocale()].channel;
    const destinations = this.pairs()
      .filter(p => this.configured(p.account, p.chat, p.sender) === p.target && this.adapter(p))
      .map((p) => {
        const entry = this.channels.getAccount(p.account);
        const platformLabel = entry?.type === 'feishu' || entry?.type === 'telegram'
          ? channelNames[entry.type]
          : '';
        const name = entry?.name ?? '';
        const prefix = platformLabel ? `${platformLabel} · ${name}` : name;
        return { value: p.target, label: `${prefix} · ••••${p.chat.slice(-4)}` };
      });
    return { selected: this.binding(role)?.target ?? null, destinations };
  }

  set(role: string, target: string | null) {
    return this.db.transaction(() => {
      if (target !== null && !this.settings(role).destinations.some(d => d.value === target)) throw Error('INVALID_REPORT_TARGET');
      if (this.binding(role)?.target !== target) {
        this.db.prepare("UPDATE role_report_outbox SET state='revoked',body=NULL WHERE role=? AND state='pending'").run(role);
        this.db.prepare('DELETE FROM role_report_binding WHERE role=?').run(role);
        if (target) this.db.prepare('INSERT INTO role_report_binding VALUES(?,?,?)').run(role, target, randomUUID());
      }
      return this.settings(role);
    }).immediate();
  }

  generation(role: string) {
    return this.binding(role)?.generation ?? null;
  }

  // A user can continue working in the wake session. Only the wake owns its completion.
  noteFollowup(session: string, run: string) {
    try { this.db.prepare('UPDATE role_report_outbox SET followup_run=? WHERE report=?').run(run, session); }
    catch { log.warn('Follow-up routing unavailable'); }
  }

  owns(report: string, run?: string) {
    const row = this.db.prepare('SELECT followup_run FROM role_report_outbox WHERE report=?').get(report) as
      { followup_run: string | null } | undefined;
    return !!row && (!run || row.followup_run !== run);
  }

  settle(role: string, report: string, decision: RoleWakeDecision, raw: string, generation = this.generation(role), messageId?: string) {
    if (decision !== 'report' || !generation) return;
    const body = reportBody(raw);
    if (!body) return;
    this.db.transaction(() => {
      const b = this.binding(role);
      if (b?.generation !== generation) return;
      if (this.configured(b.account, b.chat, b.sender) !== b.target) return;
      const active = this.channels.getActiveChannel(b.account);
      if (active?.status === 'connected' && !this.adapter(b)) return;
      const added = this.db.prepare(`INSERT OR IGNORE INTO role_report_outbox(report,target,generation,role,body,state)
        VALUES(?,?,?,?,?,'pending')`).run(report, b.target, b.generation, role, body);
      if (!added.changes) return;
      if (messageId) {
        this.db.prepare('INSERT INTO role_report_action(ref,report,message,digest) VALUES(?,?,?,?)')
          .run(randomUUID(), report, messageId, reportDigest(body));
      }
      this.cap(b.target);
    }).immediate();
    void this.flush();
  }

  private cap(target: string) {
    this.db.prepare(`UPDATE role_report_outbox SET state='dropped',body=NULL WHERE rowid IN
      (SELECT rowid FROM role_report_outbox WHERE target=? AND state='pending' ORDER BY rowid DESC LIMIT -1 OFFSET ?)`)
      .run(target, limits.REPORT_PENDING_LIMIT);
  }

  async reopen(
    channel: TelegramChannel | FeishuChannel,
    chat: string,
    receipt: ReportReceipt,
    ref: string,
    acknowledge: () => Promise<void>,
    sender: string = chat,
  ) {
    const resolve = () => {
      const row = readReport(this.db, ref, chat, receipt);
      if (!row || !this.timer) return;
      const boundSender = row.sender ?? (channel instanceof TelegramChannel ? row.chat : null);
      if (!boundSender || sender !== boundSender) return;
      const pair: Pair = { account: row.account, chat, target: row.target, sender: boundSender };
      if (this.configured(pair.account, pair.chat, pair.sender) !== pair.target) return;
      const active = this.adapter(pair);
      if (active?.channel === channel) return { row, active };
    };
    const original = resolve();
    if (!original) return false;
    await acknowledge();
    let remaining = original.row.body;
    while (remaining) {
      // Consent or source may have changed while the platform acknowledged or sent a part.
      const current = resolve();
      if (!current) break;
      const part = firstPart(remaining, current.active.partLength);
      const result = await current.active.send(part);
      if (result.state !== 'sent') {
        log.warn('Report readback interrupted', { receipt, state: result.state });
        break;
      }
      log.info('Report readback sent', { receipt, reply: result.messageId });
      remaining = remaining.slice(part.length);
    }
    return true;
  }

  async flush() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.timer) {
        const rows = this.db.prepare(`SELECT o.*,d.account,d.chat,d.sender,a.ref FROM role_report_outbox o
          LEFT JOIN role_report_action a USING(report)
          JOIN role_report_binding b USING(role,target,generation) JOIN role_report_dm d USING(target)
          WHERE state='pending' AND retry_at<=? ORDER BY o.rowid`).all(Date.now()) as Report[];
        const row = rows.find(r => this.adapter(r) && this.configured(r.account, r.chat, r.sender) === r.target);
        if (!row) break;
        const active = this.adapter(row);
        if (!active) break;
        // Commit uncertainty before crossing the network. Crash or lost response cannot cause replay.
        const claim = this.db.prepare(`UPDATE role_report_outbox SET state='ambiguous',body=NULL
          WHERE report=? AND state='pending' AND receipts=? AND EXISTS
          (SELECT 1 FROM role_report_binding WHERE generation=?)`).run(row.report, row.receipts, row.generation);
        if (!claim.changes) continue;
        const part = firstPart(row.body, active.partLength);
        const result = await active.send(part, part === row.body ? row.ref : undefined);
        this.db.transaction(() => {
          const sent = result.state === 'sent';
          const receipts = JSON.parse(row.receipts) as ReportReceipt[];
          if (sent) receipts.push(result.messageId);
          const rest = sent ? row.body.slice(part.length) : row.body;
          const pending = result.state === 'pending' || (sent && rest.length > 0);
          const state = pending ? (this.binding(row.role)?.generation === row.generation ? 'pending' : 'revoked') : result.state;
          const retry = result.state === 'pending' ? Date.now() + Math.max(limits.REPORT_RETRY_MS, (result.retry ?? 0) * 1000) : 0;
          this.db.prepare('UPDATE role_report_outbox SET state=?,body=?,receipts=?,retry_at=? WHERE report=?')
            .run(state, state === 'pending' ? rest : null, JSON.stringify(receipts), retry, row.report);
          this.cap(row.target);
        }).immediate();
      }
    } catch { log.warn('Report delivery interrupted'); }
    finally { this.running = false; }
  }
}
