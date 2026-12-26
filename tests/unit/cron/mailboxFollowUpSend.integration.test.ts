import fs from 'node:fs/promises';
import type net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EDITABLE_PERMISSION_TIMEOUT_MS } from '../../../src/shared/contract/permissionEdit';
import type { IPCRequest, IPCResponse } from '../../../src/shared/ipc';
import type { MailboxConnectionSettings } from '../../../src/shared/contract/settings';

vi.unmock('better-sqlite3');

const ADDRESS = 'self@acme-mail.com';
const INITIATOR = 'buyer@acme-mail.com';
const SUPPLIER = 'supplier@acme-mail.com';
const DRAFT = 'Please send the revised quote by Friday.';
const SESSION_ID = 'follow-up-send-session';
const CODE = 'hermetic-auth-code';

const state = vi.hoisted(() => ({ db: null as Database.Database | null }));

// The production lazy require bypasses Vitest module mocks. Supply only the SQLite port.
vi.mock('../../../src/host/agent/agentOrchestrator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/agent/agentOrchestrator')>();
  const { PendingApprovalRepository } = await import('../../../src/host/services/core/repositories/PendingApprovalRepository');
  return {
    ...actual,
    AgentOrchestrator: class extends actual.AgentOrchestrator {
      constructor(config: ConstructorParameters<typeof actual.AgentOrchestrator>[0]) {
        if (!state.db) throw new Error('Missing mailbox test database');
        super({ ...config, pendingApprovalRepo: new PendingApprovalRepository(state.db) });
      }
    },
  };
});

vi.mock('../../../src/host/services/core/databaseService', async () => {
  const { SessionRepository } = await import('../../../src/host/services/core/repositories/SessionRepository');
  return {
    getDatabase: () => ({
      getDb: () => state.db,
      getSession: (id: string, options?: { includeDeleted?: boolean; userId?: string | null }) =>
        new SessionRepository(state.db!).getSession(id, options),
    }),
  };
});
vi.mock('../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: {
    notifyTaskComplete: () => undefined,
    notifyNeedsInput: () => undefined,
    retractNeedsInput: () => undefined,
    notifyMailboxFollowUpDue: () => undefined,
  },
}));
vi.mock('../../../src/host/agent/agentRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/agent/agentRegistry')>()),
  listAllAgents: () => [
    { id: 'writer', tools: [] as string[] },
    { id: 'reader', tools: ['bash'] },
  ],
}));
vi.mock('../../../src/host/services/roleAssets/roleAssetService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/services/roleAssets/roleAssetService')>()),
  listPersistentRoles: async () => ['writer', 'reader'],
}));

import { hydrateApprovalGatesAtBoot } from '../../../src/host/agent/parkedApprovalHydration';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { messageIds } from '../../../src/host/connectors/mailbox/messageHeaders';
import { createMailboxConnector } from '../../../src/host/connectors/mailbox/mailboxConnector';
import type { MailboxStore } from '../../../src/host/connectors/mailbox/store';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { insertMailboxFollowUp } from '../../../src/host/cron/mailboxFollowUpStore';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';

async function action(name: string, payload: unknown): Promise<IPCResponse> {
  const { registerConnectorHandlers } = await import('../../../src/host/ipc/connector.ipc');
  const { installDomainRoutes } = await import('../../../src/host/ipc/domainRoutes/registry');
  let invoke!: (event: unknown, request: IPCRequest) => Promise<IPCResponse>;
  installDomainRoutes({
    handle: (_channel, handler) => { invoke = handler as typeof invoke; },
  }, registerConnectorHandlers.routes, { getConfigService: () => null, broadcast: async () => undefined });
  return invoke({}, { action: name, payload, requestId: 'follow-up-send-test' });
}

