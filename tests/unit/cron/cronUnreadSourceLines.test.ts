// Morning-triage unread notices are mirrored onto a line of their own in whichever
// of the reply or the <cron_summary> block is missing one. The round-1 fixture is
// the verbatim assistant reply from the 2026-12-14 real run (evidence section 4):
// the body already has both line-start lines; the summary has calendar prose and a
// mid-sentence WeChat/IM tag.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';
import type { Message } from '../../../src/shared/contract/message';

const ROUND1 = readFileSync(
  fileURLToPath(new URL('./fixtures/morning-triage-round1-reply.txt', import.meta.url)),
  'utf8',
);

const CALENDAR_LINE = '未读取：日历（日历还没连接，请到「连接器」连接后再试。）';
const WECHAT_LINE = '未读取：微信/IM（定时任务默认不读个人聊天记录。）';
const CALENDAR_READ_FAILED = '未读取：日历（日历已连接，但这次读取失败，没能确认日程变动。请稍后再跑一次。）';

function summaryInner(text: string): string {
  const match = text.match(/<cron_summary>([\s\S]*)<\/cron_summary>/);
  return match?.[1] ?? '';
}

function lineStarts(text: string, prefix: string): string[] {
  return text.split('\n').filter((line) => line.startsWith(prefix));
}

const state = vi.hoisted(() => ({
  info: vi.fn(),
  persisted: [] as Array<{ sessionId: string; message: Message }>,
  assistantContent: '',
  delivered: [] as unknown[],
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: state.info,
    warn: vi.fn(),
    error: vi.fn(),
    setLevel: vi.fn(),
  }),
  logger: { debug: vi.fn(), info: state.info, warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (sessionId: string, message: Message) => {
      state.persisted.push({ sessionId, message });
    },
  }),
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async () => ({ id: 'cron-unread-session', workingDirectory: undefined }),
}));
vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async () => ({}),
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => ({
      setExecutionTopology: vi.fn(),
      cancel: vi.fn(async () => undefined),
      getMessages: () => [{
        id: 'asst-round1',
        role: 'assistant',
        content: state.assistantContent,
        timestamp: 1,
      }],
      sendMessage: async () => undefined,
    }),
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    emitAgentEventForSession: vi.fn(),
  }),
}));

import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { mirrorUnreadSourceLines } from '../../../src/host/cron/cronUnreadSourceLines';

const action: AgentAction = { type: 'agent', agentType: 'default', prompt: '汇总昨晚到现在的未读邮件、即时消息和日历变动' };
const definition = {
  id: 'job-unread',
  name: '晨间分诊',
  enabled: true,
  schedule: { type: 'every', interval: 1, unit: 'days' },
  action,
  createdAt: 1,
  updatedAt: 1,
} as unknown as CronJobDefinition;
const host = {
  loadJob: () => definition,
  updateJob: vi.fn(async () => undefined),
  deliverCronResult: vi.fn(async (_definition: unknown, result: unknown) => {
    state.delivered.push(result);
  }),
  recordSessionId: vi.fn(async () => undefined),
};

