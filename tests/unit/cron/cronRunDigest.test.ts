import { describe, expect, it, vi, afterEach } from 'vitest';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronAgentPrompt } from '../../../src/host/cron/cronAgentPrompt';
import { countPendingReviewByTask, extractCronAlertText, groupRunsByTask, parseCronRunDigest, readCronDigestReason } from '../../../src/shared/cronRunDigest';
import { chineseIncompleteCronReply } from '../../fixtures/cronIncompleteReply';
import { readableCronRunText, splitCronRunMessage } from '../../../src/shared/cronRunMessage';
import { malformedCronReply } from './malformedCronReply';

describe('cron reply boundaries', () => {
  it('keeps the question, paired alert and delivery notice after a mismatched summary', () => {
    expect(splitCronRunMessage(malformedCronReply)).toEqual([
      { kind: 'text', text: expect.stringContaining('所以没有生成文件'), artifacts: [] },
      { kind: 'summary', text: expect.stringContaining('需要你拍板的一件事'), artifacts: [] },
      { kind: 'alert', text: '两个选题都查到了可用于通讯写作的新做法和明确启示。', artifacts: [] },
      { kind: 'text', text: expect.stringContaining('交付物核对说明'), artifacts: [] },
    ]);
    const visible = readableCronRunText(malformedCronReply);
    expect(visible).toContain('需要你拍板的一件事');
    expect(visible).toContain('明确启示');
    expect(visible).toContain('选题进展_2026-12-13.md（文件不存在）');
    expect(visible).not.toMatch(/cron_|urgency|can_wait/);
    expect(parseCronRunDigest(malformedCronReply)).toStrictEqual({ artifacts: [] });
  });

  it('uses the first closer even when a matching closer follows, and removes orphans', () => {
    expect(splitCronRunMessage(
      '<cron_snapshot>private</cron_summary><cron_alert>news</cron_snapshot>'
      + '<cron_summary>urgency: can_wait\nresult\nartifact: report.md</cron_alert>after</cron_summary>ward',
    )).toEqual([
      { kind: 'alert', text: 'news', artifacts: [] },
      { kind: 'summary', text: 'result', artifacts: ['report.md'] },
      { kind: 'text', text: 'afterward', artifacts: [] },
    ]);
  });

  it('renders paired blocks and only streams an unfinished alert body', () => {
    const paired = '<cron_snapshot>private</cron_snapshot><cron_summary>result</cron_summary><cron_alert>news</cron_alert>';
    expect(readableCronRunText(paired)).toBe('result\n\nnews');
    expect(readableCronRunText(paired + '<cron_summary>draft')).toBe('result\n\nnews');
    expect(readableCronRunText(paired + '<cron_snapshot>draft')).toBe('result\n\nnews');
    expect(readableCronRunText(paired + '<cron_alert>draft')).toBe('result\n\nnews\n\ndraft');
  });
});

