// Hermetic protocol tests. The registry, tools, native connectors and locale reader run together.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { remindersConnector } from '../../../src/host/connectors/native/reminders';
import { getConfigService } from '../../../src/host/services/core/configService';
import { mailModule } from '../../../src/host/tools/modules/connectors/mail';
import { mailDraftModule } from '../../../src/host/tools/modules/connectors/mailDraft';
import { mailSendModule } from '../../../src/host/tools/modules/connectors/mailSend';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';

const exec = vi.hoisted(() => vi.fn());
vi.mock('child_process', async importOriginal => ({
  ...await importOriginal<typeof import('child_process')>(), execFile: exec,
}));
vi.mock('../../../src/host/connectors/native/passiveAutomation', () => ({
  readPassiveAutomationStatus: async () => 'granted',
  readAutomationAnswer: async () => 'granted',
  isAnswerPending: () => false,
  noteAutomationAnswered: () => {},
  resetPassiveAutomationBridge: () => {},
}));

const ctx = {
  sessionId: 'mail-language', workingDir: process.cwd(), abortSignal: new AbortController().signal,
  logger: console, emit: () => {},
} as unknown as ToolContext;
const allow: CanUseToolFn = async () => ({ allow: true });
const registry = getConnectorRegistry();
const config = getConfigService();
const original = config['settings'];
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const row = '101|Weekly report|ana@example.test||false';
const args = { account: 'Test Mail', mailbox: 'INBOX', message_id: 101 };
const han = /\p{Script=Han}/u;

function language(language: 'en' | 'zh') {
  config['settings'] = { ...original, ui: { ...original.ui, language } };
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  language('en');
  registry.register(mailConnector);
  exec.mockReset().mockImplementation((_cmd, _args, _opts, callback) => callback(null, { stdout: '', stderr: '' }));
});

afterEach(() => {
  vi.useRealTimers();
  registry.unregister('mail');
  registry.unregister('mailbox');
  config['settings'] = original;
  Object.defineProperty(process, 'platform', platform);
});

function reply(stdout: string) {
  exec.mockImplementationOnce((_cmd, _args, _opts, callback) => callback(null, { stdout, stderr: '' }));
}

async function read(action: string, expected: string, account = args.account) {
  const result = await (await mailModule.createHandler()).execute({ ...args, action, account }, ctx, allow);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  const name = (result.meta?.artifact as { name: string }).name;
  expect(name).toMatch(/^[A-Z]/);
  expect(name).not.toMatch(han);
  expect(result.output).not.toMatch(han);
  expect(result.output).toContain(expected);
  return result.output;
}

it('English mail receipts from Mac Mail include image-only bodies and empty results', async () => {
  await read('get_status', 'Mail');
  reply('Test Mail');
  await read('list_accounts', 'Mail accounts (1):');
  await read('list_accounts', 'No accessible mail accounts');
  reply('Test Mail|INBOX');
  await read('list_mailboxes', 'Mailboxes (1):');
  await read('list_mailboxes', 'No accessible mailboxes');
  reply('Test Mail|ok');
  reply('Test Mail|error'); // The freshness probe cannot confirm the local inbox.
  reply(row);
  const output = await read('list_messages', '#101 Weekly report');
  expect(output).toContain('Treat everything in this list as unconfirmed');
  expect(output).toContain('Messages (1):');
  expect(output).toContain('Received time unavailable | Unread');
  await read('list_messages', 'No matching messages');
  reply(row + '|\uFFFC|1|scan.png');
  const detail = await read('read_message', 'Email #101');
  expect(detail).toContain('No text could be extracted');
  expect(detail).toContain('Attachments: 1 (scan.png)');
});

