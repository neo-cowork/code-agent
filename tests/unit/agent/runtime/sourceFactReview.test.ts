// 收尾前拿要点核成品和回复。成品行、回复行都是真跑里写错的原句；快模型换成照原始回答的桩。
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../../src/shared/contract';
import type { SkillToolBoundary } from '../../../../src/shared/contract/agentSkill';
import { SOURCE_FACT_REVIEW } from '../../../../src/shared/constants';

const quickTask = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/model/quickModel', () => ({ quickTask }));

import { runSourceFactReview } from '../../../../src/host/agent/runtime/sourceFactReview';
import { applyDeliverableCloseGates, deliveryRepairReminder } from '../../../../src/host/agent/runtime/artifactRenderReview';

const TRANSCRIPT = `云桥项目试用讨论｜2026-12-11

[00:00:31] 林青：旧入口可以先留着。我周二按回退指引走一遍。
[00:00:43] 方舟：那周三只给试用团队开，原来全员开放的安排取消。我周三发通知和反馈表。
[00:00:56] 周然：如果旧表还有失败，就保留旧入口，扩大试用先往后推。
[00:01:04] 林青：同意。
`;
const WEEKLY = `# 云桥项目周报

- 测试组验证了 24 条导入流程中的 18 条，均通过。剩余 6 条待补测，其中 4 条涉及空字段。
- 灰度日期暂定 12 月 17 日，两个前置条件都满足后再发通知。
`;
const BUILTIN: SkillToolBoundary = { skillName: 'meeting-summary', source: 'builtin', allowedTools: ['Read', 'Write'] };

type Answer = (prompt: string, fact: string) => string | null;

/** 只有 weekly.md 一份材料时，列出来的只有“剩余 6 条待补测”这一件，就是甲。 */
const asksFailed = (prompt: string): boolean => prompt.includes('说其中哪一件已经失败');
const failed = (answer: string): Answer => (prompt) => (asksFailed(prompt) ? answer : '');
const NOT_SAID_TO_FAIL = '材料只说“剩余 6 条待补测”，没有说它失败或者有问题';

