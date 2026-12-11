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
        executionId: 'approved-smtp-execution', toolName: 'mail_send', phase: 'complete', status: 'success', recordedAt: 10,
      }],
    }),
  };
});
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => ({ setMessages: vi.fn(), setWorkingDirectory: vi.fn() }),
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
import { getMailboxWaitStore, type MailboxReplyWait, type ReplyHeaders } from '../../../src/host/services/mailboxWaitReply/waitStore';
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

function mockInbox(messages: ReplyHeaders[], pageSize = messages.length || 1) {
  fixture.execute.mockImplementation(async (action: string, args: Record<string, unknown>) => {
    if (action === 'get_status') return { data: { connected: true, address: account } };
    if (action === 'list_reply_candidates') {
      const remaining = messages.filter((header) => header.uid > Number(args.afterUid));
      const page = remaining.slice(0, pageSize);
      return { data: { uidValidity: 77, messages: page, nextUid: remaining.length > pageSize ? page.at(-1)?.uid : undefined } };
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

  it('rejects mismatched sender and thread', async () => {
    await register();
    mockInbox([
      { ...reply, uid: 1, sender: 'someone-else@example.com' },
      { ...reply, uid: 2, references: ['case-sensitive@mailer.example.com'] },
    ], 1);
    boot();
    await vi.waitFor(() => expect(fixture.execute).toHaveBeenCalledTimes(3));
    expect(waitRow()?.continuation_id).toBeNull();
    expect(fixture.execute.mock.calls.some(([action]) => action === 'read_message')).toBe(false);
    expect(fixture.admit).not.toHaveBeenCalled();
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
