import { describe, expect, it, vi } from 'vitest';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import type { ChannelResponseCallback } from '../../../src/host/channels/channelInterface';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import {
  CHANNEL_REPLY_STYLE_INSTRUCTION as REAL_STYLE_INSTRUCTION,
  buildChannelAckText,
  resolveChannelReplyLimit,
  softLimitChannelReply,
} from '../../../src/host/channels/channelReplyBrevity';
import { evaluateNotificationPolicy } from '../../../src/host/services/infra/notificationPolicy';
import {
  GUEST_OUT_OF_SCOPE_REPLY,
  GUEST_OUT_OF_SCOPE_REPLY_EN,
  GUEST_PAIRING_OUT_OF_SCOPE_REPLY,
  GUEST_PAIRING_OUT_OF_SCOPE_REPLY_EN,
  OUT_OF_SCOPE_REPLY,
  OUT_OF_SCOPE_REPLY_EN,
} from '../../../src/host/services/commandCenter/delegationGuidance';

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({ getAllToolDefinitions: () => [] }));

interface Harness {
  handleSyncMessage(a: string, m: ChannelMessage, o: unknown, att: undefined, cb: ChannelResponseCallback): Promise<void>;
  channelSessions: Map<string, string>;
  busyHintedSessions: Set<string>;
  hintBusySession(accountId: string, message: ChannelMessage, sessionKey: string): Promise<void>;
  isSessionProcessing(sessionId: string): boolean;
  channelManager: { getAccount(): undefined; getResponseCallback(): ChannelResponseCallback };
  getSessionKey(accountId: string, message: ChannelMessage): string;
}

const CHANNEL_REPLY_FULL_TEXT_NOTE = '（完整内容见 Neo 会话）';
const CHANNEL_REPLY_STYLE_INSTRUCTION = '[IM 回复纪律]';

const message: ChannelMessage = {
  id: 'm1', channelId: 'feishu-1', sender: { id: 'u', name: 'U' },
  context: { chatId: 'c', chatType: 'p2p' }, content: 'do it', timestamp: 1,
};

async function runSync(reply: string, events: string[] = [], overrides: Partial<ChannelMessage> = {}) {
  const sendText = vi.fn(async () => ({ success: true }));
  const typing = vi.fn();
  const cb: ChannelResponseCallback = { sendText, startTyping: typing, stopTyping: typing };
  const orchestrator = {
    getMessages: vi.fn().mockReturnValueOnce([]).mockReturnValueOnce([{ role: 'assistant', content: reply }]),
    // fake event stream: progress/stream events happen during the run and must not reach the channel
    sendMessage: vi.fn(async () => { events.push('message_delta', 'tool_call_start', 'progress'); }),
  };
  const bridge = new ChannelAgentBridge({ configService: {} as never });
  const runMessage = { ...message, ...overrides };
  await (bridge as unknown as Harness).handleSyncMessage('acc', runMessage, orchestrator, undefined, cb);
  return { sendText, orchestrator, bridge, runMessage };
}