describe('mailboxFollowUpSend through ToolExecutor and the orchestrator', () => {
  let server: SMTPServer | null = null;
  let messages: string[] = [];
  let recipients: string[][] = [];
  let sendMailCalls = 0;
  let beforeSmtpAcknowledgment: (() => Promise<void>) | undefined;
  let rejectSmtpSender = false;
  let transportSpy: ReturnType<typeof vi.spyOn> | null = null;
  let orchestrator: AgentOrchestrator;
  let dataDir = '';
  const previousData = process.env.CODE_AGENT_DATA_DIR;
  const previousHome = process.env.CODE_AGENT_HOME;

  beforeAll(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-follow-up-send-'));
    process.env.CODE_AGENT_HOME = dataDir;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });

  afterAll(() => {
    if (previousHome === undefined) delete process.env.CODE_AGENT_HOME;
    else process.env.CODE_AGENT_HOME = previousHome;
    if (previousData === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousData;
  });

  beforeEach(async () => {
    messages = [];
    recipients = [];
    sendMailCalls = 0;
    beforeSmtpAcknowledgment = undefined;
    rejectSmtpSender = false;
    state.db = new Database(':memory:');
    state.db.pragma('foreign_keys = ON');
    applySchema(state.db, createLogger('MailboxFollowUpSendTest'));
    const now = 1_700_000_000_000;
    state.db.prepare(`INSERT INTO sessions
      (id, title, model_provider, model_name, working_directory, origin, read_only, created_at, updated_at)
      VALUES (?, 'quote', 'xiaomi', 'fixture', ?, 'desktop', 0, ?, ?)`).run(SESSION_ID, dataDir, now, now);
    const taskManager = initTaskManager();
    taskManager.initialize({
      configService: {
        getSettings: () => ({
          permissions: {
            autoApprove: { read: false, write: true, execute: false, network: false },
            devModeAutoApprove: true,
          },
          models: { default: 'xiaomi', providers: {} },
        }),
        getApiKey: () => '',
        isDevModeAutoApproveEnabled: () => true,
      } as never,
      onAgentEvent: () => {},
    });
    const current = getTaskManager().getOrCreateCurrentOrchestrator(SESSION_ID);
    if (!current) throw new Error('orchestrator was not created');
    orchestrator = current;
    const createTransport = nodemailer.createTransport.bind(nodemailer);
    transportSpy = vi.spyOn(nodemailer, 'createTransport').mockImplementation(((options: object) => {
      const transport = createTransport(options as never);
      const sendMail = transport.sendMail.bind(transport);
      transport.sendMail = (async (mail: Record<string, unknown>) => {
        sendMailCalls += 1;
        return sendMail(mail);
      }) as typeof transport.sendMail;
      return transport;
    }) as typeof nodemailer.createTransport);
    await listen();
  });

  afterEach(async () => {
    for (const request of orchestrator?.getPendingPermissionRequests() ?? []) {
      orchestrator.handlePermissionResponse(request.id, 'deny');
    }
    transportSpy?.mockRestore();
    getConnectorRegistry().unregister('mailbox');
    const current = server;
    server = null;
    if (current) await new Promise<void>((resolve) => current.close(() => resolve()));
    state.db?.close();
    state.db = null;
    resetTaskManager();
  });

  async function listen(): Promise<void> {
    server = new SMTPServer({
      secure: false,
      authOptional: false,
      disabledCommands: ['STARTTLS'],
      onAuth(auth, _session, callback) {
        if (auth.username === ADDRESS && auth.password === CODE) callback(null, { user: auth.username });
        else callback(new Error('invalid'));
      },
      onMailFrom(_address, _session, callback) {
        if (rejectSmtpSender) callback(new Error('sender rejected'));
        else callback();
      },
      onData(stream, session, callback) {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          messages.push(Buffer.concat(chunks).toString('utf8'));
          recipients.push(session.envelope.rcptTo.map((rcpt) => rcpt.address));
          if (beforeSmtpAcknowledgment) {
            void beforeSmtpAcknowledgment().then(() => callback(), callback);
          } else {
            callback();
          }
        });
      },
    });
    const listening = await new Promise<net.Server>((resolve) => {
      const bound = server!.listen(0, '127.0.0.1', () => resolve(bound));
    });
    const port = (listening.address() as AddressInfo).port;
    const account: MailboxConnectionSettings = {
      address: ADDRESS,
      imapHost: '127.0.0.1',
      imapPort: 1143,
      smtpHost: '127.0.0.1',
      smtpPort: port,
      authCodeRef: 'secureref:mailbox.authCode',
    };
    let saved: MailboxConnectionSettings | null = account;
    let secret: string | null = CODE;
    const store: MailboxStore = {
      loadAccount: () => saved,
      loadAuthCode: () => secret,
      async saveConnection(next, authCode) { saved = next; secret = authCode; },
      async markNeedsReconnect() { if (saved) saved = { ...saved, needsReconnect: true }; },
      async clear() { saved = null; secret = null; },
    };
    getConnectorRegistry().register(createMailboxConnector(store));
  }

  function seed(options: {
    roleId?: string;
    subject?: string;
    initiator?: string;
    to?: string[];
    draft?: string | null;
    reminded?: boolean;
  } = {}): string {
    state.db!.prepare('DELETE FROM mailbox_follow_ups').run();
    insertMailboxFollowUp({
      account: ADDRESS,
      eventKey: `evt-${options.roleId ?? 'plain'}-${options.subject ?? 'Quote'}`,
      initiator: options.initiator ?? INITIATOR,
      sessionId: SESSION_ID,
      ...(options.roleId ? { roleId: options.roleId } : {}),
      messageIds: ['m1@example.com', 'm0@example.com'],
      subject: options.subject ?? 'Quote',
      counterpartyAddresses: options.to ?? [SUPPLIER],
      counterparty: 'Supplier',
      promise: 'revised quote',
      dueDate: '2026-12-07',
    });
    const reminded = options.reminded !== false;
    state.db!.prepare('UPDATE mailbox_follow_ups SET nudged_at = ?, nudge_draft = ? WHERE session_id = ?')
      .run(reminded ? 1_700_000_000_000 : null, options.draft === undefined ? DRAFT : options.draft, SESSION_ID);
    return state.db!.prepare('SELECT id FROM mailbox_follow_ups WHERE session_id = ?').pluck().get(SESSION_ID) as string;
  }

  function row(id: string): { status: string; nudge_sent_at: number | null; message_ids: string } {
    return state.db!.prepare('SELECT status, nudge_sent_at, message_ids FROM mailbox_follow_ups WHERE id = ?').get(id) as {
      status: string;
      nudge_sent_at: number | null;
      message_ids: string;
    };
  }

  function expectApproval(id: string, status: 'pending' | 'approved' | 'rejected', feedback?: string) {
    if (!state.db) throw new Error('Missing mailbox test database');
    const rows = state.db.prepare(
      "SELECT id, kind, status, feedback FROM pending_approvals WHERE id = ? OR status = 'pending'",
    ).all(id);
    expect(rows).toEqual([expect.objectContaining({
      id, kind: 'tool_approval', status, ...(feedback === undefined ? {} : { feedback }),
    })]);
  }

  async function raise(payload: Record<string, unknown>) {
    const pending = action('mailboxFollowUpSend', payload);
    await vi.waitFor(() => {
      expect(orchestrator.getPendingPermissionRequests()).toHaveLength(1);
    }, { timeout: 15000 });
    const request = orchestrator.getPendingPermissionRequests()[0];
    expect(request.parentToolUseId).toBeUndefined();
    expectApproval(request.id, 'pending');
    return { pending, request };
  }

  it('raises a mail_send permission_request and sends nothing before approval or on cancel', async () => {
    const id = seed();
    const { pending, request } = await raise({ sessionId: SESSION_ID, id });
    expect(request.tool).toBe('mail_send');
    expect(request.forceConfirm).toBe(true);
    expect(request.outsideAgentTurn).toBe(true);
    expect(request.details).toMatchObject({
      from: ADDRESS,
      to: [SUPPLIER],
      cc: [INITIATOR],
      subject: 'Re: Quote',
      content: DRAFT,
      inReplyTo: '<m1@example.com>',
      references: ['<m1@example.com>', '<m0@example.com>'],
    });
    expect(sendMailCalls).toBe(0);
    expect(messages).toHaveLength(0);
    expect(row(id).nudge_sent_at).toBeNull();
    orchestrator.handlePermissionResponse(request.id, 'deny');
    await expect(pending).resolves.toMatchObject({ success: true, data: null });
    expectApproval(request.id, 'rejected');
    expect(sendMailCalls).toBe(0);
    expect(messages).toHaveLength(0);
    expect(row(id)).toMatchObject({ status: 'open', nudge_sent_at: null });
  }, 30000);

  it('rejects an unanswered mailbox card at boot without cancelling a parked root run', async () => {
    const runs = new DurableRunRepository(state.db!);
    runs.migrate();
    const registry = new RunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: runs, ownerId: 'mail-test', processInstanceId: 'before-restart', leaseDurationMs: 100,
    }));
    const runId = 'unrelated-root';
    await registry.startDurable({ runId, sessionId: SESSION_ID, workspace: dataDir, cwd: dataDir }, 1000);
    await registry.parkDurable(runId, { reason: 'user_stop', now: 1010 });
    registry.clear();
    const parked = await runs.get(runId);
    expect(parked).toMatchObject({ status: 'waiting', interruptCause: 'user_stop' });

    const { request, pending } = await raise({ sessionId: SESSION_ID, id: seed() });
    const approvals = new PendingApprovalRepository(state.db!);
    hydrateApprovalGatesAtBoot(approvals, Date.now(), {
      durableRunRepository: runs, loadSessionMessages: () => [],
    });
    expectApproval(request.id, 'rejected', 'Auto-rejected after restart: args_unavailable');
    expect(await runs.get(runId)).toEqual(parked);
    expect(JSON.parse(approvals.getById(request.id)!.payloadJson)).toMatchObject({ outsideAgentTurn: true });
    // Release the pre-restart in-memory waiter left alive by this simulation.
    orchestrator.handlePermissionResponse(request.id, 'deny');
    await pending;
    expect(sendMailCalls).toBe(0);
  }, 30000);

  it('rejects the forced mailbox approval on timeout without sending', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { pending, request } = await raise({ sessionId: SESSION_ID, id: seed() });
      await vi.advanceTimersByTimeAsync(EDITABLE_PERMISSION_TIMEOUT_MS);
      expectApproval(request.id, 'rejected', 'attended approval timed out');
      await expect(pending).resolves.toMatchObject({ success: true, data: null });
      expect(sendMailCalls).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  }, 30000);

  it('submitting an edited body still raises permission_request and sends zero SMTP until approved', async () => {
    const id = seed();
    const edited = 'Please send the revised quote by Monday.';
    const { pending, request } = await raise({ sessionId: SESSION_ID, id, content: edited });
    expect(request.tool).toBe('mail_send');
    expect(request.forceConfirm).toBe(true);
    expect(request.details).toMatchObject({ content: edited });
    expect(sendMailCalls).toBe(0);
    expect(messages).toHaveLength(0);
    expect(row(id).nudge_sent_at).toBeNull();
    orchestrator.handlePermissionResponse(request.id, 'deny');
    await expect(pending).resolves.toMatchObject({ success: true, data: null });
    expect(sendMailCalls).toBe(0);
  }, 30000);

  it('after approval sets nudge_sent_at, keeps status open, and appends the sent Message-ID', async () => {
    const id = seed();
    const edited = 'Please send the revised quote by Monday.';
    const { pending, request } = await raise({ sessionId: SESSION_ID, id, content: DRAFT });
    expect(sendMailCalls).toBe(0);
    orchestrator.handlePermissionResponse(request.id, 'allow', { to: [ADDRESS], content: edited });
    const response = await pending;
    expectApproval(request.id, 'approved');
    expect(response).toMatchObject({ success: true, data: { status: 'open', nudgeSent: true, canSend: false } });
    expect(sendMailCalls).toBe(1);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('In-Reply-To: <m1@example.com>');
    expect(messages[0]).toContain('<m0@example.com>');
    expect(messages[0]).toContain(edited);
    expect(messages[0]).not.toContain('by Friday');
    expect(recipients[0]).toContain(ADDRESS);
    const sentId = messages[0].match(/^Message-ID:\s*(<[^>\r\n]+>)/im)?.[1] ?? '';
    const bare = messageIds(sentId)[0];
    expect(bare).toMatch(/@/);
    const saved = row(id);
    expect(saved.status).toBe('open');
    expect(saved.nudge_sent_at).not.toBeNull();
    expect(JSON.parse(saved.message_ids)).toEqual(['m1@example.com', 'm0@example.com', bare]);
  }, 30000);

  it('sends only once when two approvals for the same follow-up are granted', async () => {
    const id = seed();
    const payload = { sessionId: SESSION_ID, id };
    const { pending: first, request } = await raise(payload);
    const second = action('mailboxFollowUpSend', payload);
    await vi.waitFor(() => {
      expect(orchestrator.getPendingPermissionRequests()).toHaveLength(2);
    }, { timeout: 15000 });
    const other = orchestrator.getPendingPermissionRequests().find((item) => item.id !== request.id)!;
    expect(sendMailCalls).toBe(0);
    orchestrator.handlePermissionResponse(request.id, 'allow');
    orchestrator.handlePermissionResponse(other.id, 'allow');
    const responses = await Promise.all([first, second]);
    expect(sendMailCalls).toBe(1);
    expect(messages).toHaveLength(1);
    expect(responses.filter((response) => response.data != null)).toHaveLength(1);
    expect(row(id).nudge_sent_at).not.toBeNull();
  }, 30000);

  it('does not send if the follow-up closes while awaiting approval', async () => {
    const id = seed();
    const payload = { sessionId: SESSION_ID, id };
    const { pending, request } = await raise(payload);
    await expect(action('mailboxFollowUpReceived', payload)).resolves.toMatchObject({
      success: true, data: { status: 'closed' },
    });
    orchestrator.handlePermissionResponse(request.id, 'allow');
    await pending;
    expect(sendMailCalls).toBe(0);
    expect(row(id)).toMatchObject({ status: 'closed', nudge_sent_at: null });
  }, 30000);

  it('records the successful send if the follow-up closes during SMTP', async () => {
    const id = seed();
    const payload = { sessionId: SESSION_ID, id };
    beforeSmtpAcknowledgment = async () => {
      await expect(action('mailboxFollowUpReceived', payload)).resolves.toMatchObject({
        success: true, data: { status: 'closed' },
      });
      expect(row(id).nudge_sent_at).toBeNull();
    };
    const { pending, request } = await raise(payload);
    orchestrator.handlePermissionResponse(request.id, 'allow');
    await pending;
    expect(sendMailCalls).toBe(1);
    expect(messages).toHaveLength(1);
    const sentId = messages[0].match(/^Message-ID:\s*(<[^>\r\n]+>)/im)?.[1] ?? '';
    const saved = row(id);
    expect(saved.status).toBe('closed');
    expect(saved.nudge_sent_at).not.toBeNull();
    expect(JSON.parse(saved.message_ids)).toEqual(['m1@example.com', 'm0@example.com', messageIds(sentId)[0]]);
  }, 30000);

  it('releases the send claim on SMTP rejection so a new approval can retry', async () => {
    const id = seed();
    const payload = { sessionId: SESSION_ID, id };
    rejectSmtpSender = true;
    const first = await raise(payload);
    orchestrator.handlePermissionResponse(first.request.id, 'allow');
    await expect(first.pending).resolves.toMatchObject({ success: true, data: null });
    expect(sendMailCalls).toBe(1);
    expect(messages).toHaveLength(0);
    expect(row(id).nudge_sent_at).toBeNull();

    rejectSmtpSender = false;
    const retry = await raise(payload);
    orchestrator.handlePermissionResponse(retry.request.id, 'allow');
    await expect(retry.pending).resolves.toMatchObject({ success: true, data: { nudgeSent: true } });
    expect(sendMailCalls).toBe(2);
    expect(messages).toHaveLength(1);
  }, 30000);

  it('rejects a direct send for an expert excluded by readSendCapableRoleIds without calling ToolExecutor', async () => {
    const id = seed({ roleId: 'reader' });
    const view = await action('mailboxFollowUpGet', { sessionId: SESSION_ID, id });
    expect(view).toMatchObject({
      success: true,
      data: {
        expertCannotSend: true,
        canSend: false,
        nudgeSent: false,
        nudgeDraft: DRAFT,
        status: 'open',
      },
    });
    const execute = vi.spyOn(ToolExecutor.prototype, 'execute');
    try {
      const response = await action('mailboxFollowUpSend', { sessionId: SESSION_ID, id });
      expect(response).toMatchObject({ success: true, data: null });
      expect(execute).not.toHaveBeenCalled();
      expect(orchestrator.getPendingPermissionRequests()).toHaveLength(0);
      expect(sendMailCalls).toBe(0);
      expect(row(id).nudge_sent_at).toBeNull();
    } finally {
      execute.mockRestore();
    }
  }, 30000);

  it('still asks when the expert is allowed to send, and does not double Re: or repeat a recipient on cc', async () => {
    const capable = seed({ roleId: 'writer', subject: 'Re: Quote', initiator: SUPPLIER, to: [SUPPLIER] });
    const { pending, request } = await raise({ sessionId: SESSION_ID, id: capable });
    expect(request.details).toMatchObject({ subject: 'Re: Quote', to: [SUPPLIER] });
    expect(request.details).not.toHaveProperty('cc');
    expect(sendMailCalls).toBe(0);
    orchestrator.handlePermissionResponse(request.id, 'deny');
    await pending;
  }, 30000);

  it('rejects a blank edited body without sending', async () => {
    const id = seed();
    const execute = vi.spyOn(ToolExecutor.prototype, 'execute');
    try {
      const response = await action('mailboxFollowUpSend', { sessionId: SESSION_ID, id, content: '   ' });
      expect(response).toMatchObject({ success: true, data: null });
      expect(execute).not.toHaveBeenCalled();
      expect(sendMailCalls).toBe(0);
      expect(row(id).nudge_sent_at).toBeNull();
    } finally {
      execute.mockRestore();
    }
  }, 30000);
});
