// 真跑出来的两处：英文纪要把“某天验证完再做”的待办截止标成来源未定；英文调研简报把“某日前”当成“某日当天”，误报日期冲突。
// 这里只证明规则送到了模型手里（static-contract），模型照不照做由 Web 真跑证明。
import { describe, expect, it } from 'vitest';
import type { ParsedSkill } from '../../../../src/shared/contract/agentSkill';
import { BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinSkillsData';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinFrontendSlides';
import {
  buildSkillInvocationContext,
  resolveSkillInvocationFromSkills,
} from '../../../../src/host/services/skills/skillInvocationResolver';

const ALL_BUILTIN_SKILLS: ParsedSkill[] = [...BUILTIN_SKILLS, ...FRONTEND_SLIDES_BUILTIN_SKILLS];
const MINUTES = '/meeting-summary turn transcript.txt into minutes.md';
const RESEARCH = '/research-brief-and-split split open questions into brief.md';

async function delivered(prompt: string): Promise<string> {
  const resolved = resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS);
  expect(resolved?.skill.name).toBe(prompt.slice(1).split(' ')[0]);
  return (await buildSkillInvocationContext(resolved!, '/tmp/skill-work')).block;
}

/** 技能正文里以某个开头起的那一行；找不到就是空串，断言会红。 */
const lineOf = (block: string, start: string): string => block.split('\n').find((line) => line.startsWith(start)) ?? '';

