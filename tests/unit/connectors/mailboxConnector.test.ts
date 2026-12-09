import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAILBOX_ATTACHMENT_MAX_BYTES } from '../../../src/shared/constants';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { createMailboxConnector } from '../../../src/host/connectors/mailbox/mailboxConnector';
import type { MailboxStore } from '../../../src/host/connectors/mailbox/store';
import type { MailboxConnectionSettings } from '../../../src/shared/contract/settings';
import { mailModule } from '../../../src/host/tools/modules/connectors/mail';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';

const USER = 'self@example.com';
const CODE = 'hermetic-auth-code';
const BOUNDARY = 'fake-boundary';

interface FakePart {
  type: string;
  /** Set for an attachment (sent with this file name). */
  filename?: string;
  /** Transfer encoding of an attachment; base64 (76-character lines) unless set. */
  encoding?: 'base64' | 'quoted-printable';
  text?: string;
  content?: Buffer;
  /** Size of a generated attachment; its bytes are only built when a client asks for them. */
  generatedBytes?: number;
}

interface FakeMessage {
  uid: number;
  subject: string;
  seen: boolean;
  from?: { name: string; address: string };
  parts?: FakePart[];
  inReplyTo?: string;
  references?: string;
}

interface FakeImap {
  port: number;
  commands: string[];
  /** Every BODY[...] section a client fetched, e.g. "9:1" or "9:" for the whole message. */
  fetched: string[];
  close: () => Promise<void>;
}

function quotedStrings(line: string): string[] {
  const out: string[] = [];
  const re = /"((?:\\.|[^"\\])*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) out.push(match[1].replace(/\\(.)/g, '$1'));
  return out;
}

function commandName(line: string): string {
  const rest = line.replace(/^\S+\s+/, '');
  const parts = rest.split(/\s+/);
  if (parts[0]?.toUpperCase() === 'UID' && parts[1]) return `UID ${parts[1].toUpperCase()}`;
  return (parts[0] || '').toUpperCase();
}

function envelope(message: FakeMessage): string {
  const from = message.from ?? { name: 'Ada', address: 'ada@example.com' };
  const [mailbox, host] = from.address.split('@');
  const sender = `(("${from.name}" NIL "${mailbox}" "${host}"))`;
  return `("01-Jan-2026 00:00:00 +0000" "${message.subject}" ${sender} ${sender} ${sender} ((NIL NIL "ada" "example.com")) ((NIL NIL "cc" "example.com")) NIL ${message.inReplyTo ? `"${message.inReplyTo}"` : 'NIL'} "<${message.uid}@example.com>")`;
}

function partsOf(message: FakeMessage): FakePart[] {
  return message.parts ?? [{ type: 'text/plain', text: `${message.subject} body` }];
}

function base64Length(bytes: number): number {
  const chars = Math.ceil(bytes / 3) * 4;
  return chars + Math.max(0, Math.ceil(chars / 76) - 1) * 2;
}

/** Every byte as =XX (what binary data costs in quoted-printable), 25 per line with a soft break. */
function quotedPrintable(data: Buffer): Buffer {
  const hex = data.toString('hex').toUpperCase();
  const lines: string[] = [];
  for (let at = 0; at < hex.length; at += 50) {
    lines.push(hex.slice(at, at + 50).replace(/(..)/g, '=$1'));
  }
  return Buffer.from(lines.join('=\r\n'), 'ascii');
}

function quotedPrintableLength(bytes: number): number {
  return bytes * 3 + Math.max(0, Math.ceil(bytes / 25) - 1) * 3;
}

function attachmentData(part: FakePart): Buffer {
  return part.content ?? Buffer.alloc(part.generatedBytes ?? 0, 1);
}

function partHeader(part: FakePart): string {
  if (!part.filename) return `Content-Type: ${part.type}; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n`;
  return `Content-Type: ${part.type}; name="${part.filename}"\r\nContent-Transfer-Encoding: ${part.encoding ?? 'base64'}\r\n`
    + `Content-Disposition: attachment; filename="${part.filename}"\r\n\r\n`;
}

function partSize(part: FakePart): number {
  if (!part.filename) return Buffer.byteLength(part.text ?? '', 'utf8');
  const bytes = part.content?.length ?? part.generatedBytes ?? 0;
  return part.encoding === 'quoted-printable' ? quotedPrintableLength(bytes) : base64Length(bytes);
}

