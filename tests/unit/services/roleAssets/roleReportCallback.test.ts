import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Bot, type Transformer } from 'grammy';
import { applyTestSessionSchema } from '../../../utils/applyTestSessionSchema';
import { reportHarness } from './reportHarness';
import { beginReportRouting, installReportDelivery, settleReport } from '../../../../src/host/services/roleAssets/roleReportRouting';
import { getHostUiLocale } from '../../../../src/host/config/hostUiLocale';

vi.unmock('better-sqlite3');
vi.mock('../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn(() => 'en') }));

type Markup = { inline_keyboard: { text: string; callback_data: string }[][] };
const sent: { text: string; reply_markup?: Markup }[] = [];
const answers: { text?: string; show_alert?: boolean }[] = [];
let db: Database.Database;
let h: Awaited<ReturnType<typeof reportHarness>>;
let bot: Bot;
const me = { id: 100, is_bot: true, first_name: 'Test', username: 'test_bot' } as const;

beforeEach(async () => {
  sent.length = answers.length = 0;
  vi.mocked(getHostUiLocale).mockReturnValue('en');
  db = new Database(':memory:');
  applyTestSessionSchema(db);
  h = await reportHarness(db);
  bot = new Bot(h.config.botToken);
  bot.botInfo = me as typeof bot.botInfo;
  bot.api.config.use((async (_prev, method, payload) => {
    if (method === 'sendMessage') {
      sent.push(payload as typeof sent[number]);
      return { ok: true, result: { chat: { type: 'private', id: 42 }, message_id: sent.length } };
    }
    if (method === 'answerCallbackQuery') answers.push(payload as typeof answers[number]);
    return { ok: true, result: method === 'getMe' ? me : true };
  }) as Transformer);
  vi.spyOn(bot, 'start').mockImplementation(async options => { await options?.onStart?.(bot.botInfo); });
  Object.assign(h.channel, { bot });
  await h.channel.connect();
  h.enable();
});

afterEach(() => {
  installReportDelivery();
  db.close();
});

async function deliver(id = 'first', text = 'Original') {
  const raw = text + '\n<decision>report</decision>';
  db.prepare(`INSERT INTO sessions(id,origin,title,model_provider,model_name,created_at,updated_at)
    VALUES(?,?,'Wake','test','test',1,1)`).run(id,
    JSON.stringify({ kind: 'cron', name: 'role-cadence', metadata: { roleId: 'editor' } }));
  db.prepare("INSERT INTO messages(id,session_id,content,role,timestamp) VALUES(?,?,?,'assistant',1)").run(id + '-message', id, raw);
  const finish = beginReportRouting(id, 'editor');
  settleReport('editor', id, 'report', raw, id + '-message');
  finish();
  await vi.waitFor(() => expect(h.rows().at(-1)).toMatchObject({ state: 'sent' }));
  const receipt = sent.length;
  const markup = sent[receipt - 1].reply_markup!;
  const data = markup.inline_keyboard[0][0].callback_data;
  return async (message = {}, sender = 42) => {
    const query = {
      id: 'tap', chat_instance: 'test', data,
      from: { is_bot: false, id: sender, first_name: 'User' },
      message: { message_id: receipt, date: 1, from: me, chat: { id: 42, type: 'private' },
        reply_markup: markup, text: sent[receipt - 1].text, ...message },
    };
    await bot.handleUpdate({ update_id: 1, callback_query: query } as Parameters<Bot['handleUpdate']>[0]);
  };
}

const denial = { text: 'This report is no longer available.', show_alert: true };

it('reopens every original part after a follow-up and a newer same-role report', async () => {
  const text = 'First paragraph.\n\n' + '😀'.repeat(2500) + '\nLast sentence.';
  const tap = await deliver('first', text);
  expect(sent).toHaveLength(3);
  expect(sent.filter(p => p.reply_markup)).toEqual([sent[2]]);
  expect(sent[2].reply_markup?.inline_keyboard).toEqual([[{
    text: 'View original report', callback_data: expect.stringMatching(/^rr:[0-9a-f-]{36}$/),
  }]]);
  db.prepare("INSERT INTO messages(id,session_id,content,role,timestamp) VALUES('later','first','Follow-up','assistant',2)").run();
  await deliver('second', 'Newer');
  await tap();
  expect(answers).toHaveLength(1);
  expect(answers[0].text).toBeUndefined();
  expect(sent.slice(4).map(p => p.text).join('')).toEqual(text);
  expect(sent.slice(4).some(p => p.reply_markup)).toBe(false);
});

it('denies an old callback after re-enabling the same DM', async () => {
  const tap = await deliver();
  h.service.set('editor', null);
  await tap();
  h.enable();
  await tap();
  expect(answers).toMatchObject([denial, denial]);
  expect(sent).toHaveLength(1);
});

it('rejects wrong chat, sender, receipt, bot, forwarded context, changed source and missing source', async () => {
  const tap = await deliver();
  await tap({ chat: { type: 'private', id: 43 } }, 43);
  await tap({}, 43);
  await tap({ message_id: 2 });
  await tap({ from: { ...me, id: 101 } });
  await tap({ forward_origin: {} });
  await tap({ reply_markup: undefined });
  db.exec("UPDATE messages SET content='Changed<decision>report</decision>'");
  await tap();
  db.exec('DELETE FROM messages');
  await tap();
  expect(answers).toMatchObject(Array(8).fill(denial));
  expect(sent).toHaveLength(1);
});

it('rechecks both gates and the wake role, with localized copy', async () => {
  vi.mocked(getHostUiLocale).mockReturnValue('zh');
  const tap = await deliver();
  expect(sent[0].reply_markup?.inline_keyboard[0][0].text).toBe('查看原报告');
  h.config.allowedUserIds = [];
  await tap();
  h.config.allowedUserIds = [42];
  h.config.outboundAllowlist = [];
  await tap();
  h.config.outboundAllowlist = ['42'];
  db.exec("UPDATE sessions SET origin=replace(origin,'editor','other')");
  await tap();
  expect(answers).toMatchObject(Array(3).fill({ text: '这份报告已不可用。', show_alert: true }));
  expect(sent).toHaveLength(1);
});

it('stops before sending if consent is withdrawn while acknowledging the callback', async () => {
  const tap = await deliver();
  bot.api.config.use(async (prev, method, payload, signal) => {
    if (method === 'answerCallbackQuery') h.service.set('editor', null);
    return prev(method, payload, signal);
  });
  await tap();
  expect(answers).toHaveLength(1);
  expect(answers[0].text).toBeUndefined();
  expect(sent).toHaveLength(1);
});

it('preserves the delivered spacing for both live and reloaded wake messages', async () => {
  const live = await deliver('live', 'First\n\n\nLast');
  const reloaded = await deliver('reloaded', 'First\n\nLast');
  db.prepare('UPDATE messages SET content=? WHERE id=?')
    .run('First\n\n\nLast\n<decision>report</decision>', 'reloaded-message');
  await live();
  await reloaded();
  expect(sent.slice(2).map(part => part.text)).toEqual(['First\n\n\nLast', 'First\n\nLast']);
});