describe('timing and date limits taken from the sources', () => {
  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'event-relative rule: timing tied to an event is stated timing, in the file and in the reply: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('Timing from the sources, in the file and in the reply');
      expect(block).toMatch(/timing tied to an event \([^)]*\) is stated timing/);
      expect(block).toContain('Write it in the source\'s own terms, never as missing, and never as a date or clock time the source does not give');
      expect(block).toContain('if only the exact time is open, say only that');
      // 真跑出来的第十四处：贴结果的截止只写了“周二”，回复就丢了“验证完”。
      expect(block).toContain('When the source gives a day and an event together ("on Friday, once it is signed"), keep both wherever you give the time, in a table cell, a list or the reply');
    },
  );

  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'qualifier rule: a limit stays a limit, and a day inside it is no conflict: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('Keep the qualifier of every date or day (before, by, on, after, not until, no later than, tentatively)');
      // 真跑出来的第八处：“周四才能导完”在小结里写成了“周四前”。
      expect(block).toContain('"Not until the 8th" is the earliest day, never "by the 8th"');
      // 真跑出来的第十一处：页面写“某日前”，英文回复写成 by，把当天也算进去了；旧例子里写的就是 by。
      expect(block).toContain('"before the 8th" is a limit, not "on the 8th", and not "by the 8th" either, because that lets the 8th itself count');
      expect(block).toContain('write "by" or "no later than" only when the source includes the day');
      expect(block).toContain('Add no qualifier the source does not have');
      expect(block).toContain('writing "by Friday" is an error');
      expect(block).toContain('Report a date conflict only when no date can satisfy both statements, or when a source contradicts itself');
      expect(block).toContain('a planned day that falls before a deadline agrees with that deadline');
    },
  );

  // 真跑出来的第七处：旧例子叫模型判断“条件能不能在那天之前满足”，四份简报就把两个人待办的日子当成了条件的日子。
  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'a planned day that waits for a condition is conditional, without working out whether the condition will be met in time: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('is neither a conflict nor a promise: write both, and say it goes ahead that day only if X is done');
      expect(block).toContain('If the source gives X no completion date, say so and stop there; do not work out whether X will be done in time');
      expect(block).toContain('Only when the source itself puts X after that day is it a conflict');
      expect(block).not.toContain('as long as X can be done by then');
    },
  );

  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'absent information stays pending and real conflicts stay reported: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('Owners and deadlines the sources really do not give are still marked as pending');
      expect(block).toContain('Real conflicts are still reported');
      // 真跑出来的第九处：扩大试用“先往后推”没给新日期，两份纪要的待定行和回复都没列。
      expect(block).toContain('something postponed without a new date has a pending date too, listed with the condition for postponing it');
      expect(block).toContain('when the sources do not say whether two events are the same one, say that and stop there, without calling it a conflict or an inconsistency and without working out what would follow if they were the same');
    },
  );

  // 真跑出来的第十二处：简报拿“暂定哪天上线”当成发通知的日子，比出一个假冲突；另两份把条件扩到了材料没说的步骤。
  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'a date or a condition belongs only to the event the source ties it to: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('A date belongs only to the event the source gives it to');
      expect(block).toContain('Compare two dates only when both are dates of the same event; a condition without a date has no day to clash with');
      expect(block).toContain('it holds only for the step the source ties it to, and in risks, implications and next steps write that one step decides, gates or waits for another only where the source says so, quoting it and using its name for the step');
    },
  );

  // 真跑出来的第十三处：补样例的人被填成“旧表读不出来”的跟进人，待定项里就少了一条没人跟进；没表态的人被写成决策人。
  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'a task does not make its owner the follow-up owner of a related issue, and a speaker is not a decision maker: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('taking a task does not make someone the follow-up owner of a related open issue, and raising, proposing or discussing something does not make someone its decision maker or follow-up owner');
      expect(block).toContain('Keep the assignments the source does make; where it names nobody for that role, write "not assigned" in the table, the pending list and the reply');
    },
  );

  // 真跑出来的第六处：同一个人同一项工作，一处写某日前、一处写更晚的一天，被写成“没说是不是同一件，不算冲突”。
  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'two dates for the same work of the same person that no day satisfies are a conflict to report: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('That last case is only for events the sources name differently');
      expect(block).toContain('two statements about the same person doing the same work are about one task, and if no date fits both, that is a conflict you report, quoting both');
    },
  );

  // 真跑出来的第三处：演示稿页面写“某日前”，回复缩成“某人 12/8”，还把两个人的待办写成了两个前置条件。
  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'a shortened date keeps its limit, and prerequisites are the ones the source gives: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('Shortening keeps it too: in parentheses, a heading or a one-line summary write "Lee: before the 8th"');
      expect(block).toContain('name the ones the source gives');
      // 真跑出来的第五处：两个前置条件被说成“安排在周一和周二”，那是两个人待办的日子。只写“不要借”压不住，改成每个条件写自己的日期。
      expect(block).toContain('each with the completion date the source gives that condition itself, or "no completion date given"');
      expect(block).toContain('A related task is not the condition');
      expect(block).toContain('that day is never the date, limit or progress of the condition');
    },
  );

  it('the deck skill reports the dates and prerequisites of a page in the words of that page', async () => {
    const report = lineOf(await delivered('/ppt make a deck'), '汇报里提到某一页的日期');
    expect(report).toContain('照那一页的原话');
    expect(report).toContain('日期带“前”“之后”“暂定”这类限定词的一起写');
    expect(report).toContain('放进括号或缩写成数字也不省');
    expect(report).toContain('用英文汇报时“某日前”写 before，不写 by');
    expect(report).toContain('前置条件只写页面上列为前置条件的那几个');
  });

  it('the deck skill describes pages from the text the merge script printed, not from memory', async () => {
    const pages = lineOf(await delivered('/ppt make a deck'), '合成脚本的输出末尾');
    expect(pages).toContain('`Text on each page`');
    expect(pages).toContain('封面算第 1 页，页标题用那里的');
    expect(pages).toContain('不另起标题');
    expect(pages).toContain('页面上没有的说法不写');
  });

  // 真跑出来的第十处：第 3 页标题写成“某日前的两个前置条件”，丢了“暂定”，还把灰度日期变成了条件的期限。
  it('the deck skill keeps the limit words of a date in slide titles and builds no deadline out of a condition and a date', async () => {
    const title = lineOf(await delivered('/ppt make a deck'), '标题要写成结论句');
    expect(title).toContain('就把来源的限定词（暂定、某日前、之后）一起写上；写不下就不在标题里写日期');
    expect(title).toContain('条件和日期也不拼成来源没有的期限');
  });

  it('the deck skill has a title fixed and merged again when the merge script names it', async () => {
    const pages = lineOf(await delivered('/ppt make a deck'), '合成脚本的输出末尾');
    expect(pages).toContain('输出里有 `Title to fix on page` 开头的行');
    expect(pages).toContain('用同一条命令重新合成一次');
  });

  it('the minutes skill files event-relative timing under the deadline and marks only what is absent as pending', async () => {
    const block = await delivered(MINUTES);
    expect(lineOf(block, '| A1 |')).toContain('{来源写的时间，连同“某天前”“某天才能”“某事完成后”这类说法 / 待定（来源未定）}');
    const event = lineOf(block, '- 时间跟着一件事走的');
    expect(event).toContain('算来源写了时间，照原话写进“截止”');
    expect(event).toContain('不标待定，也不换算成来源没有的日期或时刻');
    expect(event).toContain('只缺具体时刻就只说缺具体时刻');
    expect(event).toContain('签和寄分成两条待办，寄的“截止”写全（"周五签完后"），不写成只有"周五"，回复也一样');
    expect(event).toContain('"讨论中""未解决问题""待补充"和回复里提到它也一样，不说成没有时间');
    const limit = lineOf(block, '- 日期带的限定词');
    expect(limit).toContain('照抄，TL;DR 和“截止”一栏也一样');
    expect(limit).toContain('“某天才能做完”是最早那天，写“某天才能完成”，不写成“某天前”');
    expect(limit).toContain('没有哪一天能同时满足两处说法，或者来源自相矛盾，才写成冲突');
    // 真没写的照旧标待定，两处原有规则都还在。
    expect(lineOf(block, '- 来源没说的截止时间')).toContain('"待定（来源未定）"');
    expect(lineOf(block, '- 没说截止')).toBe('- 没说截止、也没说跟在哪件事后面的标 "待定（来源未定）"');
    expect(lineOf(block, '- 来源没点名的负责人')).toContain('"待指定"');
    // 决策人、跟进人各看各的原话，不从待办的负责人推。
    expect(lineOf(block, '| 1 | ... |')).toContain('{来源里拍板或明确同意这件事的人，只提议的写“某人提出” / 来源未点名}');
    expect(lineOf(block, '| O1 |')).toContain('{来源点名由谁跟进这个问题的人 / 未指定}');
    const people = lineOf(block, '- 每个人只对来源交给他的那件事负责');
    expect(people).toContain('领了一项待办，不等于他就是相关问题或讨论事项的跟进人');
    expect(people).toContain('提到、提议、主持或讨论一件事，不等于他是决策人或跟进人');
    expect(people).toContain('来源没点名谁跟进就写"未指定"，末尾待定行和回复也列出来；来源明说由谁跟进的照写');
    expect(lineOf(block, '纪要末尾加一行')).toContain('跟着一件事走的时间不算没写');
    expect(lineOf(block, '纪要末尾加一行')).toContain('"讨论中""未解决问题"里没给的时间、没点名的跟进人也算');
    expect(lineOf(block, '纪要末尾加一行')).toContain('来源说推迟、往后放却没给新日期的事，不论写在哪一节，新日期也算，连同推迟的条件一起写');
    expect(lineOf(block, '纪要末尾加一行')).toContain('写着"待定""待指定""未指定"的格子都要列进来，一格一项，带上行号，一格不漏');
    // 真没写的截止和真冲突，回复里也要说，不能只留在文件里。
    expect(lineOf(block, '回复用用户的语言列出')).toMatch(/这一行的全部待定项，一件不少，跟进人未指定的每一项都点名是哪件事.*来源自相矛盾的地方也点明/);
    // 回复照搬文件里的截止：来源只说哪天做，不能说成“不晚于那天”。
    expect(lineOf(block, '回复里写待办就一条一行')).toContain('写事项、负责人和"截止"一栏的原文，不把两条并成一句，不加来源没有的限定词');
    expect(lineOf(block, '回复里写待办就一条一行')).toContain('来源说"某日前"，英文写 before，不写 by');
  });

  it('the research skill checks the limit words of each date and compares two dates before calling them a conflict', async () => {
    const block = await delivered(RESEARCH);
    expect(lineOf(block, '6. 写成文件的 brief')).toContain('日期带的限定词（前、当天、之后、最早、最晚、暂定）、它写的是哪件事、出自哪份材料也要对上');
    expect(lineOf(block, '6. 写成文件的 brief')).toContain('英文里“某日前”写 before，不写 by（by 把当天也算进去，材料写“最晚某日”“含当天”才用）');
    const compare = lineOf(block, '两处时间说法不同');
    expect(compare).toContain('先看两个日期写的是不是同一件事，不拿一件事的日期去比另一件事');
    expect(compare).toContain('是同一件事，再看有没有一天能同时满足');
    // 真跑出来的第十五处：产品含义写“兜底是否成立决定能不能开放试用”，相关待办写成“测试的前置工作”，材料都没这么说。
    expect(compare).toContain('条件不挪到别的步骤上用');
    expect(compare).toContain('先在材料里找到把甲和乙说在一起的那句话，照它写，乙用那句话里的叫法；找不到这样一句，就只写甲本身的情况，不说它影响哪一步，也不排先后');
    expect(compare).toContain('这些核对要求是给你用的，不抄进正文');
    expect(compare).toContain('有就是一致，两处都照原话写，不列为冲突或待定');
    expect(compare).toContain('一处写“条件满足后再做”，另一处写了计划哪天做，也不是冲突：两处照写，写明到那天条件满足了才做');
    expect(compare).toContain('每个条件单独写一行：条件的原话，加上材料给这个条件本身写的完成日期，没给就写“材料没写完成日期”，到此为止，不推算来不来得及');
    expect(compare).toContain('待办的日子只写在那项待办自己的行里，不说成条件的日期、期限或上限');
    expect(compare).not.toContain('而条件可以在那天之前满足');
    expect(compare).toContain('没有，或者同一份材料自相矛盾，才写成冲突');
    expect(compare).toContain('两件事是不是同一件，材料没写就写“材料没写明是不是同一件”');
    // 真跑出来的第四处：没写明是不是同一件，brief 的风险一栏却写“时点不一致”。
    expect(compare).toContain('到此为止，不推想“如果是同一件”会怎样；标题和状态栏也不写成冲突，不写成“日期对不上”“时点不一致”“以哪份为准”');
    expect(compare).toContain('这条只用于两处叫法不同的事');
    expect(compare).toContain('两处写的是同一个人做同一项工作，就是同一件事，没有哪一天能同时满足就写成冲突，两处原话都列出来');
    // 真没写的照旧算缺口。
    expect(lineOf(block, '7. 收尾回复')).toContain('只把真正没写的细节算作缺口');
  });

  it('the rules carry no concrete calendar date', async () => {
    for (const prompt of [MINUTES, RESEARCH, '/ppt make a deck']) {
      const block = await delivered(prompt);
      expect(block).toContain('Timing from the sources');
      const rules = [block.slice(block.indexOf('Timing from the sources')), lineOf(block, '- 时间跟着一件事走的'), lineOf(block, '- 日期带的限定词'), lineOf(block, '两处时间说法不同'), lineOf(block, '标题要写成结论句'), lineOf(block, '汇报里提到某一页的日期'), lineOf(block, '合成脚本的输出末尾')].join('\n');
      expect(rules).not.toMatch(/\d{4}-\d{2}-\d{2}|\d+\s*月\s*\d+\s*日|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d/);
    }
  });
});