describe('N-CHANNEL-REPLY-BREVITY', () => {
  it('① bridge hands the orchestrator the original content plus channel metadata; the instruction block stays out of the stored user message', async () => {
    const { orchestrator, runMessage } = await runSync('ok');
    const [sentContent, , , metadata] = orchestrator.sendMessage.mock.calls[0] as unknown as [string, unknown, unknown, { channel?: unknown }];
    // 存库/展示的用户消息 = 原话：指令在 orchestrator 侧按 metadata.channel 于推理期注入，
    // 不再拼进 content（桌面气泡/标题/记忆读的都是这条 content）。
    expect(sentContent).toBe('do it');
    expect(sentContent).not.toContain(CHANNEL_REPLY_STYLE_INSTRUCTION);
    expect(metadata?.channel).toEqual(expect.objectContaining({ chatId: 'c', messageId: 'm1' }));
    expect(runMessage.content).toBe('do it');
  });

  it('② 900-char reply is cut at a paragraph boundary with the full-text line', async () => {
    const long = `${'结论'.repeat(40)}\n\n${'细节'.repeat(400)}`;
    expect(long.length).toBeGreaterThan(850);
    const { sendText } = await runSync(long);
    const sent = (sendText.mock.calls.at(-1) as unknown[])[0] as string;
    expect(sent).toBe(`${'结论'.repeat(40)}\n\n${CHANNEL_REPLY_FULL_TEXT_NOTE}`);
    expect(sent.length).toBeLessThan(150);
  });

  it('② 120-char reply passes untouched', async () => {
    const short = '好'.repeat(120);
    const { sendText } = await runSync(short);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(short);
  });

  it('② soft-limited text stays under the Telegram 4096 max, so splitMessage only fires beyond it', () => {
    const huge = '句子。'.repeat(3000);
    const limited = softLimitChannelReply(huge, 150);
    expect(limited.length).toBeLessThan(4096);
    expect(limited.endsWith(CHANNEL_REPLY_FULL_TEXT_NOTE)).toBe(true);
    // a configured limit above the platform max can still yield >4096 → split is the last fallback
    expect(softLimitChannelReply('甲'.repeat(5000), 5000).length).toBe(5000);
  });

  it('② limit is configurable with a default', () => {
    expect(resolveChannelReplyLimit(undefined)).toBe(150);
    expect(resolveChannelReplyLimit(-1)).toBe(150);
    expect(resolveChannelReplyLimit(300)).toBe(300);
  });

  it('③ a run emits ack + final (2 messages, ≤3 total); progress/typing/stream intents are denied', async () => {
    const events: string[] = [];
    const { sendText } = await runSync('完成', events);
    expect(events.length).toBeGreaterThan(0);
    expect(sendText.mock.calls.length).toBe(2);
    expect(sendText.mock.calls.length).toBeLessThanOrEqual(3);
    expect((sendText.mock.calls[0] as unknown[])[0]).toBe('收到，开始处理：do it');
    expect((sendText.mock.calls[1] as unknown[])[0]).toBe('完成');
    for (const intent of ['progress', 'typing', 'stream_delta', 'tool_started'] as const) {
      expect(evaluateNotificationPolicy(intent).allowed).toBe(false);
    }
    for (const intent of ['needs_input', 'task_complete', 'task_failed'] as const) {
      expect(evaluateNotificationPolicy(intent).allowed).toBe(true);
    }
  });

  it('③ the ack carries at most the first 30 chars of the request', () => {
    expect(buildChannelAckText(undefined, `${'一'.repeat(35)}`)).toBe(`收到，开始处理：${'一'.repeat(30)}…`);
    expect(buildChannelAckText('en-US', 'short one')).toBe('Got it, starting: short one');
    expect(buildChannelAckText(undefined, '   ')).toBe('');
  });

  it('③ guest runs get no ack (final only)', async () => {
    const { sendText } = await runSync('guest reply', [], { ingressAuth: 'guest' });
    expect(sendText.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['guest reply']);
  });

  it.each([
    ['zh', '正在处理上一条，发「停」可以中止；这条会在上一条做完后接着处理'],
    ['en', 'Still working on your previous message. Send "stop" to cancel it. This one will be handled right after it finishes.'],
  ])('%s busy continuation sends only one hint and the final reply, without a start ack', async (language, hint) => {
    const sendText = vi.fn(async (_text: string) => ({ success: true }));
    const cb: ChannelResponseCallback = { sendText };
    const configService = { getSettings: () => ({ ui: { language } }) };
    const bridge = new ChannelAgentBridge({ configService: configService as never }) as unknown as Harness;
    bridge.channelManager = { getAccount: () => undefined, getResponseCallback: () => cb };
    const key = bridge.getSessionKey('acc', message);
    bridge.channelSessions.set(key, 'sess-busy');
    bridge.isSessionProcessing = (id) => id === 'sess-busy';
    const followUp = { ...message, id: 'm2', content: 'also make a list' };
    const followUpKey = bridge.getSessionKey('acc', followUp);
    await bridge.hintBusySession('acc', followUp, followUpKey);
    await bridge.hintBusySession('acc', followUp, followUpKey);
    expect(sendText.mock.calls.map(([text]) => text)).toEqual([hint]);

    const orchestrator = {
      getMessages: vi.fn().mockReturnValueOnce([]).mockReturnValueOnce([{ role: 'assistant', content: 'later' }]),
      sendMessage: vi.fn(async () => undefined),
    };
    await bridge.handleSyncMessage('acc', followUp, orchestrator, undefined, cb);
    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText.mock.calls.map(([text]) => text)).toEqual([hint, 'later']);
  });

  it('③ a turn that just sent the busy hint gets no ack', async () => {
    const sendText = vi.fn(async () => ({ success: true }));
    const cb: ChannelResponseCallback = { sendText };
    const orchestrator = {
      getMessages: vi.fn().mockReturnValueOnce([]).mockReturnValueOnce([{ role: 'assistant', content: 'later' }]),
      sendMessage: vi.fn(async () => undefined),
    };
    const bridge = new ChannelAgentBridge({ configService: {} as never });
    const harness = bridge as unknown as Harness;
    const sessionId = 'sess-busy';
    harness.channelSessions.set(harness.getSessionKey('acc', message), sessionId);
    harness.busyHintedSessions.add(sessionId);
    await harness.handleSyncMessage('acc', message, orchestrator, undefined, cb);
    expect(sendText.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['later']);
  });
});

describe('N-CHANNEL-REPLY-BREVITY-FU2 overflow instruction', () => {
  const overflowLine = REAL_STYLE_INSTRUCTION.split('\n').find((line) => line.includes('内容较长')) ?? '';

  it('keeps the header and the other two rules', () => {
    expect(REAL_STYLE_INSTRUCTION.startsWith('[IM 回复纪律]')).toBe(true);
    expect(REAL_STYLE_INSTRUCTION).toContain('不超过 150 个汉字：先给结论，再用一行写依据');
    expect(REAL_STYLE_INSTRUCTION).toContain('不要在 IM 里输出进度播报');
  });

  it('puts the full content in the same reply and forbids writing files', () => {
    expect(overflowLine).toContain('第一段');
    expect(overflowLine).toContain('同一条回复');
    expect(overflowLine).toContain('不要为此写文件');
    expect(overflowLine).toContain('不要提工具失败或权限');
  });

  it('mentions 文件/交付物 only inside the explicit-request exception', () => {
    const [beforeException, exception] = overflowLine.split('用户明确要求');
    expect(exception).toBeDefined();
    expect(beforeException.replace('不要为此写文件或创建交付物', '')).not.toMatch(/文件|交付物/);
  });
});

describe('N-CHANNEL-REPLY-BREVITY-FU2-FU2 dangling heading drop', () => {
  const note = CHANNEL_REPLY_FULL_TEXT_NOTE;

  it('① drops the trailing heading whose table body was truncated away', () => {
    const summary = '两个方案各有取舍。';
    const heading = '## 详细对比表';
    const table = Array.from({ length: 20 }, (_, i) => `| 行${i} | 内容${i} |`).join('\n');
    // limit 刚好让摘要＋标题进得来、表格进不来
    const limit = summary.length + 2 + heading.length + 1;
    expect(softLimitChannelReply(`${summary}\n\n${heading}\n\n${table}`, limit)).toBe(`${summary}\n\n${note}`);
  });

  it('① keeps a heading whose body fits and truncates only a later paragraph', () => {
    const summary = '结论先行。';
    const heading = '## 关键数字';
    const smallTable = '| A | B |\n| 1 | 2 |';
    const fit = `${summary}\n\n${heading}\n\n${smallTable}`;
    const out = softLimitChannelReply(`${fit}\n\n${'后续说明很长。'.repeat(50)}`, fit.length);
    expect(out).toBe(`${fit}\n\n${note}`);
  });

  it('① drops two consecutive trailing headings in one go', () => {
    const summary = '总结。';
    const kept = `${summary}\n\n## 小节一\n\n## 小节二`;
    const out = softLimitChannelReply(`${kept}\n\n${'超长表格'.repeat(100)}`, kept.length);
    expect(out).toBe(`${summary}\n\n${note}`);
  });

  it('① heading-only first paragraph takes a summary of the body after it instead of standing alone', () => {
    const out = softLimitChannelReply(`## 结论速览\n\n第一步先对齐口径。${'数据'.repeat(300)}`, 150);
    expect(out).toBe(`## 结论速览\n\n第一步先对齐口径。\n\n${note}`);
  });
});