describe('parseCronRunDigest', () => {
  it('parses the square-bracket reply from the Chinese no-folder run', () => {
    const digest = parseCronRunDigest(chineseIncompleteCronReply);
    expect(digest.notDone).toBe(true);
    expect(digest.artifacts).toEqual([]);
    expect(digest.summary).toMatch(/^本次没能生成周报/);
    expect(digest.summary).not.toContain('urgency:');

    const angleReply = chineseIncompleteCronReply.replaceAll('[', '<').replaceAll(']', '>');
    expect(parseCronRunDigest(angleReply)).toEqual({
      notDone: true, artifacts: [], summary: `urgency: can_wait\n${digest.summary}`,
    });
    expect(splitCronRunMessage(chineseIncompleteCronReply)).toEqual([
      { kind: 'summary', text: digest.summary, artifacts: [] },
    ]);
  });

  it.each([
    ['[CRON_SUMMARY ]first[/CRON_SUMMARY ]', '<cron_summary>second</cron_summary>'],
    ['<cron_summary>first</cron_summary>', '[cron_summary]second[/cron_summary]'],
    ['[cron_summary]unclosed</cron_summary> <cron_summary>first</cron_summary>', ''],
  ])('uses the first complete summary with matching delimiters', (first, second) => {
    expect(parseCronRunDigest(first + second)).toEqual({ summary: 'first', artifacts: [] });
  });

  it('recognizes a standalone outcome when there is no complete summary', () => {
    expect(parseCronRunDigest('Missing folder.\r\n  OuTcOmE: NoT_DoNe \r\n')).toEqual({ artifacts: [], notDone: true });
    expect(parseCronRunDigest('Missing folder. outcome: not_done')).toEqual({ artifacts: [] });
  });

  it('strips a case-insensitive outcome anywhere in both the preview and full summary', () => {
    const reason = 'Choose a working folder before running the weekly report.';
    const tail = 'More detail. '.repeat(100).trim();
    const reply = `<cron_summary>urgency: fyi\r\n${reason}\r\n  OuTcOmE: NoT_DoNe \r\n${tail}\r\nartifact: report.md</cron_summary>`;
    const digest = parseCronRunDigest(reply);
    expect(digest.notDone).toBe(true);
    expect(digest.summary).toContain(reason);
    expect(digest.summary).not.toMatch(/outcome:|not_done/i);
    expect(digest.fullSummary).toBe(`urgency: fyi\n${reason}\n${tail}`);
    expect(digest.artifacts).toEqual(['report.md']);
    expect(readableCronRunText(reply)).toBe(`${reason}\n${tail}`);
    expect(readableCronRunText('<cron_summary>outcome: not_done\nNo folder.</cron_summary>')).toBe('No folder.');
  });

  it('drops the per-event decision lines of an event run from the readable text', () => {
    const reply = 'Summary of the contract.\n\n<cron_event_decision id="a@b.com|INBOX|1:7" action="act" rule="mail">done</cron_event_decision>\n'
      + '<CRON_EVENT_DECISION id="x" action="ignore">skip</CRON_EVENT_DECISION>\n<cron_summary>urgency: fyi\nShort summary.</cron_summary>';
    expect(readableCronRunText(reply)).toBe('Summary of the contract.\n\nShort summary.');
    expect(splitCronRunMessage(reply).map((segment) => segment.kind)).toEqual(['text', 'summary']);
    expect(JSON.stringify(splitCronRunMessage(reply))).not.toContain('cron_event_decision');
  });

  it('hides a bare outcome: done line the model adds, like outcome: not_done', () => {
    expect(readableCronRunText('<cron_summary>urgency: fyi\nAll mail handled.\noutcome: done</cron_summary>')).toBe('All mail handled.');
    expect(parseCronRunDigest('<cron_summary>All mail handled.\noutcome: done</cron_summary>').notDone).toBeUndefined();
  });

  it('only interprets the exact outcome line inside a digest', () => {
    expect(parseCronRunDigest('outcome: not_done\n<cron_summary>No new items.</cron_summary>'))
      .toEqual({ artifacts: [], summary: 'No new items.' });
  });

  it('extracts the summary and multiple artifact links from the first block', () => {
    expect(parseCronRunDigest(
      'ignored <cron_summary>\n完成日报\nartifact: /tmp/report.md\nARTIFACT: https://example.com/report\n</cron_summary> ignored',
    )).toEqual({
      summary: '完成日报',
      artifacts: ['/tmp/report.md', 'https://example.com/report'],
    });
  });

  it('returns an empty artifact list when there is no complete block', () => {
    expect(parseCronRunDigest('没有摘要')).toEqual({ artifacts: [] });
    expect(() => parseCronRunDigest('<cron_summary>未闭合')).not.toThrow();
    expect(parseCronRunDigest('<cron_summary>未闭合')).toEqual({ artifacts: [] });
  });

  it('caps an over-long summary at 1000 characters and ignores content outside the block', () => {
    const summary = 'a'.repeat(1001);
    expect(parseCronRunDigest(`外部文字<cron_summary>${summary}</cron_summary>外部文字`)).toEqual({
      summary: `${'a'.repeat(999)}…`,
      fullSummary: summary,
      artifacts: [],
    });
  });

  it.each(['。', '！', '？', '.', '!', '?', '\n'])(
    'ends a long preview at the last sentence boundary %j and retains the full summary', (end) => {
      const complete = '甲'.repeat(700) + end + '乙'.repeat(200) + end;
      const original = complete + '尾'.repeat(300);
      const result = parseCronRunDigest(`<cron_summary>${original}</cron_summary>`);
      expect(result.summary).toBe(`${complete.trimEnd()}…`);
      expect(result.fullSummary).toBe(original);
    },
  );

  it('falls back to the last word boundary and preserves summaries at or below the cap', () => {
    const complete = 'weekly report '.repeat(70).trimEnd();
    const original = `${complete} ${'remaining'.repeat(40)}`;
    expect(parseCronRunDigest(`<cron_summary>${original}</cron_summary>`).summary).toBe(`${complete}…`);
    for (const text of ['短摘要。', 'x'.repeat(1000)]) {
      expect(parseCronRunDigest(`<cron_summary>${text}</cron_summary>`)).toEqual({ summary: text, artifacts: [] });
    }
  });

  it('does not discard the body at an early header newline', () => {
    const original = `urgency: can_wait\n${'正文'.repeat(600)}`;
    const digest = parseCronRunDigest(`<cron_summary>${original}</cron_summary>`);
    expect(digest.summary).toBe(`${original.slice(0, 999)}…`);
    expect(digest.fullSummary).toBe(original);
  });

  it('limits extracted artifacts to ten lines', () => {
    const body = Array.from({ length: 12 }, (_, index) => `artifact: /tmp/${index}`).join('\n');
    expect(parseCronRunDigest(`<CRON_SUMMARY>${body}</CRON_SUMMARY>`).artifacts).toEqual(
      Array.from({ length: 10 }, (_, index) => `/tmp/${index}`),
    );
  });

  it('keeps the first block and ignores artifact lines outside it', () => {
    expect(parseCronRunDigest(
      'artifact: /outside\n<cron_summary>first\nartifact: /a</cron_summary><cron_summary>second\nartifact: /b</cron_summary>',
    )).toEqual({ summary: 'first', artifacts: ['/a'] });
    expect(parseCronRunDigest(null)).toEqual({ artifacts: [] });
    expect(parseCronRunDigest(undefined)).toEqual({ artifacts: [] });
  });
});

