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
    },
  );

  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'qualifier rule: a limit stays a limit, and a day inside it is no conflict: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('Keep the qualifier of every date or day (before, by, on, after, no later than, tentatively)');
      expect(block).toContain('Add no qualifier the source does not have');
      expect(block).toContain('writing "by Friday" is an error');
      expect(block).toContain('Report a date conflict only when no date can satisfy both statements, or when a source contradicts itself');
      expect(block).toContain('a planned day that falls before a deadline agrees with that deadline');
      expect(block).toContain('a planned day agrees with "after X" as long as X can be done by then');
    },
  );

  it.each([MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'])(
    'absent information stays pending and real conflicts stay reported: %s',
    async (prompt) => {
      const block = await delivered(prompt);
      expect(block).toContain('Owners and deadlines the sources really do not give are still marked as pending, real conflicts are still reported');
      expect(block).toContain('when the sources do not say whether two events are the same one, say that instead of calling it a conflict or an inconsistency');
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
      expect(block).toContain('Shortening keeps it too: in parentheses, a heading or a one-line summary');
      expect(block).toContain('name the ones the source gives');
      expect(block).toContain('an owner\'s task goes in its own sentence');
      // 真跑出来的第五处：两个前置条件被说成“安排在周一和周二”，那是两个人待办的日子。
      expect(block).toContain('A prerequisite has a date only if the source gives it one; do not lend it the day of a related task');
    },
  );

  it('the deck skill reports the dates and prerequisites of a page in the words of that page', async () => {
    const report = lineOf(await delivered('/ppt make a deck'), '汇报里提到某一页的日期');
    expect(report).toContain('照那一页的原话');
    expect(report).toContain('日期带“前”“之后”“暂定”这类限定词的一起写');
    expect(report).toContain('放进括号或缩写成数字也不省');
    expect(report).toContain('前置条件只写页面上列为前置条件的那几个');
  });

  it('the deck skill describes pages from the text the merge script printed, not from memory', async () => {
    const pages = lineOf(await delivered('/ppt make a deck'), '合成脚本的输出末尾');
    expect(pages).toContain('`Text on each page`');
    expect(pages).toContain('封面算第 1 页，页标题用那里的');
    expect(pages).toContain('不另起标题');
    expect(pages).toContain('页面上没有的说法不写');
  });

  it('the minutes skill files event-relative timing under the deadline and marks only what is absent as pending', async () => {
    const block = await delivered(MINUTES);
    expect(lineOf(block, '| A1 |')).toContain('{来源写的时间，含“某事完成后”这类 / 待定（来源未定）}');
    const event = lineOf(block, '- 时间跟着一件事走的');
    expect(event).toContain('算来源写了时间，照原话写进“截止”');
    expect(event).toContain('不标待定，也不换算成来源没有的日期或时刻');
    expect(event).toContain('只缺具体时刻就只说缺具体时刻');
    expect(event).toContain('"讨论中""未解决问题""待补充"和回复里提到它也一样，不说成没有时间');
    const limit = lineOf(block, '- 日期带的限定词');
    expect(limit).toContain('照抄');
    expect(limit).toContain('没有哪一天能同时满足两处说法，或者来源自相矛盾，才写成冲突');
    // 真没写的照旧标待定，两处原有规则都还在。
    expect(lineOf(block, '- 来源没说的截止时间')).toContain('"待定（来源未定）"');
    expect(lineOf(block, '- 没说截止')).toBe('- 没说截止、也没说跟在哪件事后面的标 "待定（来源未定）"');
    expect(lineOf(block, '- 来源没点名的负责人')).toContain('"待指定"');
    expect(lineOf(block, '纪要末尾加一行')).toContain('跟着一件事走的时间不算没写');
    expect(lineOf(block, '纪要末尾加一行')).toContain('"讨论中""未解决问题"里没给的时间、没点名的跟进人也算');
    expect(lineOf(block, '纪要末尾加一行')).toContain('写着"待定""待指定""未指定"的格子都要列进来');
    // 真没写的截止和真冲突，回复里也要说，不能只留在文件里。
    expect(lineOf(block, '回复用用户的语言列出')).toMatch(/这一行的全部待定项，一件不少.*来源自相矛盾的地方也点明/);
    // 回复照搬文件里的截止：来源只说哪天做，不能说成“不晚于那天”。
    expect(lineOf(block, '回复里提到待办时间')).toContain('照搬"截止"一栏，不加来源没有的限定词');
  });

  it('the research skill checks the limit words of each date and compares two dates before calling them a conflict', async () => {
    const block = await delivered(RESEARCH);
    expect(lineOf(block, '6. 写成文件的 brief')).toContain('日期带的限定词（前、当天、之后、最晚、暂定）和它出自哪份材料也要对上');
    const compare = lineOf(block, '两处时间说法不同');
    expect(compare).toContain('先看有没有一天能同时满足');
    expect(compare).toContain('有就是一致，两处都照原话写，不列为冲突或待定');
    expect(compare).toContain('一处写“条件满足后再做”，另一处写了计划哪天做，而条件可以在那天之前满足');
    expect(compare).toContain('没有，或者同一份材料自相矛盾，才写成冲突');
    expect(compare).toContain('两件事是不是同一件，材料没写就写“材料没写明是不是同一件”');
    // 真跑出来的第四处：没写明是不是同一件，brief 的风险一栏却写“时点不一致”。
    expect(compare).toContain('标题和状态栏也不写成冲突，不写成“时点不一致”“以哪份为准”');
    expect(compare).toContain('这条只用于两处叫法不同的事');
    expect(compare).toContain('两处写的是同一个人做同一项工作，就是同一件事，没有哪一天能同时满足就写成冲突，两处原话都列出来');
    expect(compare).toContain('没有哪一天能同时满足两处时，才补一句“如果是同一件，日期对不上”');
    // 真没写的照旧算缺口。
    expect(lineOf(block, '7. 收尾回复')).toContain('只把真正没写的细节算作缺口');
  });

  it('the rules carry no concrete calendar date', async () => {
    for (const prompt of [MINUTES, RESEARCH, '/ppt make a deck']) {
      const block = await delivered(prompt);
      expect(block).toContain('Timing from the sources');
      const rules = [block.slice(block.indexOf('Timing from the sources')), lineOf(block, '- 时间跟着一件事走的'), lineOf(block, '- 日期带的限定词'), lineOf(block, '两处时间说法不同'), lineOf(block, '汇报里提到某一页的日期'), lineOf(block, '合成脚本的输出末尾')].join('\n');
      expect(rules).not.toMatch(/\d{4}-\d{2}-\d{2}|\d+\s*月\s*\d+\s*日|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d/);
    }
  });
});