// 软上限是「150 个汉字」：按显示宽度量（半角字符记半个）。按字符数量时英文只剩一半篇幅，
// 访客真跑里英文拒绝说明被切成「→ Allowliste」、后面还挂了中文提示（N-FIX-GUEST-DENIED-TOOL-REPLY）。
describe('channel soft limit measures display width, not characters', () => {
  const EN_NOTE = '(Full reply in the Neo conversation)';

  it('delivers every refusal sentence whole, with a real 10-digit Telegram ID filled in', () => {
    for (const template of [
      GUEST_OUT_OF_SCOPE_REPLY, GUEST_OUT_OF_SCOPE_REPLY_EN,
      GUEST_PAIRING_OUT_OF_SCOPE_REPLY, GUEST_PAIRING_OUT_OF_SCOPE_REPLY_EN,
      OUT_OF_SCOPE_REPLY, OUT_OF_SCOPE_REPLY_EN,
    ]) {
      const reply = template.replace('{userId}', '7654321098');
      expect(softLimitChannelReply(reply, 150)).toBe(reply);
    }
  });

  it('cuts a long English reply at a paragraph boundary and adds the note in English', () => {
    const summary = 'Short answer first: three items matched.';
    const long = `${summary}\n\n${'More detail follows here. '.repeat(40)}`;
    const out = softLimitChannelReply(long, 150);
    expect(out).toBe(`${summary}\n\n${EN_NOTE}`);
    expect(out).not.toContain(CHANNEL_REPLY_FULL_TEXT_NOTE);
  });

  it('falls back to the last full sentence instead of half a word when one English paragraph is too long', () => {
    const text = `First sentence is here. ${'word '.repeat(200)}`;
    expect(softLimitChannelReply(text, 150)).toBe(`First sentence is here.\n\n${EN_NOTE}`);
  });

  it('keeps the Chinese measure: 150 汉字 pass, 151 are cut with the Chinese note', () => {
    expect(softLimitChannelReply('好'.repeat(150), 150)).toBe('好'.repeat(150));
    const cut = softLimitChannelReply(`${'结论'.repeat(40)}\n\n${'细节'.repeat(40)}`, 150);
    expect(cut).toBe(`${'结论'.repeat(40)}\n\n${CHANNEL_REPLY_FULL_TEXT_NOTE}`);
  });
});

// N-FIX-CHANNEL-REPLY-BREVITY-BOLD-HEADING-ORPHAN：单行纯加粗标题（`**Weekly Update**`）也算标题段——
// 正文被截断时它不再作为孤标题留在群消息里；夹着正文的粗体行（`**A** and **B**`）不算。
describe('N-FIX-CHANNEL-REPLY-BREVITY-BOLD-HEADING-ORPHAN bold heading is a heading', () => {
  const ZH_NOTE = CHANNEL_REPLY_FULL_TEXT_NOTE;

  it('① mixed bold body lines are not headings: they stay when trailing and are not replaced when leading', () => {
    const long = `${'超长'.repeat(200)}`;
    for (const mixed of ['**Update** — three items', '**A** and **B**']) {
      expect(softLimitChannelReply(`结论先行。\n\n${mixed}\n\n${long}`, 150)).toBe(`结论先行。\n\n${mixed}\n\n${ZH_NOTE}`);
      expect(softLimitChannelReply(`${mixed}\n\n${long}`, 150)).toBe(`${mixed}\n\n${ZH_NOTE}`);
    }
  });

  it('② trailing bold orphan heading is dropped when its body was truncated away', () => {
    const long = `${'超长'.repeat(200)}`;
    expect(softLimitChannelReply(`结论先行。\n\n**详细对比**\n\n${long}`, 150)).toBe(`结论先行。\n\n${ZH_NOTE}`);
    expect(softLimitChannelReply(`总结。\n\n**小节一**\n\n## 小节二\n\n${long}`, 150)).toBe(`总结。\n\n${ZH_NOTE}`);
  });

  it('② a whole-line bold sentence is content, so trailing cleanup keeps it; titles still go', () => {
    const long = `${'超长'.repeat(200)}`;
    for (const bold of [
      '**请今天内确认是否续签合同。**',
      '**重点：请在周五前确认**',
      '__请今天内确认是否续签合同。__',
      '**Please confirm the renewal today.**',
    ]) {
      expect(softLimitChannelReply(`结论先行。\n\n${bold}\n\n${long}`, 150)).toBe(`结论先行。\n\n${bold}\n\n${ZH_NOTE}`);
    }
    // 版本号里的点不是句末标点：这样的加粗行还是标题，照旧丢
    expect(softLimitChannelReply(`结论先行。\n\n**v4.2 发布说明**\n\n${long}`, 150)).toBe(`结论先行。\n\n${ZH_NOTE}`);
    // 带编号的标题（「1. 」「2) 」开头）同理；编号后面仍是一句话的，照旧留下
    expect(softLimitChannelReply(`结论先行。\n\n**1. v4.2 发布说明**\n\n${long}`, 150)).toBe(`结论先行。\n\n${ZH_NOTE}`);
    expect(softLimitChannelReply(`结论先行。\n\n**2) 风险提示**\n\n${long}`, 150)).toBe(`结论先行。\n\n${ZH_NOTE}`);
    expect(softLimitChannelReply(`结论先行。\n\n**1. 请今天内确认是否续签合同。**\n\n${long}`, 150))
      .toBe(`结论先行。\n\n**1. 请今天内确认是否续签合同。**\n\n${ZH_NOTE}`);
  });
});