// N-FIX-CRON-DIGEST-STRIP-OUTCOME-DONE：模型顺手多写的 outcome: done 是机器行，和 outcome: not_done
// 一样不进落库摘要；修复前已落库的摘要由 readCronDigestReason 在读取时剥掉。
describe('bare outcome: done machine line', () => {
  const reason = '本周五借还登记已核对，无逾期设备。';
  const longReason = '本周借还登记已逐条核对，'.repeat(90) + '最后一条也有登记。';

  it.each([
    ['angle block', `<cron_summary>urgency: fyi\n${reason}\noutcome: done</cron_summary>`, { summary: `urgency: fyi\n${reason}` }],
    ['bracket block', `[cron_summary]urgency: fyi\n${reason}\noutcome: done[/cron_summary]`, { summary: reason, fullSummary: `urgency: fyi\n${reason}` }],
    ['angle block, CRLF, padded with spaces and a tab', `<cron_summary>urgency: fyi\r\n${reason}\r\n  outcome: done \t\r\n</cron_summary>`, { summary: `urgency: fyi\n${reason}` }],
    ['bracket block, CRLF, inner spaces, mixed case', `[cron_summary]urgency: fyi\r\n${reason}\r\n OuTcOmE : DoNe \r\n[/cron_summary]`, { summary: reason, fullSummary: `urgency: fyi\n${reason}` }],
    ['angle block, tabs, upper case, first line', `<cron_summary>\n\tOUTCOME:\tDONE\t\n${reason}</cron_summary>`, { summary: reason }],
    ['bracket block, title case, between two sentences', `[cron_summary]${reason}\nOutcome: Done\n登记表已更新。[/cron_summary]`, { summary: `${reason}\n登记表已更新。` }],
  ])('keeps the bare line out of the stored digest (%s)', (_name, reply, expected) => {
    expect(parseCronRunDigest(reply)).toEqual({ artifacts: [], ...expected });
  });

  it.each([
    ['<cron_summary>', '</cron_summary>', 'urgency: fyi\n'],
    ['[cron_summary]', '[/cron_summary]', ''],
  ])('keeps the bare line out of the preview and the full summary of a long %s block', (open, close, head) => {
    const full = head + longReason;
    const leading = parseCronRunDigest(`${open}${head}OUTCOME: DONE\n${longReason}${close}`);
    const trailing = parseCronRunDigest(`${open}${head}${longReason}\n  outcome: done  ${close}`);
    for (const digest of [leading, trailing]) {
      expect(digest.fullSummary).toBe(full);
      // summary 是可选字段；真缺了预览，会在「以省略号结尾」那条上红。
      const preview = digest.summary ?? '';
      expect(preview.length).toBeLessThanOrEqual(1000);
      expect(preview.endsWith('…')).toBe(true);
      expect(full.startsWith(preview.slice(0, -1))).toBe(true);
      expect(digest.notDone).toBeUndefined();
      expect(JSON.stringify(digest)).not.toMatch(/outcome/i);
    }
  });

  it.each([
    [`<cron_summary>urgency: can_wait\n${reason}\noutcome: not_done</cron_summary>`, { notDone: true, artifacts: [], summary: `urgency: can_wait\n${reason}` }],
    [`[cron_summary]urgency: can_wait\r\n${reason}\r\n  OuTcOmE: NoT_DoNe \r\n[/cron_summary]`, { notDone: true, artifacts: [], summary: reason, fullSummary: `urgency: can_wait\n${reason}` }],
  ])('still marks the run not done and drops its line (%s)', (reply, expected) => {
    expect(parseCronRunDigest(reply)).toEqual(expected);
  });

  it('lets outcome: not_done decide when the model writes both lines', () => {
    expect(parseCronRunDigest(`<cron_summary>urgency: fyi\n${reason}\noutcome: done\noutcome: not_done</cron_summary>`))
      .toEqual({ notDone: true, artifacts: [], summary: `urgency: fyi\n${reason}` });
    expect(parseCronRunDigest(`<cron_summary>urgency: fyi\n${reason}\noutcome: not_done\noutcome: done</cron_summary>`))
      .toEqual({ notDone: true, artifacts: [], summary: `urgency: fyi\n${reason}` });
  });
});

