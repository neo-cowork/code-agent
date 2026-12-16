import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { GrammyError } from 'grammy';
import { reportHarness } from './reportHarness';
import { RoleReportDelivery } from '../../../../src/host/services/roleAssets/roleReportDelivery';
import { beginReportRouting, installReportDelivery, settleReport } from '../../../../src/host/services/roleAssets/roleReportRouting';

vi.unmock('better-sqlite3');
let dir: string;
let db: Database.Database;
let h: Awaited<ReturnType<typeof reportHarness>>;
const output = (body: string) => body + '\n<decision>report</decision>';
const settle = (id: string) => h.service.settle('editor', id, 'report', output(id));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'reports-'));
  db = new Database(join(dir, 'reports.db'));
  h = await reportHarness(db);
});

afterEach(() => {
  installReportDelivery();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('rejects guest, group, unconfirmed DM, mismatched bot and missing outbound permission', async () => {
  h.inbound('42', 'guest');
  h.inbound('42', 'paired', 'group');
  h.inbound('42', 'paired', 'p2p', '43');
  expect(h.service.settings('editor').destinations).toEqual([]);
  expect(() => h.service.set('editor', '43')).toThrow();
  const target = h.enable();
  await h.channel.sendReportPart('43', target, 'wrong DM');
  await h.channel.sendReportPart('-42', target, 'group');
  h.config.allowedUserIds = [];
  await h.channel.sendReportPart('42', target, 'guest');
  settle('guest');
  h.config.allowedUserIds = [42];
  h.config.outboundAllowlist = undefined;
  await h.channel.sendReportPart('42', target, 'missing');
  settle('missing');
  h.config.outboundAllowlist = ['42'];
  h.config.botToken = '101:other';
  await h.channel.sendReportPart('42', target, 'other');
  settle('other');
  expect(h.sendMessage).not.toHaveBeenCalled();
  expect(h.rows()).toEqual([]);
});

it('requires explicit final report, committed decision, body and independent consent', () => {
  h.inbound();
  settle('off');
  h.enable();
  h.service.settle('editor', 'suppressed', 'silence', output('urgent'));
  for (const raw of [output(' '), output('x') + '<decision>silence</decision>', '`<decision>report</decision>`', 'no decision', '<decision>suggest</decision>']) {
    h.service.settle('editor', raw, 'report', raw);
  }
  expect(h.rows()).toEqual([]);
  expect(h.sendMessage).not.toHaveBeenCalled();
});

it('retains 32 whole reports while disconnected, drops oldest and drains once across workers and restart', async () => {
  h.enable();
  h.connect(false);
  for (let id = 0; id <= 32; id++) settle('brief-' + id);
  expect(db.prepare("SELECT COUNT(*) AS pending FROM role_report_outbox WHERE state='pending'").get()).toEqual({ pending: 32 });
  expect(h.rows()[0]).toMatchObject({ report: 'brief-0', state: 'dropped' });
  expect(h.sendMessage).not.toHaveBeenCalled();
  installReportDelivery();
  db.close();
  db = new Database(join(dir, 'reports.db'));
  h.connect(true);
  const worker = new RoleReportDelivery(db, h.channels);
  const other = new RoleReportDelivery(db, h.channels);
  installReportDelivery(worker);
  other.start();
  try {
    other.settle('editor', 'brief-1', 'report', output('brief-1'));
    await vi.waitFor(() => expect(db.prepare("SELECT count(*) AS sent FROM role_report_outbox WHERE state='sent'").get()).toEqual({ sent: 32 }));
    expect(db.prepare("SELECT count(DISTINCT receipts) AS unique_ids FROM role_report_outbox WHERE state='sent' AND json_array_length(receipts)=1").get()).toEqual({ unique_ids: 32 });
    expect(h.sendMessage).toHaveBeenCalledTimes(32);
  } finally { other.stop(); }
});

it('clears offline backlog on revocation, rebind and account replacement', async () => {
  const target = h.enable();
  h.connect(false);
  settle('old');
  h.service.set('editor', null);
  h.connect(true);
  h.service.set('editor', target);
  h.inbound('43');
  h.connect(false);
  settle('rebound');
  h.connect(true);
  h.service.set('editor', h.service.settings('editor').destinations.find(d => d.value !== target)?.value ?? null);
  h.connect(false);
  settle('changed');
  h.config.allowedUserIds = [];
  h.channels.emit('accounts_changed');
  h.config.allowedUserIds = [42, 43];
  h.connect(true);
  h.enable();
  await h.service.flush();
  expect(h.rows()).toEqual(['old', 'rebound', 'changed'].map(report => ({ report, state: 'revoked', receipts: '[]' })));
  expect(h.sendMessage).not.toHaveBeenCalled();
});

it('preserves paragraphs and final sentence over multiple parts and strips hidden proposals', async () => {
  h.enable();
  const body = 'First paragraph.\n\n' + '😀'.repeat(2500) + '\nLast sentence.';
  h.service.settle('editor', 'long', 'report', output(body + '\n```wake_proposals\n[]\n```'));
  await vi.waitFor(() => expect(h.rows()).toEqual([{ report: 'long', state: 'sent', receipts: '[1,2,3]' }]));
  expect(h.sendMessage.mock.calls.map(call => call[1]).join('')).toBe(body);
});

it('retries a confirmed 429 but quarantines an ambiguous response even after duplicate execution', async () => {
  h.enable();
  h.sendMessage.mockRejectedValueOnce(new GrammyError('limited', { ok: false, error_code: 429, description: 'limited' }, 'sendMessage', {}));
  settle('retry');
  await vi.waitFor(() => expect(h.rows()[0]).toMatchObject({ state: 'pending' }));
  db.prepare('UPDATE role_report_outbox SET retry_at=0').run();
  await h.service.flush();
  h.sendMessage.mockRejectedValueOnce(new Error('lost reply'));
  settle('lost');
  await vi.waitFor(() => expect(h.sendMessage).toHaveBeenCalledTimes(3));
  settle('lost');
  installReportDelivery(new RoleReportDelivery(db, h.channels));
  expect(h.rows()).toEqual([{ report: 'retry', state: 'sent', receipts: '[1]' }, { report: 'lost', state: 'ambiguous', receipts: '[]' }]);
  expect(h.sendMessage).toHaveBeenCalledTimes(3);
});

it('keeps ordinary Cron agent resultChannel delivery outside the role queue', async () => {
  const { getChannelManager } = await import('../../../../src/host/channels/channelManager');
  const { deliverCronResultToChannel } = await import('../../../../src/host/cron/cronResultDelivery');
  h.enable();
  const manager = getChannelManager();
  const account = h.channels.getAccount('bot');
  if (!account) throw Error('missing fixture account');
  vi.spyOn(manager, 'getAllAccounts').mockReturnValue([account]);
  vi.spyOn(manager, 'getActiveChannel').mockReturnValue(h.channel);
  const send = vi.spyOn(manager, 'sendMessage').mockResolvedValue({ success: true, messageId: 'old' });
  try {
    const result = await deliverCronResultToChannel({
      id: 'daily', name: 'Brief', runsOn: 'local', scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: 'Write a brief' }, enabled: true, createdAt: 1, updatedAt: 1,
      resultChannel: 'telegram:42',
    }, 'Original brief', new Map(), undefined, { getLatestDefinition: () => undefined, persistAction: vi.fn() });
    expect(result).toMatchObject({ delivered: true, pushedBody: 'Original brief' });
    expect(send).toHaveBeenCalledWith('bot', '42', 'Original brief');
    expect(h.rows()).toEqual([]);
  } finally { vi.restoreAllMocks(); }
});

it('never transfers a wake in progress to a newly selected DM', () => {
  const initial = h.enable();
  const finish = beginReportRouting('running', 'editor');
  h.inbound('43');
  const next = h.service.settings('editor').destinations.find(d => d.value !== initial);
  if (!next) throw Error('missing second chat');
  h.service.set('editor', next.value);
  settleReport('editor', 'running', 'report', output('older brief'));
  finish();
  expect(h.rows()).toEqual([]);
  expect(h.sendMessage).not.toHaveBeenCalled();
});
