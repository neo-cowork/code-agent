import net from 'node:net';
import { MAILBOX_DIGEST } from '../../../src/shared/constants/mailbox';
import { afterEach, describe, expect, it } from 'vitest';
import type { MailboxConnectionSettings } from '../../../src/shared/contract/settings';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { createMailboxConnector } from '../../../src/host/connectors/mailbox/mailboxConnector';
import type { MailboxStore } from '../../../src/host/connectors/mailbox/store';
import { createDefaultMailboxReader } from '../../../src/host/cron/cronMailboxSource';
import { pollMailboxDigestJob } from '../../../src/host/cron/cronMailboxDigestSource';
import type {
  CronMailboxDigestStore,
  MailboxDigestStoredItem,
} from '../../../src/host/cron/cronMailboxDigestStore';

type TestDigestCursor = NonNullable<ReturnType<CronMailboxDigestStore['loadCursor']>>;
type TestInsertDigestItem = Parameters<CronMailboxDigestStore['insertQueuedItem']>[0];

const USER = 'self@example.com';
const CODE = 'hermetic-auth-code';
const BOUNDARY = 'digest-boundary';

interface FakeMailPart {
  type: string;
  filename?: string;
  text?: string;
  content?: Buffer;
}

interface FakeImapMessage {
  uid: number;
  subject: string;
  from: { name: string; address: string };
  messageId?: string;
  parts?: FakeMailPart[];
}

interface FakeImapServer {
  port: number;
  fetchedBodies: string[];
  close: () => Promise<void>;
}

function envelopeLine(msg: FakeImapMessage): string {
  const [mailbox, host] = msg.from.address.split('@');
  const sender = `(("${msg.from.name}" NIL "${mailbox}" "${host}"))`;
  const msgId = msg.messageId ?? `<${msg.uid}@example.com>`;
  return `("01-Jan-2026 08:00:00 +0000" "${msg.subject}" ${sender} ${sender} ${sender} ((NIL NIL "self" "example.com")) NIL NIL NIL "${msgId}")`;
}

function partBody(part: FakeMailPart): Buffer {
  if (part.filename) {
    return Buffer.from((part.content ?? Buffer.from('PDF')).toString('base64'), 'ascii');
  }
  return Buffer.from(part.text ?? '', 'utf8');
}

function bodyStructure(parts: FakeMailPart[]): string {
  if (parts.length === 1 && !parts[0].filename) {
    const [type, sub] = parts[0].type.split('/');
    const size = partBody(parts[0]).length;
    return `("${type.toUpperCase()}" "${sub.toUpperCase()}" ("CHARSET" "utf-8") NIL NIL "8BIT" ${size} 1)`;
  }
  const children = parts.map((part) => {
    const [type, sub] = part.type.split('/');
    const size = partBody(part).length;
    if (part.filename) {
      return `("${type.toUpperCase()}" "${sub.toUpperCase()}" ("NAME" "${part.filename}") NIL NIL "BASE64" ${size} NIL ("ATTACHMENT" ("FILENAME" "${part.filename}")))`;
    }
    return `("${type.toUpperCase()}" "${sub.toUpperCase()}" ("CHARSET" "utf-8") NIL NIL "8BIT" ${size} 1)`;
  }).join('');
  return `(${children} "MIXED" ("BOUNDARY" "${BOUNDARY}"))`;
}