describe('readCronDigestReason with a digest persisted by an earlier build', () => {
  const reason = '本周五借还登记已核对，无逾期设备。';

  it('drops the bare outcome: done line stored in the summary', () => {
    expect(readCronDigestReason({ summary: `${reason}\noutcome: done`, artifacts: [] })).toBe(reason);
    expect(readCronDigestReason({ summary: `${reason}\n  OuTcOmE : DoNe \r\n`, artifacts: [] })).toBe(reason);
    expect(readCronDigestReason({ summary: '预览', fullSummary: `urgency: fyi\n${reason}\noutcome: done` })).toBe(reason);
    expect(readCronDigestReason({ summary: `登记表尚未更新。\noutcome: done\n${reason}` })).toBe(`登记表尚未更新。\n${reason}`);
  });

  it('returns undefined when the machine line is all that remains', () => {
    expect(readCronDigestReason({ summary: 'outcome: done' })).toBeUndefined();
    expect(readCronDigestReason({ summary: 'urgency: fyi\n\tOUTCOME:\tDONE\t' })).toBeUndefined();
  });

  it('keeps outcome wording that belongs to a sentence', () => {
    expect(readCronDigestReason({ summary: '核对结果 outcome: done 已记入登记表。' })).toBe('核对结果 outcome: done 已记入登记表。');
    expect(readCronDigestReason({ summary: `${reason}\noutcome: done 已写入台账。` })).toBe(`${reason}\noutcome: done 已写入台账。`);
  });

  it('leaves digests without a machine line untouched', () => {
    expect(readCronDigestReason(undefined)).toBeUndefined();
    expect(readCronDigestReason({ artifacts: [] })).toBeUndefined();
    expect(readCronDigestReason({ summary: reason, artifacts: [] })).toBe(reason);
  });
});

const plainLanguageSummaryInstruction = '结果摘要正文请用非技术读者也能看懂的日常用语，不要提及工具名、函数名、参数名、字段名、内部标识符或文件系统内部细节，只说明实际发生了什么，例如「你拒绝了创建提醒的请求，因此没有创建提醒」。';
const incompleteOutcomeInstruction = '如果本次没有完成任务（例如缺少必要条件、必要步骤未获同意，或没有做出任务要求的结果），请在摘要中用日常用语说明原因，并在块内另起一行写 outcome: not_done。按要求检查后确认没有新情况属于完成任务，不要写这一行。';
const availableSourcesInstruction = '凡是从两个或更多来源（日历、邮件、待办、消息、文件、网页等）收集信息并汇总的任务，无论名称、语言、来自模板还是用户自写，默认「有什么用什么」，应继续读取可用来源并交付汇总；提到某个来源不代表必读，只有用户明确说缺少它就不能继续或不算完成时才是必读，未读到必读来源须写 outcome: not_done。对允许「有什么用什么」的任务，若没有成功读取任何来源，或任一已连接来源读取失败（包括邮箱同步失败），仍须写 outcome: not_done。若已成功读取至少一个来源并按要求汇总，其他来源只是未连接或默认不读取（如个人聊天），则任务已完成，摘要中只需逐一点名并说明去哪里连接或开启，不写任何 outcome 行，也不要解释完成状态的判定。例如日历已读、提醒事项未连接的每日前瞻，以及邮箱已读、日历和提醒事项未连接的晨间分诊，都算完成。';
/** The fixed templates below use a Chinese task, so the summary language rule is the Chinese one. */
const summaryLanguageInstruction = '摘要和没有完成的原因都用中文写。';

