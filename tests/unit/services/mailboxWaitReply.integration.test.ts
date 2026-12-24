import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolResult } from '../../../src/shared/contract';
import type { AgentRunOptions } from '../../../src/host/research/types';

vi.unmock('better-sqlite3');

const fixture = vi.hoisted(() => ({
  db: null as Database.Database | null,
  execute: vi.fn(),
  admit: vi.fn(),
  setMessages: vi.fn(),
  busy: false,
  sessions: new Map<string, Message>(),
}));

vi.mock('../../../src/host/connectors/registry', () => ({
  getConnectorRegistry: () => ({
    get: () => ({ id: 'mailbox', execute: fixture.execute }),
  }),
}));

vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'en' }));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (_sessionId: string, message: Message) => {
      fixture.sessions.set(message.id, message);
    },
  }),
}));
vi.mock('../../../src/host/services/core/databaseService', async () => {
  const { DurableRunRepository } = await import('../../../src/host/services/core/repositories/DurableRunRepository');
  return {
    getDatabase: () => ({
      getDb: () => fixture.db,
      getSession: (id: string) => fixture.db?.prepare('SELECT * FROM sessions WHERE id = ? AND is_deleted = 0').get(id),
      getMessageById: (_id: string, messageId: string) => fixture.sessions.get(messageId),
      getMessages: () => [...fixture.sessions.values()],
      getDurableRunRepository: () => new DurableRunRepository(database()),
      getToolExecutionsBySessionAndToolCallId: () => [{
        executionId: 'approved-smtp-execution', toolName: 'mail_send', phase: 'complete', status: 'success', recordedAt: Date.now(),
      }],
    }),
  };
});
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => ({ setMessages: fixture.setMessages, setWorkingDirectory: vi.fn() }),
    hasActivePrimaryRun: () => fixture.busy,
    canStartTask: () => ({ canStart: true }),
    startTask: fixture.admit,
  }),
}));

import { applySchema } from '../../../src/host/services/core/database/schema';
import { AgentWakeRepository } from '../../../src/host/services/core/repositories/AgentWakeRepository';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { createLogger } from '../../../src/host/services/infra/logger';
import { MailboxReplyPoll } from '../../../src/host/services/mailboxWaitReply/replyPoll';
import { registerApprovedMailboxWait } from '../../../src/host/services/mailboxWaitReply/registerWait';
import { getMailboxWaitStore, isWaitOwnedReply, type MailboxReplyWait, type ReplyHeaders } from '../../../src/host/services/mailboxWaitReply/waitStore';
import { WakeService } from '../../../src/host/services/wake/wakeService';

function database() {
  if (!fixture.db) throw new Error('Fixture DB is closed');
  return fixture.db;
}

const sessionId = 'original-inquiry';
const account = 'neo@example.com';
const recipient = 'venue@example.com';
const outboundId = '<Case-sensitive@mailer.example.com>';
const reply: ReplyHeaders = { uid: 3, sender: recipient, messageId: '<3@example.com>', references: ['older@example.com', 'Case-sensitive@mailer.example.com'] };

function waitRow() {
  return database().prepare('SELECT * FROM mailbox_reply_waits').get() as MailboxReplyWait | undefined;
}

function mockInbox(messages: ReplyHeaders[], pageSize = messages.length || 1, uidValidity = 77) {
  fixture.execute.mockImplementation(async (action: string, args: Record<string, unknown>) => {
    if (action === 'get_status') return { data: { connected: true, address: account } };
    if (action === 'list_reply_candidates') {
      const afterUid = args.uidValidity === uidValidity ? Number(args.afterUid) : 0;
      const remaining = messages.filter((header) => header.uid > afterUid);
      const page = remaining.slice(0, pageSize);
      return { data: { uidValidity, messages: page, scannedThrough: page.at(-1)?.uid ?? afterUid, hasMore: remaining.length > pageSize } };
    }
    if (action === 'read_message') return { data: { text: 'USD 480 on January 19.' } };
    throw new Error(`Unexpected action ${action}`);
  });
}

async function register(overrides: Partial<ToolResult> = {}, meta: Record<string, unknown> = {}) {
  await registerApprovedMailboxWait({
    sessionId, runId: 'inquiry-run', turnId: 'inquiry-turn', sourceMessageId: 'user-inquiry',
    result: {
      toolCallId: 'smtp-tool', success: true, output: 'Sent',
      metadata: {
        mailboxWaitRequested: true, userApproved: true, sent: true, connector: 'mailbox',
        messageId: outboundId, acceptedPrimaryRecipients: [recipient], sendingAccount: account, ...meta,
      },
      ...overrides,
    },
  });
}