function startFakeImap(options: { uidValidity?: number; messages: FakeImapMessage[] }): Promise<FakeImapServer> {
  const uidValidity = options.uidValidity ?? 42;
  const fetchedBodies: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.write('* OK IMAP4rev1 ready\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\r\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        nl = buffer.indexOf('\r\n');
        const parts = line.trim().split(/\s+/);
        const tag = parts[0] ?? '*';
        const cmd = (parts[1] ?? '').toUpperCase();
        const rest = parts.slice(2).join(' ');

        if (cmd === 'CAPABILITY') {
          socket.write('* CAPABILITY IMAP4rev1 AUTH=PLAIN ID\r\n');
          socket.write(`${tag} OK CAPABILITY completed\r\n`);
        } else if (cmd === 'ID') {
          socket.write('* ID NIL\r\n');
          socket.write(`${tag} OK ID completed\r\n`);
        } else if (cmd === 'LOGIN') {
          socket.write(`${tag} OK LOGIN completed\r\n`);
        } else if (cmd === 'SELECT') {
          socket.write(`* ${options.messages.length} EXISTS\r\n`);
          socket.write(`* OK [UIDVALIDITY ${uidValidity}] UIDs valid\r\n`);
          socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (cmd === 'LOGOUT') {
          socket.write('* BYE logout\r\n');
          socket.write(`${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else if (cmd === 'UID' && (parts[2] ?? '').toUpperCase() === 'SEARCH') {
          const uids = options.messages.map((m) => m.uid).join(' ');
          socket.write(`* SEARCH${uids ? ` ${uids}` : ''}\r\n`);
          socket.write(`${tag} OK SEARCH completed\r\n`);
        } else if (cmd === 'UID' && (parts[2] ?? '').toUpperCase() === 'FETCH') {
          const rangeToken = parts[3] ?? '';
          const [startStr, endStr] = rangeToken.split(':');
          const start = Number(startStr);
          const end = endStr ? Number(endStr) : start;
          const matching = options.messages.filter((m) => m.uid >= start && m.uid <= end);
          const bodyMatch = /BODY\.PEEK\[([0-9.]+)\]/i.exec(rest);
          for (let i = 0; i < matching.length; i += 1) {
            const msg = matching[i];
            const msgParts = msg.parts ?? [{ type: 'text/plain', text: `${msg.subject} body` }];
            if (bodyMatch) {
              const partNum = bodyMatch[1];
              fetchedBodies.push(`${msg.uid}:${partNum}`);
              const idx = Math.max(0, Number(partNum) - 1);
              const payload = partBody(msgParts[idx] ?? msgParts[0]);
              socket.write(`* ${i + 1} FETCH (UID ${msg.uid} BODY[${partNum}] {${payload.length}}\r\n`);
              socket.write(payload);
              socket.write(')\r\n');
            } else if (/BODYSTRUCTURE/i.test(rest)) {
              socket.write(
                `* ${i + 1} FETCH (UID ${msg.uid} FLAGS () RFC822.SIZE 100 ENVELOPE ${envelopeLine(msg)} BODYSTRUCTURE ${bodyStructure(msgParts)})\r\n`,
              );
            } else {
              socket.write(
                `* ${i + 1} FETCH (UID ${msg.uid} FLAGS () ENVELOPE ${envelopeLine(msg)} BODY[HEADER.FIELDS (IN-REPLY-TO REFERENCES)] {2}\r\n\r\n)\r\n`,
              );
            }
          }
          socket.write(`${tag} OK FETCH completed\r\n`);
        } else {
          socket.write(`${tag} OK\r\n`);
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        fetchedBodies,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function memoryMailboxStore(port: number): MailboxStore {
  const account: MailboxConnectionSettings = {
    address: USER,
    imapHost: '127.0.0.1',
    imapPort: port,
    smtpHost: '127.0.0.1',
    smtpPort: 465,
    authCodeRef: 'secure://mailbox/authCode',
    inboxCount: 0,
    needsReconnect: false,
  };
  return {
    loadAccount: () => account,
    loadAuthCode: () => CODE,
    saveConnection: async () => undefined,
    clear: async () => undefined,
    markNeedsReconnect: async () => undefined,
  };
}

function createMemoryDigestStore(initialCursor?: TestDigestCursor): {
  store: CronMailboxDigestStore;
  cursors: Map<string, TestDigestCursor>;
  items: MailboxDigestStoredItem[];
} {
  const cursors = new Map<string, TestDigestCursor>();
  if (initialCursor) cursors.set(initialCursor.jobId, initialCursor);
  const items: MailboxDigestStoredItem[] = [];
  const store: CronMailboxDigestStore = {
    loadCursor: (jobId) => cursors.get(jobId) ?? null,
    saveCursor: (cursor) => {
      cursors.set(cursor.jobId, { ...cursor, updatedAt: cursor.updatedAt ?? Date.now() });
      return true;
    },
    recordPollError: (jobId, errorCode, polledAt) => {
      const current = cursors.get(jobId);
      if (!current) return false;
      cursors.set(jobId, {
        ...current,
        lastPollStatus: 'error',
        lastPollError: errorCode,
        lastPolledAt: polledAt ?? Date.now(),
        updatedAt: polledAt ?? Date.now(),
      });
      return true;
    },
    clearUnconsumedItems: (jobId) => {
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i].jobId === jobId && items[i].status === 'queued') items.splice(i, 1);
      }
    },
    deleteJobState: (jobId) => {
      cursors.delete(jobId);
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i].jobId === jobId) items.splice(i, 1);
      }
    },
    hasItem: (jobId, accountId, itemKey, messageIdHeader) => items.some(
      (item) => item.jobId === jobId
        && (item.itemKey === itemKey
          || (Boolean(messageIdHeader) && item.accountId === accountId.toLowerCase()
            && item.messageIdHeader === messageIdHeader?.trim().toLowerCase())),
    ),
    insertQueuedItem: (input: TestInsertDigestItem) => {
      if (items.some((item) => item.jobId === input.jobId && item.itemKey === input.itemKey)) return false;
      const now = input.updatedAt ?? input.createdAt ?? Date.now();
      items.push({
        id: `item-${items.length + 1}`,
        ...input,
        messageIdHeader: input.messageIdHeader?.trim().toLowerCase() ?? null,
        status: 'queued',
        consumedExecutionId: null,
        consumedSessionId: null,
        consumedAt: null,
        createdAt: input.createdAt ?? now,
        updatedAt: now,
      });
      return true;
    },
    listQueuedItems: (jobId, limit) => items
      .filter((item) => item.jobId === jobId && item.status === 'queued')
      .slice(0, limit),
    markItemsConsumed: (jobId, itemKeys, receipt) => {
      let count = 0;
      for (const item of items) {
        if (item.jobId === jobId && item.status === 'queued' && itemKeys.includes(item.itemKey)) {
          item.status = 'consumed';
          item.consumedExecutionId = receipt.executionId ?? null;
          item.consumedSessionId = receipt.sessionId;
          item.consumedAt = receipt.consumedAt ?? Date.now();
          count += 1;
        }
      }
      return count;
    },
  };
  return { store, cursors, items };
}

describe('mailbox digest hermetic IMAP connector', () => {
  const servers: FakeImapServer[] = [];

  afterEach(async () => {
    getConnectorRegistry().unregister('mailbox');
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
  });

  it('filters different sender with same prefix and same sender with unrelated subject before fetching body or attachments', async () => {
    const server = await startFakeImap({
      uidValidity: 77,
      messages: [
        {
          uid: 10,
          subject: '[Library bulletin] Baseline old issue',
          from: { name: 'Library', address: 'bulletin@library.org' },
          parts: [{ type: 'text/plain', text: 'Old baseline text' }],
        },
        {
          uid: 11,
          subject: '[Library bulletin] Spoofed sender',
          from: { name: 'Other', address: 'other@library.org' },
          parts: [{ type: 'text/plain', text: 'Should never be fetched' }],
        },
        {
          uid: 12,
          subject: 'Unrelated receipt',
          from: { name: 'Library', address: 'bulletin@library.org' },
          parts: [{ type: 'text/plain', text: 'Unrelated body should never be fetched' }],
        },
        {
          uid: 13,
          subject: '[Library bulletin] Weekly events',
          from: { name: 'Library', address: 'bulletin@library.org' },
          parts: [
            { type: 'text/plain', text: 'Thursday reading club at 18:00.' },
            { type: 'application/pdf', filename: 'flyer.pdf', content: Buffer.from('%PDF-1.4') },
          ],
        },
      ],
    });
    servers.push(server);

    getConnectorRegistry().register(createMailboxConnector(memoryMailboxStore(server.port)));
    const reader = createDefaultMailboxReader();
    const { store, cursors, items } = createMemoryDigestStore({
      jobId: 'morning-1',
      accountId: USER,
      mailbox: 'INBOX',
      bindingKey: `${USER}|INBOX|bulletin@library.org|[Library bulletin]`,
      uidValidity: 77,
      highWaterUid: 10,
      lastPollStatus: 'ok',
      lastPollError: null,
      lastPolledAt: 1000,
      updatedAt: 1000,
    });

    const outcome = await pollMailboxDigestJob(
      { reader, store, now: () => 2000 },
      { id: 'morning-1' },
      {
        enabled: true,
        accountId: USER,
        senderAddress: 'bulletin@library.org',
        subjectPrefix: '[Library bulletin]',
      },
    );

    expect(outcome).toEqual({ ok: true, queuedCount: 1 });
    expect(items).toHaveLength(1);
    expect(items[0].uid).toBe(13);
    expect(items[0].subject).toBe('[Library bulletin] Weekly events');
    expect(items[0].bodyText).toContain('Thursday reading club at 18:00.');
    // Only UID 13 text part (part 1) was fetched; UID 11 (different sender), UID 12 (unrelated subject),
    // and UID 13's PDF attachment (part 2) were NEVER fetched over IMAP.
    expect(server.fetchedBodies).toEqual(['13:1']);
    expect(cursors.get('morning-1')?.highWaterUid).toBe(13);
  });

  it('re-seeds at the newest UID after UIDVALIDITY changes across multiple pages', async () => {
    const from = { name: 'Library', address: 'bulletin@library.org' };
    const subjectPrefix = '[Library bulletin]';
    const newest = MAILBOX_DIGEST.POLL_LIST_LIMIT + 3;
    const parts = [
      { type: 'text/plain', text: 'Reading club' },
      { type: 'application/pdf', filename: 'events.pdf' },
    ];
    const messages = Array.from({ length: newest }, (_, index) => ({
      uid: index + 1, from, parts, subject: `${subjectPrefix} Archive ${index}`,
    }));
    const server = await startFakeImap({ uidValidity: 88, messages });
    servers.push(server);
    getConnectorRegistry().register(createMailboxConnector(memoryMailboxStore(server.port)));
    const job = { id: 'morning-reset' };
    const { store, items } = createMemoryDigestStore({
      jobId: job.id, accountId: USER, mailbox: 'INBOX',
      bindingKey: `${USER}|INBOX|${from.address}|${subjectPrefix}`,
      uidValidity: 77, highWaterUid: 900, lastPollStatus: 'ok',
      lastPollError: null, lastPolledAt: 1000, updatedAt: 1000,
    });
    const poll = () => pollMailboxDigestJob(
      { reader: createDefaultMailboxReader(), store, now: Date.now },
      job,
      { enabled: true, accountId: USER, senderAddress: from.address, subjectPrefix },
    );

    expect(await poll()).toEqual({ ok: true, queuedCount: 0 });
    expect(store.loadCursor(job.id)).toMatchObject({ uidValidity: 88, highWaterUid: newest });
    expect(await poll()).toEqual({ ok: true, queuedCount: 0 });
    expect(server.fetchedBodies).toEqual([]);
    messages.push({ uid: newest + 1, from, parts, subject: `${subjectPrefix} New issue` });
    expect(await poll()).toEqual({ ok: true, queuedCount: 1 });
    expect(items.map((item) => item.uid)).toEqual([newest + 1]);
    expect(server.fetchedBodies).toEqual([`${newest + 1}:1`]);
  });

  it('pages oldestFirst in ascending UID order with hasMore when more messages exist than limit', async () => {
    const server = await startFakeImap({
      uidValidity: 88,
      messages: [
        { uid: 1, subject: 'One', from: { name: 'A', address: 'a@example.com' } },
        { uid: 2, subject: 'Two', from: { name: 'A', address: 'a@example.com' } },
        { uid: 3, subject: 'Three', from: { name: 'A', address: 'a@example.com' } },
        { uid: 4, subject: 'Four', from: { name: 'A', address: 'a@example.com' } },
      ],
    });
    servers.push(server);

    getConnectorRegistry().register(createMailboxConnector(memoryMailboxStore(server.port)));
    const reader = createDefaultMailboxReader();

    const page1 = await reader.list({ uidValidity: 88, sinceUid: 1, limit: 2, oldestFirst: true });
    expect(page1.messages.map((m) => m.uid)).toEqual([2, 3]);
    expect(page1.hasMore).toBe(true);

    const page2 = await reader.list({ uidValidity: 88, sinceUid: 3, limit: 2, oldestFirst: true });
    expect(page2.messages.map((m) => m.uid)).toEqual([4]);
    expect(page2.hasMore).toBeUndefined();
  });
});