describe('buildCronAgentPrompt delivery digest instruction', () => {
  it.each([
    '晨间分诊，有什么用什么',
    'Morning triage, use whatever is available',
    '每天下班前，把这个文件夹里的 会议纪要.md 和我的提醒事项合成一份明天的待办清单，按截止时间排好。',
    'Every evening, combine 会议纪要.md in this folder with my Reminders into a to-do list for tomorrow, ordered by due date. Write your reply in English.',
  ])(
    'distinguishes optional sources from failed reads immediately after the incomplete rule for %s',
    (task) => {
      const prompt = buildCronAgentPrompt(task, null, false);
      expect(prompt).toContain(incompleteOutcomeInstruction + availableSourcesInstruction);
      expect(prompt).not.toContain('每日前瞻、每日回顾、每周回顾等多来源');
    },
  );

  describe.each(['zh', 'en'] as const)('multi-source templates (%s)', (locale) => {
    it.each(['daily-lookahead', 'daily-review', 'weekly-review'])('applies the available-source rule to %s', (id) => {
      const template = CRON_TEMPLATES.find((entry) => entry.id === id)!;
      const { agentPrompt } = template.generate({}, locale);
      const prompt = buildCronAgentPrompt(agentPrompt, null, false);
      expect(prompt).toContain(agentPrompt);
      expect(prompt).toContain(incompleteOutcomeInstruction + availableSourcesInstruction);
    });
  });

  it('includes the digest instruction in both modes and keeps snapshot guidance enabled', () => {
    const enabled = buildCronAgentPrompt('检查', null, true, new Date('2026-09-30T00:00:00.000Z'));
    const disabled = buildCronAgentPrompt('检查', null, false, new Date('2026-09-30T00:00:00.000Z'));

    expect(enabled).toContain('<cron_summary>...</cron_summary>');
    expect(enabled).toContain('artifact: <path>');
    expect(enabled).toContain('绝不列出仅读取的文件');
    expect(enabled).toContain('<cron_snapshot>...</cron_snapshot>');
    expect(disabled).toContain('<cron_summary>...</cron_summary>');
    expect(disabled).toContain('artifact: <path>');
    expect(disabled).not.toContain('<cron_snapshot>');
  });

  it.each([true, false])('asks for a plain-language digest summary with snapshot tracking %s', (enabled) => {
    const prompt = buildCronAgentPrompt('remind me tomorrow at 3pm to send the weekly report', null, enabled);

    expect(prompt).toContain(plainLanguageSummaryInstruction);
  });

  it('lets the model mark urgency as the first line of the summary (N-CRON-INBOX-URGENCY-TIER)', () => {
    const enabled = buildCronAgentPrompt('检查', null, true, new Date('2026-09-30T00:00:00.000Z'));
    const disabled = buildCronAgentPrompt('检查', null, false, new Date('2026-09-30T00:00:00.000Z'));

    for (const prompt of [enabled, disabled]) {
      expect(prompt).toContain('urgency: must_today|can_wait|fyi');
    }
  });

  it('includes the missing personal chat source sentence with the per-task checkbox pointer', () => {
    const enabled = buildCronAgentPrompt('检查微信', null, true, new Date('2026-09-30T00:00:00.000Z'));
    const disabled = buildCronAgentPrompt('检查微信', null, false, new Date('2026-09-30T00:00:00.000Z'));

    for (const prompt of [enabled, disabled]) {
      expect(prompt).toContain('未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）');
      expect(prompt).toContain('不要搜索或调用读取个人聊天记录的工具、技能或命令行');
      expect(prompt).toContain('想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」');
    }
  });
});