let wake: WakeService | undefined;
let directory: string;
function boot() {
  wake?.stop();
  wake = new WakeService(new AgentWakeRepository(database()), { replyPoll: new MailboxReplyPoll() });
  wake.start();
}

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-wait-test-'));
  fixture.db = new Database(path.join(directory, 'waits.db'));
  applySchema(database(), createLogger('MailboxWaitTest'));
  const repo = new DurableRunRepository(database());
  repo.migrate();
  database().prepare(`
    INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
    VALUES (?, 'A workshop inquiry', 'fixture', 'fixture', 0, 0)
  `).run(sessionId);
  fixture.sessions.clear();
  fixture.busy = false;
  fixture.execute.mockReset();
  fixture.admit.mockReset();
  fixture.setMessages.mockReset();
});

afterEach(() => {
  wake?.stop();
  wake = undefined;
  database().close();
  fixture.db = null;
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('direct mailbox reply waits', () => {
  it('only registers the acknowledged direct send with trusted user approval and exact recipients', async () => {
    await register({ success: false });
    await register({}, { userApproved: false });
    await register({}, { mailboxWaitRequested: false });
    await register({}, { sent: false });
    await register({}, { messageId: '' });
    expect(waitRow()).toBeUndefined();

    await register();
    await register();
    expect(waitRow()).toMatchObject({
      session_id: sessionId, turn_id: 'inquiry-turn', outbound_id: outboundId,
      recipients_json: JSON.stringify([recipient]), send_execution_id: 'approved-smtp-execution',
    });
    expect(fixture.sessions.size).toBe(1);
  });

  it.each([false, true])('closes an overlapping CC follow-up without forwarding a wait reply (allowed=%s)', async (allowed) => {
    const { classifyMailboxFollowUp } = await import('../../../src/host/cron/cronMailboxFollowUp');
    const { insertMailboxFollowUp } = await import('../../../src/host/cron/mailboxFollowUpStore');
    await register();
    insertMailboxFollowUp({
      account, sessionId, eventKey: 'older', initiator: 'organizer@example.com',
      subject: 'Workshop', messageIds: ['older@example.com'], counterpartyAddresses: [recipient],
      counterparty: null, promise: null, dueDate: null,
    });
    expect(classifyMailboxFollowUp({
      ...reply, messageId: '<3@example.com>', from: recipient, to: [account], subject: 'Re: Workshop', dateMs: null,
    }, account, recipient, allowed, Date.now())).toBe('closed');
    expect(database().prepare('SELECT status, closed_reason FROM mailbox_follow_ups').get())
      .toEqual({ status: 'closed', closed_reason: 'reply' });
    expect(isWaitOwnedReply(account, reply)).toBe(true);
  });

  it('shares one scan across 20 waits and resumes at the saved UID after restart', async () => {
    await register();
    const store = getMailboxWaitStore();
    const original = waitRow();
    if (!original || !store) throw new Error('Wait was not persisted');
    for (let index = 1; index < 20; index++) {
      store.register({
        ...original, id: `wait-${index}`, send_execution_id: `send-${index}`, outbound_id: `<${index}@other.example.com>`,
      });
    }
    mockInbox([{ ...reply, uid: 1000, references: ['unrelated@example.com'] }]);
    await new MailboxReplyPoll().tick();
    const scans = () => fixture.execute.mock.calls.filter(([action]) => action === 'list_reply_candidates');
    expect(scans()).toHaveLength(1);
    database().close();
    fixture.db = new Database(path.join(directory, 'waits.db'));
    mockInbox([{ ...reply, uid: 1001 }]);
    fixture.busy = true;
    await new MailboxReplyPoll().tick();
    expect(scans()).toHaveLength(2);
    expect(scans()[1]?.[1]).toMatchObject({ afterUid: 1000, uidValidity: 77 });
    expect(waitRow()?.reply_json).toContain('USD 480');
  });

  it('recovers a stopped receipt after interruption without reading mail or restarting the wait', async () => {
    await register();
    const store = getMailboxWaitStore();
    expect(store?.cancelForSession(sessionId, Date.now())).toHaveLength(1);
    expect(store?.cancelForSession(sessionId, Date.now())).toHaveLength(0);
    database().close();
    fixture.db = new Database(path.join(directory, 'waits.db'));
    boot();
    await vi.waitFor(() => expect(fixture.sessions.get(`${waitRow()?.id}-ended`)).toMatchObject({
      isMeta: true, metadata: { mailboxWait: { kind: 'stopped' } },
    }));
    expect(fixture.execute).not.toHaveBeenCalled();
    expect(fixture.admit).not.toHaveBeenCalled();
    expect(isWaitOwnedReply(account, reply)).toBe(false);
  });

  it('expires unanswered waits without suppressing forwarding or losing a claimed continuation', async () => {
    await register();
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    database().prepare('UPDATE mailbox_reply_waits SET created_at = ?').run(old);
    const recoveryStarted = Date.now();
    mockInbox([reply]);
    await new MailboxReplyPoll().tick();
    expect(fixture.execute.mock.calls.filter(([action]) => action === 'list_reply_candidates')).toHaveLength(0);
    expect(isWaitOwnedReply(account, reply)).toBe(false);
    expect(waitRow()?.continuation_id).toBeNull();
    expect(fixture.sessions.get(`${waitRow()?.id}-ended`)?.metadata?.mailboxWait?.kind).toBe('expired');
    expect(fixture.sessions.get(`${waitRow()?.id}-ended`)?.timestamp).toBeGreaterThanOrEqual(recoveryStarted);
    database().prepare('UPDATE mailbox_reply_waits SET created_at = ?').run(Date.now());
    const wait = waitRow();
    if (!wait) throw new Error('Wait was not persisted');
    getMailboxWaitStore()?.claim(wait, { ...reply, text: 'Quote', uidValidity: 77 });
    database().prepare('UPDATE mailbox_reply_waits SET created_at = ?').run(old);
    expect(isWaitOwnedReply(account, reply)).toBe(true);
    fixture.busy = false;
    await new MailboxReplyPoll().tick();
    await vi.waitFor(() => expect(fixture.admit).toHaveBeenCalledTimes(1));
  });

  it('bounds a burst per tick and resets the cursor when UIDVALIDITY changes', async () => {
    await register();
    mockInbox(Array.from({ length: 1000 }, (_, i) => ({ ...reply, uid: i + 10, references: [] })), 50);
    await new MailboxReplyPoll().tick();
    expect(fixture.execute.mock.calls.filter(([action]) => action === 'list_reply_candidates')).toHaveLength(1);
    mockInbox([reply], 50, 78);
    fixture.busy = true;
    await new MailboxReplyPoll().tick();
    expect(waitRow()?.reply_json).toContain('USD 480');
    expect(fixture.execute).toHaveBeenCalledWith('read_message', expect.objectContaining({
      uid: 3, identity: { account, uidValidity: 78, senderAddress: recipient },
    }));
  });

  it('keeps a failed body read retryable while other matches progress', async () => {
    await register();
    const original = waitRow();
    if (!original) throw new Error('Wait was not persisted');
    getMailboxWaitStore()?.register({
      ...original, id: 'other-wait', send_execution_id: 'other-send', outbound_id: '<other@example.com>',
    });
    mockInbox([reply, { ...reply, uid: 4, references: ['other@example.com'] }]);
    const inbox = fixture.execute.getMockImplementation()!;
    fixture.execute.mockImplementation(async (action, args) => {
      if (action === 'read_message' && args.uid === 3) throw new Error('Interrupted read');
      return inbox(action, args);
    });
    fixture.busy = true;
    const poll = new MailboxReplyPoll();
    await poll.tick();
    expect(waitRow()?.reply_json).toBeNull();
    await poll.tick();
    expect(fixture.execute.mock.calls.filter(([action]) => action === 'read_message').map(([, args]) => args.uid))
      .toEqual([3, 4]);
    expect(database().prepare('SELECT wait_id, after_uid FROM mailbox_reply_scans WHERE wait_id = ?')
      .get(original.id)).toMatchObject({ after_uid: 0 });
    database().prepare('UPDATE mailbox_reply_scans SET next_check_at = 0').run();
    mockInbox([reply]);
    await poll.tick();
    expect(waitRow()?.reply_json).toContain('USD 480');
  });

  describe('two replies before the wait has claimed one', () => {
    const later = { ...reply, uid: 4, messageId: '<4@example.com>' };
    const forwarding = async (header: ReplyHeaders) => {
      const { classifyMailboxFollowUp } = await import('../../../src/host/cron/cronMailboxFollowUp');
      return classifyMailboxFollowUp({
        ...header, from: recipient, to: [account], subject: 'Re: Workshop', dateMs: null,
      }, account, recipient, true, Date.now());
    };
    const claimedUid = () => (JSON.parse(waitRow()?.reply_json ?? '{}') as { uid?: number }).uid;

    it('forwards the second one when forwarding polls first, also after a restart', async () => {
      await register();
      expect(await forwarding(reply)).toBe('closed');
      database().close();
      fixture.db = new Database(path.join(directory, 'waits.db'));
      expect(await forwarding(later)).toBe('forward');
      fixture.busy = true;
      mockInbox([reply, later]);
      await new MailboxReplyPoll().tick();
      expect(claimedUid()).toBe(3);
      expect(await forwarding(reply)).toBe('closed');
    });

    it('forwards the second one while the first is still being read for the wait', async () => {
      await register();
      mockInbox([reply, later]);
      const inbox = fixture.execute.getMockImplementation()!;
      fixture.execute.mockImplementation(async (action, args) => {
        if (action === 'read_message') throw new Error('Interrupted read');
        return inbox(action, args);
      });
      await new MailboxReplyPoll().tick();
      expect(waitRow()?.reply_json).toBeNull();
      expect(await forwarding(later)).toBe('forward');
      expect(await forwarding(reply)).toBe('closed');
    });

    it('gives the wait the reply that forwarding already held back', async () => {
      await register();
      expect(await forwarding(later)).toBe('closed');
      fixture.busy = true;
      mockInbox([reply, later]);
      await new MailboxReplyPoll().tick();
      expect(claimedUid()).toBe(4);
    });
  });

  it('rotates bounded batches and backs off quiet waits across restart', async () => {
    await register();
    const store = getMailboxWaitStore();
    const original = waitRow();
    if (!original || !store) throw new Error('Wait was not persisted');
    const now = Date.now();
    for (let index = 1; index < 40; index++) {
      store.register({
        ...original, id: `extra-${index}`, send_execution_id: `extra-${index}`, outbound_id: `<${index}@other.example.com>`,
      });
    }
    database().prepare('UPDATE mailbox_reply_waits SET created_at = ?').run(now - 2 * 60 * 60_000);
    const first = store.listOpen(now);
    expect(first).toHaveLength(32);
    database().close();
    fixture.db = new Database(path.join(directory, 'waits.db'));
    const second = getMailboxWaitStore()?.listOpen(now + 30_000) ?? [];
    expect(second).toHaveLength(8);
    expect(new Set([...first, ...second].map((wait) => wait.id)).size).toBe(40);
    expect(getMailboxWaitStore()?.listOpen(now + 60_000)).toHaveLength(0);
    expect(getMailboxWaitStore()?.listOpen(now + 300_000)).toHaveLength(32);
  });

  it('rejects mismatched sender and thread', async () => {
    await register();
    mockInbox([
      { ...reply, uid: 1, sender: 'someone-else@example.com' },
      { ...reply, uid: 2, references: ['case-sensitive@mailer.example.com'] },
    ], 1);
    boot();
    await vi.waitFor(() => expect(fixture.execute).toHaveBeenCalledTimes(2));
    await new MailboxReplyPoll().tick();
    expect(fixture.execute).toHaveBeenCalledTimes(4);
    expect(fixture.execute.mock.calls[3]?.[1]).toMatchObject({ afterUid: 1, uidValidity: 77 });
    expect(waitRow()?.continuation_id).toBeNull();
    expect(fixture.execute.mock.calls.some(([action]) => action === 'read_message')).toBe(false);
    expect(fixture.admit).not.toHaveBeenCalled();
  });

  it('resumes with the compacted history and excludes rewound and receipt rows', async () => {
    const original: Message = { id: 'original', role: 'user', content: 'Contact the venue', timestamp: 1 };
    const recent: Message = { ...original, id: 'recent', content: 'Report the price', timestamp: 2 };
    const summary: Message = {
      id: 'summary', role: 'system', content: 'Venue contacted', timestamp: 3,
      compaction: {
        type: 'compaction', content: 'Venue contacted', timestamp: 3,
        compactedMessageCount: 1, compactedTokenCount: 4,
        compactedMessageIds: [original.id], preservedMessageIds: [recent.id],
      },
    };
    fixture.sessions.set(original.id, original);
    fixture.sessions.set(recent.id, recent);
    fixture.sessions.set(summary.id, summary);
    fixture.sessions.set('removed', { ...recent, id: 'removed', visibility: 'rewound' });
    await register();
    mockInbox([reply]);
    boot();
    await vi.waitFor(() => expect(fixture.admit).toHaveBeenCalledTimes(1));
    expect(fixture.setMessages).toHaveBeenCalledWith([summary, recent]);
  });

  it('queues a claimed reply behind a parked native run without a live task handle', async () => {
    await register();
    mockInbox([reply]);
    const kernel = new DurableRunKernel({
      stores: new DurableRunRepository(database()),
      ownerId: 'fixture-host', processInstanceId: 'fixture-process', leaseDurationMs: 10_000,
    });
    const runId = 'parked';
    const { owner, envelope } = await kernel.createNativeRun({ runId, sessionId, now: 10 });
    const lease = { runId, owner, attempt: envelope.attempt };
    await kernel.checkpoint({
      ...lease, now: 20, status: 'waiting', state: {}, pendingOperations: [],
      events: [{ type: 'run_interrupted', payload: {}, recordedAt: 20 }],
    });
    const poll = new MailboxReplyPoll();
    await poll.tick();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const id = waitRow()?.continuation_id;
    expect(id).toBeTruthy();
    await poll.tick();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fixture.admit).not.toHaveBeenCalled();
    expect(fixture.setMessages).not.toHaveBeenCalled();
    expect(waitRow()?.admitted_at).toBeNull();

    await kernel.checkpoint({
      ...lease, now: 25, status: 'running', state: {}, pendingOperations: [],
      events: [{ type: 'run_resumed', payload: {}, recordedAt: 25 }],
    });
    await kernel.terminal({
      ...lease, now: 30, status: 'completed',
      event: { type: 'run_completed', payload: {}, recordedAt: 30 },
    });
    fixture.admit.mockImplementationOnce(async () => {
      await kernel.createNativeRun({ runId: id ?? '', sessionId, now: 40 });
    });
    boot();
    await vi.waitFor(() => expect(waitRow()?.admitted_at).toEqual(expect.any(Number)));
    expect(fixture.admit).toHaveBeenCalledTimes(1);
    expect(fixture.admit.mock.calls[0]?.[5]).toBe(id);
    expect(fixture.execute.mock.calls.filter(([action]) => action === 'read_message')).toHaveLength(1);
  });

  it('admits a matched reply only once after restart', async () => {
    await register();
    mockInbox([reply]);
    fixture.busy = true;
    boot();
    await vi.waitFor(() => expect(waitRow()?.continuation_id).toEqual('mail-wait-approved-smtp-execution-reply'));
    expect(fixture.admit).not.toHaveBeenCalled();
    const row = waitRow();
    if (!row) throw new Error('Wait was not persisted');
    const store = getMailboxWaitStore();
    expect(store?.claim(row, { uid: 9, uidValidity: 77, sender: recipient, text: 'duplicate', messageId: '<3@example.com>' }))
      .toBeUndefined();
    expect(waitRow()?.reply_json).toContain('USD 480');

    const kernel = new DurableRunKernel({
      stores: new DurableRunRepository(database()),
      ownerId: 'fixture-host', processInstanceId: 'fixture-process', leaseDurationMs: 10_000,
    });
    fixture.busy = false;
    fixture.admit.mockImplementationOnce(async (id: string, _content: string, _attachments: unknown, options: AgentRunOptions) => {
      expect(options).toMatchObject({ inputSource: 'automation', initiatingUserText: null, completionReportOnly: true });
      await kernel.createNativeRun({ runId: options.runId ?? '', sessionId: id, now: Date.now() });
      throw new Error('Interrupted after native admission');
    });
    boot();
    await vi.waitFor(() => expect(fixture.admit).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect(await new DurableRunRepository(database()).get(row.continuation_id ?? '')).toBeTruthy());
    wake?.stop();
    database().close();
    fixture.db = new Database(path.join(directory, 'waits.db'));
    boot();
    await vi.waitFor(() => expect(waitRow()?.admitted_at).toEqual(expect.any(Number)));
    expect(fixture.admit).toHaveBeenCalledTimes(1);
    expect(fixture.execute.mock.calls.filter(([action]) => action === 'read_message')).toEqual([[
      'read_message', { uid: 3, attachmentDir: '.', saveAttachments: false, identity: { account, uidValidity: 77, senderAddress: recipient } },
    ]]);
  });
});
