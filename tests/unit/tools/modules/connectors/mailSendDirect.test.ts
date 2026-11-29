import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { afterEach, describe, expect, it } from 'vitest';
import { getConnectorRegistry } from '../../../../../src/host/connectors';
import { createMailboxConnector } from '../../../../../src/host/connectors/mailbox/mailboxConnector';
import type { MailboxStore } from '../../../../../src/host/connectors/mailbox/store';
import type { MailboxConnectionSettings } from '../../../../../src/shared/contract/settings';
import { mailSendModule } from '../../../../../src/host/tools/modules/connectors/mailSend';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';

const ADDRESS = 'self@example.com';
const CODE = 'hermetic-auth-code';

function toolCtx(): ToolContext {
  return {
    sessionId: 'mailbox-send',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    emit: () => undefined,
  } as unknown as ToolContext;
}

describe('mail_send through the direct mailbox', () => {
  let server: SMTPServer | null = null;
  let connects = 0;
  let messages: string[] = [];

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
      onData(stream, _session, callback) {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          messages.push(Buffer.concat(chunks).toString('utf8'));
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

  async function send(args: Record<string, unknown>, canUseTool: CanUseToolFn) {
    const handler = await mailSendModule.createHandler();
    return handler.execute(args, toolCtx(), canUseTool);
  }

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
});