describe('buildCronAgentPrompt urgencyCriteria（N-CRON-MORNING-TRIAGE-URGENCY-RULE）', () => {
  // 冻结时间锚点（mock formatTodayAnchor，与 todayAnchorConsumers 同口径）后整段输出确定。
  // 期望串的固定段逐字节取自改动前的源码字面量；两个 epoch 数按锚点日期的本地 00:00
  // 算出（构造式与被测代码同一条 documented 公式，时区无关地跟随运行机）。
  const ANCHOR = {
    prompt: "Today's date: 2099-12-31 (Thursday).",
    isoDate: '2099-12-31',
    weekday: '星期四',
    year: 2099,
    month: 12,
    day: 31,
  };
  const NOW = new Date('2026-09-30T00:00:00.000Z');
  const todayEpoch = Math.floor(new Date(ANCHOR.year, ANCHOR.month - 1, ANCHOR.day, 0, 0, 0, 0).getTime() / 1000);
  const tomorrowEpoch = todayEpoch + 86400;
  // 时区段（N-FIX-CRON-PROMPT-TODAY-DATE-TZ-MISMATCH）：未传 timeZone 时取宿主时区，当地时间取自真实 NOW。
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const hostParts = new Intl.DateTimeFormat('en-US', {
    timeZone: hostZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(NOW);
  const hp = (t: string) => hostParts.find((x) => x.type === t)?.value;
  const hostLocal = `${hp('year')}-${hp('month')}-${hp('day')} ${hp('hour')}:${hp('minute')}`;
  const timeAnchor =
    `【当前时间】2026-09-30T00:00:00.000Z（UTC）。时区 ${hostZone}，当地时间 ${hostLocal}，今天本地日期是 2099-12-31（星期四）。`
    + `若要按「今天/本地当天」查询时间戳，直接用这两个算好的值，不要自己换算年份：`
    + `今天本地 00:00 = ${todayEpoch}（Unix 秒），次日本地 00:00 = ${tomorrowEpoch}（Unix 秒）。`
    + '其他相对时间以【当前时间】为基准，不要用你训练时的日期。';
  // 缺省判据路径的固定模板（包含结果摘要正文的措辞要求）。
  const personalChatSourceRule =
    '若任务涉及微信/IM 等个人聊天来源，不要搜索或调用读取个人聊天记录的工具、技能或命令行，直接在产出中单独写一行「未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）」。请逐字保留引号内的整行文字，不得改写页面或选项名称。';
  const deliveryDigest =
    '最后请在回复末尾追加简短的 <cron_summary>...</cron_summary> 块：先写结果摘要；只列出本次运行创建或修改的文件或产物，绝不列出仅读取的文件；每个产物另起一行，格式为 artifact: <path>。'
    + '摘要的第一行可以标注紧急程度，格式为 urgency: must_today|can_wait|fyi（must_today = 今天需要用户处理，can_wait = 可以稍后处理，fyi = 仅供参考）。'
    + incompleteOutcomeInstruction
    + availableSourcesInstruction
    + plainLanguageSummaryInstruction
    + summaryLanguageInstruction;
  const denialInstruction = 'If a tool reports a user denial, the user clicked Deny on the approval card; a timeout is an automatic denial, not a user click; never say nobody can confirm, and in your summary name the declined step (explicitly say "you declined <step>" for a user denial) and state that nothing was done if no productive action succeeded.';
  const snapshotGuidance = '回复末尾请用 <cron_snapshot>...</cron_snapshot> 包住本次需要记住的简短快照，供下次对比。';
  const expectedEnabled = ['检查微信', '', timeAnchor, '', denialInstruction, '', personalChatSourceRule, '', snapshotGuidance, '', deliveryDigest].join('\n');
  const expectedDisabled = ['检查微信', '', timeAnchor, '', personalChatSourceRule, '', denialInstruction, '', deliveryDigest].join('\n');

  afterEach(() => {
    vi.doUnmock('../../../src/shared/todayAnchor');
    vi.resetModules();
  });

  async function buildWithFrozenAnchor(...args: Parameters<typeof buildCronAgentPrompt>) {
    // 顶部静态 import 已把 cronAgentPrompt 连同真 todayAnchor 载入缓存；先 resetModules
    // 再 doMock，动态 import 才会吃到锚点 mock（本文件其余 describe 用的是静态绑定，不受影响）。
    vi.resetModules();
    vi.doMock('../../../src/shared/todayAnchor', () => ({ formatTodayAnchor: () => ANCHOR }));
    const { buildCronAgentPrompt: build } = await import('../../../src/host/cron/cronAgentPrompt');
    return build(...args);
  }

  it('缺省 urgencyCriteria 时两种模式逐字节匹配含拒绝归因规则的固定模板', async () => {
    expect(await buildWithFrozenAnchor('检查微信', null, true, NOW)).toBe(expectedEnabled);
    expect(await buildWithFrozenAnchor('检查微信', null, false, NOW)).toBe(expectedDisabled);
  });

  it('带上旧快照时缺省判据的产出同样逐字节相同', async () => {
    const withSnapshot = await buildWithFrozenAnchor('检查微信', '旧快照内容', true, NOW);
    expect(withSnapshot).toBe(
      ['检查微信', '', timeAnchor, '', denialInstruction, '', personalChatSourceRule, '', '上次运行看到的快照：', '<previous_snapshot>', '旧快照内容', '</previous_snapshot>', '',
        '请把上面的快照和本次看到的内容对比，这次只需要说明变化。', '', snapshotGuidance, '', deliveryDigest].join('\n'),
    );
  });

  it('自定义判据只替换 must_today 的定义，头格式与其他档位不动', async () => {
    const enabled = await buildWithFrozenAnchor('检查', null, true, NOW, '只有老板发来的邮件算紧急');
    const disabled = await buildWithFrozenAnchor('检查', null, false, NOW, '只有老板发来的邮件算紧急');

    for (const prompt of [enabled, disabled]) {
      expect(prompt).toContain(
        'urgency: must_today|can_wait|fyi（must_today = 只有老板发来的邮件算紧急，can_wait = 可以稍后处理，fyi = 仅供参考）',
      );
      expect(prompt).not.toContain('今天需要用户处理');
      expect(prompt).toContain('<cron_summary>');
    }
    expect(enabled).toContain('<cron_snapshot>');
  });

  it('空白判据回落缺省定义（逐字节）', async () => {
    expect(await buildWithFrozenAnchor('检查微信', null, true, NOW, '   ')).toBe(expectedEnabled);
    expect(await buildWithFrozenAnchor('检查微信', null, false, NOW, '')).toBe(expectedDisabled);
  });
});

describe('buildCronAgentPrompt notifyWhen（N-CRON-RESTATE-HUMAN-WHEN）', () => {
  // 与 urgencyCriteria 使用同一套冻结锚点的方式，固定 notifyWhen 缺席时的完整模板。
  const ANCHOR = {
    isoDate: '2099-12-31',
    weekday: '星期四',
    year: 2099,
    month: 12,
    day: 31,
  };
  const NOW = new Date('2026-09-30T00:00:00.000Z');
  const todayEpoch = Math.floor(new Date(ANCHOR.year, ANCHOR.month - 1, ANCHOR.day, 0, 0, 0, 0).getTime() / 1000);
  const tomorrowEpoch = todayEpoch + 86400;
  // 时区段（N-FIX-CRON-PROMPT-TODAY-DATE-TZ-MISMATCH）：未传 timeZone 时取宿主时区，当地时间取自真实 NOW。
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const hostParts = new Intl.DateTimeFormat('en-US', {
    timeZone: hostZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(NOW);
  const hp = (t: string) => hostParts.find((x) => x.type === t)?.value;
  const hostLocal = `${hp('year')}-${hp('month')}-${hp('day')} ${hp('hour')}:${hp('minute')}`;
  const timeAnchor =
    `【当前时间】2026-09-30T00:00:00.000Z（UTC）。时区 ${hostZone}，当地时间 ${hostLocal}，今天本地日期是 2099-12-31（星期四）。`
    + `若要按「今天/本地当天」查询时间戳，直接用这两个算好的值，不要自己换算年份：`
    + `今天本地 00:00 = ${todayEpoch}（Unix 秒），次日本地 00:00 = ${tomorrowEpoch}（Unix 秒）。`
    + '其他相对时间以【当前时间】为基准，不要用你训练时的日期。';
  const personalChatSourceRule =
    '若任务涉及微信/IM 等个人聊天来源，不要搜索或调用读取个人聊天记录的工具、技能或命令行，直接在产出中单独写一行「未读取：微信/IM（定时任务默认不读个人聊天记录；想读，请在任务编辑的「执行动作」页勾选「允许本任务使用这些个人技能」）」。请逐字保留引号内的整行文字，不得改写页面或选项名称。';
  const deliveryDigest =
    '最后请在回复末尾追加简短的 <cron_summary>...</cron_summary> 块：先写结果摘要；只列出本次运行创建或修改的文件或产物，绝不列出仅读取的文件；每个产物另起一行，格式为 artifact: <path>。'
    + '摘要的第一行可以标注紧急程度，格式为 urgency: must_today|can_wait|fyi（must_today = 今天需要用户处理，can_wait = 可以稍后处理，fyi = 仅供参考）。'
    + incompleteOutcomeInstruction
    + availableSourcesInstruction
    + plainLanguageSummaryInstruction
    + summaryLanguageInstruction;
  const denialInstruction = 'If a tool reports a user denial, the user clicked Deny on the approval card; a timeout is an automatic denial, not a user click; never say nobody can confirm, and in your summary name the declined step (explicitly say "you declined <step>" for a user denial) and state that nothing was done if no productive action succeeded.';
  const snapshotGuidance = '回复末尾请用 <cron_snapshot>...</cron_snapshot> 包住本次需要记住的简短快照，供下次对比。';
  const expectedEnabled = ['检查微信', '', timeAnchor, '', denialInstruction, '', personalChatSourceRule, '', snapshotGuidance, '', deliveryDigest].join('\n');
  const expectedDisabled = ['检查微信', '', timeAnchor, '', personalChatSourceRule, '', denialInstruction, '', deliveryDigest].join('\n');
  const RULE = '只有需要今天处理的紧急事项';

  afterEach(() => {
    vi.doUnmock('../../../src/shared/todayAnchor');
    vi.resetModules();
  });

  async function buildWithFrozenAnchor(...args: Parameters<typeof buildCronAgentPrompt>) {
    vi.resetModules();
    vi.doMock('../../../src/shared/todayAnchor', () => ({ formatTodayAnchor: () => ANCHOR }));
    const { buildCronAgentPrompt: build } = await import('../../../src/host/cron/cronAgentPrompt');
    return build(...args);
  }

  it('无 notifyWhen 时两种模式逐字节匹配含拒绝归因规则的固定模板', async () => {
    expect(await buildWithFrozenAnchor('检查微信', null, true, NOW, undefined, undefined)).toBe(expectedEnabled);
    expect(await buildWithFrozenAnchor('检查微信', null, false, NOW, undefined, undefined)).toBe(expectedDisabled);
  });

  it('空白 notifyWhen 与缺省逐字节相同（空判据 = 每次都通知的旧行为）', async () => {
    expect(await buildWithFrozenAnchor('检查微信', null, true, NOW, undefined, '   ')).toBe(expectedEnabled);
    expect(await buildWithFrozenAnchor('检查微信', null, false, NOW, undefined, '')).toBe(expectedDisabled);
  });

  it('设置判据时两种模式都在末尾追加 <cron_alert> 打扰指令，判据原文入 prompt', async () => {
    const enabled = await buildWithFrozenAnchor('检查', null, true, NOW, undefined, RULE);
    const disabled = await buildWithFrozenAnchor('检查', null, false, NOW, undefined, RULE);
    const instruction =
      `打扰规则（用户设定）：本次运行只有当结果满足「${RULE}」时，才在回复末尾追加一行 <cron_alert>用一句话说明满足了什么</cron_alert>；不满足时不要输出 <cron_alert> 标记（该轮将不打扰用户）。`;

    for (const prompt of [enabled, disabled]) {
      expect(prompt.endsWith(instruction)).toBe(true);
      expect(prompt).toContain(deliveryDigest);
    }
    expect(enabled).toContain('<cron_snapshot>');
    expect(disabled).not.toContain('<cron_snapshot>');
  });
});

describe('groupRunsByTask', () => {
  it('groups cron and heartbeat runs by origin id, newest first', () => {
    const old = { id: 's-old', updatedAt: 10, origin: { kind: 'cron' as const, id: 'job-a' } };
    const newest = { id: 's-new', updatedAt: 30, origin: { kind: 'heartbeat' as const, id: 'job-a' } };
    const other = { id: 's-other', updatedAt: 20, origin: { kind: 'cron' as const, id: 'job-b' } };
    const result = groupRunsByTask([old, newest, other]);

    expect(result.groups['job-a']).toMatchObject({
      runCount: 2,
      latestSessionId: 's-new',
      runs: [newest, old],
    });
    expect(result.groups['job-b']).toMatchObject({ runCount: 1, latestSessionId: 's-other' });
  });

  it('passes non-cron sessions through in their original order', () => {
    const manual = { id: 'manual', updatedAt: 30, origin: { kind: 'manual' as const } };
    const noOrigin = { id: 'plain', updatedAt: 20 };
    const cron = { id: 'cron', updatedAt: 10, origin: { kind: 'cron' as const, id: 'job-a' } };

    expect(groupRunsByTask([manual, noOrigin, cron]).ungrouped).toEqual([manual, noOrigin]);
  });

  it('passes sessions without a cron or heartbeat task id through in original order', () => {
    const first = { id: 'manual-1', updatedAt: 1, origin: { kind: 'manual' as const } };
    const cron = { id: 'cron', updatedAt: 2, origin: { kind: 'cron' as const, id: '   ' } };
    const second = { id: 'manual-2', updatedAt: 3 };
    expect(groupRunsByTask([first, cron, second]).ungrouped).toEqual([first, cron, second]);
  });
});

describe('countPendingReviewByTask', () => {
  const session = (id: string, kind: string, taskId?: string) => ({
    id,
    updatedAt: 1,
    origin: { kind, ...(taskId ? { id: taskId } : {}) },
  });

  it('folds records that share a cron or heartbeat task and leaves the rest', () => {
    const records = [
      { resultSessionId: 'run-1' },
      { resultSessionId: 'run-2' },
      { config: { pendingReview: { resultSessionId: 'run-3' } } },
      { resultSessionId: 'missing' },
      { resultSessionId: 'chat-1' },
    ];
    const sessionsById = {
      'run-1': session('run-1', 'cron', 'job-a'),
      'run-2': session('run-2', 'heartbeat', 'job-a'),
      'run-3': session('run-3', 'cron', 'job-b'),
      'chat-1': session('chat-1', 'manual', 'job-a'),
    };

    expect(countPendingReviewByTask(records, sessionsById)).toBe(4);
  });

  it('prefers resultSessionId over the pending-review session when both are set', () => {
    const records = [{
      resultSessionId: 'run-new',
      config: { pendingReview: { resultSessionId: 'run-old' } },
    }];
    const sessionsById = {
      'run-new': session('run-new', 'cron', 'job-new'),
      'run-old': session('run-old', 'cron', 'job-old'),
    };
    expect(countPendingReviewByTask(records, sessionsById)).toBe(1);
    expect(countPendingReviewByTask([
      { resultSessionId: 'run-new' },
      { resultSessionId: 'run-old' },
    ], sessionsById)).toBe(2);
  });
});

// N-CRON-RESTATE-HUMAN-WHEN-FU1: <cron_alert> 提取单一出口——完成系统通知与推送清洗
// 共用。这里钉它的提取规则；「推送正文等于它」的对接钉在 cronResultDelivery.test.ts。
describe('extractCronAlertText', () => {
  it('returns the trimmed inner text of a single alert, tags stripped', () => {
    expect(extractCronAlertText('巡检完成。<cron_alert>\n  生产服务器宕机  </cron_alert>'))
      .toBe('生产服务器宕机');
  });

  it('joins multiple alert blocks with newlines and drops blank ones', () => {
    expect(extractCronAlertText(
      '<cron_alert>冲突 A</cron_alert> 说明 <cron_alert> </cron_alert> 尾注 <cron_alert>冲突 B</cron_alert>',
    )).toBe('冲突 A\n冲突 B');
  });

  it('strips <cron_snapshot> blocks before matching: alerts inside a snapshot do not count', () => {
    expect(extractCronAlertText(
      '<cron_snapshot>state <cron_alert>快照里的不算</cron_alert></cron_snapshot><cron_alert>真告警</cron_alert>',
    )).toBe('真告警');
  });

  it('returns an empty string when there is no alert or the tag is empty', () => {
    expect(extractCronAlertText('普通正文，没有标记')).toBe('');
    expect(extractCronAlertText('<cron_snapshot>only-state</cron_snapshot>')).toBe('');
    expect(extractCronAlertText('<cron_alert></cron_alert>')).toBe('');
    expect(extractCronAlertText('<cron_alert>   </cron_alert>')).toBe('');
  });
});