function partBody(part: FakePart): Buffer {
  if (!part.filename) return Buffer.from(part.text ?? '', 'utf8');
  const data = attachmentData(part);
  if (part.encoding === 'quoted-printable') return quotedPrintable(data);
  return Buffer.from((data.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n'), 'ascii');
}

function partStructure(part: FakePart): string {
  const [type, subtype] = part.type.toUpperCase().split('/');
  if (!part.filename) {
    const lines = (part.text ?? '').split('\n').length;
    return `("${type}" "${subtype}" ("CHARSET" "utf-8") NIL NIL "8BIT" ${partSize(part)} ${lines} NIL NIL NIL NIL)`;
  }
  const encoding = (part.encoding ?? 'base64').toUpperCase();
  return `("${type}" "${subtype}" ("NAME" "${part.filename}") NIL NIL "${encoding}" ${partSize(part)} NIL `
    + `("ATTACHMENT" ("FILENAME" "${part.filename}")) NIL NIL)`;
}

function bodyStructure(message: FakeMessage): string {
  return `(${partsOf(message).map(partStructure).join('')} "MIXED" ("BOUNDARY" "${BOUNDARY}") NIL NIL NIL)`;
}

function topHeader(message: FakeMessage): string {
  const from = message.from ?? { name: 'Ada', address: 'ada@example.com' };
  return `From: ${from.name} <${from.address}>\r\nSubject: ${message.subject}\r\nDate: Thu, 01 Jan 2026 00:00:00 +0000\r\n`
    + `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${BOUNDARY}"\r\n\r\n`;
}

function rawSize(message: FakeMessage): number {
  let size = Buffer.byteLength(topHeader(message));
  for (const part of partsOf(message)) {
    size += Buffer.byteLength(`--${BOUNDARY}\r\n${partHeader(part)}`) + partSize(part) + 2;
  }
  return size + Buffer.byteLength(`--${BOUNDARY}--\r\n`);
}

function rawSource(message: FakeMessage): Buffer {
  const chunks: Buffer[] = [Buffer.from(topHeader(message))];
  for (const part of partsOf(message)) {
    chunks.push(Buffer.from(`--${BOUNDARY}\r\n${partHeader(part)}`), partBody(part), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

// A download asks for one 64 KB window of a part at a time; build each part body once, not per window.
const sectionCache = new WeakMap<FakeMessage, Map<string, Buffer>>();

function section(message: FakeMessage, key: string): Buffer {
  let cached = sectionCache.get(message);
  if (!cached) {
    cached = new Map();
    sectionCache.set(message, cached);
  }
  const hit = cached.get(key);
  if (hit) return hit;
  const built = buildSection(message, key);
  cached.set(key, built);
  return built;
}

function buildSection(message: FakeMessage, key: string): Buffer {
  if (key === '') return rawSource(message);
  if (key === 'HEADER') return Buffer.from(topHeader(message));
  if (/^HEADER\.FIELDS \((?:IN-REPLY-TO REFERENCES|REFERENCES IN-REPLY-TO)\)$/.test(key)) {
    return Buffer.from(message.references ? `In-Reply-To: <2@example.com>\r\nReferences: ${message.references}\r\n\r\n` : '\r\n');
  }
  if (key === 'TEXT') return rawSource(message).subarray(Buffer.byteLength(topHeader(message)));
  const match = /^(\d+)(\.MIME)?$/.exec(key);
  const part = match ? partsOf(message)[Number(match[1]) - 1] : undefined;
  if (!part) return Buffer.alloc(0);
  return match?.[2] ? Buffer.from(partHeader(part)) : partBody(part);
}

function uidSetHas(set: string, uid: number, maxUid: number): boolean {
  return set.split(',').some((token) => {
    const bounds = token.split(':').map((value) => (value === '*' ? maxUid : Number(value)));
    if (bounds.length === 1) return bounds[0] === uid;
    return uid >= Math.min(bounds[0], bounds[1]) && uid <= Math.max(bounds[0], bounds[1]);
  });
}

function startFakeImap(options: {
  uidValidity?: number;
  messages?: FakeMessage[];
  select?: 'ok' | 'unsafe-without-id' | 'imap-disabled';
  acceptLogin?: boolean;
  /** "uid:section" whose second chunk is never sent: the connection drops instead. */
  dropAfterFirstChunk?: string;
  /** Answer BODYSTRUCTURE NIL, as a few servers do. */
  nilStructure?: boolean;
  /** Refuse UID SEARCH with a tagged NO. */
  refuseSearch?: boolean;
}): Promise<FakeImap> {
  const commands: string[] = [];
  const fetched: string[] = [];
  const messages = options.messages ?? [];
  const uidValidity = options.uidValidity ?? 100;
  const select = options.select ?? 'ok';
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let pending = '';
    let idSeen = false;
    const write = (line: string) => socket.write(`${line}\r\n`);
    const ok = (tag: string, text: string) => write(`${tag} OK ${text}`);
    const fetch = (tag: string, line: string) => {
      const match = /UID FETCH (\S+) (.*)$/i.exec(line);
      const items = match?.[2] ?? '';
      const maxUid = Math.max(0, ...messages.map((message) => message.uid));
      messages.forEach((message, index) => {
        if (!uidSetHas(match?.[1] ?? '', message.uid, maxUid)) return;
        const pieces: Buffer[] = [Buffer.from(`* ${index + 1} FETCH (UID ${message.uid}`)];
        if (/\bFLAGS\b/i.test(items)) pieces.push(Buffer.from(message.seen ? ' FLAGS (\\Seen)' : ' FLAGS ()'));
        if (/RFC822\.SIZE/i.test(items)) pieces.push(Buffer.from(` RFC822.SIZE ${rawSize(message)}`));
        if (/BODYSTRUCTURE/i.test(items)) {
          pieces.push(Buffer.from(` BODYSTRUCTURE ${options.nilStructure ? 'NIL' : bodyStructure(message)}`));
        }
        if (/ENVELOPE/i.test(items)) pieces.push(Buffer.from(` ENVELOPE ${envelope(message)}`));
        for (const body of items.matchAll(/BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?/gi)) {
          const key = body[1].toUpperCase();
          fetched.push(`${message.uid}:${key}`);
          if (options.dropAfterFirstChunk === `${message.uid}:${key}` && Number(body[2] ?? 0) > 0) {
            socket.destroy();
            return;
          }
          let data = section(message, key);
          let origin = '';
          if (body[2] !== undefined) {
            const start = Number(body[2]);
            data = data.subarray(start, start + Number(body[3]));
            origin = `<${start}>`;
          }
          pieces.push(Buffer.from(` BODY[${key}]${origin} {${data.length}}\r\n`), data);
        }
        pieces.push(Buffer.from(')\r\n'));
        socket.write(Buffer.concat(pieces));
      });
      ok(tag, 'FETCH completed');
    };
    const handle = (line: string) => {
      const tag = line.split(/\s+/, 1)[0] || 'A';
      const name = commandName(line);
      commands.push(name);
      if (name === 'CAPABILITY') {
        write('* CAPABILITY IMAP4rev1 ID NAMESPACE');
        ok(tag, 'CAPABILITY completed');
        return;
      }
      if (name === 'ID') {
        idSeen = true;
        write('* ID ("name" "fake" "vendor" "hermetic")');
        ok(tag, 'ID completed');
        return;
      }
      if (name === 'LOGIN') {
        const quoted = quotedStrings(line);
        const accepted = options.acceptLogin !== false && quoted[0] === USER && quoted[1] === CODE;
        if (!accepted) {
          write(`${tag} NO [AUTHENTICATIONFAILED] Authentication failed`);
          return;
        }
        ok(tag, 'LOGIN completed');
        return;
      }
      if (name === 'NAMESPACE') {
        write('* NAMESPACE (("" "/")) NIL NIL');
        ok(tag, 'NAMESPACE completed');
        return;
      }
      if (name === 'SELECT' || name === 'EXAMINE') {
        if (select === 'unsafe-without-id' && !idSeen) {
          write(`${tag} NO Unsafe Login. Please contact kefu@188.com for help`);
          return;
        }
        if (select === 'imap-disabled') {
          write(`${tag} NO IMAP is disabled`);
          return;
        }
        write(`* FLAGS (\\Seen)`);
        write(`* OK [UIDVALIDITY ${uidValidity}] UIDs valid`);
        write(`* ${messages.length} EXISTS`);
        write('* 0 RECENT');
        ok(tag, '[READ-WRITE] SELECT completed');
        return;
      }
      if (name === 'UID SEARCH') {
        if (options.refuseSearch) {
          write(`${tag} NO [UNAVAILABLE] Search is temporarily unavailable`);
          return;
        }
        write(`* SEARCH ${messages.map((message) => message.uid).join(' ')}`.trim());
        ok(tag, 'SEARCH completed');
        return;
      }
      if (name === 'UID FETCH') {
        fetch(tag, line);
        return;
      }
      if (name === 'LOGOUT') {
        write('* BYE');
        ok(tag, 'LOGOUT completed');
        socket.end();
        return;
      }
      ok(tag, 'completed');
    };
    socket.on('data', (chunk: string) => {
      pending += chunk;
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        let line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line) handle(line);
        newline = pending.indexOf('\n');
      }
    });
    write('* OK IMAP4rev1 ready');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('fake imap did not bind'));
        return;
      }
      resolve({
        port: address.port,
        commands,
        fetched,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function memoryStore(account: MailboxConnectionSettings | null, code: string | null): MailboxStore {
  let current = account;
  let secret = code;
  return {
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
}

function accountFor(port: number): MailboxConnectionSettings {
  return {
    address: USER,
    imapHost: '127.0.0.1',
    imapPort: port,
    smtpHost: '127.0.0.1',
    smtpPort: 2525,
    authCodeRef: 'secureref:mailbox.authCode',
    needsReconnect: false,
  };
}

function useConnector(store: MailboxStore) {
  const connector = createMailboxConnector(store);
  getConnectorRegistry().register(connector);
  return getConnectorRegistry().get('mailbox')!;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

function toolCtx(workingDir: string): ToolContext {
  return {
    sessionId: 'mailbox-test',
    workingDir,
    abortSignal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    emit: () => undefined,
  } as unknown as ToolContext;
}

async function loginWithoutId(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let buf = '';
    let step = 0;
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (step === 0 && buf.includes('* OK')) {
        step = 1;
        buf = '';
        socket.write(`A1 LOGIN "${USER}" "${CODE}"\r\n`);
        return;
      }
      if (step === 1 && buf.includes('A1 ')) {
        step = 2;
        buf = '';
        socket.write('A2 SELECT INBOX\r\n');
        return;
      }
      if (step === 2 && buf.includes('A2 ')) {
        socket.end();
        resolve(buf);
      }
    });
    socket.setTimeout(5000, () => {
      socket.destroy();
      reject(new Error('loginWithoutId timed out'));
    });
    socket.on('error', reject);
  });
}

describe('mailbox connector over a fake IMAP server', () => {
  const open: FakeImap[] = [];

  afterEach(async () => {
    getConnectorRegistry().unregister('mailbox');
    getConnectorRegistry().unregister('mail');
    await Promise.all(open.splice(0).map((server) => server.close()));
  });

  it('counts as connected only after SELECT, and only when ID was sent first', async () => {
    const server = await startFakeImap({
      select: 'unsafe-without-id',
      messages: [
        { uid: 1, subject: 'Older', seen: true },
        { uid: 2, subject: 'Newer', seen: false },
      ],
    });
    open.push(server);
    const refused = await loginWithoutId(server.port);
    expect(refused).toContain('Unsafe Login');

    server.commands.length = 0;
    const connector = useConnector(memoryStore(null, null));
    const result = await connector.execute('test_connection', {
      address: USER,
      authCode: CODE,
      imapHost: '127.0.0.1',
      imapPort: server.port,
    });
    const data = result.data as { messageCount: number };
    const idAt = server.commands.indexOf('ID');
    const selectAt = server.commands.indexOf('SELECT');
    expect(idAt).toBeGreaterThanOrEqual(0);
    expect(selectAt).toBeGreaterThan(idAt);
    expect(data.messageCount).toBe(2);
    expect(JSON.stringify(result)).not.toContain(CODE);
  });

  it('reports auth_failed, imap_disabled, and network', async () => {
    const authServer = await startFakeImap({ acceptLogin: false });
    const disabledServer = await startFakeImap({ select: 'imap-disabled' });
    open.push(authServer, disabledServer);
    const connector = useConnector(memoryStore(null, null));

    await expect(connector.execute('test_connection', {
      address: USER,
      authCode: 'wrong-code',
      imapHost: '127.0.0.1',
      imapPort: authServer.port,
    })).rejects.toMatchObject({ code: 'auth_failed' });

    await expect(connector.execute('test_connection', {
      address: USER,
      authCode: CODE,
      imapHost: '127.0.0.1',
      imapPort: disabledServer.port,
    })).rejects.toMatchObject({ code: 'imap_disabled' });

    const closed = net.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', () => resolve()));
    const closedPort = (closed.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(connector.execute('test_connection', {
      address: USER,
      authCode: CODE,
      imapHost: '127.0.0.1',
      imapPort: closedPort,
    })).rejects.toMatchObject({ code: 'network' });
  });

  it('lists only UIDs above sinceUid, and reports a UIDVALIDITY change', async () => {
    const server = await startFakeImap({
      uidValidity: 9,
      messages: [
        { uid: 1, subject: 'One', seen: true },
        { uid: 2, subject: 'Two', seen: false },
        { uid: 5, subject: 'Five', seen: false, inReplyTo: '=?UTF-8?B?PDJAZXhhbXBsZS5jb20+?=', references: '<1@example.com>\r\n\t<2@example.com>' },
      ],
    });
    open.push(server);
    const store = memoryStore(accountFor(server.port), CODE);
    const connector = useConnector(store);
    const incremental = await connector.execute('list_messages', { limit: 10, uidValidity: 9, sinceUid: 2 });
    const incrementalData = incremental.data as { messages: Array<{ uid: number }>; uidValidityChanged: boolean };
    expect(incrementalData.uidValidityChanged).toBe(false);
    expect(incrementalData.messages).toMatchObject([{
      uid: 5, to: ['ada@example.com'], cc: ['cc@example.com'], inReplyTo: '<2@example.com>',
      references: ['1@example.com', '2@example.com'], messageId: '<5@example.com>',
    }]);

    const changed = await connector.execute('list_messages', { limit: 10, uidValidity: 1, sinceUid: 2 });
    const changedData = changed.data as { uidValidity: number; uidValidityChanged: boolean; messages: Array<{ uid: number }> };
    expect(changedData.uidValidityChanged).toBe(true);
    expect(changedData.uidValidity).toBe(9);
    expect(changedData.messages.map((message) => message.uid)).toEqual([5, 2, 1]);
  });

  it('saves a sanitized attachment inside the given directory and skips one past the size cap', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-attach-'));
    const outside = path.join(dir, '..');
    const server = await startFakeImap({
      messages: [{
        uid: 7,
        subject: 'With files',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'The weekly note is inside.' },
          { type: 'application/pdf', filename: '../evil.pdf', content: Buffer.from('%PDF-1.1 hermetic') },
          { type: 'application/octet-stream', filename: 'huge.bin', generatedBytes: MAILBOX_ATTACHMENT_MAX_BYTES + 1 },
        ],
      }],
    });
    open.push(server);
    const connector = useConnector(memoryStore(accountFor(server.port), CODE));
    const result = await connector.execute('read_message', { uid: 7, attachmentDir: dir });
    const data = result.data as {
      text: string;
      attachments: Array<{ name: string; path: string }>;
      skipped: Array<{ name: string; reason: string; atLeastBytes?: number }>;
    };
    expect(data.text).toContain('The weekly note is inside.');
    expect(data.attachments.map((item) => item.name)).toEqual(['evil.pdf']);
    // One byte over the limit: downloaded until it was known not to fit, then removed.
    expect(data.skipped).toEqual([
      { name: 'huge.bin', reason: 'attachment_too_large', atLeastBytes: MAILBOX_ATTACHMENT_MAX_BYTES + 1 },
    ]);
    expect(await fs.readdir(dir)).toEqual(['evil.pdf']);
    const saved = data.attachments[0]?.path;
    expect(saved && path.resolve(saved).startsWith(path.resolve(dir) + path.sep)).toBe(true);
    expect(path.basename(saved || '')).toBe('evil.pdf');
    expect(await fs.readFile(saved || '', 'utf8')).toBe('%PDF-1.1 hermetic');
    const outsideEntries = await fs.readdir(outside);
    expect(outsideEntries).not.toContain('evil.pdf');
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  it('saves an attachment of exactly the limit, measured after decoding, not by its base64 size', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-exact-'));
    const server = await startFakeImap({
      messages: [{
        uid: 3,
        subject: 'Exactly the limit',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'One file at the limit.' },
          { type: 'application/zip', filename: 'limit.zip', generatedBytes: MAILBOX_ATTACHMENT_MAX_BYTES },
        ],
      }],
    });
    open.push(server);
    const connector = useConnector(memoryStore(accountFor(server.port), CODE));
    const result = await connector.execute('read_message', { uid: 3, attachmentDir: dir });
    const data = result.data as { attachments: Array<{ name: string; bytes: number }>; skipped: unknown[] };
    expect(data.skipped).toEqual([]);
    expect(data.attachments).toEqual([expect.objectContaining({ name: 'limit.zip', bytes: MAILBOX_ATTACHMENT_MAX_BYTES })]);
    expect((await fs.stat(path.join(dir, 'limit.zip'))).size).toBe(MAILBOX_ATTACHMENT_MAX_BYTES);
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  it('saves a quoted-printable attachment whose encoded size is over the limit but whose content fits', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-qp-'));
    const bytes = 8.5 * 1024 * 1024;
    const server = await startFakeImap({
      messages: [{
        uid: 4,
        subject: 'Quoted-printable file',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'A binary file sent quoted-printable.' },
          { type: 'application/octet-stream', filename: 'dump.bin', encoding: 'quoted-printable', generatedBytes: bytes },
        ],
      }],
    });
    open.push(server);
    expect(quotedPrintableLength(bytes)).toBeGreaterThan(MAILBOX_ATTACHMENT_MAX_BYTES);
    const connector = useConnector(memoryStore(accountFor(server.port), CODE));
    const result = await connector.execute('read_message', { uid: 4, attachmentDir: dir });
    const data = result.data as { attachments: Array<{ name: string; bytes: number }>; skipped: unknown[] };
    expect(data.skipped).toEqual([]);
    expect(data.attachments).toEqual([expect.objectContaining({ name: 'dump.bin', bytes })]);
    expect((await fs.stat(path.join(dir, 'dump.bin'))).size).toBe(bytes);
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  it('routes mail list_accounts and list_messages to the registered mailbox', async () => {
    const server = await startFakeImap({
      messages: [{ uid: 4, subject: 'Routed', seen: false }],
    });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const ctx = toolCtx(os.tmpdir());
    const accounts = await handler.execute({ action: 'list_accounts' }, ctx, allowAll);
    expect(accounts.ok).toBe(true);
    if (accounts.ok) expect(accounts.output).toContain(USER);
    const listed = await handler.execute({
      action: 'list_messages',
      account: USER,
      limit: 5,
    }, ctx, allowAll);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.output).toContain('Routed');
      expect(listed.output).toContain('UIDVALIDITY 100');
      expect(listed.output).toContain('since_uid 4');
      expect(listed.meta).toMatchObject({ connector: 'mailbox', account: USER });
    }
    expect(JSON.stringify(listed)).not.toContain(CODE);
  });

  it('mail list_messages with a query returns the older match, not the newest unfiltered page', async () => {
    const newsletters: FakeMessage[] = [3, 4, 5, 6, 7, 8].map((uid) => ({
      uid,
      subject: `Newsletter ${uid}`,
      seen: true,
      from: { name: 'News', address: 'news@example.com' },
    }));
    const server = await startFakeImap({
      messages: [
        { uid: 1, subject: 'Quarterly Invoice', seen: true },
        { uid: 2, subject: 'Hello there', seen: false, from: { name: 'Billing Desk', address: 'billing@vendor.example' } },
        ...newsletters,
      ],
    });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const ctx = toolCtx(os.tmpdir());

    const bySubject = await handler.execute({
      action: 'list_messages',
      account: USER,
      query: 'invoice',
      limit: 3,
    }, ctx, allowAll);
    expect(bySubject.ok).toBe(true);
    if (bySubject.ok) {
      expect(bySubject.output).toContain('Quarterly Invoice');
      expect(bySubject.output).not.toContain('Newsletter');
      expect(bySubject.meta).toMatchObject({ connector: 'mailbox', count: 1, query: 'invoice', scanned: 8 });
      expect((bySubject.meta?.messages as Array<{ id: number }>).map((item) => item.id)).toEqual([1]);
    }

    const bySender = await handler.execute({
      action: 'list_messages',
      account: USER,
      query: 'VENDOR.EXAMPLE',
    }, ctx, allowAll);
    expect(bySender.ok).toBe(true);
    if (bySender.ok) {
      expect((bySender.meta?.messages as Array<{ id: number }>).map((item) => item.id)).toEqual([2]);
    }

    const outOfRange = await handler.execute({
      action: 'list_messages',
      account: USER,
      query: 'invoice',
      scan_limit: 3,
    }, ctx, allowAll);
    expect(outOfRange.ok).toBe(true);
    if (outOfRange.ok) {
      expect(outOfRange.output).not.toContain('Newsletter');
      expect(outOfRange.output).toContain('was found in the 3 newest messages scanned');
      expect(outOfRange.output).toContain('may still have such mail');
      expect(outOfRange.output).not.toContain('没有找到匹配的邮件');
      expect(outOfRange.meta).toMatchObject({ count: 0, scanned: 3, inboxCount: 8 });
    }
  });

  it('mail list_messages and read_message refuse a folder other than INBOX instead of reading INBOX', async () => {
    const server = await startFakeImap({ messages: [{ uid: 4, subject: 'Routed', seen: false }] });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const ctx = toolCtx(os.tmpdir());
    for (const args of [
      { action: 'list_messages', account: USER, mailbox: 'Sent Messages' },
      { action: 'read_message', account: USER, mailbox: 'Archive', message_id: 4 },
    ]) {
      const result = await handler.execute(args, ctx, allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('MAILBOX_FOLDER_UNSUPPORTED');
        expect(result.error).toContain('INBOX');
      }
    }
    expect(server.commands).not.toContain('LOGIN');
    const inbox = await handler.execute({ action: 'list_messages', account: USER, mailbox: 'inbox' }, ctx, allowAll);
    expect(inbox.ok).toBe(true);
    if (inbox.ok) expect(inbox.output).toContain('Routed');
  });

  it('mail read_message reports an over-limit attachment as skipped in output and meta, without fetching its bytes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-skip-'));
    const server = await startFakeImap({
      messages: [{
        uid: 9,
        subject: 'Big files',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'Both files are attached.' },
          { type: 'application/pdf', filename: 'notes.pdf', content: Buffer.from('%PDF-1.1 notes') },
          // Twice the limit: even the smallest size its base64 length allows is over 25 MB.
          { type: 'application/octet-stream', filename: 'huge.bin', generatedBytes: MAILBOX_ATTACHMENT_MAX_BYTES * 2 },
        ],
      }],
    });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const read = await handler.execute({ action: 'read_message', account: USER, message_id: 9 }, toolCtx(dir), allowAll);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.output).toContain('Both files are attached.');
      // 2 x 25 MB sent as base64 is 71,744,674 bytes; half of that, 34.2 MB, is the size it cannot be under.
      expect(read.output).toContain('Attachment huge.bin skipped: larger than the 25 MB limit (at least 34.2 MB); it was not saved.');
      expect(read.meta).toMatchObject({
        connector: 'mailbox',
        attachments: ['notes.pdf'],
        skipped: [{ name: 'huge.bin', reason: 'attachment_too_large' }],
      });
    }
    const saved = await fs.readdir(path.join(dir, 'mail-attachments', '9'));
    expect(saved).toEqual(['notes.pdf']);
    // Neither the whole message (section "") nor the oversized part 3 crossed the wire.
    expect(server.fetched.length).toBeGreaterThan(0);
    expect(server.fetched).not.toContain('9:');
    expect(server.fetched.filter((key) => key.startsWith('9:3'))).toEqual([]);
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  it('mail read_message saves two 12.2 MB base64 attachments, 24.4 MB together, under the 25 MB limit', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-pair-'));
    const each = Math.round(12.2 * 1024 * 1024);
    const server = await startFakeImap({
      messages: [{
        uid: 12,
        subject: 'Two scans',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'Both scans are attached.' },
          { type: 'application/pdf', filename: 'scan-1.pdf', generatedBytes: each },
          { type: 'application/pdf', filename: 'scan-2.pdf', generatedBytes: each },
        ],
      }],
    });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const read = await handler.execute({ action: 'read_message', account: USER, message_id: 12 }, toolCtx(dir), allowAll);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.output).toContain('scan-1.pdf, scan-2.pdf');
      expect(read.output).not.toContain('skipped');
      expect(read.meta).toMatchObject({ attachments: ['scan-1.pdf', 'scan-2.pdf'], skipped: [] });
    }
    const saved = path.join(dir, 'mail-attachments', '12');
    expect((await fs.stat(path.join(saved, 'scan-1.pdf'))).size).toBe(each);
    expect((await fs.stat(path.join(saved, 'scan-2.pdf'))).size).toBe(each);
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  it('mail read_message says a message id that is not in the inbox was not found, not that the server is unreachable', async () => {
    const server = await startFakeImap({ messages: [{ uid: 4, subject: 'Only one', seen: false }] });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const read = await handler.execute({ action: 'read_message', account: USER, message_id: 99 }, toolCtx(os.tmpdir()), allowAll);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.code).toBe('not_found');
      expect(read.error).toContain('No message with id 99');
      expect(read.error).not.toContain('could not be reached');
    }
  });

  it('mail uses the direct mailbox when it is the only mail source, and names it for any other account', async () => {
    const server = await startFakeImap({ messages: [{ uid: 4, subject: 'Routed', seen: false }] });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const ctx = toolCtx(os.tmpdir());

    const listed = await handler.execute({ action: 'list_messages', limit: 5 }, ctx, allowAll);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.output).toContain('Routed');
      expect(listed.meta).toMatchObject({ connector: 'mailbox', account: USER });
    }
    const read = await handler.execute({ action: 'read_message', message_id: 4 }, ctx, allowAll);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.output).toContain('Routed body');

    const boxes = await handler.execute({ action: 'list_mailboxes' }, ctx, allowAll);
    expect(boxes.ok).toBe(true);
    if (boxes.ok) expect(boxes.output).toContain(`[${USER}] INBOX`);

    const logins = server.commands.filter((name) => name === 'LOGIN').length;
    const other = await handler.execute({ action: 'list_messages', account: 'someone@else.example' }, ctx, allowAll);
    expect(other.ok).toBe(false);
    if (!other.ok) {
      expect(other.code).toBe('ACCOUNT_NOT_CONNECTED');
      expect(other.error).toContain(USER);
      expect(other.error).not.toContain('not connected on this computer');
    }
    expect(server.commands.filter((name) => name === 'LOGIN').length).toBe(logins);
  });

  it('mail tells the model to reconnect when the saved code is gone, without logging in', async () => {
    const server = await startFakeImap({ messages: [{ uid: 4, subject: 'Routed', seen: false }] });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), null));
    const handler = await mailModule.createHandler();
    const listed = await handler.execute({ action: 'list_messages', account: USER }, toolCtx(os.tmpdir()), allowAll);
    expect(listed.ok).toBe(false);
    if (!listed.ok) {
      expect(listed.code).toBe('auth_failed');
      expect(listed.error).toContain('no longer saved');
      expect(listed.error).toContain('connected again');
    }
    expect(server.commands).not.toContain('LOGIN');
  });

  it('mail list_messages reports a refused search as a server error, not as an empty inbox', async () => {
    const server = await startFakeImap({ refuseSearch: true, messages: [{ uid: 4, subject: 'Hidden by the refusal', seen: false }] });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const listed = await handler.execute({ action: 'list_messages', account: USER }, toolCtx(os.tmpdir()), allowAll);
    expect(listed.ok).toBe(false);
    if (!listed.ok) {
      expect(listed.code).toBe('server_error');
      expect(listed.error).toBe('The mail server could not complete this request.');
    }
  });

  it('mail list_mailboxes adds the direct mailbox INBOX next to the Mac Mail folders', async () => {
    const server = await startFakeImap({ messages: [] });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    getConnectorRegistry().register({
      id: 'mail',
      label: 'Mail',
      capabilities: ['list_mailboxes'],
      async getStatus() {
        return { connected: true, readiness: 'ready', capabilities: ['list_mailboxes'] };
      },
      async execute() {
        return { data: [{ account: 'iCloud', name: 'Inbox' }] };
      },
    });
    const handler = await mailModule.createHandler();
    const boxes = await handler.execute({ action: 'list_mailboxes' }, toolCtx(os.tmpdir()), allowAll);
    expect(boxes.ok).toBe(true);
    if (boxes.ok) {
      expect(boxes.output).toContain('[iCloud] Inbox');
      expect(boxes.output).toContain(`[${USER}] INBOX`);
    }
  });

  it('removes a half-written attachment, and the ones saved before it, when the connection drops mid-part', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-drop-'));
    const server = await startFakeImap({
      dropAfterFirstChunk: '9:3',
      messages: [{
        uid: 9,
        subject: 'Cut off',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'One big file.' },
          { type: 'application/pdf', filename: 'first.pdf', content: Buffer.from('%PDF-1.1 first') },
          { type: 'application/pdf', filename: 'big.pdf', content: Buffer.alloc(200_000, 7) },
        ],
      }],
    });
    open.push(server);
    const connector = useConnector(memoryStore(accountFor(server.port), CODE));
    await expect(connector.execute('read_message', { uid: 9, attachmentDir: dir })).rejects.toMatchObject({ code: 'network' });
    // first.pdf was written and big.pdf started before the drop; one save is all or nothing.
    expect(server.fetched.filter((key) => key === '9:3').length).toBeGreaterThan(1);
    expect(await fs.readdir(dir)).toEqual([]);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('says attachments could not be written on this computer, not that the mail server failed', async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-readonly-'));
    const server = await startFakeImap({
      messages: [{
        uid: 6,
        subject: 'Cannot save',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'One file.' },
          { type: 'application/pdf', filename: 'notes.pdf', content: Buffer.from('%PDF-1.1 notes') },
        ],
      }],
    });
    open.push(server);
    await fs.chmod(parent, 0o500);
    try {
      const connector = useConnector(memoryStore(accountFor(server.port), CODE));
      await expect(connector.execute('read_message', { uid: 6, attachmentDir: path.join(parent, 'mail-attachments', '6') }))
        .rejects.toMatchObject({ code: 'local_file_failed' });
      const handler = await mailModule.createHandler();
      const read = await handler.execute({ action: 'read_message', account: USER, message_id: 6 }, toolCtx(parent), allowAll);
      // The message itself was read; only saving failed, and the result says so.
      expect(read.ok).toBe(true);
      if (read.ok) {
        expect(read.output).toContain('One file.');
        expect(read.output).toContain('Attachments were not saved: saving into the task folder failed on this computer.');
        expect(read.output).not.toContain('mail server');
        expect(read.meta).toMatchObject({ attachmentsSaved: false, saveFailure: 'local_file_failed' });
      }
    } finally {
      await fs.chmod(parent, 0o700);
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it('reads a message whose server answers BODYSTRUCTURE NIL as one text part', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-nil-'));
    const server = await startFakeImap({
      nilStructure: true,
      messages: [{ uid: 5, subject: 'No structure', seen: true, parts: [{ type: 'text/plain', text: 'Body without a structure.' }] }],
    });
    open.push(server);
    const connector = useConnector(memoryStore(accountFor(server.port), CODE));
    const result = await connector.execute('read_message', { uid: 5, attachmentDir: dir });
    const data = result.data as { text: string; attachments: unknown[]; skipped: unknown[] };
    expect(data.text).toContain('Body without a structure.');
    expect(data.attachments).toEqual([]);
    expect(data.skipped).toEqual([]);
    expect(server.fetched).toContain('5:TEXT');
    expect(server.fetched).not.toContain('5:');
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('does not write direct-mailbox attachments when the write approval is denied', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailbox-deny-'));
    const server = await startFakeImap({
      messages: [{
        uid: 7,
        subject: 'With files',
        seen: false,
        parts: [
          { type: 'text/plain', text: 'The weekly note is inside.' },
          { type: 'application/pdf', filename: 'weekly.pdf', content: Buffer.from('%PDF-1.1 hermetic') },
        ],
      }],
    });
    open.push(server);
    useConnector(memoryStore(accountFor(server.port), CODE));
    const handler = await mailModule.createHandler();
    const denyWrite: CanUseToolFn = async (_name, _input, _reason, hint) => {
      if (hint?.type === 'file_write') return { allow: false, reason: 'denied in test' };
      return { allow: true };
    };
    const read = await handler.execute({
      action: 'read_message',
      account: USER,
      message_id: 7,
    }, toolCtx(dir), denyWrite);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.output).toContain('The weekly note is inside.');
    const entries = await fs.readdir(path.join(dir, 'mail-attachments', '7')).catch(() => [] as string[]);
    expect(entries).not.toContain('weekly.pdf');
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);
});
