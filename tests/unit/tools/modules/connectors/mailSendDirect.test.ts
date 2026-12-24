import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import nodemailer from 'nodemailer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../../../src/host/connectors';
import { createMailboxConnector } from '../../../../../src/host/connectors/mailbox/mailboxConnector';
import { wasSentByNeo } from '../../../../../src/host/connectors/mailbox/sentMessageIds';
import type { MailboxStore } from '../../../../../src/host/connectors/mailbox/store';
import type { MailboxConnectionSettings } from '../../../../../src/shared/contract/settings';
import { withPrivateMailDraftDiagnostics } from '../../../../../src/host/tools/outboundGuard';
import { mailSendModule } from '../../../../../src/host/tools/modules/connectors/mailSend';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';

const ADDRESS = 'self@example.com';
const CODE = 'hermetic-auth-code';

function toolCtx(workingDir = process.cwd()): ToolContext {
  return {
    sessionId: 'mailbox-send',
    workingDir,
    abortSignal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    emit: () => undefined,
  } as unknown as ToolContext;
}

describe('mail_send through the direct mailbox', () => {
  let server: SMTPServer | null = null;
  let connects = 0;
  let messages: string[] = [];
  let recipients: string[][] = [];

  afterEach(async () => {
    getConnectorRegistry().unregister('mailbox');
    getConnectorRegistry().unregister('mail');
    const current = server;
    server = null;
    if (current) await new Promise<void>((resolve) => current.close(() => resolve()));
  });

  async function listen(): Promise<number> {
    connects = 0;
    messages = [];
    recipients = [];
    server = new SMTPServer({
      secure: false,
      authOptional: false,
      disabledCommands: ['STARTTLS'],
      onConnect(_session, callback) {
        connects += 1;
        callback();
      },
      onAuth(auth, _session, callback) {
        if (auth.username === ADDRESS && auth.password === CODE) callback(null, { user: auth.username });
        else callback(new Error('invalid'));
      },
      onData(stream, session, callback) {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          messages.push(Buffer.concat(chunks).toString('utf8'));
          recipients.push(session.envelope.rcptTo.map((rcpt) => rcpt.address));
          callback();
        });
      },
    });
    const listening = await new Promise<net.Server>((resolve) => {
      const bound = server!.listen(0, '127.0.0.1', () => resolve(bound));
    });
    return (listening.address() as AddressInfo).port;
  }

  function registerMailbox(port: number) {
    const account: MailboxConnectionSettings = {
      address: ADDRESS,
      imapHost: '127.0.0.1',
      imapPort: 1143,
      smtpHost: '127.0.0.1',
      smtpPort: port,
      authCodeRef: 'secureref:mailbox.authCode',
    };
    let current: MailboxConnectionSettings | null = account;
    let secret: string | null = CODE;
    const store: MailboxStore = {
      loadAccount: () => current,
      loadAuthCode: () => secret,
      async saveConnection(next, authCode) {
        current = next;
        secret = authCode;
      },
      async markNeedsReconnect() {
        if (current) current = { ...current, needsReconnect: true };
      },
      async clear() {
        current = null;
        secret = null;
      },
    };
    getConnectorRegistry().register(createMailboxConnector(store));
  }

  async function send(args: Record<string, unknown>, canUseTool: CanUseToolFn, workingDir?: string) {
    const handler = await mailSendModule.createHandler();
    return handler.execute(args, toolCtx(workingDir), canUseTool);
  }

  it('keeps reply waits in the original turn and still sends ordinary approved drafts', async () => {
    registerMailbox(await listen());
    const args = { subject: 'Venue', to: [ADDRESS], content: 'Please quote' };
    const approved = async () => ({ allow: true as const });
    const blocked = await withPrivateMailDraftDiagnostics(() => send({ ...args, waitForReply: true }, approved));
    expect(blocked).toMatchObject({ ok: false, code: 'ORIGINAL_TASK_REQUIRED' });
    expect(connects).toBe(0);
    expect(messages).toHaveLength(0);
    const ordinary = await withPrivateMailDraftDiagnostics(() => send(args, approved));
    expect(ordinary.ok).toBe(true);
    expect(messages).toHaveLength(1);
  });

  it('does not open SMTP when approval is denied, and sends exactly one message when allowed', async () => {
    const port = await listen();
    registerMailbox(port);
    const denied = await send(
      { subject: "This week's report", to: [ADDRESS], content: 'weekly' },
      async () => ({ allow: false, reason: 'blocked' }),
    );
    expect(denied.ok).toBe(false);
    expect(connects).toBe(0);
    expect(messages).toHaveLength(0);

    const allowed = await send(
      { subject: "This week's report", to: [ADDRESS], content: 'weekly' },
      async () => ({ allow: true }),
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.meta).toMatchObject({ connector: 'mailbox', sent: true });
    expect(connects).toBe(1);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("This week's report");
    expect(JSON.stringify(allowed)).not.toContain(CODE);
  });

  it('threads the reply with dedicated In-Reply-To and References and remembers the sent Message-ID', async () => {
    const port = await listen();
    registerMailbox(port);
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-sent-ids-'));
    const previousHome = process.env.CODE_AGENT_HOME;
    const previousData = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_HOME = home;
    process.env.CODE_AGENT_DATA_DIR = home;
    const seen: Array<Record<string, unknown>> = [];
    const createTransport = nodemailer.createTransport.bind(nodemailer);
    const spy = vi.spyOn(nodemailer, 'createTransport').mockImplementation(((options: object) => {
      const transport = createTransport(options as never);
      const sendMail = transport.sendMail.bind(transport);
      transport.sendMail = (async (mail: Record<string, unknown>) => {
        seen.push(mail);
        return sendMail(mail);
      }) as typeof transport.sendMail;
      return transport;
    }) as typeof nodemailer.createTransport);
    try {
      const poisoned = '<good@example.com>\r\nBcc: evil@example.com';
      const sent = await send({
        subject: 'Quote reply',
        to: [ADDRESS],
        from: ADDRESS,
        content: 'Please send the revised quote.',
        inReplyTo: poisoned,
        references: [poisoned, '<older@example.com>'],
      }, async () => ({ allow: true }));
      expect(sent.ok).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0].inReplyTo).toBe('<good@example.com>');
      expect(seen[0].references).toEqual(['<good@example.com>', '<older@example.com>']);
      expect(seen[0].headers).toBeUndefined();
      expect(String(seen[0].inReplyTo)).not.toMatch(/[\r\n]/);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('In-Reply-To: <good@example.com>');
      expect(messages[0]).toContain('<older@example.com>');
      expect(messages[0]).not.toContain('evil@example.com');
      const messageId = sent.ok ? String((sent.meta as { messageId?: string } | undefined)?.messageId ?? '') : '';
      expect(messageId).toMatch(/@/);
      expect(wasSentByNeo(messageId)).toBe(true);
    } finally {
      spy.mockRestore();
      if (previousHome === undefined) delete process.env.CODE_AGENT_HOME;
      else process.env.CODE_AGENT_HOME = previousHome;
      if (previousData === undefined) delete process.env.CODE_AGENT_DATA_DIR;
      else process.env.CODE_AGENT_DATA_DIR = previousData;
    }
  });

  it('keeps the Mail app when it is usable and from is omitted', async () => {
    const port = await listen();
    registerMailbox(port);
    let mailCalls = 0;
    getConnectorRegistry().register({
      id: 'mail',
      label: 'Mail',
      capabilities: ['send_message'],
      async getStatus() {
        return { connected: true, readiness: 'ready', capabilities: ['send_message'] };
      },
      async execute() {
        mailCalls += 1;
        return { data: { subject: 'Hi', to: [ADDRESS], cc: [], bcc: [], attachments: [], sent: true } };
      },
    });
    const omitted = await send(
      { subject: 'Hi', to: [ADDRESS] },
      async () => ({ allow: true }),
    );
    expect(omitted.ok).toBe(true);
    expect(mailCalls).toBe(1);
    expect(messages).toHaveLength(0);

    const directed = await send(
      { subject: 'From mailbox', to: [ADDRESS], from: ADDRESS },
      async () => ({ allow: true }),
    );
    expect(directed.ok).toBe(true);
    if (directed.ok) expect(directed.meta).toMatchObject({ connector: 'mailbox' });
    expect(messages).toHaveLength(1);
    expect(mailCalls).toBe(1);
  });

  it('splits comma-separated cc and bcc strings like the Mac Mail send path', async () => {
    const port = await listen();
    registerMailbox(port);
    const sent = await send({
      subject: 'Split recipients',
      to: [ADDRESS],
      cc: 'cc-one@example.com, cc-two@example.com',
      bcc: 'bcc-one@example.com;bcc-two@example.com',
    }, async () => ({ allow: true }));
    expect(sent.ok).toBe(true);
    if (sent.ok) {
      expect(sent.meta).toMatchObject({
        cc: ['cc-one@example.com', 'cc-two@example.com'],
        bcc: ['bcc-one@example.com', 'bcc-two@example.com'],
      });
    }
    expect(recipients).toEqual([[
      ADDRESS,
      'cc-one@example.com',
      'cc-two@example.com',
      'bcc-one@example.com',
      'bcc-two@example.com',
    ]]);
  });

  it('attaches only a local file that exists and does not fetch a url', async () => {
    const port = await listen();
    registerMailbox(port);
    let hits = 0;
    const httpServer = http.createServer((_req, res) => {
      hits += 1;
      res.end('FETCHED-SECRET-BODY');
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const httpPort = (httpServer.address() as AddressInfo).port;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-send-'));
    const file = path.join(dir, 'weekly.pdf');
    const marker = 'LOCAL-WEEKLY-BYTES';
    await fs.writeFile(file, marker);
    try {
      const sent = await send({
        subject: 'With files',
        to: [ADDRESS],
        content: 'body',
        attachments: [file, `http://127.0.0.1:${httpPort}/secret`, '/no/such/mailbox-attachment'],
      }, async () => ({ allow: true }));
      expect(sent.ok).toBe(true);
      expect(messages).toHaveLength(1);
      const raw = messages[0] || '';
      expect(raw.includes(marker) || raw.includes(Buffer.from(marker).toString('base64'))).toBe(true);
      expect(raw).not.toContain('FETCHED-SECRET-BODY');
      expect(raw).not.toContain(`http://127.0.0.1:${httpPort}`);
      expect(hits).toBe(0);
      // What was asked for but not attached is said, not dropped without a word.
      if (sent.ok) {
        expect(sent.output).toContain(`Not attached (no such file): http://127.0.0.1:${httpPort}/secret, /no/such/mailbox-attachment`);
        expect(sent.meta).toMatchObject({
          attachments: [file],
          missingAttachments: [`http://127.0.0.1:${httpPort}/secret`, '/no/such/mailbox-attachment'],
        });
      }
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('attaches a file named relative to the task folder', async () => {
    const port = await listen();
    registerMailbox(port);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-task-'));
    const marker = 'TASK-FOLDER-WEEKLY';
    await fs.writeFile(path.join(dir, 'weekly.pdf'), marker);
    try {
      const sent = await send({ subject: 'Weekly', to: [ADDRESS], attachments: ['weekly.pdf'] }, async () => ({ allow: true }), dir);
      expect(sent.ok).toBe(true);
      if (sent.ok) {
        expect(sent.meta).toMatchObject({ attachments: [path.join(dir, 'weekly.pdf')] });
        expect(sent.output).not.toContain('Not attached');
      }
      const raw = messages[0] || '';
      expect(raw.includes(marker) || raw.includes(Buffer.from(marker).toString('base64'))).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('names the connected mailbox when from is another address and the Mail app is not set up, and sends nothing', async () => {
    const port = await listen();
    registerMailbox(port);
    const other = await send(
      { subject: 'From elsewhere', to: [ADDRESS], from: 'someone@else.example' },
      async () => ({ allow: true }),
    );
    expect(other.ok).toBe(false);
    if (!other.ok) {
      expect(other.code).toBe('ACCOUNT_NOT_CONNECTED');
      expect(other.error).toContain(ADDRESS);
      expect(other.error).not.toContain('not connected on this computer');
    }
    expect(connects).toBe(0);
    expect(messages).toHaveLength(0);
  });

  it('does not let the Mail app send from its own account when from names a different sender', async () => {
    const port = await listen();
    registerMailbox(port);
    let mailCalls = 0;
    getConnectorRegistry().register({
      id: 'mail',
      label: 'Mail',
      capabilities: ['send_message'],
      async getStatus() {
        return { connected: true, readiness: 'ready', capabilities: ['send_message'] };
      },
      async execute() {
        mailCalls += 1;
        return { data: { subject: 'Hi', to: [ADDRESS], cc: [], bcc: [], attachments: [], sent: true } };
      },
    });
    const result = await send(
      { subject: 'From work', to: [ADDRESS], from: 'me@work.example' },
      async () => ({ allow: true }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('MAIL_APP_SENDER_UNSUPPORTED');
      expect(result.error).toContain('me@work.example');
      expect(result.error).toContain(ADDRESS);
    }
    expect(mailCalls).toBe(0);
    expect(messages).toHaveLength(0);
  });
});