// 首段是标题（`#` 或单行纯加粗）而正文进不来时，标题后面带上正文开头，不再只剩孤标题加提示。
describe('N-FIX-CHANNEL-REPLY-BREVITY-BOLD-HEADING-ORPHAN leading heading carries a body summary', () => {
  const ZH_NOTE = CHANNEL_REPLY_FULL_TEXT_NOTE;
  const EN_NOTE = '(Full reply in the Neo conversation)';
  const bullets = [
    '- Shipped the billing retry fix to 100% of accounts; invoice failures dropped from 3.1% to 0.2%.',
    '- Cut p95 API latency from 820ms to 310ms by moving the hot read path onto the edge cache.',
    '- Migrated 42 of 60 services to the new queue; the remaining 18 move next sprint.',
    '- Hired two senior engineers; both signed and start on the 15th of next month.',
    '- Closed 37 support tickets this week, 4 remain open and all have owners assigned.',
    '- Open risk: the payments vendor contract renews on the 30th and legal has not signed.',
  ];
  // 标题宽 8、分隔宽 1，剩 141：前三条合起来 134.5 进得来，第四条进不来 → 不在半条列表项上断
  const fittingBullets = bullets.slice(0, 3).join('\n');

  it('① English bold heading + long bullet list: the bullets that fit go out before the English note', () => {
    const out = softLimitChannelReply(`**Weekly Update**\n\n${bullets.join('\n')}`, 150);
    expect(out).toBe(`**Weekly Update**\n\n${fittingBullets}\n\n${EN_NOTE}`);
    expect(out).not.toContain(ZH_NOTE);
    expect(out).not.toContain(bullets[3]);
  });

  it('① every single-line pure bold form counts as a heading: colon inside or after the markers, underscores', () => {
    for (const heading of ['**Weekly Update:**', '**Weekly Update**:', '__Weekly Update__', '**Weekly Update**：']) {
      expect(softLimitChannelReply(`${heading}\n\n${bullets.join('\n')}`, 150)).toBe(`${heading}\n\n${fittingBullets}\n\n${EN_NOTE}`);
    }
  });

  it('keeps body bullets after a leading bold title with an internal colon', () => {
    const heading = '**Weekly Update: Payments**';
    expect(softLimitChannelReply(`${heading}\n\n${bullets.join('\n')}`, 150))
      .toBe(`${heading}\n\n${fittingBullets}\n\n${EN_NOTE}`);
  });

  it('summarizes bullets after consecutive bold titles with colons at the default limit', () => {
    const heading = '**Weekly Update: Payments**';
    const subheading = '**Rollout: Production**';
    expect(softLimitChannelReply(`${heading}\n\n${subheading}\n\n${bullets.join('\n')}`, 150))
      .toBe(`${heading}\n\n${fittingBullets}\n\n${EN_NOTE}`);
  });

  it('skips colon-bearing subheadings outside the width limit when looking for body text', () => {
    const heading = '# Update';
    const subheadings = Array.from({ length: 13 }, (_, i) => `**Section ${i + 1}: Production**`);
    expect(softLimitChannelReply([heading, ...subheadings, bullets.join('\n')].join('\n\n'), 150))
      .toBe(`${heading}\n\n${fittingBullets}\n\n${EN_NOTE}`);
  });

  it('summarizes a long fully bold body line with a colon and commas after a Markdown heading', () => {
    const body = `**结论：14 个旧接口已全部切到新账本，旧写入路径已关闭，${'其余细节供交接使用，'.repeat(30)}**`;
    expect(softLimitChannelReply(`# 支付迁移\n\n${body}`, 150))
      .toBe(`# 支付迁移\n\n**结论：14 个旧接口已全部切到新账本，旧写入路径已关闭，${'其余细节供交接使用，'.repeat(11)}其余细节供**\n\n${ZH_NOTE}`);
  });

  it('summarizes a long fully bold body line with an internal colon and commas after "**Weekly Update**"', async () => {
    const prefix = 'Summary: 14 legacy endpoints moved to the new ledger, legacy writes are off, ';
    const chunk = 'extra handoff notes now, ';
    const body = `**${prefix}${chunk.repeat(14)}all checks green**`;
    const expected = `**Weekly Update**\n\n**${prefix}${chunk.repeat(7)}extra handoff notes now,**\n\n${EN_NOTE}`;
    expect(softLimitChannelReply(`**Weekly Update**\n\n${body}`, 150)).toBe(expected);
    const { sendText } = await runSync(`**Weekly Update**\n\n${body}`);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(expected);
  });

  it('treats long bold lines without commas and short bold lines with clause punctuation as body text', () => {
    // 超过 40 显示列且无任何逗号/句号：仍算正文而非标题
    const noCommaLongBold = `**结论：${'旧接口已全部切到新账本且旧写入路径已关闭'.repeat(10)}**`;
    expect(softLimitChannelReply(`# 支付迁移\n\n${noCommaLongBold}`, 150))
      .toBe(`# 支付迁移\n\n**结论：${'旧接口已全部切到新账本且旧写入路径已关闭'.repeat(6)}旧接口已全部切到新账本且旧写入路径已关**\n\n${ZH_NOTE}`);
    // 短加粗行但含逗号/分号：算正文保留，不当孤标题弹出
    expect(softLimitChannelReply(`# 支付迁移\n\n**结论：已切账本，旧路径已关**\n\n${'细节'.repeat(200)}`, 150))
      .toBe(`# 支付迁移\n\n**结论：已切账本，旧路径已关**\n\n${ZH_NOTE}`);
    expect(softLimitChannelReply(`# Update\n\n**Status: cutover live; legacy off**\n\n${'detail '.repeat(120)}`, 150))
      .toBe(`# Update\n\n**Status: cutover live; legacy off**\n\n${EN_NOTE}`);
  });

  it('uses the first paragraph after leading headings as a safety net when every paragraph looks like a heading', () => {
    const headingsOnly = Array.from({ length: 15 }, (_, i) => `**Section ${i + 1}: Ready**`).join('\n\n');
    expect(softLimitChannelReply(headingsOnly, 150))
      .toBe(`**Section 1: Ready**\n\n**Section 2: Ready**\n\n${EN_NOTE}`);
    expect(softLimitChannelReply(`# Heading\n\n## Subheading\n\n**Status: Ready**\n\n## ${'More '.repeat(80).trim()}`, 150))
      .toBe(`# Heading\n\n**Status: Ready**\n\n${EN_NOTE}`);
  });

  it('summarizes a fully bold body after a Markdown heading with balanced markers', () => {
    const body = `**支付迁移已完成。${'后续细节'.repeat(100)}**`;
    expect(softLimitChannelReply(`# 标题\n\n${body}`, 150))
      .toBe(`# 标题\n\n**支付迁移已完成。**\n\n${ZH_NOTE}`);
  });

  it('① Chinese bold heading and "# Heading" both carry body text, with the note in the reply\'s language', () => {
    const zhBody = `第一步先对齐口径。${'数据'.repeat(300)}`;
    expect(softLimitChannelReply(`**本周进展**\n\n${zhBody}`, 150)).toBe(`**本周进展**\n\n第一步先对齐口径。\n\n${ZH_NOTE}`);
    expect(softLimitChannelReply(`**本周总结**：\n\n${zhBody}`, 150)).toBe(`**本周总结**：\n\n第一步先对齐口径。\n\n${ZH_NOTE}`);
    const enBody = `First sentence is here. ${'word '.repeat(200)}`;
    expect(softLimitChannelReply(`# Heading\n\n${enBody}`, 150)).toBe(`# Heading\n\nFirst sentence is here.\n\n${EN_NOTE}`);
  });

  it('① the body lead stops after the last sentence-end punctuation, or at a later line break', () => {
    for (const [heading, sentence, filler, note] of [
      ['**进展**', '第一步已对齐口径。', '后续', ZH_NOTE],
      ['**进展**', '第一步已对齐口径！', '后续', ZH_NOTE],
      ['**进展**', '第一步已对齐口径？', '后续', ZH_NOTE],
      ['**Update**', 'First point is done. ', 'next ', EN_NOTE],
      ['**Update**', 'Ship it now! ', 'next ', EN_NOTE],
      ['**Update**', 'Is it live? ', 'next ', EN_NOTE],
    ] as const) {
      const out = softLimitChannelReply(`${heading}\n\n${sentence}${filler.repeat(80)}`, 150);
      expect(out).toBe(`${heading}\n\n${sentence.trimEnd()}\n\n${note}`);
    }
    // 句末标点之后还有一整行进得来：退到更靠后的换行，不停在第一句
    const lines = `Intro. word word word word\n- ${'next '.repeat(60).trim()}`;
    expect(softLimitChannelReply(`**Update**\n\n${lines}`, 150)).toBe(`**Update**\n\nIntro. word word word word\n\n${EN_NOTE}`);
  });

  it('① an ordered-list marker is not a sentence end: the lead keeps the item text, not a lone "1."', () => {
    // `**周报**` 宽 4、分隔宽 1 → 正文剩 145：`1. ` 加 143 个汉字
    expect(softLimitChannelReply(`**周报**\n\n1. ${'测'.repeat(300)}`, 150)).toBe(`**周报**\n\n1. ${'测'.repeat(143)}\n\n${ZH_NOTE}`);
    // 英文同形：上限 148.5 时标题宽 8.5、分隔宽 1 → 正文剩 139 = `1. ` 加 55 个单词，正好停在空格上
    expect(softLimitChannelReply(`**Weekly Update**\n\n1. ${'word '.repeat(100)}`, 148.5))
      .toBe(`**Weekly Update**\n\n1. ${'word '.repeat(54)}word\n\n${EN_NOTE}`);
  });

  it('① an ordered list that stops between items ends after the last whole item, without an orphan "3."', () => {
    const items = [`1. ${'甲'.repeat(60)}`, `2. ${'乙'.repeat(60)}`, `3. ${'丙'.repeat(60)}`, `4. ${'丁'.repeat(60)}`];
    // 每行宽 61.5：前两行连换行共 123.5，第三行只进得来 19 个字 → 退到第三行之前的换行
    expect(softLimitChannelReply(`**周报**\n\n${items.join('\n')}`, 150)).toBe(`**周报**\n\n${items[0]}\n${items[1]}\n\n${ZH_NOTE}`);
  });

  it('① numbering inside brackets is not a sentence end either: the first-paragraph fallback keeps the text', () => {
    expect(softLimitChannelReply(`本周改了三处（1. 登录流程 2. 搜索速度 3. ${'细节'.repeat(200)}`, 150))
      .toBe(`本周改了三处（1. 登录流程 2. 搜索速度 3. ${'细节'.repeat(64)}细\n\n${ZH_NOTE}`);
  });

  it('① a closing quote or bracket right after the sentence end stays with the sentence', () => {
    const body = `用户说「新版本快多了。」，还提到${'细节'.repeat(300)}`;
    expect(softLimitChannelReply(`**周报**\n\n${body}`, 150)).toBe(`**周报**\n\n用户说「新版本快多了。」\n\n${ZH_NOTE}`);
    // 首段兜底（整段是一块超限正文）同样不把收尾引号切掉
    expect(softLimitChannelReply(body, 150)).toBe(`用户说「新版本快多了。」\n\n${ZH_NOTE}`);
  });

  it('① the closing bold marker after the sentence end stays with the sentence when it closes an earlier one', () => {
    // 本行句号前面有一个没配对的 `**`：句号后面的 `**` 在给它收尾，跟着句子走
    expect(softLimitChannelReply(`**周报**\n\n本周**支付迁移已完成 80%。** 剩余 20% 预计${'下周完成'.repeat(100)}`, 150))
      .toBe(`**周报**\n\n本周**支付迁移已完成 80%。**\n\n${ZH_NOTE}`);
    // 句号前面的 `**` 已经配对：句号后面的 `**` 是下一段加粗的开头，不带走
    expect(softLimitChannelReply(`**周报**\n\n第一句。**第二句**后面是很长的说明${'细节'.repeat(300)}`, 150))
      .toBe(`**周报**\n\n第一句。\n\n${ZH_NOTE}`);
  });

  it('① no punctuation inside reach: the body lead is cut at the width limit and right-trimmed', () => {
    // `**标题**` 宽 4、分隔宽 1 → 正文 145 个汉字；`## 结论速览` 宽 5.5 → 143 个
    expect(softLimitChannelReply(`**标题**\n\n${'数据'.repeat(300)}`, 150)).toBe(`**标题**\n\n${'数据'.repeat(72)}数\n\n${ZH_NOTE}`);
    expect(softLimitChannelReply(`## 结论速览\n\n${'数据'.repeat(300)}`, 150)).toBe(`## 结论速览\n\n${'数据'.repeat(71)}数\n\n${ZH_NOTE}`);
    // 141.5 − 8 − 1 = 132.5 → 265 个半角字符，正好停在空格上
    expect(softLimitChannelReply(`**Weekly Update**\n\n${'word '.repeat(100)}`, 141.5))
      .toBe(`**Weekly Update**\n\n${'word '.repeat(52)}word\n\n${EN_NOTE}`);
  });

  it('① consecutive leading headings: the first one is kept and the lead comes from the first body paragraph', () => {
    const out = softLimitChannelReply(`**周报**\n\n## 本周重点\n\n${'数据'.repeat(300)}`, 150);
    expect(out).toBe(`**周报**\n\n${'数据'.repeat(72)}数\n\n${ZH_NOTE}`);
  });

  it('keeps the original slice when an oversized heading has no body', () => {
    expect(softLimitChannelReply(`**${'标题'.repeat(100)}**`, 150)).toBe(`**${'标题'.repeat(74)}标\n\n${ZH_NOTE}`);
  });

  it.each([
    '**支付平台十二月第一周交易结算及对账系统迁移进展周报**',
    '__支付平台十二月第一周交易结算及对账系统迁移进展周报__：',
    '**Payments, settlement and reconciliation migration update**',
  ])('keeps the first body sentence after a long title %s through the bridge', async (heading) => {
    const reply = `${heading}\n\n支付接口已完成迁移。${'数据'.repeat(300)}`;
    const expected = `${heading}\n\n支付接口已完成迁移。\n\n${ZH_NOTE}`;
    expect(softLimitChannelReply(reply, 150)).toBe(expected);
    const { sendText } = await runSync(reply);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(expected);
  });

  it('makes room for the first bullet when only its marker fits', () => {
    const reply = `# ${'标'.repeat(147)}\n\n- 支付接口已完成迁移。\n- ${'数据'.repeat(300)}`;
    expect(softLimitChannelReply(reply, 150)).toBe(`# ${'标'.repeat(74)}\n\n- 支付接口已完成迁移。\n\n${ZH_NOTE}`);
  });

  it.each([
    [`# ${'标'.repeat(149)}`, `# ${'标'.repeat(74)}`],
    [`**${'标'.repeat(148)}**`, `**${'标'.repeat(73)}**`],
    [`**${'标'.repeat(146)}a**`, `**${'标'.repeat(73)}**`],
    [`__${'标'.repeat(200)}__`, `__${'标'.repeat(73)}__`],
  ])('reserves body space when the heading exhausts the budget (case %#)', async (heading, shortened) => {
    const reply = `${heading}\n\n支付接口已完成迁移。${'数据'.repeat(300)}`;
    const expected = `${shortened}\n\n支付接口已完成迁移。\n\n${ZH_NOTE}`;
    expect(softLimitChannelReply(reply, 150)).toBe(expected);
    expect(softLimitChannelReply(`${heading}\n\n${'数据'.repeat(300)}`, 150))
      .toBe(`${shortened}\n\n${'数据'.repeat(37)}\n\n${ZH_NOTE}`);
    const { sendText } = await runSync(reply);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(expected);
  });

  it('② a heading whose body fits is kept, and an under-limit reply passes untouched', () => {
    expect(softLimitChannelReply(`**Weekly Update**\n\n- a\n- b\n\n${'超长'.repeat(200)}`, 150)).toBe(`**Weekly Update**\n\n- a\n- b\n\n${ZH_NOTE}`);
    const short = '**Weekly Update**\n\n- bullet 1\n- bullet 2';
    expect(softLimitChannelReply(short, 150)).toBe(short);
    expect(softLimitChannelReply(`**本周进展**\n\n- 要点一\n- 要点二`, 150)).toBe(`**本周进展**\n\n- 要点一\n- 要点二`);
  });

  it('② bridge (handleSyncMessage): English bold heading + long bullets → heading, bullets, English note', async () => {
    const { sendText } = await runSync(`**Weekly Update**\n\n${bullets.join('\n')}`);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(`**Weekly Update**\n\n${fittingBullets}\n\n${EN_NOTE}`);
  });

  it('② bridge: Chinese bold heading + long body → heading, first sentence, Chinese note', async () => {
    const { sendText } = await runSync(`**本周进展**\n\n第一步先对齐口径。${'数据'.repeat(300)}`);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(`**本周进展**\n\n第一步先对齐口径。\n\n${ZH_NOTE}`);
  });

  it('② bridge: "# Heading" + long English body → heading, first sentence, English note', async () => {
    const { sendText } = await runSync(`# Heading\n\nFirst sentence is here. ${'word '.repeat(200)}`);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(`# Heading\n\nFirst sentence is here.\n\n${EN_NOTE}`);
  });

  it('② bridge: ordered-list body under a bold heading → heading, whole numbered items, English note', async () => {
    // 标题宽 8.5 → 剩 140.5：前两行连换行共 117.5，第三行只进得来 8 个单词多一点 → 退到第三行之前的换行
    const items = [`1. ${'word '.repeat(23).trim()}`, `2. ${'next '.repeat(23).trim()}`, `3. ${'last '.repeat(60).trim()}`];
    const { sendText } = await runSync(`**Weekly Update**\n\n${items.join('\n')}`);
    expect((sendText.mock.calls.at(-1) as unknown[])[0]).toBe(`**Weekly Update**\n\n${items[0]}\n${items[1]}\n\n${EN_NOTE}`);
  });
});