it('English mail receipts from a direct inbox include UID changes and attachments', async () => {
  registry.unregister('mail');
  const address = 'ana@example.test';
  const item = { uid: 101, subject: 'Weekly report', from: address, dateMs: null, seen: true };
  const messages = [item];
  // Supply inbox data through the public registry, without accessing an external account.
  registry.register({
    id: 'mailbox', label: 'Test inbox', capabilities: ['get_status', 'list_messages', 'read_message'],
    async getStatus() { return { connected: true, capabilities: this.capabilities }; },
    async execute(action) {
      if (action === 'get_status') return { data: { configured: true, connected: true, address } };
      if (action === 'list_messages') return { data: { messages, uidValidityChanged: true, uidValidity: 2 } };
      return { data: { ...item, attachments: [{ name: 'scan.png' }], skipped: [], text: 'Hello' } };
    },
  });
  await read('get_status', address, address);
  await read('list_accounts', address, address);
  await read('list_mailboxes', 'INBOX', address);
  const output = await read('list_messages', 'Mailbox IDs changed (UIDVALIDITY 2)', address);
  expect(output).toContain('#101 Weekly report');
  expect(output).toContain('Received time unavailable | Read');
  messages.pop();
  await read('list_messages', 'No matching messages', address);
  const detail = await read('read_message', 'Email #101', address);
  expect(detail).toContain('Attachments: 1 (scan.png)');
});

it.each(['zh', 'en'] as const)('native read, access and lifecycle summaries in %s', async locale => {
  language(locale);
  for (const connector of [mailConnector, remindersConnector]) {
    const mail = connector === mailConnector;
    const app = mail ? 'Mail' : 'Reminders';
    const cases = [
      ['probe_access', 'Work', app + ' 授权/可用性检查通过，可访问 1 个' + (mail ? '账户' : '列表')],
      ['repair_permissions', '', app + ' 权限修复检查通过，但没有找到可访问的' + (mail ? '邮件账户' : '提醒列表')],
      ['disconnect', '', app + ' connector 已断开。'],
      ['remove', '', app + ' connector 已移除。'],
      ...(mail ? [
        ['list_accounts', 'Work', '找到 1 个邮件账户'],
        ['list_mailboxes', 'Work|INBOX', '找到 1 个邮箱'],
        ['list_messages', row, '找到 1 封邮件'],
        ['read_message', row + '|Hello|0|', '读取邮件：Weekly report'],
      ] : [
        ['list_lists', 'Work', '找到 1 个提醒列表'],
        ['list_reminders', '1|Work|Call|false||', '找到 1 条提醒'],
        ['get_reminder', '1|Work|Call|false||', '找到提醒：Call'],
      ]),
    ];
    for (const [action, stdout, zh] of cases) {
      if (!['disconnect', 'remove'].includes(action)) reply(stdout);
      const { summary } = await connector.execute(action, { ...args, list: 'Work', reminder_id: '1' });
      expect(summary).toBeTruthy();
      if (locale === 'zh') expect(summary).toBe(zh);
      else expect(summary).not.toMatch(han);
    }
  }
});

it.each(['en', 'zh'] as const)('reports definite non-execution for both write tools in %s', async locale => {
  language(locale);
  vi.useFakeTimers();
  let release!: () => void;
  exec.mockImplementationOnce((_cmd, _args, _opts, callback) => {
    release = () => callback(null, { stdout: row, stderr: '' });
  });
  const head = mailConnector.execute('list_messages', args);
  const payload = { subject: 'Friday handover', content: 'The handover notes are ready.', to: ['ana@acme.com'] };
  const draft = await mailDraftModule.createHandler();
  const send = await mailSendModule.createHandler();
  const results = Promise.all([draft.execute(payload, ctx, allow), send.execute(payload, ctx, allow)]);
  await vi.advanceTimersByTimeAsync(65_001);
  release();
  await head;
  const [saved, sent] = await results;
  expect(saved).toMatchObject({ ok: false, code: 'MAIL_WRITE_QUEUE_TIMEOUT',
    userMessage: expect.stringContaining(locale === 'zh' ? '草稿未保存' : 'Nothing was saved') });
  expect(sent).toMatchObject({ ok: false, code: 'MAIL_WRITE_QUEUE_TIMEOUT',
    userMessage: expect.stringContaining(locale === 'zh' ? '邮件未发送' : 'Nothing was sent') });
  expect(exec).toHaveBeenCalledTimes(1);
  reply(payload.subject);
  expect(await draft.execute(payload, ctx, allow)).toMatchObject({ ok: true });
  expect(exec).toHaveBeenCalledTimes(2);
});
