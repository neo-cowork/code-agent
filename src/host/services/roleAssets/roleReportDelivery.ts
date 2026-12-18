import type { EventEmitter } from 'node:events';
import type Database from 'better-sqlite3';
import { readReport, reportBody, reportDigest } from './roleReportSource';
import { randomUUID } from 'node:crypto';
import { ROLE_PROACTIVITY as limits } from '../../../shared/constants';
import type { RoleReportSettings, RoleWakeDecision } from '../../../shared/contract/roleAssets';
import type { ChannelMessage } from '../../../shared/contract/channel';
import type { ChannelManager } from '../../channels/channelManager';
import { TelegramChannel } from '../../channels/telegram/telegramChannel';
import { reportTarget } from '../../channels/telegram/reportTarget';
import { createLogger } from '../infra/logger';

const log = createLogger('RoleReportDelivery');
type Pair = { account: string; chat: string; target: string };
type Binding = Pair & { role: string; generation: string };
type Report = Binding & { report: string; body: string; ref?: string; receipts: string };
type Channels = Pick<ChannelManager, 'getAccount' | 'getActiveChannel'> & Pick<EventEmitter, 'on' | 'off'>;

function firstPart(body: string) {
  const end = limits.TELEGRAM_PART_LENGTH;
  if (body.length <= end) return body;
  const paragraph = body.lastIndexOf('\n', end - 1);
  return body.slice(0, paragraph > 0 ? paragraph + 1 : end - Number(/[\uD800-\uDBFF]/.test(body[end - 1])));
}

export class RoleReportDelivery {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private db: Database.Database, private channels: Channels) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS role_report_dm(target TEXT PRIMARY KEY, account TEXT, chat TEXT);
      CREATE TABLE IF NOT EXISTS role_report_binding(role TEXT PRIMARY KEY, target TEXT, generation TEXT);
      CREATE TABLE IF NOT EXISTS role_report_outbox(
        report TEXT PRIMARY KEY, target TEXT, generation TEXT, role TEXT, body TEXT, state TEXT,
        followup_run TEXT, receipts TEXT DEFAULT '[]', retry_at INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS role_report_action(
        ref TEXT PRIMARY KEY, report TEXT UNIQUE REFERENCES role_report_outbox(report) ON DELETE CASCADE,
        message TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS role_report_queue ON role_report_outbox(state,target);
    `);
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

  private adapter(pair: Pair) {
    const channel = this.channels.getActiveChannel(pair.account);
    return channel instanceof TelegramChannel && channel.matchesReportTarget(pair.chat, pair.target) ? channel : null;
  }

  private configured(account: string, chat: string) {
    const entry = this.channels.getAccount(account);
    return entry?.enabled && entry.type === 'telegram' && entry.config.type === 'telegram'
      ? reportTarget(account, entry.config, chat) : null;
  }

  private observe = (account: string, message: ChannelMessage) => {
    try {
      const chat = message.context.chatId;
      if (message.channelId !== account || message.ingressAuth !== 'paired' || message.sender.isBot
        || message.context.chatType !== 'p2p' || chat !== message.sender.id) return;
      const target = this.configured(account, chat);
      if (target && this.adapter({ account, chat, target })) {
        this.db.prepare('INSERT OR IGNORE INTO role_report_dm VALUES(?,?,?)').run(target, account, chat);
      }
    } catch { log.warn('Private chat confirmation failed'); }
  };

  private refresh = () => {
    try {
      this.db.transaction(() => {
        for (const pair of this.pairs()) {
          if (this.configured(pair.account, pair.chat) === pair.target) continue;
          this.db.prepare("UPDATE role_report_outbox SET state='revoked',body=NULL WHERE target=? AND state='pending'").run(pair.target);
          this.db.prepare('DELETE FROM role_report_binding WHERE target=?').run(pair.target);
          this.db.prepare('DELETE FROM role_report_dm WHERE target=?').run(pair.target);
        }
      }).immediate();
      void this.flush();
    } catch { log.warn('Report settings refresh failed'); }
  };

  private pairs() {
    return this.db.prepare('SELECT * FROM role_report_dm').all() as Pair[];
  }

  private binding(role: string) {
    return this.db.prepare('SELECT * FROM role_report_binding JOIN role_report_dm USING(target) WHERE role=?')
      .get(role) as Binding | undefined;
  }

  settings(role: string): RoleReportSettings {
    const destinations = this.pairs().filter(p => this.configured(p.account, p.chat) === p.target && this.adapter(p))
      .map(p => ({ value: p.target, label: this.channels.getAccount(p.account)?.name + ' · ••••' + p.chat.slice(-4) }));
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
      if (this.configured(b.account, b.chat) !== b.target) return;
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

  async reopen(channel: TelegramChannel, chat: string, receipt: number, ref: string, acknowledge: () => Promise<void>) {
    const resolve = () => {
      const row = readReport(this.db, ref, chat, receipt);
      if (!row || !this.timer) return;
      if (this.configured(row.account, chat) === row.target && this.adapter(row) === channel) return row;
    };
    const original = resolve();
    if (!original) return false;
    await acknowledge();
    let remaining = original.body;
    while (remaining) {
      // Consent or source may have changed while Telegram acknowledged or sent a part.
      if (!resolve()) break;
      const part = firstPart(remaining);
      const result = await channel.sendReportPart(chat, original.target, part);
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
        const rows = this.db.prepare(`SELECT o.*,d.account,d.chat,a.ref FROM role_report_outbox o
          LEFT JOIN role_report_action a USING(report)
          JOIN role_report_binding b USING(role,target,generation) JOIN role_report_dm d USING(target)
          WHERE state='pending' AND retry_at<=? ORDER BY o.rowid`).all(Date.now()) as Report[];
        const row = rows.find(r => this.adapter(r) && this.configured(r.account, r.chat) === r.target);
        if (!row) break;
        const channel = this.adapter(row);
        if (!channel) break;
        // Commit uncertainty before crossing the network. Crash or lost response cannot cause replay.
        const claim = this.db.prepare(`UPDATE role_report_outbox SET state='ambiguous',body=NULL
          WHERE report=? AND state='pending' AND receipts=? AND EXISTS
          (SELECT 1 FROM role_report_binding WHERE generation=?)`).run(row.report, row.receipts, row.generation);
        if (!claim.changes) continue;
        const part = firstPart(row.body);
        const result = await channel.sendReportPart(row.chat, row.target, part, part === row.body ? row.ref : undefined);
        this.db.transaction(() => {
          const sent = result.state === 'sent';
          const receipts = JSON.parse(row.receipts) as number[];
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