describe('leading question subheads and Markdown body leads', () => {
  const tail = '数据'.repeat(300);
  const title = '**本周进展**';
  const longTitle = `# ${'标'.repeat(147)}`;
  const halfTitle = `# ${'标'.repeat(74)}`;
  const point = '支付接口已完成迁移。';
  const note = CHANNEL_REPLY_FULL_TEXT_NOTE;

  async function checkReply(input: string, expected: string) {
    const limited = softLimitChannelReply(input, 150);
    const { sendText } = await runSync(input);
    const sent = (sendText.mock.calls.at(-1) as unknown[])[0] as string;
    for (const text of [limited, sent]) {
      expect(text).toBe(`${expected}\n\n${note}`);
      expect(text).not.toMatch(/^\s*(?:\*{2,3}|__)\s*$/m);
      for (const marker of ['**', '__']) expect((text.split(marker).length - 1) % 2).toBe(0);
      expect(text.endsWith(note)).toBe(true);
    }
    return sent;
  }

  it.each(['**本周完成了什么？**', '**What shipped this week?**', '__本周完成了什么？__',
    '**本周完成了什么？**：', '__What shipped this week?:__',
  ])('carries the body past %s', async (subhead) => {
    const sent = await checkReply(`${title}\n\n${subhead}\n\n${point}${tail}`, `${title}\n\n${point}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移。');
  });

  it('keeps a question after real body', async () => {
    const kept = '结论先行。\n\n**要续签吗？**';
    await checkReply(`${kept}\n\n${tail}`, kept);
  });

  it.each(['确认，继续吗？', '确认；继续吗？', '完成。继续吗？', '完成！继续吗？',
    'Done, ready?', 'Done; ready?', 'Done. Ready?', 'Done! Ready?', 'Ready??', '确认：继续吗？',
  ])('keeps bold body with other punctuation: %s', (line) => {
    const kept = `${title}\n\n**${line}**`;
    expect(softLimitChannelReply(`${kept}\n\n${tail}`, 150)).toBe(`${kept}\n\n${note}`);
  });

  it.each(['**', '__', '***'])('makes room for a body opening with %s', async (marker) => {
    const body = `${marker}支付接口${marker}已完成迁移。`;
    const sent = await checkReply(`${longTitle}\n\n${body}${tail}`, `${halfTitle}\n\n${body}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移。');
  });

  it('carries the body after single-newline question headings', async () => {
    await checkReply(`${title}\n**本周完成了什么？**\n\n${point}${tail}`, `${title}\n\n${point}`);
    const mixed = `${title}\n**支付接口**已完成迁移。`;
    await checkReply(`${mixed}\n\n${tail}`, mixed);
  });

  it('retains a short bold explanatory statement with a fullwidth internal colon', async () => {
    const statement = '**结论：支付接口已完成迁移**';
    const sent = await checkReply(`${title}\n\n${statement}\n\n${tail}`, `${title}\n\n${statement}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移');
  });

  it.each([
    ['fullwidth colon, separate paragraph', '**结论：支付接口已完成迁移**', '\n\n'],
    ['ASCII colon, separate paragraph', '**结论:支付接口已完成迁移**', '\n\n'],
    ['fullwidth colon, single newline', '**结论：支付接口已完成迁移**', '\n'],
    ['ASCII colon, single newline', '**结论:支付接口已完成迁移**', '\n'],
  ])('keeps a bold explanatory statement with %s', async (_name, statement, paragraphBreak) => {
    const sent = await checkReply(`${title}\n\n${statement}${paragraphBreak}${tail}`, `${title}\n\n${statement}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移');
  });

  it('keeps a colon conclusion before a question about next steps', async () => {
    const statement = '**结论：支付接口已完成迁移**';
    const question = '**下一步做什么？**';
    const input = [title, statement, question, '明天安排验收。'].join('\n\n') + tail;
    await checkReply(input, [title, statement, question].join('\n\n'));
  });

  it.each([
    ['separate paragraphs', '\n\n', '**第一节：支付接口**'],
    ['mixed lines', '\n', '__第12章:支付接口__'],
  ])('skips a numbered section after a question in %s', async (_name, separator, section) => {
    const input = [title, '**本周完成了什么？**', section, point].join(separator) + tail;
    await checkReply(input, `${title}\n\n${point}`);
  });

  it.each(['**第一节：支付接口**', '**第一节:支付接口**'])('treats %s as a section label before a question subhead', async (section) => {
    const question = '**本周完成了什么？**';
    const sent = await checkReply(`${title}\n\n${section}\n\n${question}\n\n${point}${tail}`, `${title}\n\n${point}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移。');
  });

  it.each(['**第一节：支付接口**', '**第一节:支付接口**'])('skips %s in a single-newline heading stack', async (section) => {
    const question = '**本周完成了什么？**';
    const sent = await checkReply(`${title}\n${section}\n${question}\n${point}${tail}`, `${title}\n\n${point}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移。');
  });

  it('does not treat a following bold body sentence as structural context', async () => {
    const statement = '**结论:支付接口已完成迁移**';
    const bodySentence = '**请今天确认验收。**';
    const sent = await checkReply(`${title}\n\n${statement}\n${bodySentence}\n${tail}`, `${title}\n\n${statement}\n${bodySentence}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移');
  });

  it.each([
    ['blank line before the mixed paragraph', `${title}\n\n**本周完成了什么？**\n支付接口已完成迁移${tail}`],
    ['single newlines throughout', `${title}\n**本周完成了什么？**\n支付接口已完成迁移${tail}`],
  ])('skips a leading question heading in a mixed paragraph: %s', async (_name, input) => {
    const lead = `支付接口已完成迁移${'数据'.repeat(67)}`;
    const sent = await checkReply(input, `${title}\n\n${lead}`);
    expect(sent).toContain('支付接口');
    expect(sent).toContain('已完成迁移');
  });

  it.each(['***', '__'])('keeps the full %s closing delimiter after a sentence', async (marker) => {
    const sentence = `${marker}${point}${marker}`;
    await checkReply(`${longTitle}\n\n${sentence}${tail}`, `${halfTitle}\n\n${sentence}`);
  });

  it('keeps literal glob and identifier characters alongside emphasis', () => {
    const sentence = '检查 src/**/*.ts 和 config__prod 的 **支付接口**。';
    expect(softLimitChannelReply(`${title}\n\n${sentence}${tail}`, 150)).toBe(`${title}\n\n${sentence}\n\n${note}`);
  });

  it('preserves numbers and skips a standalone list marker before a long body', () => {
    const intro = '测'.repeat(148);
    expect(softLimitChannelReply(`${intro}\n42\n${tail}`, 150)).toBe(`${intro}\n42\n\n${note}`);
    expect(softLimitChannelReply(`${longTitle}\n\n1.\n${tail}`, 150)).toBe(`${halfTitle}\n\n${'数据'.repeat(37)}\n\n${note}`);
  });

  it('balances an inline span cut on the last line of a single paragraph', () => {
    const intro = '测'.repeat(147);
    expect(softLimitChannelReply(`${intro}\n**支付接口**${tail}`, 150)).toBe(`${intro}\n支\n\n${note}`);
  });

  it('skips an empty marker paragraph before the body', async () => {
    await checkReply(`${title}\n\n***\n\n${point}${tail}`, `${title}\n\n${point}`);
  });

  it('skips an isolated marker line without dropping numeric content', () => {
    expect(softLimitChannelReply(`${title}\n\n__\n42\n\n${tail}`, 150)).toBe(`${title}\n\n42\n\n${note}`);
  });

  it('does not slice a marker-only last line from a long first paragraph', () => {
    const intro = '测'.repeat(148);
    expect(softLimitChannelReply(`${intro}\n**支付接口**${tail}`, 150)).toBe(`${intro}\n\n${note}`);
  });

  it('keeps the point when a Markdown heading and its body share a paragraph', () => {
    expect(softLimitChannelReply(`${longTitle}\n**支付接口**已完成迁移。${tail}`, 150))
      .toBe(`${halfTitle}\n\n**支付接口**已完成迁移。\n\n${note}`);
  });

  it.each(['- **', '1. __', '***', '### '])('rejects a partial prefix %s', (prefix) => {
    const heading = `# ${'标'.repeat(148 - Math.ceil(prefix.length / 2))}`;
    const body = `${prefix}${point}`;
    expect(softLimitChannelReply(`${heading}\n\n${body}${tail}`, 150)).toContain(point);
  });

  it.each(['**', '__'])('balances %s at the retry width and sentence cuts', (marker) => {
    for (const body of [
      `${marker}${'测'.repeat(100)}${marker}后续${tail}`,
      `${marker}${point}${tail}${marker}后续`,
      `${'测'.repeat(73)}${marker}更多${marker}${tail}`,
    ]) {
      const limited = softLimitChannelReply(`${longTitle}标\n\n${body}`, 150);
      expect(limited).toContain(body.replaceAll(marker, '').slice(0, 10));
      expect((limited.split(marker).length - 1) % 2).toBe(0);
    }
  });
});

describe('N-FIX-FEISHU-GROUP-REPLY-SENDER-PREFIX-OPEN-ID paired group reply preview', () => {
  const EN_NOTE = '(Full reply in the Neo conversation)';
  const RECORDED_WEEKLY_REPORT = [
    "- **Progress vs. plan** — what shipped this week, mapped to last week's commitments, with done/partial/missed flagged.",
    '- **Metrics and risks** — key numbers moved, blockers, and anything that could slip next week, plus who owns each.',
    '- **Next week** — 3–5 concrete priorities with owners and dates, so the report sets up the following review.',
  ].join('\n');

  it('keeps complete bullets and sender attribution through handleSyncMessage without truncating at "vs." or leaving dangling bold', async () => {
    const { sendText } = await runSync(RECORDED_WEEKLY_REPORT, [], {
      sender: { id: 'ou_group_sender', name: 'Example Member' },
      context: { chatId: 'oc_group_1', chatType: 'group' },
      content: 'Summarize in three bullets what a weekly status report should contain',
      ingressAuth: 'paired',
    });

    expect(sendText).toHaveBeenCalledTimes(2);
    const [ackText, replyText] = sendText.mock.calls.map((call) => (call as unknown[])[0] as string);
    expect(ackText).toBe('[Example Member] 收到，开始处理：Summarize in three bullets wha…');

    const expectedExcerpt = RECORDED_WEEKLY_REPORT.split('\n').slice(0, 2).join('\n');
    expect(replyText).toBe(`[Example Member] ${expectedExcerpt}\n\n${EN_NOTE}`);
    expect(replyText).not.toContain('ou_');
    expect((replyText.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);
  });

  it('never cuts at abbreviations or inside unclosed bold when a single long line has no sentence boundary', () => {
    const singleLongBullet = `- **Progress vs. plan** — shipped items, e.g. ${'billing and latency work, '.repeat(14)}all tracked`;
    const out = softLimitChannelReply(singleLongBullet, 150);
    expect(out).not.toBe(`- **Progress vs.\n\n${EN_NOTE}`);
    expect(out.startsWith('- **Progress vs. plan** — shipped items, e.g. ')).toBe(true);
    expect(out.endsWith(`\n\n${EN_NOTE}`)).toBe(true);
    expect((out.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);
  });

  it('never leaves dangling inline Markdown when a hard cut lands inside bold, code, or a link', () => {
    const midBoldCut = `${'status update word '.repeat(15)}**unclosed bold tail ${'extra '.repeat(20)}**`;
    const boldOut = softLimitChannelReply(midBoldCut, 150);
    expect((boldOut.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);
    expect(boldOut.endsWith(`\n\n${EN_NOTE}`)).toBe(true);

    const midCodeCut = `${'status update word '.repeat(15)}\`unclosed_code_${'x'.repeat(80)}\``;
    const codeOut = softLimitChannelReply(midCodeCut, 150);
    expect((codeOut.match(/`/g)?.length ?? 0) % 2).toBe(0);

    const midLinkCut = `${'status update word '.repeat(14)}[report](https://example.com/${'segment/'.repeat(20)})`;
    const linkOut = softLimitChannelReply(midLinkCut, 150);
    expect(linkOut).not.toMatch(/\[[^\]\n]*\]\([^)\n]*$/m);

    const singleNewlineHeading = `**Weekly Status**\n- **Phase A. Rollout** — ${'milestone work, '.repeat(25)}done`;
    const headingOut = softLimitChannelReply(singleNewlineHeading, 150);
    expect(headingOut).not.toBe(`**Weekly Status**\n\n${EN_NOTE}`);
    expect(headingOut.startsWith('**Weekly Status**\n- **Phase A. Rollout** — ')).toBe(true);
    expect((headingOut.match(/\*\*/g)?.length ?? 0) % 2).toBe(0);
  });
});
