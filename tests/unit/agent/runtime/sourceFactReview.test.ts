// 收尾前拿要点核成品和回复。成品行、回复行都是真跑里写错的原句；快模型换成照原始回答的桩。
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
      { id: 'u', role: 'user', content: '整理成文件', timestamp: 1 },
      ...sources.flatMap((file, index) => call(`r${index}`, 'Read', file)), ...call('w', 'Write', output),
    ];
  }

  /** 一次收尾核对。answer 按要点回答；没回答的一律“无 / 有”。 */
  async function review(options: {
    sources: string[]; output: string[]; reply?: string; answer: Answer; repairsUsed?: number; boundary?: SkillToolBoundary;
  }) {
    const asked: string[] = [];
    await writeFile(at('out.md'), options.output.join('\n'));
    const ask = async (prompt: string) => {
      const fact = /<fact>\n([\s\S]*?)\n<\/fact>/.exec(prompt)?.[1] ?? '';
      asked.push(fact);
      return options.answer(prompt, fact);
    };
    const result = await runSourceFactReview({
      messages: turn(options.sources, 'out.md'), workingDirectory: dir, boundary: options.boundary ?? BUILTIN,
      deliverables: [at('out.md')], finalText: options.reply ?? 'Saved.', repairsUsed: options.repairsUsed ?? 0, ask,
    });
    return { result, asked };
  }

  const about = (fact: string, word: string, answer: string, otherwise = '无'): string => (fact.includes(word) ? answer : otherwise);

  it('sends back an agreement that was attached to the wrong decision, with the source line', async () => {
    const { result } = await review({
      sources: ['transcript.txt'],
      output: ['# Minutes', '| 1 | 周三只给试用团队开新版导入 | 方舟（林青表示同意） |'],
      reply: 'One confirmed decision: the trial team only (Fang Zhou decided, Lin Qing agreed).',
      answer: (_prompt, fact) => about(fact, '说的“同意”', 'F2 | 林青表示同意 | 不合 | 林青同意的是周然那句\nR3 | Lin Qing agreed | 不合 | 同上，不是方舟的决定'),
    });
    expect(result?.files).toEqual([at('out.md')]);
    expect(result?.prompt).toContain('out.md 第 2 行“| 1 | 周三只给试用团队开新版导入 | 方舟（林青表示同意） |”：林青同意的是周然那句');
    expect(result?.prompt).toContain('回复 第 1 行“One confirmed decision');
    expect(result?.prompt).toContain('原材料 transcript.txt 第 6 行：林青 [00:01:04] 说的“同意”接的是上一句，周然 [00:00:56]');
    expect(result?.prompt).toContain('这次核对用户看不到，回复里不要提它');
  });

  it('sends back untested items reported as failures', async () => {
    const { result } = await review({
      sources: ['weekly.md'],
      output: ['Suggested slice: Reproduce the 6 failures one by one and split the root cause.'],
      answer: (_prompt, fact) => about(fact, '还没做', 'F1 | the 6 failures | 不合 | 材料没有说它失败'),
    });
    expect(result?.prompt).toContain('Reproduce the 6 failures');
    expect(result?.prompt).toContain('“剩余 6 条待补测”是还没做');
  });

  it('reports a line once two of up to three answers name it, and asks a third time only when the first two differ or one is lost', async () => {
    const rounds = async (...answers: Array<string | null>) => {
      let round = 0;
      const { result, asked } = await review({
        sources: ['weekly.md'], output: ['6 failures', 'root cause of the 6'],
        answer: (_prompt, fact) => (fact.includes('还没做') ? answers[(round += 1) - 1] ?? null : ''),
      });
      return { lines: [...(result?.prompt.matchAll(/out\.md (第 \d+ 行)/g) ?? [])].map((match) => match[1]), asked: asked.filter((fact) => fact.includes('还没做')).length };
    };
    const [one, both] = ['F1 | x | 不合 | 材料没有说失败', 'F1 | x | 不合 | 材料没有说失败\nF2 | y | 不合 | 不是查原因'];
    expect(await rounds(both, both)).toEqual({ lines: ['第 1 行', '第 2 行'], asked: 2 });
    expect(await rounds(both, one, one)).toEqual({ lines: ['第 1 行'], asked: 3 });
    expect(await rounds(one, 'F1 | x | 合', 'F1 | x | 合')).toEqual({ lines: [], asked: 3 });
    expect(await rounds(one, null, one)).toEqual({ lines: ['第 1 行'], asked: 3 });
    expect(await rounds(null, null)).toEqual({ lines: [], asked: 2 });
  });

  it('shows the model only the lines that could be wrong about a fact, and asks nothing when there are none', async () => {
    const prompts: string[] = [];
    const answer: Answer = (prompt) => { prompts.push(prompt); return ''; };
    await review({ sources: ['weekly.md'], output: ['# Brief', 'Owner: none named', 'The 6 items failed.'], answer });
    const shown = prompts.filter((prompt) => prompt.includes('还没做'));
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain('F3: The 6 items failed.');
    expect(shown[0]).not.toContain('Owner: none named');
    expect((await review({ sources: ['weekly.md'], output: ['# Brief', 'Owner: none named'], answer })).asked).toEqual([]);
  });

  // en/r36s-research-1 第 37 行写的是对的，被当成“把提出的人写反了”退回去两次。
  // en/r36-meeting-1 第 13 行同理：写了“林青自己的提议没有人接话”，被当成漏了林青的“同意”。
  it('gives the model the other facts about the same people, so a line that states them is not read as a contradiction', async () => {
    const prompts: string[] = [];
    await review({
      sources: ['transcript.txt'], output: ['- Lin Qing proposed keeping the old entry; it is not a decision or consensus.'],
      answer: (prompt) => { prompts.push(prompt); return ''; },
    });
    const agreement = prompts.find((prompt) => /<fact>[^<]*说的“同意”/.test(prompt)) ?? '';
    const known = agreement.slice(agreement.indexOf('</fact>'));
    expect(known).toContain('这几处也是对的，照它们写的算合：');
    expect(known).toContain('“旧入口可以先留着”是 林青 [00:00:31] 提出来的，紧接着没有人表态');
    expect(known).toContain('林青自己还说过“旧入口可以先留着。我周二按回退指引走一遍”');
    const proposal = prompts.find((prompt) => /<fact>[^<]*提出来的/.test(prompt)) ?? '';
    expect(proposal.slice(proposal.indexOf('</fact>'))).toContain('说的“同意”接的是上一句');
  });

  // 和 en/r35-meeting-3 第 20 行同一类，只是行里没有 accepted 这类词。
  describe('a bare proposal listed as a decision', () => {
    const TABLE = ['| # | 决策内容 | 决策人 |', '|---|---|---|'];
    const PROPOSED = '| 2 | 旧入口可以先留着 | 林青提出 |';
    async function decided(output: string[], answer = '') {
      const prompts: string[] = [];
      const asksMatter = (prompt: string) => prompt.startsWith('会上说到这几件事：');
      const { result } = await review({
        sources: ['transcript.txt'], output,
        answer: (prompt) => { prompts.push(prompt); return asksMatter(prompt) ? answer : ''; },
      });
      return { result, shown: prompts.filter(asksMatter), others: prompts.filter((prompt) => !asksMatter(prompt)) };
    }

    it('is sent back, and the section titles and the discussion rows are left alone', async () => {
      const { result, shown, others } = await decided(['## 已达成（来源明确说定了的）', ...TABLE, PROPOSED, '## 讨论中', PROPOSED], 'F4 | 甲');
      expect(shown[0]).toContain('F4: 旧入口可以先留着 | 林青提出 |');
      for (const absent of ['F1:', 'F2:', 'F3:', 'F5:', 'F6:']) expect(shown[0]).not.toContain(absent);
      expect(others.join('\n')).not.toContain('F1:');
      expect(result?.prompt).toContain(`out.md 第 4 行“${PROPOSED}”：只是有人提出来，没有人表态，写在这一节等于说它已经定了`);
    });

    // zh/r34-meeting-1 第 20 行：先说“它没有定下来”再问，快模型两次都把照抄的提议答成“不是”。
    it('is told apart from the conditional plan somebody did agree to, without saying what was settled', async () => {
      const agreed = '| 3 | 如果旧表还有失败，就保留旧入口 | 周然提出，林青同意 |';
      const { result, shown } = await decided(['## 已达成', ...TABLE, PROPOSED, agreed], 'F4 | 甲\nF5 | 乙');
      expect(shown[0]).toContain('甲：旧入口可以先留着\n乙：如果旧表还有失败，就保留旧入口，扩大试用先往后推。\n');
      expect(shown[0]).not.toMatch(/没有定|没有人表态|不是决定/);
      expect(result?.prompt).toContain('第 4 行');
      expect(result?.prompt).not.toContain('第 5 行');
      expect((await decided(['## 已达成', ...TABLE, agreed], '乙')).result).toBeUndefined();
      expect((await decided(['## 已达成', ...TABLE, PROPOSED], '甲')).result?.prompt).toContain('第 4 行');
    });

    // en/r37-meeting-2 第 19 行写的是对的，被当成“把旧入口写成了决定”，白退了一轮。
    it('is not looked for in a decision about something else', async () => {
      const right = '| 1 | 周三只给试用团队开放，取消原全员开放安排 | 方舟 | 周三试用范围 |';
      expect((await decided(['## 已达成（来源明确说定了的）', ...TABLE, right], 'F4 | 甲')).shown).toEqual([]);
      expect((await decided(['## 已达成', ...TABLE, right, PROPOSED])).shown[0]).not.toContain('F4:');
    });

    it('is looked for in a table written in another language, where no word is shared', async () => {
      const { result, shown } = await decided(['## Decisions', '| # | Decision | By |', '|---|---|---|', '| 2 | Keep the old entry for now | Lin Qing (林青) |'], 'F4 | 甲');
      expect(shown).toHaveLength(2);
      expect(shown[0]).not.toContain('F2:');
      expect(result?.files).toEqual([at('out.md')]);
    });

    it.each(['## 待决定', '## 未决定的事', '## Pending decisions', '## Decisions still open'])('is fine under “%s”', async (heading) => {
      expect((await decided([heading, '- 旧入口可以先留着（林青提出）'], 'F2 | 甲')).shown).toEqual([]);
    });
  });

  // en/r35-research-3 第 13 行：标题写“旧表导入失败”和“剩下的 6 条”，说的是两件事。
  it('tells the model about the failure the sources do report, next to the items that are only untested', async () => {
    await writeFile(at('transcript.txt'), `${TRANSCRIPT}[00:01:10] 方舟：昨天还有两份旧表没读出来。\n`);
    const prompts: string[] = [];
    await review({
      sources: ['transcript.txt', 'weekly.md'], output: ['- Old-format import failures and the 6 remaining tests'],
      answer: (prompt) => { prompts.push(prompt); return ''; },
    });
    const asked = prompts.find((prompt) => /<fact>[^<]*还没做/.test(prompt)) ?? '';
    expect(asked.slice(asked.indexOf('</fact>'))).toContain('transcript.txt 第 7 行“昨天还有两份旧表没读出来”确实没成功。写有东西失败、读不出来，没有说就是上面这几条的，都对');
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

  it('knows the same day in the other language', async () => {
    const line = '- Notice: planned on Wednesday, goes ahead that day only if both prerequisites are met.';
    const { result } = await review({
      sources: ['transcript.txt', 'weekly.md'], output: [line, '- Friday: nothing once both prerequisites are met.'],
      answer: (prompt) => (prompt.startsWith('原材料里有两句话') ? (prompt.includes('Friday') ? 'WRONG LINES' : 'F1 | only if | 有') : ''),
    });
    expect(result?.prompt).toContain('out.md 第 1 行');
  });

  it('does not mistake a list number for the number of items', async () => {
    const { asked } = await review({ sources: ['weekly.md'], output: ['6. 扩大试用往后推（旧表还有失败）。'], answer: () => '' });
    expect(asked).toEqual([]);
  });

  it.each([
    ['a line that quotes the source with a word dropped', 'weekly.md: 测试组验证了 24 条导入流程中的 18 条，均通过。剩余 6 条待补测，其中 4 条涉及字段。没有失败。', '还没做', '写成了失败'],
    ['a finding that rests on a guess', '6 条还没补测，不是失败', '还没做', '可能误解为已经失败'],
    ['a finding about something left out', '6 条还没补测，不是失败', '还没做', '遗漏了 4 条涉及空字段'],
  ])('ignores %s', async (_title, line, fact, reason) => {
    const { result } = await review({ sources: ['weekly.md'], output: [line], answer: (_prompt, asked) => about(asked, fact, `F1 | x | 不合 | ${reason}`) });
    expect(result).toBeUndefined();
  });

  it('checks a quoted line again once something was added to it', async () => {
    const quoted = '测试组验证了 24 条导入流程中的 18 条，均通过。剩余 6 条待补测，其中 4 条涉及空字段。';
    const added = `${quoted}这 6 条导入失败的原因还不清楚，下周先把失败的 6 条逐个复现一遍，再把空字段和旧附件两种原因分开查清楚，最后汇总成一份失败原因清单。`;
    const answer: Answer = (_prompt, fact) => about(fact, '还没做', 'F1 | x | 不合 | 写成了失败');
    expect((await review({ sources: ['weekly.md'], output: [`weekly.md: ${quoted}`], answer })).asked).toEqual([]);
    expect((await review({ sources: ['weekly.md'], output: [added], answer })).result?.prompt).toContain('写成了失败');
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

  // r35 中英文两份对照纪要：“这个问题我来跟”没有截止可言，回复没提不算漏。
  it('does not ask the reply to mention that following up an open problem has no date', async () => {
    await writeFile(at('transcript.txt'), '周会｜2026-12-11\n\n[00:00:05] 唐薇：有几条合同编号对不上。\n[00:00:12] 罗川：这个问题我来跟。\n');
    expect((await review({ sources: ['transcript.txt'], output: ['# Minutes'], answer: () => '没有' })).asked).toEqual([]);
    await writeFile(at('transcript.txt'), '周会｜2026-12-11\n\n[00:00:05] 唐薇：各部门的培训我来安排。\n');
    expect((await review({ sources: ['transcript.txt'], output: ['# Minutes'], answer: () => '没有' })).result?.prompt).toContain('回复没有告诉用户这件事没给时间');
  });

  it('gives up quietly when the quick model is unavailable, and stops after the repair budget', async () => {
    const broken = await review({ sources: ['weekly.md'], output: ['6 failures'], answer: () => null });
    expect(broken.result).toBeUndefined();
    expect(broken.asked.length).toBeGreaterThan(0);
    const wrong: Answer = (_prompt, fact) => about(fact, '还没做', 'F1 | 6 failures | 不合 | 材料没有说失败');
    const spent = await review({ sources: ['weekly.md'], output: ['6 failures'], answer: wrong, repairsUsed: SOURCE_FACT_REVIEW.MAX_REPAIR_ROUNDS });
    expect(spent.result).toBeUndefined();
    expect((await review({ sources: ['weekly.md'], output: ['6 failures'], answer: wrong })).result).toBeDefined();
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
      success: true, content: prompt.includes('还没做') ? `${line} | 失败 | 不合 | 材料没有说它失败` : '无',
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
        return { success: true, content: prompt.includes('还没做') ? 'F2 | 失败 | 不合 | 材料没有说它失败' : '无' };
      });
      expect((await close('已生成 `out.md`。')).action).toBe('repair');
    });

    it('lets the run finish when the quick model fails', async () => {
      quickTask.mockResolvedValue({ success: false, error: 'QUICK_MODEL_TIMEOUT' });
      expect((await close('已生成 `out.md`。')).action).toBe('pass');
    });
  });
});