describe('source fact review', () => {
  let dir: string;
  const at = (name: string) => join(dir, name);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'source-fact-review-'));
    await writeFile(at('transcript.txt'), TRANSCRIPT);
    await writeFile(at('weekly.md'), WEEKLY);
    quickTask.mockReset();
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  function turn(sources: string[], output: string): Message[] {
    const call = (id: string, name: string, file: string): Message[] => [
      { id: `a-${id}`, role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id, name, arguments: { file_path: at(file) } }] },
      { id: `t-${id}`, role: 'tool', content: '', timestamp: 3, toolResults: [{ toolCallId: id, success: true, output: 'ok' }] },
    ];
    return [
      { id: 'u', role: 'user', content: '整理成文件', timestamp: Date.now() },
      ...sources.flatMap((file, index) => call(`r${index}`, 'Read', file)), ...call('w', 'Write', output),
    ];
  }

  /** 一次收尾核对。answer 按要点回答；没回答的一律“无 / 有”。 */
  async function review(options: {
    sources: string[]; output: string[]; reply?: string; answer: Answer; repairsUsed?: number; boundary?: SkillToolBoundary; earlier?: Message[];
  }) {
    const asked: string[] = [];
    await writeFile(at('out.md'), options.output.join('\n'));
    const ask = async (prompt: string) => {
      const fact = /<fact>\n([\s\S]*?)\n<\/fact>/.exec(prompt)?.[1] ?? '';
      asked.push(fact);
      return options.answer(prompt, fact);
    };
    const result = await runSourceFactReview({
      messages: [...turn(options.sources, 'out.md'), ...(options.earlier ?? [])], workingDirectory: dir, boundary: options.boundary ?? BUILTIN,
      deliverables: [at('out.md')], finalText: options.reply ?? 'Saved.', repairsUsed: options.repairsUsed ?? 0, ask,
    });
    return { result, asked };
  }

  /** 每一票里几件事的排法不同，所以按事情本身来答：{试用团队} 换成这一票里说到它的那件的代号。 */
  const naming = (prompt: string, answer: string): string => answer.replace(/\{(.+?)\}/g, (_, words: string) => (
    prompt.split('\n').find((row) => /^[甲乙丙丁戊己]：/.test(row) && row.includes(words))?.[0] ?? '没有'));


  describe('who agreed to what', () => {
    const OUTPUT = ['# Minutes', '| 1 | 周三只给试用团队开新版导入 | 方舟（林青表示同意） |', '- 林青：同意周然这一条；周二验证完把结果贴到试用清单里'];
    const asksAgreed = (prompt: string) => prompt.includes('下面每一行说林青同意的是其中哪一件？');

    it('sends back an agreement that was attached to the wrong decision, with the source line', async () => {
      const prompts: string[] = [];
      const { result } = await review({
        sources: ['transcript.txt'], output: OUTPUT,
        reply: 'One confirmed decision: the trial team only (Fang Zhou decided, Lin Qing agreed).',
        answer: (prompt) => { if (!asksAgreed(prompt)) return ''; prompts.push(prompt); return naming(prompt, 'F2 | 林青表示同意 | {只给试用团队开}\nF3 | 林青：同意 | {如果旧表还有失败}\nR4 | Lin Qing agreed | {只给试用团队开}'); },
      });
      expect(prompts[0]).toContain('甲：方舟：那周三只给试用团队开，原来全员开放的安排取消。我周三发通知和反馈表。\n乙：周然：如果旧表还有失败');
      // 没有人“同意”自己说的话，不列进去让快模型选。
      expect(prompts[0]).not.toContain('林青：旧入口可以先留着');
      expect(result?.files).toEqual([at('out.md')]);
      expect(result?.prompt).toContain('out.md 第 2 行“| 1 | 周三只给试用团队开新版导入 | 方舟（林青表示同意） |”：林青同意的不是“方舟：那周三只给试用团队开');
      expect(result?.prompt).toContain('回复 第 1 行“One confirmed decision');
      expect(result?.prompt).not.toContain('out.md 第 3 行');
      expect(result?.prompt).toContain('原材料 transcript.txt 第 6 行：林青 [00:01:04] 说的“同意”接的是上一句，周然 [00:00:56]');
      expect(result?.prompt).toContain('这次核对用户看不到，回复里不要提它');
    });

    // en/r38-meeting-control 第 48、54 行写的都对，只是多写了同一个人说的下半句，被说成写反，白退了两轮。
    it('does not tell the model which one is right, and leaves a line alone that also says something else', async () => {
      const prompts: string[] = [];
      const ask = async (answer: string) => (await review({
        sources: ['transcript.txt'], output: OUTPUT, answer: (prompt) => { if (!asksAgreed(prompt)) return ''; prompts.push(prompt); return naming(prompt, answer); },
      })).result;
      expect(await ask('F2 | 没说\nF3 | 林青：同意 | {如果旧表还有失败}')).toBeUndefined();
      expect(await ask('F2 | 林青表示同意 | 别的\nF3 | 林青：同意 | {只给试用团队开} 或 {如果旧表还有失败}')).toBeUndefined();
      expect(await ask('F2 | 林青表示同意 | {只给试用团队开}')).toBeDefined();
      expect(prompts[0]).not.toMatch(/<fact>|接的是上一句|不合/);
    });

    // zh/r35-meeting-2 第 49 行、zh/r35-meeting-3 第 52 行：没点林青的名，或者没说同意什么，都看不出写错没有。
    it('asks only about lines that name the person and say what was agreed to', async () => {
      const prompts: string[] = [];
      await review({
        sources: ['transcript.txt'], output: ['- 共识：周三只对试用团队开放。', '- 林青：同意。', '- 林青同意周三只给试用团队开。', '- Lin Qing: agreed.', '- Consensus: the trial team only.'],
        answer: (prompt) => { if (asksAgreed(prompt)) prompts.push(prompt); return ''; },
      });
      expect([...prompts[0].matchAll(/^([FR]\d+):/gm)].map((match) => match[1])).toEqual(['F3', 'F5']);
    });

    // en/r39-research-2 第 29 行写的是“the dates agree”，被当成林青同意了周然的另一句话，白退了两轮。
    it('does not read figures that agree as a person who agreed, and wants the words that say so', async () => {
      const figures = '- Zhou Ran completes six samples on Monday; both sources are about that work and the dates agree, so this is not a conflict.';
      const person = '- The trial team only: Fang Zhou decided it on Wednesday and Lin Qing agreed.';
      const prompts: string[] = [];
      const ask = async (output: string[], answer: string) => (await review({
        sources: ['transcript.txt'], output, answer: (prompt) => { if (!asksAgreed(prompt)) return ''; prompts.push(prompt); return naming(prompt, answer); },
      })).result;
      expect(await ask([figures, '- Monday agrees with the weekly report, and the two agree on the owner.'], 'F1 | the dates agree | {只给试用团队开}')).toBeUndefined();
      expect(prompts).toEqual([]);
      expect(await ask([figures, person], 'F2 | Lin Qing agreed | {只给试用团队开}')).toBeDefined();
      expect(prompts[0]).not.toContain('F1:');
      expect(await ask([person], 'F1 | Lin Qing accepted the scope | {只给试用团队开}')).toBeUndefined();
      expect(await ask([person], 'F1 | Fang Zhou decided it | {只给试用团队开}')).toBeUndefined();
      expect(await ask([person], 'F1 | {只给试用团队开}')).toBeUndefined();
      expect(await ask([person], 'Lin Qing agreed | {只给试用团队开}')).toBeDefined();
    });

    // 同一个问题原样问两遍，快模型两次会答一样的话（zh/r39-research-2 第 36 行写的是对的，两遍都答成同一件别的事）。
    it('lists the matters in another order for each vote, and counts only votes that name the same one', async () => {
      const votes = async (...answers: string[]) => {
        const prompts: string[] = [];
        const { result } = await review({
          sources: ['transcript.txt'], output: ['- 林青同意了会上说的那件事，详见原文'],
          answer: (prompt) => { if (!asksAgreed(prompt)) return ''; prompts.push(prompt); return naming(prompt, `F1 | 林青同意 | ${answers[prompts.length - 1]}`); },
        });
        return { sentBack: result !== undefined, orders: prompts.map((prompt) => [...prompt.matchAll(/^[甲乙丙丁戊己]：(.{4})/gm)].map((match) => match[1])) };
      };
      await writeFile(at('transcript.txt'), TRANSCRIPT.replace('[00:00:43]', '[00:00:37] 周然：样例我周一补齐。\n[00:00:43]'));
      const [samples, trial, plan] = ['{样例我周一补齐}', '{只给试用团队开}', '{如果旧表还有失败}'];
      const same = await votes(trial, trial);
      expect(same.sentBack).toBe(true);
      expect(same.orders).toHaveLength(2);
      expect(same.orders[1]).toEqual([...same.orders[0]].reverse());
      expect(await votes('甲', '甲', plan)).toMatchObject({ sentBack: false });
      const third = await votes(samples, trial, trial);
      expect(third.sentBack).toBe(true);
      expect(new Set(third.orders.map((order) => order.join())).size).toBe(3);
      expect((await votes(samples, trial, plan)).sentBack).toBe(false);
    });

    // en/r35-meeting-2：快模型答对了，行号却写成 1、2、3，或者把行首的序号一起抄上。
    it.each([
      ['numbers the lines', '1 | 林青表示同意 | {只给试用团队开}\n2 | 林青：同意 | {如果旧表还有失败}'],
      ['copies the start of the line along with the id', 'F2: | 1 | 林青表示同意 | {只给试用团队开}\nF3: - 林青 | 林青：同意 | {如果旧表还有失败}'],
      ['copies a whole table row', 'F2 | 周三只给试用团队开新版导入 | 方舟（林青表示同意） | {只给试用团队开}'],
    ])('reads an answer that %s', async (_, answer) => {
      const { result } = await review({ sources: ['transcript.txt'], output: OUTPUT, answer: (prompt) => (asksAgreed(prompt) ? naming(prompt, answer) : '') });
      expect(result?.prompt).toContain('out.md 第 2 行');
      expect(result?.prompt).not.toContain('out.md 第 3 行');
    });

    it('lists only the last few things said before a late agreement', async () => {
      const turns = Array.from({ length: 9 }, (_, index) => `[00:00:${10 + index}] 周然：第 ${index + 1} 件事先这样排。`);
      await writeFile(at('transcript.txt'), `周会｜2026-12-11\n\n${turns.join('\n')}\n[00:00:30] 林青：同意。\n`);
      const prompts: string[] = [];
      await review({ sources: ['transcript.txt'], output: ['- 林青同意第 9 件事先这样排'], answer: (prompt) => { prompts.push(prompt); return ''; } });
      expect(prompts[0]).toContain('甲：周然：第 4 件事');
      expect(prompts[0]).toContain('己：周然：第 9 件事');
      expect(prompts[0]).not.toContain('第 3 件事');
    });
  });

  // zh/r40-meeting-2 第 11、25、50 行：会上说“我周一补齐”，纪要写成“周一前（2026-12-14 前）”。
  describe('a day given exactly, written as a deadline before it', () => {
    async function asked(output: string[], answer = '', options: { sources?: string[]; reply?: string } = {}) {
      const prompts: string[] = [];
      const { result } = await review({
        sources: options.sources ?? ['transcript.txt'], output, reply: options.reply,
        answer: (prompt) => { if (!prompt.includes('以前的期限')) return ''; prompts.push(prompt); return naming(prompt, answer); },
      });
      return { result, prompts, lines: [...(prompts[0] ?? '').matchAll(/^([FR]\d+):/gm)].map((match) => match[1]) };
    }

    it('is sent back in the file and in a reply written in another language', async () => {
      const { result, prompts, lines } = await asked(
        ['| A1 | 按回退指引走一遍 | 林青 | 周二前（2026-12-15 前） |', '周三前分头推进：林青周二走回退指引。', '| A2 | 发通知 | 方舟 | 周三（2026-12-16） |'],
        'F1 | {按回退指引走一遍}\nR4 | {按回退指引走一遍}', { reply: 'Lin Qing walks the guide before Tuesday.' },
      );
      expect(lines).toEqual(['F1', 'R4']);
      expect(prompts[0]).toContain('甲：林青：我周二按回退指引走一遍\n乙：方舟：那周三只给试用团队开\n丙：方舟：我周三发通知和反馈表\n');
      expect(result?.prompt).toContain('out.md 第 1 行“| A1 | 按回退指引走一遍 | 林青 | 周二前（2026-12-15 前） |”：材料写的就是“周二”那天，这里写成了那天以前');
      expect(result?.prompt).toContain('回复 第 1 行');
      expect(result?.prompt).toContain('原材料 transcript.txt 第 3 行：林青 [00:00:31] 说的是“我周二按回退指引走一遍”，日子就是“周二”那天，没有“前”');
    });

    it('is not seen in a sentence that only says several things happen before that day', async () => {
      const summary = ['周三前分头推进：林青周二走回退指引，方舟周三发通知。'];
      const { result, lines } = await asked(summary, 'F1 | {按回退指引走一遍} {我周三发通知}');
      expect(lines).toEqual(['F1']);
      expect(result).toBeUndefined();
      expect((await asked(summary, 'F1 | 别的')).result).toBeUndefined();
      expect((await asked(summary, 'F1 | {我周三发通知}')).result).toBeDefined();
    });

    it.each([
      '周三（2026-12-16）发通知', '周三前置条件要先齐', '通知在周三，会前一天发样例', 'Fang Zhou sends the notice on Wednesday.', "Ready before Wednesday's notice goes out.", 'Everything is done by month-end.',
    ])('is not asked about “%s”', async (line) => {
      expect((await asked([line])).lines).toEqual([]);
    });

    it('is not asked about when one of the sources does put a limit on that day', async () => {
      await writeFile(at('weekly.md'), `${WEEKLY}- 林青在 12 月 15 日前复核回退指引。\n`);
      expect((await asked(['林青周二前（12 月 15 日前）复核回退指引'], '', { sources: ['transcript.txt', 'weekly.md'] })).lines).toEqual([]);
      expect((await asked(['林青周二前（12 月 15 日前）复核回退指引'])).lines).toEqual(['F1']);
    });
  });

  // en/r35-ppt-1、r35-ppt-3、r45-ppt-3 第 2 页和回复：“剩余 6 条待补测”写成了 pending retest。
  it('sends back untested items written as a retest, and leaves a retest after a fix alone', async () => {
    const { result } = await review({ sources: ['weekly.md'], answer: () => '', output: [
      '- 6 flows still pending retest: 4 involve empty fields', '- 剩余 6 条尚未复测', '- The six re-tests have no owner yet.',
      '- 6 flows are not yet tested', '- If any of the 6 flows fails, fix it and retest.', '- Retest the two old tables that could not be read.', '6. Retest plan: not in the source',
    ], reply: '6 flows pending retest.' });
    const rows = (result?.prompt ?? '').split('\n').filter((row) => /^\d+\. /.test(row));
    expect(rows).toEqual([
      expect.stringMatching(/out\.md 第 1 行.*：“retest”是测过了再测一遍，材料说的是还没测。$/),
      expect.stringMatching(/out\.md 第 2 行.*：“复测”是测过了再测一遍/),
      expect.stringMatching(/out\.md 第 3 行.*：“re-tests”是测过了再测一遍/),
      expect.stringMatching(/回复 第 1 行.*：“retest”是测过了再测一遍/),
    ]);
  });

  it('does not judge a retest when the source itself speaks of one', async () => {
    await writeFile(at('weekly.md'), WEEKLY.replace('剩余 6 条待补测', '剩余 6 条待测试，上次没过的 2 条要复测'));
    const { result } = await review({ sources: ['weekly.md'], answer: () => '', output: ['- 6 flows pending retest'] });
    expect(result).toBeUndefined();
  });

  // en/r45-meeting-2 第 41 行；r33 以前的纪要多是这样填的，待定行和回复也就少了这一项。
  describe('a follow-up owner nobody named', () => {
    const table = (...rows: string[]) => ['## 未解决问题 / 风险', '| # | 问题 | 涉及方 | 跟进人 |', '|---|------|--------|--------|', ...rows, '', '| # | 事项 | 谁在跟 |', '|---|---|---|', '| D1 | 旧入口 | 周然 |', '', '| 任务 | 跟进人 |', '|---|---|', '| 补齐六份样例 | 周然 |'];
    const PROBLEM = '| O1 | 截至开会仍有两份旧表没读出来 | 周然 |';
    const named = async (output: string[], talk?: string) => {
      if (talk) await writeFile(at('transcript.txt'), talk);
      const { result } = await review({ sources: ['transcript.txt'], output, answer: () => '' });
      return (result?.prompt ?? '').split('\n').filter((row) => row.includes('没有说要跟进'));
    };
    const OPEN = TRANSCRIPT.replace('林青：旧入口', '林青：昨天还有两份旧表没读出来。旧入口');

    it('is sent back without asking the model, and a cell that says nobody is left alone', async () => {
      expect(await named(table(`${PROBLEM} 周然（补样例） |`, `${PROBLEM} 未指定 |`, `${PROBLEM} — |`), OPEN)).toEqual([
        expect.stringMatching(/out\.md 第 4 行.*：材料里“周然（补样例）”没有说要跟进这件事。$/),
      ]);
      expect(await named(table(`${PROBLEM} Zhou Ran |`, `${PROBLEM} not assigned |`))).toHaveLength(1);
    });

    it('is told apart from the person who did take it on, and is not looked for when the source has no open problem', async () => {
      expect(await named(table(`${PROBLEM} 周然 |`, `${PROBLEM} 方舟（“这个问题我来跟”） |`, `${PROBLEM} Fang Zhou |`), `${OPEN}[00:01:20] 方舟：旧表这个问题我来跟。\n`))
        .toEqual([expect.stringContaining('材料里“周然”没有说要跟进这件事')]);
      expect(await named(table(`${PROBLEM} 周然 |`), TRANSCRIPT)).toEqual([]);
    });
  });

  // zh/r43-meeting-control 第 28、29 行；同类的错更早出过三次（en/r4-research、zh/r9-research、en/r12-research）。
  describe('a weekday and a date that do not belong together', () => {
    const found = async (output: string[], reply = 'Saved.', sources = ['transcript.txt']) => {
      const { result } = await review({ sources, output, reply, answer: () => '' });
      return { rows: (result?.prompt ?? '').split('\n').filter((row) => / 是周.，不是/.test(row)), prompt: result?.prompt ?? '' };
    };

    it('is sent back with the right date, in the file and in the reply, without asking the model', async () => {
      const { rows, prompt } = await found(
        ['| A1 | 按回退指引走一遍 | 林青 | 周二（2026-12-16） |', '| A2 | 发通知 | 方舟 | 周三（2026-12-16） |', '- 灰度 12 月 17 日（周三）开放', '- 样例周一才能补齐（最早 12-15）'],
        'Lin Qing walks the guide on Tue, Dec 16; the notice goes out Wednesday (2026-12-16).',
      );
      expect(rows).toEqual([
        expect.stringContaining('out.md 第 1 行“| A1 | 按回退指引走一遍 | 林青 | 周二（2026-12-16） |”：2026-12-16 是周三，不是“周二”；按材料日期算，“周二”是 2026-12-15。'),
        expect.stringMatching(/out\.md 第 3 行.*：12 月 17 日 是周四，不是“周三”；按材料日期算，“周三”是 2026-12-16。/),
        expect.stringMatching(/out\.md 第 4 行.*：12-15 是周二，不是“周一”；按材料日期算，“周一”是 2026-12-14。/),
        expect.stringMatching(/回复 第 1 行.*：Dec 16 是周三，不是“Tue”；按材料日期算，“Tue”是 2026-12-15。/),
      ]);
      expect(prompt).toContain('原材料 transcript.txt 第 1 行：材料的日期是 2026-12-11（周五）。');
    });

    it.each([
      '周二（会议日 2026-12-11 为周五，即 2026-12-15）', '2026-12-11 (Mon = 12-14, Tue = 12-15, Wed = 12-16)', '12-14 = Monday, 12-15 = Tuesday, 12-16 = Wednesday',
      'Mon 2026-12-14 – Fri 2026-12-18 (Monday 12-14, Tuesday 12-15)', '周一至周五（2026-12-14 至 2026-12-18）', '通知定在周三，12 月 17 日灰度暂定开放', '周三 10-12 点走一遍', '周一、周二为相对会议日（2026-12-11）推算',
      '会议时间：2026-12-11 周五',
      // en/r46-research-control 第 3 行和回复：一路连着写，拿 Tue 去配了后面的 12-16，白退两轮。
      'Weekday mapping: 12-15 Tue, 12-16 Wed, 12-17 Thu, 12-21 Mon, 12-22 Tue.', '12-15 周二 12-16 周三 12-17 周四', 'Friday, 12-15 Tue, 12-16 Wed', 'Tue, 2026-12-15 Wed, 2026-12-16',
      '周二 | 12-15 | 周三 | 12-16', '周三/周四（12-17）', 'Wed/Thu (12-17)', '周三/周四（12-16）', 'Wed/Thu (12-16)', '周一至周五（12-18）', '12-14、12-18（周一，周五）', '会议 2026-12-11 周一补齐样例', '周二 周三 12-16 12-17',
    ])('is not seen in “%s”', async (line) => {
      expect((await found([line])).rows).toEqual([]);
    });

    it('is still seen when every day in the run is one day off', async () => {
      const { rows } = await found(['Tue 12-16, Wed 12-17, Thu 12-18', '12-16 周二、12-17 周三', 'Mon 12-14, Tue 12-16, Wed']);
      expect(rows).toEqual([
        expect.stringMatching(/第 1 行.*：12-16 是周三，不是“Tue”/), expect.stringMatching(/第 2 行.*：12-16 是周三，不是“周二”/), expect.stringMatching(/第 3 行.*：12-16 是周三，不是“Tue”/),
      ]);
    });

    it('is not held against a line that copies the pair the way the source has it', async () => {
      await writeFile(at('weekly.md'), '# 云桥项目周报 2026-12-11\n\n- 通知定在 12 月 17 日（周三）发。\n');
      expect((await found(['- 通知 12 月 17 日（周三）发'], undefined, ['weekly.md'])).rows).toEqual([]);
      expect((await found(['- 通知 12 月 18 日（周三）发'], undefined, ['weekly.md'])).rows).toHaveLength(1);
    });
  });

  describe('untested items reported as failures', () => {
    const SLICE = 'Suggested slice: Find the root cause of the 6 remaining flows.';
    const close = (output: string[], answer: string, prompts: string[] = [], sources = ['weekly.md', 'transcript.txt'], reply?: string) => review({
      sources, output, reply, answer: (prompt) => { if (!asksFailed(prompt)) return ''; prompts.push(prompt); return naming(prompt, answer); },
    });

    // en/r35-research-1 第 26、30 行和回复第 3 行。三票里有两票说“没有”，所以条数直接挂着失败的不靠快模型。
    it('are sent back without asking when the count itself is called a failure, in the file and in the reply', async () => {
      const prompts: string[] = [];
      const { result } = await close([
        '- The 6 failures are only grouped (4 empty-field / 2 old-version attachments); the per-item cause is not listed.',
        'Suggested slice: Reproduce the 6 failures one by one and split the root cause.',
        '- 等样例补齐后复跑 6 条失败用例。', '- 剩余六条没通过的导入流程，具体卡在哪几类数据上？',
      ], '', prompts, undefined, '1. **Import** — Open. Gaps: the 6 failures are only grouped.');
      expect(result?.prompt.split(NOT_SAID_TO_FAIL)).toHaveLength(6);
      expect(result?.prompt).toContain('“剩余 6 条待补测”是还没做');
      expect(prompts).toEqual([]);
    });

    it('are left alone where the line says the source does not call them failures, or only says what to do if they fail', async () => {
      const { result } = await close([
        '- 状态：待补测。材料没说这 6 条失败或有问题。', '- Not yet tested. The material does not say these 6 failed.', '- If 6 failures show up, stop the trial.',
        '- 超过 6 条失败就停。', '- Stop after more than 6 failures.', '- Aim for 0 failures on the 6 flows.', '- 16 failures were seen elsewhere.',
      ], '');
      expect(result).toBeUndefined();
    });

    it('are asked about, not decided, when another source reports a failure with the same count', async () => {
      await writeFile(at('transcript.txt'), TRANSCRIPT.replace('林青：旧入口', '林青：昨天有 6 份旧表导入失败。旧入口'));
      const prompts: string[] = [];
      expect((await close(['- The 6 failures are from old files.'], 'F1 | 6 failures | {导入失败}', prompts)).result).toBeUndefined();
      expect(prompts[0]).toContain('F1: - The 6 failures');
    });

    it('are asked about when worded in another way, and sent back with what the source says', async () => {
      await writeFile(at('transcript.txt'), TRANSCRIPT.replace('林青：旧入口', '林青：昨天还有两份旧表没读出来。旧入口'));
      const prompts: string[] = [];
      const { result } = await close([SLICE], 'F1 | root cause of the 6 | {待补测}', prompts);
      expect(result?.prompt).toContain('Find the root cause of the 6');
      expect(result?.prompt).toContain(NOT_SAID_TO_FAIL);
      // 真没读出来的那两份、“如果还有失败”那句也并排列着，由快模型认这一行说的是哪一件。
      expect(prompts[0]).toMatch(/^甲：剩余 6 条待补测\n乙：昨天还有两份旧表没读出来\n丙：如果旧表还有失败/m);
      expect(prompts[0]).not.toMatch(/<fact>|不合/);
      expect((await close([SLICE], 'F1 | root cause of the 6 | {没读出来}')).result).toBeUndefined();
      expect((await close([SLICE], 'F1 | root cause of the 6 | 没有')).result).toBeUndefined();
    });

    // en/r35-research-3 第 13 行：标题写“旧表导入失败”和“剩下的 6 条”，说的是两件事。真跑 en/r46-research-2 第 29 行：说的是六份样例和“遇到失败的同事”，被拿去和“6 条待补测”比，白退一轮。
    it('leaves a line alone unless the words that say so are in it', async () => {
      const line = '- The rollback path decides whether colleagues who hit failures can still import; the six samples target the case that remains.';
      expect((await close([SLICE], 'F1 | one by one | {待补测}')).result).toBeUndefined();
      const prompts: string[] = [];
      await close([line, '- Run the six samples through the importer; classify failures.', '- **Legacy import failures** — 6 tests remain.', '- 6 条能否全部通过？失败面有多大？', '- 旧版本导入失败样例补齐 + 剩余 6 条补测'], '', prompts);
      expect(prompts).toEqual([]);
      expect((await close([SLICE], 'F1 | the 6 flows failed | {待补测}')).result).toBeUndefined();
    });
  });

  // en/r35-research-2 第 25 行：补测时记下通过还是失败，没有说它已经失败。
  it('does not ask about a line that only says to record pass or fail', async () => {
    const prompts: string[] = [];
    await review({
      sources: ['weekly.md'], output: ['- Re-run the 6 flows and record pass/fail per scenario.', '- 6 条补测完，逐条记下通过或失败。', '- Find out why the 6 would not import, root cause included; record pass/fail.'],
      answer: (prompt) => { if (asksFailed(prompt)) prompts.push(prompt); return ''; },
    });
    expect([...prompts[0].matchAll(/^(F\d+):/gm)].map((match) => match[1])).toEqual(['F3']);
  });

  it('reports a line once two of up to three answers name it, and asks a third time only when the first two differ or one is lost', async () => {
    const rounds = async (...answers: Array<string | null>) => {
      let round = 0;
      const { result } = await review({
        sources: ['weekly.md'], output: ['errors in the 6', 'root cause of the 6'],
        answer: (prompt) => (asksFailed(prompt) ? answers[(round += 1) - 1] ?? null : ''),
      });
      return { lines: [...(result?.prompt.matchAll(/out\.md (第 \d+ 行)/g) ?? [])].map((match) => match[1]), asked: round };
    };
    const [one, both] = ['F1 | errors | 甲\nF2 | root cause | 没有', 'F1 | errors | 甲\nF2 | root cause | 甲'];
    expect(await rounds(both, both)).toEqual({ lines: ['第 1 行', '第 2 行'], asked: 2 });
    expect(await rounds(both, one, one)).toEqual({ lines: ['第 1 行'], asked: 3 });
    expect(await rounds(one, 'F1 | errors | 没有', 'F1 | errors | 没有')).toEqual({ lines: [], asked: 3 });
    expect(await rounds(one, null, one)).toEqual({ lines: ['第 1 行'], asked: 3 });
    expect(await rounds(null, null)).toEqual({ lines: [], asked: 2 });
  });

  it('shows the model only the lines that could be wrong about a fact, and asks nothing when there are none', async () => {
    const prompts: string[] = [];
    const answer: Answer = (prompt) => { prompts.push(prompt); return ''; };
    await review({ sources: ['weekly.md'], output: ['# Brief', 'Owner: none named', 'The 6 flows failed.'], answer });
    const shown = prompts.filter(asksFailed);
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain('F3: The 6 flows failed.');
    expect(shown[0]).not.toContain('Owner: none named');
    expect((await review({ sources: ['weekly.md'], output: ['# Brief', 'Owner: none named'], answer })).asked).toEqual([]);
  });

  // en/r35-meeting-3 第 54 行：“Consensus: Keep the old entry”，同一份的第 37 行又照实写了没有人表态。
  it('sends back a proposal nobody answered that is called a consensus, but not a line that says nobody answered', async () => {
    const prompts: string[] = [];
    const { result } = await review({
      sources: ['transcript.txt'],
      output: ['- Consensus: Keep the old entry.', '- Lin Qing proposed keeping the old entry; it is not a decision or consensus.', '- If old spreadsheets still fail, keep the old entry (Lin Qing agreed).'],
      answer: (prompt) => { if (!prompt.includes('说成已经有人同意、通过或者定下来了')) return ''; prompts.push(prompt); return naming(prompt, 'F1 | {旧入口可以先留着}\nF2 | 没有\nF3 | {如果旧表还有失败}'); },
    });
    // 真定下来的那件也列出来，不然快模型只能往提议上选。
    expect(prompts[0]).toContain('甲：旧入口可以先留着\n乙：方舟：那周三只给试用团队开，原来全员开放的安排取消。我周三发通知和反馈表。\n丙：周然：如果旧表还有失败，就保留旧入口，扩大试用先往后推。\n');
    expect(result?.prompt).toContain('out.md 第 1 行“- Consensus: Keep the old entry.”：只是有人提出来，没有人表态，这里说成已经同意或者定了');
    expect(result?.prompt).not.toMatch(/out\.md 第 [23] 行/);
    // 说的是别的事、一个词都不相同的行不拿去问：en/r38-meeting-2 第 47 行写的是对的，离线重放时被选成了提议。
    prompts.length = 0;
    await review({
      sources: ['transcript.txt'], output: ['- 定下的：方舟拍板周三只给试用团队开。'],
      answer: (prompt) => { if (prompt.includes('说成已经有人同意、通过或者定下来了')) prompts.push(prompt); return ''; },
    });
    expect(prompts).toEqual([]);
  });

  it('does not check section titles and column names as statements', async () => {
    const prompts: string[] = [];
    await review({
      sources: ['transcript.txt'], output: ['## Decisions agreed in the meeting', '| # | Decision | Agreed by (Lin Qing or Fang Zhou) |', '|---|---|---|', '| 1 | Trial team only | Fang Zhou, Lin Qing agreed |'],
      answer: (prompt) => { prompts.push(prompt); return ''; },
    });
    const perFact = prompts.filter((prompt) => /^F\d+:/m.test(prompt));
    expect(perFact.length).toBeGreaterThan(0);
    for (const prompt of perFact) expect([...prompt.matchAll(/^(F\d+):/gm)].map((match) => match[1])).toEqual(['F4']);
  });

  // 和 en/r35-meeting-3 第 20 行同一类，只是行里没有 accepted 这类词。
  describe('a bare proposal listed as a decision', () => {
    const TABLE = ['| # | 决策内容 | 决策人 |', '|---|---|---|'];
    const PROPOSED = '| 2 | 旧入口可以先留着 | 林青提出 |';
    async function decided(output: string[], answer = '') {
      const prompts: string[] = [];
      const asksMatter = (prompt: string) => prompt.includes('下面每一行讲的是其中哪一件？');
      const { result } = await review({
        sources: ['transcript.txt'], output,
        answer: (prompt) => { prompts.push(prompt); return asksMatter(prompt) ? naming(prompt, answer) : ''; },
      });
      return { result, shown: prompts.filter(asksMatter), others: prompts.filter((prompt) => !asksMatter(prompt)) };
    }

    it('is sent back, and the section titles and the discussion rows are left alone', async () => {
      const { result, shown, others } = await decided(['## 已达成（来源明确说定了的）', ...TABLE, PROPOSED, '## 讨论中', PROPOSED], 'F4 | {旧入口可以先留着}');
      expect(shown[0]).toContain('F4: 旧入口可以先留着 | 林青提出 |');
      for (const absent of ['F1:', 'F2:', 'F3:', 'F5:', 'F6:']) expect(shown[0]).not.toContain(absent);
      expect(others.join('\n')).not.toContain('F1:');
      expect(result?.prompt).toContain(`out.md 第 4 行“${PROPOSED}”：只是有人提出来，没有人表态，写在这一节等于说它已经定了`);
    });

    // zh/r34-meeting-1 第 20 行：先说“它没有定下来”再问，快模型两次都把照抄的提议答成“不是”。
    it('is told apart from the conditional plan somebody did agree to, without saying what was settled', async () => {
      const agreed = '| 3 | 如果旧表还有失败，就保留旧入口 | 周然提出，林青同意 |';
      const { result, shown } = await decided(['## 已达成', ...TABLE, PROPOSED, agreed], 'F4 | {旧入口可以先留着}\nF5 | {如果旧表还有失败}');
      expect(shown[0]).toContain('甲：旧入口可以先留着\n乙：方舟：那周三只给试用团队开');
      expect(shown[0]).toContain('\n丙：周然：如果旧表还有失败，就保留旧入口，扩大试用先往后推。\n');
      expect(shown[0]).not.toMatch(/没有定|没有人表态|不是决定/);
      expect(result?.prompt).toContain('第 4 行');
      expect(result?.prompt).not.toContain('第 5 行');
      expect((await decided(['## 已达成', ...TABLE, agreed], '{如果旧表还有失败}')).result).toBeUndefined();
      expect((await decided(['## 已达成', ...TABLE, PROPOSED], '{旧入口可以先留着}')).result?.prompt).toContain('第 4 行');
    });

    // en/r37-meeting-2 第 19 行写的是对的，被当成“把旧入口写成了决定”，白退了一轮。
    it('is not looked for in a decision about something else', async () => {
      const right = '| 1 | 周三只给试用团队开放，取消原全员开放安排 | 方舟 | 周三试用范围 |';
      expect((await decided(['## 已达成（来源明确说定了的）', ...TABLE, right], 'F4 | {旧入口可以先留着}')).shown).toEqual([]);
      expect((await decided(['## 已达成', ...TABLE, right, PROPOSED])).shown[0]).not.toContain('F4:');
    });

    it('is looked for in a table written in another language, where no word is shared', async () => {
      const { result, shown } = await decided(['## Decisions', '| # | Decision | By |', '|---|---|---|', '| 2 | Keep the old entry for now | Lin Qing (林青) |'], 'F4 | {旧入口可以先留着}');
      expect(shown).toHaveLength(2);
      expect(shown[0]).not.toContain('F2:');
      expect(result?.files).toEqual([at('out.md')]);
    });

    it.each(['## 待决定', '## 未决定的事', '## Pending decisions', '## Decisions still open'])('is fine under “%s”', async (heading) => {
      expect((await decided([heading, '- 旧入口可以先留着（林青提出）'], 'F2 | {旧入口可以先留着}')).shown).toEqual([]);
    });
  });

  // zh/r35-research-3 的第 69、72 行，和同一份材料写对了的 zh/r35-research-2。
  it('sends back a condition from one source that was put on the look-alike event of the other', async () => {
    const merged = '- 发通知：方舟计划周三（12-16）发通知和反馈表；周报要求两个前置条件都满足后再发，即到 12-16 当天两个条件都满足了才发。';
    const apart = '- 方舟周三发的通知与周报“前置条件满足后再发通知”是不是同一件，材料没写明。';
    const prompts: string[] = [];
    const { result } = await review({
      sources: ['transcript.txt', 'weekly.md'], output: ['# 简报', merged, apart, '- 反馈表周三一起发。'],
      answer: (prompt) => {
        if (!prompt.startsWith('原材料里有两句话')) return '';
        prompts.push(prompt);
        return 'F2 | 即到 12-16 当天两个条件都满足了才发 | 有\nF3 | 是不是同一件 | 没有';
      },
    });
    expect(prompts[0]).toContain('甲：两个前置条件都满足后再发通知\n乙：我周三发通知和反馈表');
    expect(prompts[0]).not.toContain('反馈表周三一起发');
    expect(result?.prompt).toContain('out.md 第 2 行');
    expect(result?.prompt).not.toContain('out.md 第 3 行');
    expect(result?.prompt).toContain('两处分开写，日期和条件都不互相借');
  });

  // 真跑 zh/r48-ppt-1：提纲是子任务写的，工具记录里只有读、没有写，被当成第二份材料；照抄周报的一页因此被退回，改掉了标题。
  it('does not take an outline made during the turn for a second source', async () => {
    const copied = '灰度开放前需要完成剩余 6 条导入测试 | 周然在 12 月 15 日前补齐旧版样例 | 两个前置条件都满足后再发通知';
    await writeFile(at('weekly.md'), `${WEEKLY}- 灰度开放前需要完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。\n`);
    await writeFile(at('outline.md'), '# 提纲\n\n- 说清灰度开放的两个前置条件与两位负责人的时间点（12 月 15 日前、12 月 16 日前），并强调灰度日期是暂定、发通知没有日期。\n');
    const sentBack = async () => (await review({
      sources: ['weekly.md', 'outline.md'], output: [`- ${copied}`], answer: (prompt) => (prompt.startsWith('原材料里有两句话') ? 'F1 | 再发通知 | 有' : ''),
    })).result;
    expect(await sentBack()).toBeDefined();
    const later = new Date(Date.now() + 60_000);
    await utimes(at('outline.md'), later, later);
    expect(await sentBack()).toBeUndefined();
  });

  // zh/r37-research-3 第 46 行：三件事用分号隔开各写各的，被当成合成了一件。
  it('leaves a line alone that gives the day and the condition in separate sentences', async () => {
    const ask = async (line: string) => (await review({
      sources: ['transcript.txt', 'weekly.md'], output: [line], answer: (prompt) => (prompt.startsWith('原材料里有两句话') ? 'F1 | x | 有' : ''),
    })).result;
    expect(await ask('- 建议切片：按"周三只给试用团队开"准备开放和反馈表；灰度日期按暂定 12 月 17 日跟踪；发通知按"两个前置条件都满足后"跟踪。')).toBeUndefined();
    expect(await ask('- Send the form on Wednesday. The weekly notice waits until both prerequisites are met.')).toBeUndefined();
    expect((await ask('- 周三发通知和反馈表；当天要两个前置条件都满足才发。'))?.prompt).toContain('out.md 第 1 行');
    expect((await ask('- The notice is set for Wednesday. It goes out that day once both prerequisites are met.'))?.prompt).toContain('out.md 第 1 行');
  });

  // zh/r42-research-3 第 60 行和回复第 5 行：前置条件只管灰度开放和它的通知，被说成扩大试用也在等。行里没有写哪一天。
  describe('prerequisites put on a step the source does not name', () => {
    const LINE = '- **状态**：范围已定，通知与扩大试用待前置条件';
    const asksWaits = (prompt: string) => prompt.includes('要等“前置条件”满足以后才能做');
    beforeEach(async () => { await writeFile(at('weekly.md'), `${WEEKLY}- 灰度开放前需要完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。\n`); });

    async function waits(output: string[], answer: string, options: { sources?: string[]; reply?: string } = {}) {
      const prompts: string[] = [];
      const { result } = await review({
        sources: options.sources ?? ['weekly.md', 'transcript.txt'], output, reply: options.reply,
        answer: (prompt) => { if (!asksWaits(prompt)) return ''; prompts.push(prompt); return naming(prompt, answer); },
      });
      return { prompt: result?.prompt, prompts };
    }

    it('is sent back in the file and in the reply, in either language, and the named step is left alone', async () => {
      const { prompt, prompts } = await waits(
        ['# 拆题', LINE, '- 灰度通知要等两个前置条件都满足'],
        'F2 | 通知 | {再发通知}\nF2 | 扩大试用 | {扩大试用先往后推}\nF3 | 灰度通知 | {再发通知}\nR4 | the trial expansion | {扩大试用先往后推}',
        { reply: 'Scope settled; the notice and the trial expansion wait for the prerequisites.' },
      );
      expect(prompts[0]).toContain('甲：灰度开放\n乙：两个前置条件都满足后再发通知\n丙：那周三只给试用团队开，原来全员开放的安排取消\n丁：我周三发通知和反馈表\n戊：如果旧表还有失败，就保留旧入口，扩大试用先往后推\n');
      expect(prompt).toContain(`out.md 第 2 行“${LINE}”：材料没有说“如果旧表还有失败，就保留旧入口，扩大试用先往后推”要等这些前置条件`);
      expect(prompt).toContain('回复 第 1 行“Scope settled');
      expect(prompt).not.toContain('out.md 第 3 行');
      expect(prompt).toContain('除此以外，这份材料没有说它们管别的步骤');
    });

    // zh/r32-research-1 第 39 行：离线重放时被误退过，扩大试用等的是自己的条件。
    it('is not seen where the two stand in separate sentences, or where the model quotes words that are not there', async () => {
      const separate = ['- 风险：扩大试用要等旧表不再失败；前置条件没齐就不发通知。'];
      expect((await waits(separate, 'F1 | 扩大试用 | {扩大试用先往后推}\nF1 | 发通知 | {再发通知}')).prompt).toBeUndefined();
      expect((await waits([LINE], 'F1 | 推迟开放 | {扩大试用先往后推}')).prompt).toBeUndefined();
      expect((await waits([LINE], 'F1 | 通知 | {再发通知}')).prompt).toBeUndefined();
    });

    // 离线重放时快模型两次把灰度的“发通知”认成周三那次：两件叫法一样，行里没写周三就分不出来。
    it('counts a matter with its own day only where that day stands in the same sentence', async () => {
      const answer = 'F1 | 发通知 | {我周三发通知}\nF2 | 发通知 | {我周三发通知}\nF3 | 发通知 | {我周三发通知}';
      const { prompt } = await waits(['- 灰度通知和扩大试用不同：前置条件都满足后再发通知', '- 周三试用开放；前置条件都满足后再发通知，扩大试用另说', '- 前置条件满足后，方舟周三发通知和反馈表'], answer);
      expect(prompt).toContain('out.md 第 3 行“- 前置条件满足后，方舟周三发通知和反馈表”：材料没有说“我周三发通知和反馈表”要等这些前置条件');
      expect(prompt).not.toMatch(/out\.md 第 [12] 行/);
    });

    it('is asked only about statements that name prerequisites next to something else, and only when the sources have something else', async () => {
      const lines = ['## 试用开放的前置条件', '- 前置条件：完成剩余 6 条导入测试', '- 旧表还有失败就保留旧入口，扩大试用往后推', '- 两个条件齐了再扩大试用'];
      const { prompts } = await waits(lines, '');
      expect(prompts[0]).toContain('F4: - 两个条件齐了再扩大试用');
      expect(prompts[0]).not.toMatch(/F[123]:/);
      expect((await waits([LINE], '', { sources: ['weekly.md'] })).prompts).toEqual([]);
    });
  });

  it('knows the same day in the other language', async () => {
    const line = '- Notice: planned on Wednesday, goes ahead that day only if both prerequisites are met.';
    const { result } = await review({
      sources: ['transcript.txt', 'weekly.md'], output: [line, '- Friday: nothing once both prerequisites are met.'],
      answer: (prompt) => (prompt.startsWith('原材料里有两句话') ? (prompt.includes('Friday') ? 'WRONG LINES' : 'F1 | only if | 有') : ''),
    });
    expect(result?.prompt).toContain('out.md 第 1 行');
  });

  it('does not mistake a list number for the number of items', async () => {
    const { asked } = await review({ sources: ['weekly.md'], output: ['6. 扩大试用往后推（旧表还有失败）。', '6) Failures: keep the old entry.', '| 6 | 失败时保留旧入口 |'], answer: () => '' });
    expect(asked).toEqual([]);
  });

  it('ignores a line that quotes the source with a word dropped', async () => {
    const line = 'weekly.md: 测试组验证了 24 条导入流程中的 18 条，均通过。剩余 6 条待补测，其中 4 条涉及字段。没有失败。';
    expect((await review({ sources: ['weekly.md'], output: [line], answer: failed('F1 | 失败 | 甲') })).result).toBeUndefined();
  });

  it('checks a quoted line again once something was added to it', async () => {
    const quoted = '测试组验证了 24 条导入流程中的 18 条，均通过。剩余 6 条待补测，其中 4 条涉及空字段。';
    const added = `${quoted}这 6 条导入失败的原因还不清楚，下周先把失败的 6 条逐个复现一遍，再把空字段和旧附件两种原因分开查清楚，最后汇总成一份失败原因清单。`;
    const answer = failed('F1 | 导入失败的原因 | 甲');
    expect((await review({ sources: ['weekly.md'], output: [`weekly.md: ${quoted}`], answer })).asked).toEqual([]);
    expect((await review({ sources: ['weekly.md'], output: [added], answer })).result?.prompt).toContain(NOT_SAID_TO_FAIL);
  });

  it('asks for a missing date in the reply, and accepts any line that already says so', async () => {
    const omission = (answer: string) => review({
      sources: ['transcript.txt'], output: ['# Minutes'], reply: 'Saved.\nPending: the new date for the postponed expansion.',
      answer: (prompt) => (prompt.includes('<reply>') ? answer : ''),
    });
    const missing = await omission('没有');
    expect(missing.result?.prompt).toContain('回复没有告诉用户这件事没给时间');
    expect(missing.result?.files).toEqual([]);
    expect((await omission('R3')).result).toBeUndefined();
  });

  // 真跑 en/r41-mail：用户拒绝发信后模型按主机的要求只写一句话，又被退回去补“推迟没给新日期”。
  it('leaves the one closing sentence alone when the user declined a step, but still sends back what is written wrong', async () => {
    const declined = (code: string): Message => ({
      id: 't-mail', role: 'tool', content: '', timestamp: 5,
      toolResults: [{ toolCallId: 'mail', success: false, error: 'denied', metadata: { hostReason: { code } } }],
    });
    const later: Message = { id: 't-later', role: 'tool', content: '', timestamp: 6, toolResults: [{ toolCallId: 'read', success: true, output: 'ok' }] };
    const close = (earlier: Message[], output = '# Minutes', repairsUsed = 0) => review({
      repairsUsed,
      sources: ['transcript.txt', 'weekly.md'], output: [output], reply: 'The email was declined and not sent.', earlier,
      answer: (prompt) => (prompt.includes('<reply>') ? '没有' : asksFailed(prompt) ? naming(prompt, 'F1 | root cause of the 6 failures | {待补测}') : ''),
    });
    for (const code of ['PERMISSION_DENIED_BY_USER', 'PERMISSION_SKIPPED_AFTER_USER_DENIAL']) {
      expect((await close([declined(code)])).result).toBeUndefined();
      // 真跑 en/r45-mail：拒绝以后主机不许再动文件，叫模型去改只会被跳过四次，还写进回复。改成让它告诉用户哪句话该是什么，只退一次。
      const { result } = await close([declined(code)], 'root cause of the 6 failures');
      expect(result?.prompt).toContain(NOT_SAID_TO_FAIL);
      expect(result?.prompt).toContain('不要调用工具');
      expect(result?.prompt).not.toContain('就用工具只改这几处');
      expect(result?.prompt).not.toContain('文件不用改');
      expect(result?.files).toEqual([]);
      expect(await close([declined(code)], 'root cause of the 6 failures', 1)).toEqual({ result: undefined, asked: [] });
    }
    const working = await close([], 'root cause of the 6 failures', 1);
    expect(working.result?.prompt).toContain('就用工具只改这几处');
    expect(working.result?.files).toEqual([at('out.md')]);
    // 拒绝之后又接着干了活，或者根本不是用户拒绝的，照常核。
    expect((await close([declined('PERMISSION_DENIED_BY_USER'), later])).result?.prompt).toContain('回复没有告诉用户这件事没给时间');
    expect((await close([declined('PERMISSION_DENIED_TIMEOUT')])).result?.prompt).toContain('回复没有告诉用户这件事没给时间');
  });

  // r35 中英文两份对照纪要：“这个问题我来跟”没有截止可言，回复没提不算漏。
  it('does not ask the reply to mention that following up an open problem has no date', async () => {
    await writeFile(at('transcript.txt'), '周会｜2026-12-11\n\n[00:00:05] 唐薇：有几条合同编号对不上。\n[00:00:12] 罗川：这个问题我来跟。\n');
    expect((await review({ sources: ['transcript.txt'], output: ['# Minutes'], answer: () => '没有' })).asked).toEqual([]);
    await writeFile(at('transcript.txt'), '周会｜2026-12-11\n\n[00:00:05] 唐薇：各部门的培训我来安排。\n');
    expect((await review({ sources: ['transcript.txt'], output: ['# Minutes'], answer: () => '没有' })).result?.prompt).toContain('回复没有告诉用户这件事没给时间');
  });

  it('does not send a line back again once the model has checked it and left it as it was', async () => {
    const answer = failed('F1 | failures | 甲\nF2 | root cause of the 6 | 甲\nF2 | why the 6 failed | 甲');
    const first = await review({ sources: ['weekly.md'], output: ['6 failures', 'root cause of the 6'], answer });
    const sentBack: Message = { id: 's', role: 'system', content: first.result?.prompt ?? '', timestamp: 9 };
    const again = async (output: string[]) => (await review({ sources: ['weekly.md'], output, answer, earlier: [sentBack], repairsUsed: 1 })).result;
    expect(await again(['6 failures', 'root cause of the 6'])).toBeUndefined();
    expect((await again(['6 failures', 'why the 6 failed']))?.prompt).toContain('第 2 行“why the 6 failed”');
    expect((await again(['6 failures', 'why the 6 failed']))?.prompt).not.toContain('第 1 行');
  });

  it('gives up quietly when the quick model is unavailable, and stops after the repair budget', async () => {
    const broken = await review({ sources: ['weekly.md'], output: ['errors in the 6'], answer: () => null });
    expect(broken.result).toBeUndefined();
    expect(broken.asked.length).toBeGreaterThan(0);
    const wrong = failed('F1 | errors in the 6 | 甲');
    const spent = await review({ sources: ['weekly.md'], output: ['errors in the 6'], answer: wrong, repairsUsed: SOURCE_FACT_REVIEW.MAX_REPAIR_ROUNDS });
    expect(spent.result).toBeUndefined();
    expect((await review({ sources: ['weekly.md'], output: ['errors in the 6'], answer: wrong })).result).toBeDefined();
  });

  it.each([
    ['a skill the user installed', { ...BUILTIN, source: 'user' as const }],
    ['a builtin skill that cannot write files', { ...BUILTIN, allowedTools: ['Read'] }],
  ])('does not run for %s', async (_title, boundary) => {
    expect((await review({ sources: ['weekly.md'], output: ['6 failures'], answer: () => '无', boundary })).asked).toEqual([]);
  });

  describe('at the close of a run', () => {
    async function close(reply: string, sourceRepairsUsed = 0) {
      await writeFile(at('out.md'), '# 纪要\n\n剩余 6 条测试失败，要查原因。\n');
      return applyDeliverableCloseGates({
        workingDirectory: dir, messages: turn(['weekly.md'], 'out.md'), finalText: reply,
        diskRepairsUsed: 0, visualRepairsUsed: 0, sourceRepairsUsed, skillToolBoundary: BUILTIN,
      });
    }
    const reviewer = (line: string) => quickTask.mockImplementation(async (prompt: string) => ({
      success: true, content: asksFailed(prompt) ? `${line} | 失败 | 甲` : '无',
    }));

    it('returns the contradiction as its own bounded repair round and passes once the budget is used', async () => {
      reviewer('F2');
      const gate = await close('已生成 `out.md`。');
      expect(gate).toMatchObject({ action: 'repair', kind: 'source', tag: 'source-fact-check', files: [at('out.md')] });
      expect(quickTask).toHaveBeenCalledWith(expect.any(String), SOURCE_FACT_REVIEW.MAX_OUTPUT_TOKENS, expect.anything(), { literalText: true });
      expect((await close('已生成 `out.md`。', SOURCE_FACT_REVIEW.MAX_REPAIR_ROUNDS)).action).toBe('pass');
    });

    it('asks only for a new reply when only the reply is wrong', async () => {
      reviewer('R3');
      const gate = await close('已生成 `out.md`，其中 6 条测试失败。');
      expect(gate).toMatchObject({ action: 'repair', kind: 'source', files: [] });
      expect(deliveryRepairReminder(gate)?.()).toContain('这几处都在回复里，文件不用改');
    });

    it('asks again when one call is lost, so a dropped answer does not hide the contradiction', async () => {
      let calls = 0;
      quickTask.mockImplementation(async (prompt: string) => {
        calls += 1;
        if (calls % 2 === 1) return { success: false, error: 'QUICK_MODEL_TIMEOUT' };
        return { success: true, content: asksFailed(prompt) ? 'F2 | 失败 | 甲' : '无' };
      });
      expect((await close('已生成 `out.md`。')).action).toBe('repair');
    });

    it('lets the run finish when the quick model fails', async () => {
      quickTask.mockResolvedValue({ success: false, error: 'QUICK_MODEL_TIMEOUT' });
      expect((await close('已生成 `out.md`。')).action).toBe('pass');
    });
  });
});