describe('mirrorUnreadSourceLines', () => {
  it('round-1 fixture: summary gains both line-start lines and the body stays byte-identical', () => {
    const out = mirrorUnreadSourceLines(ROUND1);
    const tagAt = ROUND1.indexOf('<cron_summary>');
    const closeAt = ROUND1.indexOf('</cron_summary>');
    const calendarLine = ROUND1.split('\n').find((line) => line.startsWith('未读取：日历'));
    const wechatLine = ROUND1.split('\n').find((line) => line.startsWith('未读取：微信/IM'));
    expect(calendarLine).toBeTruthy();
    expect(wechatLine).toBeTruthy();
    expect(out.text.slice(0, tagAt)).toBe(ROUND1.slice(0, tagAt));
    expect(out.text.slice(out.text.indexOf('</cron_summary>'))).toBe(ROUND1.slice(closeAt));
    expect(summaryInner(out.text)).toBe(`${summaryInner(ROUND1)}${calendarLine}\n${wechatLine}\n`);
    expect(lineStarts(summaryInner(out.text), '未读取：日历')).toEqual([calendarLine]);
    expect(lineStarts(summaryInner(out.text), '未读取：微信/IM')).toEqual([wechatLine]);
    expect(summaryInner(out.text)).toContain('日历这边没有读到任何内容');
    expect(summaryInner(out.text)).toContain('原因是未读取：微信/IM');
    expect(summaryInner(out.text)).toContain('第三季度报价单');
    expect(out.added).toEqual({ body: [], summary: ['日历', '微信/IM'] });
  });

  it('summary-only line-starts are copied into the body, directly before the summary block', () => {
    const block = `<cron_summary>\nurgency: must_today\n报价单要确认。\n${CALENDAR_LINE}\n${WECHAT_LINE}\n</cron_summary>`;
    const input = `报价单今天下午 5 点前要确认。邮件已读完。\n\n${block}`;
    const out = mirrorUnreadSourceLines(input);
    expect(out.text.endsWith(block)).toBe(true);
    expect(out.text.slice(0, out.text.indexOf('<cron_summary>'))).toBe(
      `报价单今天下午 5 点前要确认。邮件已读完。\n\n${CALENDAR_LINE}\n${WECHAT_LINE}\n`,
    );
    expect(out.added).toEqual({ body: ['日历', '微信/IM'], summary: [] });
  });

  it('already-correct text is returned unchanged', () => {
    const input = `${CALENDAR_LINE}\n${WECHAT_LINE}\n\n<cron_summary>\nurgency: fyi\n${CALENDAR_LINE}\n${WECHAT_LINE}\n</cron_summary>`;
    const out = mirrorUnreadSourceLines(input);
    expect(out.text).toBe(input);
    expect(out.added).toEqual({ body: [], summary: [] });
  });

  it('a read mail does not gain an unread line; a read-failed calendar line is copied', () => {
    const input = [
      '报价单今天下午 5 点前要确认。邮件已读完。',
      '',
      CALENDAR_READ_FAILED,
      '',
      '<cron_summary>',
      'urgency: must_today',
      '报价单今天下午 5 点前要确认。邮件已读完。',
      '</cron_summary>',
    ].join('\n');
    const out = mirrorUnreadSourceLines(input);
    expect(out.text).not.toContain('未读取：邮件');
    expect(out.text).not.toContain('未读取:邮件');
    expect(lineStarts(summaryInner(out.text), '未读取：日历')).toEqual([CALENDAR_READ_FAILED]);
    expect(out.text.slice(0, input.indexOf('<cron_summary>'))).toBe(input.slice(0, input.indexOf('<cron_summary>')));
    expect(out.added).toEqual({ body: [], summary: ['日历'] });
  });

  it('copies an English Not read: line into the summary and keeps the mid-sentence tag', () => {
    const line = 'Not read: Calendar (Calendar is not connected, so this run could not see schedule changes. Connect it on the Connections page.)';
    const input = [
      'Mail was read. The quotation needs a reply by 5pm today.',
      '',
      line,
      '',
      '<cron_summary>',
      'urgency: must_today',
      `The quotation was read. Schedule changes were skipped because ${line}`,
      '</cron_summary>',
    ].join('\n');
    const out = mirrorUnreadSourceLines(input);
    expect(out.text.slice(0, input.indexOf('<cron_summary>'))).toBe(input.slice(0, input.indexOf('<cron_summary>')));
    expect(lineStarts(summaryInner(out.text), 'Not read:')).toEqual([line]);
    expect(summaryInner(out.text)).toContain(`because ${line}`);
    expect(out.added).toEqual({ body: [], summary: ['Calendar'] });
  });

  it('accepts an ASCII colon and does not add a second line when both colons already start a line', () => {
    const ascii = '未读取:日历（日历还没连接，请到连接器打开。）';
    const missing = `${ascii}\n\n<cron_summary>\nurgency: fyi\n今天没有日程。\n</cron_summary>`;
    const copied = mirrorUnreadSourceLines(missing);
    expect(lineStarts(summaryInner(copied.text), '未读取:')).toEqual([ascii]);
    const both = `${ascii}\n\n<cron_summary>\n未读取：日历（另一种说法。）\n</cron_summary>`;
    expect(mirrorUnreadSourceLines(both).text).toBe(both);
  });

  it('inserts summary lines before the first artifact or outcome line', () => {
    const input = [
      CALENDAR_LINE,
      '',
      '<cron_summary>',
      'urgency: must_today',
      '已读邮件。',
      'artifact: report.md',
      'outcome: done',
      '</cron_summary>',
    ].join('\n');
    const inner = summaryInner(mirrorUnreadSourceLines(input).text);
    expect(inner).toBe(`\nurgency: must_today\n已读邮件。\n${CALENDAR_LINE}\nartifact: report.md\noutcome: done\n`);
  });

  it('with no summary block, promotes a mid-sentence notice to a line at the end of the body', () => {
    const input = '邮件看过了。日历未读取：日历（还没连接，请到连接器打开。）。';
    const out = mirrorUnreadSourceLines(input);
    expect(out.text).toBe(`${input}\n未读取：日历（还没连接，请到连接器打开。）\n`);
    expect(out.added).toEqual({ body: ['日历'], summary: [] });
  });

  it('treats a bold line and an em-dash line as the same source and does not add a second line', () => {
    const boldCalendar = '**未读取：日历** — 日历还没有连接，请到连接器打开。';
    const boldWechat = '**未读取：微信/IM（定时任务默认不读个人聊天记录。）**';
    const plainCalendar = '未读取：日历 — 日历还没有连接，请到连接器打开。';
    const plainWechat = '未读取：微信/IM（定时任务默认不读个人聊天记录。）';
    const both = [
      boldCalendar,
      boldWechat,
      '',
      '<cron_summary>',
      'urgency: must_today',
      plainCalendar,
      plainWechat,
      '</cron_summary>',
    ].join('\n');
    expect(mirrorUnreadSourceLines(both).text).toBe(both);

    const summaryMissing = `${boldCalendar}\n<cron_summary>\nurgency: fyi\n已读邮件。\n</cron_summary>`;
    const copied = mirrorUnreadSourceLines(summaryMissing);
    expect(copied.text.startsWith(`${boldCalendar}\n`)).toBe(true);
    expect(summaryInner(copied.text)).toBe(`\nurgency: fyi\n已读邮件。\n${plainCalendar}\n`);
    expect(summaryInner(copied.text)).not.toContain('**');
    expect(copied.added).toEqual({ body: [], summary: ['日历'] });

    const bracketed = '未读取：日历（日历还没连接。）';
    const dashed = '未读取：日历 — 另一种说法。';
    const sameSource = `${bracketed}\n<cron_summary>\n${dashed}\n</cron_summary>`;
    expect(mirrorUnreadSourceLines(sameSource).text).toBe(sameSource);
  });

  it('does not bracket-scan a bold or bullet line that is already a line-start', () => {
    const bold = '**未读取：日历**（未连接，请打开连接器）';
    const plain = '未读取：日历（未连接，请打开连接器）';
    const paired = `${bold}\n<cron_summary>\n${plain}\n</cron_summary>`;
    const kept = mirrorUnreadSourceLines(paired);
    expect(kept.text).toBe(paired);
    expect(kept.added).toEqual({ body: [], summary: [] });

    const summaryMissing = `${bold}\n<cron_summary>\nurgency: fyi\n已读邮件。\n</cron_summary>`;
    const copied = mirrorUnreadSourceLines(summaryMissing);
    expect(copied.text.startsWith(`${bold}\n`)).toBe(true);
    expect(copied.text.split('\n').some((line) => line.startsWith('未读取：日历**'))).toBe(false);
    expect(lineStarts(summaryInner(copied.text), '未读取：')).toEqual([plain]);
    expect(copied.added).toEqual({ body: [], summary: ['日历'] });

    const bullet = '- 未读取：日历 — 日历还没连接（请打开连接器。）';
    const bulletPlain = '未读取：日历 — 日历还没连接（请打开连接器。）';
    expect(mirrorUnreadSourceLines(`${bullet}\n<cron_summary>\n${bulletPlain}\n</cron_summary>`).text)
      .toBe(`${bullet}\n<cron_summary>\n${bulletPlain}\n</cron_summary>`);

    const boldDash = '**未读取：日历** — 还没连接（请打开连接器。）';
    const boldDashPlain = '未读取：日历 — 还没连接（请打开连接器。）';
    expect(mirrorUnreadSourceLines(`${boldDash}\n<cron_summary>\n${boldDashPlain}\n</cron_summary>`).text)
      .toBe(`${boldDash}\n<cron_summary>\n${boldDashPlain}\n</cron_summary>`);

    const english = '- Not read: Calendar — not connected (open Connections.)';
    const englishPlain = 'Not read: Calendar — not connected (open Connections.)';
    expect(mirrorUnreadSourceLines(`${english}\n<cron_summary>\n${englishPlain}\n</cron_summary>`).text)
      .toBe(`${english}\n<cron_summary>\n${englishPlain}\n</cron_summary>`);
  });

  it('a mid-sentence prefix without a bracketed reason is left untouched', () => {
    const input = '今天未读取：日历，所以没有日程。\n<cron_summary>\nurgency: fyi\n日历还没连接。\n</cron_summary>';
    expect(mirrorUnreadSourceLines(input).text).toBe(input);
  });
});

