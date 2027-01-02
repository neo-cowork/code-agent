// 四个内置技能共用的“照材料写”原则（static-contract：只证明送到了模型手里）。
// 具体哪一句容易看错由主机算（sourceReadingNotes.test.ts），写反了由收尾核对拦（sourceFactReview.test.ts），
// 真模型照不照做由 Web 真跑证明。这里不再逐句锁措辞，只守住每条原则都在，而且总量不往上堆。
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
const WRITING_SKILLS = [MINUTES, RESEARCH, '/ppt make a deck', '/xlsx summarize sales.xlsx'];
const START = 'Working from source files:';
/** 这一段以前每轮加长一截，到过 4,200 多字，模型照样漏。要加新规则，先想想能不能由主机算。 */
const MAX_GUIDANCE_CHARS = 2_200;

async function delivered(prompt: string): Promise<string> {
  const resolved = resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS);
  expect(resolved?.skill.name).toBe(prompt.slice(1).split(' ')[0]);
  return (await buildSkillInvocationContext(resolved!, '/tmp/skill-work')).block;
}

function guidanceOf(block: string): string {
  expect(block.split(START)).toHaveLength(2);
  const text = block.slice(block.indexOf(START));
  return text.slice(0, text.indexOf('Quote both.') + 'Quote both.'.length);
}

const lineOf = (block: string, start: string): string => block.split('\n').find((line) => line.startsWith(start)) ?? '';

describe('writing from source files', () => {
  it.each(WRITING_SKILLS)('delivers the notes contract and every shared principle: %s', async (prompt) => {
    const guidance = guidanceOf(await delivered(prompt));
    // 要点怎么用
    expect(guidance).toMatch(/<source-notes>.*Before you save, check every sentence, table cell and slide.*then do the same for the reply/s);
    expect(guidance).toContain('Never copy or mention the list itself');
    // 归属、提议、没做完
    expect(guidance).toContain('belongs only to the event or task the source gives it to');
    expect(guidance).toContain('Proposed is not decided, and not done yet is not failed');
    expect(guidance).toContain('write "not assigned"');
    // 时间
    expect(guidance).toContain('Timing tied to an event ("after the check passes") is stated timing');
    expect(guidance).toContain('Keep the qualifier of every date (before, by, on, not until, tentatively), in short forms too');
    expect(guidance).toContain('is "on Friday", not "by Friday"');
    expect(guidance).toContain('only if the source gives that condition one');
    // 真缺的、真冲突的照样要报
    expect(guidance).toMatch(/really leave out is pending: an owner, a deadline, a task with no time, something postponed with no new date\. List each in the file and name each in the reply/);
    expect(guidance).toContain('Report a date conflict only when two statements about the same work fit no common date, or a source contradicts itself. Count weekdays from the date on the source first');
    expect(guidance).toContain('do not say whether they mean the same event, say just that; it is not a conflict');
  });

  it.each(WRITING_SKILLS)('stays short and carries no concrete calendar date: %s', async (prompt) => {
    const guidance = guidanceOf(await delivered(prompt));
    expect(guidance.length).toBeLessThanOrEqual(MAX_GUIDANCE_CHARS);
    expect(guidance).not.toMatch(/\b(?:January|February|March|April|June|July|August|September|October|November|December)\b|\d{4}-\d{2}-\d{2}|\d+\s*月\s*\d+\s*日/);
  });

  it('leaves a skill the user installed alone', async () => {
    const own = { ...ALL_BUILTIN_SKILLS.find((skill) => skill.name === 'meeting-summary')!, source: 'user' as const };
    const { block } = await buildSkillInvocationContext(resolveSkillInvocationFromSkills(MINUTES, [own])!, '/tmp/skill-work');
    expect(block).not.toContain(START);
  });

  it('the minutes template asks who decided, not who agreed, and keeps proposals out of the decisions', async () => {
    const block = await delivered(MINUTES);
    expect(block).toContain('{来源里拍板这件事的人；只有人提议、没人定的，还有条件没发生的“如果……就……”，都放到“讨论中” / 来源未点名}');
    expect(block).toContain('- 定下的：{谁定了什么；没有就删掉这一行}');
    expect(block).not.toContain('- 共识：');
    expect(block).not.toContain('明确同意这件事的人');
    expect(lineOf(block, '- 一个人表示同意')).toMatch(/只算同意他接的那句话，连同那句话里的条件.*没有人回应的，写"某人提出"，不写成已通过或共识/);
    expect(lineOf(block, '- 每个人只对来源交给他的那件事负责')).toContain('来源没点名谁跟进就写"未指定"');
  });

  it('the minutes skill files event-relative timing as a deadline and lists every cell left open', async () => {
    const block = await delivered(MINUTES);
    expect(lineOf(block, '- 时间跟着一件事走的')).toMatch(/照原话写进“截止”，不标待定.*签和寄分成两条待办，寄的“截止”写全/);
    expect(lineOf(block, '纪要末尾加一行')).toMatch(/一格一项，带上行号.*没给新日期的事，新日期也算一项，连同推迟的条件一起写/);
    expect(lineOf(block, '回复用用户的语言列出这一行的全部待定项')).toContain('一件不少');
    expect(lineOf(block, '回复里写待办就一条一行')).toMatch(/写 on Friday，不写 by Friday.*英文写 before，不写 by/);
  });

  it('the research skill keeps conditions, unfinished work and look-alike events straight', async () => {
    const line = lineOf(await delivered(RESEARCH), '每个条件单独写一行');
    expect(line).toContain('没给就写“材料没写完成日期”，不推算来不来得及，也不拿相关待办的日子来顶');
    expect(line).toContain('还没做的事，建议切片写怎么做完它，不写成查失败原因');
    expect(line).toContain('就写“材料没写明是不是同一件”，到此为止');
  });
});