describe('executeCronAgentAction mirrors unread lines into the stored reply and digest', () => {
  beforeEach(() => {
    state.info.mockClear();
    state.persisted.length = 0;
    state.delivered.length = 0;
    host.deliverCronResult.mockClear();
  });

  it('round-1 fixture: persisted message and digest.summary gain the summary line-starts', async () => {
    state.assistantContent = ROUND1;
    const result = await executeCronAgentAction(host, definition, action, 'exec-unread') as {
      digest: { summary?: string };
    };
    expect(state.persisted).toHaveLength(1);
    expect(state.persisted[0]?.sessionId).toBe('cron-unread-session');
    expect(state.persisted[0]?.message.id).toBe('asst-round1');
    const stored = state.persisted[0]?.message.content ?? '';
    const tagAt = ROUND1.indexOf('<cron_summary>');
    const calendarLine = ROUND1.split('\n').find((line) => line.startsWith('未读取：日历'));
    const wechatLine = ROUND1.split('\n').find((line) => line.startsWith('未读取：微信/IM'));
    expect(stored.slice(0, tagAt)).toBe(ROUND1.slice(0, tagAt));
    expect(lineStarts(summaryInner(stored), '未读取：日历')).toEqual([calendarLine]);
    expect(lineStarts(summaryInner(stored), '未读取：微信/IM')).toEqual([wechatLine]);
    expect(lineStarts(result.digest.summary ?? '', '未读取：日历')).toEqual([calendarLine]);
    expect(lineStarts(result.digest.summary ?? '', '未读取：微信/IM')).toEqual([wechatLine]);
    expect(result.digest.summary).toContain('第三季度报价单');
    expect(state.delivered[0]).toBe(stored);
    expect(state.info.mock.calls.map((call) => String(call[0]))).toContain(
      'unread-source-lines mirrored job=job-unread body=- summary=日历,微信/IM',
    );
  });

  it('does not persist a second line when a bold body line and a plain summary line name the same source', async () => {
    const bold = '**未读取：日历**（未连接，请打开连接器）';
    const plain = '未读取：日历（未连接，请打开连接器）';
    state.assistantContent = `${bold}\n<cron_summary>\n${plain}\n</cron_summary>`;
    const result = await executeCronAgentAction(host, definition, action, 'exec-bold-kept') as {
      digest: { summary?: string };
    };
    expect(state.persisted).toHaveLength(0);
    expect(result.digest.summary).not.toContain('**');
    expect(result.digest.summary).not.toContain('日历**');
    expect(lineStarts(result.digest.summary ?? '', '未读取：')).toEqual([plain]);
  });

  it('persists one clean summary line when the body line is bold and the summary has none', async () => {
    const bold = '**未读取：日历**（未连接，请打开连接器）';
    const plain = '未读取：日历（未连接，请打开连接器）';
    state.assistantContent = `${bold}\n<cron_summary>\nurgency: fyi\n已读邮件。\n</cron_summary>`;
    const result = await executeCronAgentAction(host, definition, action, 'exec-bold-copy') as {
      digest: { summary?: string };
    };
    expect(state.persisted).toHaveLength(1);
    const stored = state.persisted[0]?.message.content ?? '';
    expect(stored.startsWith(`${bold}\n`)).toBe(true);
    expect(stored.split('\n').some((line) => line.startsWith('未读取：日历**'))).toBe(false);
    expect(lineStarts(summaryInner(stored), '未读取：')).toEqual([plain]);
    expect(lineStarts(result.digest.summary ?? '', '未读取：')).toEqual([plain]);
    expect(state.delivered[0]).toBe(stored);
  });
});
