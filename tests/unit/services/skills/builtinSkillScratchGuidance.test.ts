import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../../../../src/shared/contract';
import type { ParsedSkill } from '../../../../src/shared/contract/agentSkill';
import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';
import { BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinSkillsData';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinFrontendSlides';
import {
  buildSkillInvocationContext,
  resolveSkillInvocationFromSkills,
} from '../../../../src/host/services/skills/skillInvocationResolver';

const ALL_BUILTIN_SKILLS: ParsedSkill[] = [...BUILTIN_SKILLS, ...FRONTEND_SLIDES_BUILTIN_SKILLS];

describe('built-in skill shared ./.work/ scratch guidance', () => {
  it.each([
    ['xlsx', '/xlsx read sales.xlsx and save region-summary.xlsx'],
    ['ppt', '/ppt make a 3-slide progress deck from weekly.md'],
    ['frontend-slides', '/frontend-slides make a 3-slide progress deck from weekly.md'],
  ] as const)(
    'appends shared ./.work/ scratch guidance for built-in Bash skill /%s',
    async (skillName, prompt) => {
      const resolved = resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS);
      expect(resolved?.skill.name).toBe(skillName);

      const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
      expect(block).toContain('./.work/');
      expect(block).toContain('/tmp');
      expect(block).toContain('$TMPDIR');
      expect(block).toContain('save only the requested file outside `./.work/`');
    },
  );

  it.each([
    ['meeting-summary', '/meeting-summary turn transcript.txt into minutes.md'],
    ['research-brief-and-split', '/research-brief-and-split split open questions into brief.md'],
  ] as const)(
    'does not append scratch guidance for built-in non-Bash skill /%s',
    async (skillName, prompt) => {
      const resolved = resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS);
      expect(resolved?.skill.name).toBe(skillName);

      const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
      expect(block).not.toContain('Scratch files: put helper scripts and intermediate files in `./.work/`');
    },
  );

  it('does not append built-in scratch guidance for project or user skills even when they allow Bash', async () => {
    for (const source of ['project', 'user'] as const) {
      const customSkill: ParsedSkill = {
        name: `custom-${source}-bash`,
        description: 'Custom skill with bash',
        promptContent: 'Run a custom workflow.',
        basePath: `/workspace/.agents/skills/custom-${source}-bash`,
        allowedTools: ['bash', 'read_file'],
        disableModelInvocation: false,
        userInvocable: true,
        executionContext: 'inline',
        source,
        loaded: true,
      };
      const resolved = resolveSkillInvocationFromSkills(`/${customSkill.name} run`, [customSkill]);
      const { block } = await buildSkillInvocationContext(resolved!, '/workspace');
      expect(block).not.toContain('Scratch files: put helper scripts and intermediate files in `./.work/`');
    }
  });

  // 真跑 en/r21-ppt、en/r22-xlsx-1：英文回复里的文件链接写成“打开 region-summary.xlsx”，步骤清单是中文还夹着工具名。
  it.each(['/xlsx summarize sales.xlsx', '/ppt make a deck', '/meeting-summary turn transcript.txt into minutes.md', '/research-brief-and-split split open questions into brief.md'])(
    'asks for the closing reply, link labels and step titles in the language of the request: %s',
    async (prompt) => {
      const { block } = await buildSkillInvocationContext(resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS)!, '/tmp/skill-work');
      expect(block).toContain('write the closing reply, the label of a file link and every step title in the language of the user\'s request');
      expect(block).toContain('[Open report.xlsx](!open:report.xlsx)');
      expect(block).toContain('leave tool names and script output out of them');
    },
  );

  // 真跑 zh/r23-research：回复写“三处已修正后保存”，实际只保存过一次，文件里三处都没有改。
  it.each(['/xlsx summarize sales.xlsx', '/ppt make a deck', '/meeting-summary turn transcript.txt into minutes.md', '/research-brief-and-split split open questions into brief.md'])(
    'asks the closing reply to describe the saved file and to claim only corrections that were saved: %s',
    async (prompt) => {
      const { block } = await buildSkillInvocationContext(resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS)!, '/tmp/skill-work');
      expect(block).toContain('describe the file as it is saved now');
      expect(block).toContain('save the correction with a tool before you reply');
      expect(block).toContain('never write that something was corrected when no tool call saved that change');
    },
  );

  // 真跑 zh/r25-research：brief 引了逐字稿“如果旧表还有失败……扩大试用先往后推”，回复却写“后推触发条件两份材料都没有”。
  // 真没写的（复评时间、名单）仍然要说缺，所以要求的是“给了的照写，只把没写的细节算缺口”，不是不许说缺。
  it.each(['/xlsx summarize sales.xlsx', '/ppt make a deck', '/meeting-summary turn transcript.txt into minutes.md', '/research-brief-and-split split open questions into brief.md'])(
    'asks for a look at the saved file and its sources before the closing reply calls something missing: %s',
    async (prompt) => {
      const { block } = await buildSkillInvocationContext(resolveSkillInvocationFromSkills(prompt, ALL_BUILTIN_SKILLS)!, '/tmp/skill-work');
      expect(block).toContain('Before you write that something is missing or undecided, look it up in the saved file and its sources');
      expect(block).toContain('state any condition, date or owner they give, and call only the detail that is really absent missing');
      expect(block).toContain('When the file lists several open items, name them all or say how many there are');
    },
  );

  it('the built-in research skill takes the closing reply from the saved brief and keeps a known condition apart from a missing detail', async () => {
    const resolved = resolveSkillInvocationFromSkills('/research-brief-and-split split open questions into brief.md', ALL_BUILTIN_SKILLS);
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    const step = block.split('\n').find((line) => line.startsWith('7. 收尾回复')) ?? '';
    expect(step).toContain('每个方向的结论、状态和待定事项用 brief 的原话，不加 brief 里没有的判断');
    expect(step).toContain('brief 列了几件待定就说几件。写“没有”“没写”之前，先在 brief 和材料里找这件事');
    expect(step).toContain('已经给出的条件、日期、负责人照样写出，只把真正没写的细节算作缺口');
    expect(step).toContain('brief 里也这样分开写');
  });

  // 真跑 zh/r21-research：逐字稿和第 10 行都写“周一补齐六份样例”，同一份 brief 的第 12 行写成了“周日”。
  it('asks the built-in research skill to check a saved brief against the lines it quotes', async () => {
    const resolved = resolveSkillInvocationFromSkills('/research-brief-and-split split open questions into brief.md', ALL_BUILTIN_SKILLS);
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toContain('保存后重读一遍');
    expect(block).toMatch(/每个日期、星期、人名和数字逐个对照它引用的那一行原文/);
    expect(block).toContain('有一处对不上，就先不写收尾回复，直接用 Write 把改好的全文重新保存；全部对上才收尾');
  });

  it('includes recalculated-value and source-row-coverage guidance in the built-in xlsx skill', async () => {
    const resolved = resolveSkillInvocationFromSkills('/xlsx summarize sales.xlsx', ALL_BUILTIN_SKILLS);
    expect(resolved?.skill.name).toBe('xlsx');
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toContain('重算后的公式计算值');
    expect(block).toContain('覆盖全部源数据行');
  });

  it('tells built-in Bash skills where the requested file goes, also when the work is handed to another agent', async () => {
    const resolved = resolveSkillInvocationFromSkills('/ppt make a deck and save it as progress.pptx', ALL_BUILTIN_SKILLS);
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toContain('at the path the request gives: a bare file name means directly in the working folder');
    expect(block).toContain('(for example `slide-deck/<topic>/`) holds intermediate files only');
    expect(block).toContain('If you hand the work to another agent, pass these rules on and check the requested file at that path yourself before reporting completion.');
  });

  it('the built-in xlsx skill keeps currency symbols on the header unit and the reply on what the saved file holds', async () => {
    const resolved = resolveSkillInvocationFromSkills('/xlsx summarize sales.xlsx', ALL_BUILTIN_SKILLS);
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toContain('货币符号要和表头写的单位一致');
    expect(block).not.toContain('- 货币: $#,##0 格式');
    expect(block).toMatch(/\n8\. 收尾前重新打开保存后的文件[^\n]*图表种类和位置[^\n]*金额单位[^\n]*公式实际覆盖的行/);
    expect(block).toContain('范围固定时不要写“新增行会自动计入”');
  });

  // 真跑 zh/r23-xlsx-3：明细表的日期没有写格式，按“日期加时间”显示，12 宽的列整列都是 ####。
  it('the built-in xlsx skill gives copied dates a date format and a column wide enough for it', async () => {
    const resolved = resolveSkillInvocationFromSkills('/xlsx summarize sales.xlsx', ALL_BUILTIN_SKILLS);
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toMatch(/\n- 日期: 单元格写明日期格式（如 yyyy-mm-dd），列宽按这个格式留够/);
  });

  it('the built-in xlsx skill recalculates with the tool that is always there; the script path is only the fallback', async () => {
    const resolved = resolveSkillInvocationFromSkills('/xlsx summarize sales.xlsx', ALL_BUILTIN_SKILLS);
    expect(resolved?.skill.allowedTools).toContain('ExcelAutomate');
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    expect(block).toMatch(/\n6\. 公式重算验证: 用 ExcelAutomate 的 validate_formulas（recalc: true）。没有这个工具时才用下面的脚本[^\n]*不要和建表命令连成一条/);
  });

  it('the built-in xlsx skill puts the chart below the notes, so a long note is not covered by the chart', async () => {
    const resolved = resolveSkillInvocationFromSkills('/xlsx summarize sales.xlsx', ALL_BUILTIN_SKILLS);
    const { block } = await buildSkillInvocationContext(resolved!, '/tmp/skill-work');
    const charts = block.slice(block.indexOf('## 图表'), block.indexOf('## openpyxl 注意事项'));
    expect(charts).toContain('图表的锚点单元格从最后一行说明下面空一行开始');
    expect(charts).toContain('不要把图表放在说明那几行的右边');
  });

  describe('requested deliverable location', () => {
    const skillText = fs.readFileSync(
      fileURLToPath(new URL('../../../../resources/skills/frontend-slides/SKILL.md', import.meta.url)),
      'utf8',
    );
    const hardRules = skillText.slice(skillText.indexOf('## 硬规则'), skillText.indexOf('## 参数理解'));

    it('packaged /ppt skill: a named output file is delivered at the requested path, an unnamed request keeps the default folder', () => {
      expect(hardRules).toContain('成品位置以请求为准');
      expect(hardRules).toContain('合成命令带 `--output <该路径>`');
      expect(hardRules).toContain('`slide-deck/<topic-slug>/` 只放中间文件，不是成品位置');
      expect(hardRules).toContain('请求没有点名时才用默认：输出目录 `slide-deck/<topic-slug>/`，成品是它下面的 `<topic-slug>.pptx`');
      // 文档里的每条合成命令都带着可选的成品位置，模型照抄命令行即可。
      const commands = skillText.split('\n').filter((line) => line.includes('merge-to-pptx-hybrid.mjs'));
      expect(commands).toHaveLength(2);
      for (const command of commands) expect(command).toContain('[--output <pptx-path>]');
    });

    it('packaged /ppt skill: handing the deck to another agent passes the rule on and keeps the final check', () => {
      expect(hardRules).toMatch(/\n7\. \*\*把 deck 交给另一个 agent 做\*\*[^\n]*写明成品的文件名和位置[^\n]*按硬规则 2 交付；汇报完成前自己核对/);
      const delivery = skillText.slice(skillText.indexOf('### 6. 交付'), skillText.indexOf('## 质量要求'));
      expect(delivery).toContain('请求点名了成品位置时，那个位置上的 PPTX 存在且非空；`slide-deck/<topic-slug>/` 里的中间文件不算成品');
    });

    // 收尾检查的两条来路：这一轮自己合成的 deck，和交给 spawn_agent 子代理做的 deck（真实漏发就是这一种：
    // 子代理按技能默认目录落了盘，本轮收尾仍要点名位置的文件）。两条都按请求点名的文件核对。
    const routes: readonly [string, 'composed here' | 'spawned agent'][] = [
      ['deck composed in this run', 'composed here'],
      ['deck handed to a spawned agent', 'spawned agent'],
    ];
    const requestText = '帮我做一份 3 页的项目进展汇报，内容取自 weekly.md，用 minimal 风格，保存为 progress.pptx';
    const createdRoots: string[] = [];

    async function closingCheck(route: 'composed here' | 'spawned agent', deckRelativePath: string) {
      const workRoot = mkdtempSync(path.join(os.tmpdir(), 'neo-deck-location-'));
      createdRoots.push(workRoot);
      const deckDir = path.join(workRoot, 'slide-deck', 'progress');
      mkdirSync(deckDir, { recursive: true });
      writeFileSync(path.join(deckDir, 'slides.json'), '[]\n');
      const deckPath = path.join(workRoot, deckRelativePath);
      mkdirSync(path.dirname(deckPath), { recursive: true });
      writeFileSync(deckPath, Buffer.alloc(2048, 1));
      const compose: Message = {
        id: 'compose', role: 'assistant', content: '', timestamp: 1_700_000_000_050,
        toolCalls: [{ id: 'merge-1', name: 'Bash', arguments: { command: `node merge-to-pptx-hybrid.mjs slide-deck/progress --text-only --theme minimal` } }],
        toolResults: [{ toolCallId: 'merge-1', success: true, output: `Created (text-only): ${deckPath}` }],
      };
      const spawn: Message = {
        id: 'spawn', role: 'assistant', content: '', timestamp: 1_700_000_000_050,
        toolCalls: [
          { id: 'spawn-1', name: 'spawn_agent', arguments: { role: 'coder', waitForCompletion: true, task: `Produce the deck end-to-end following the frontend-slides skill. ${requestText}` } },
          { id: 'list-1', name: 'Bash', arguments: { command: `ls -l ${deckRelativePath}` } },
        ],
        toolResults: [
          { toolCallId: 'spawn-1', success: true, output: 'agent finished' },
          { toolCallId: 'list-1', success: true, output: `-rw-r--r-- 1 user staff 2048 ${deckPath}` },
        ],
      };
      const messages: Message[] = [
        { id: 'request', role: 'user', content: `/ppt ${requestText}`, timestamp: 1_700_000_000_000 },
        route === 'composed here' ? compose : spawn,
        { id: 'final', role: 'assistant', content: '已保存 progress.pptx。', timestamp: 1_700_000_000_100 },
      ];
      const gate = await runDeliverableDiskCheckGate({
        workingDirectory: workRoot, messages, finalText: '已保存 progress.pptx。', repairsUsed: 0,
      });
      return { workRoot, gate };
    }

    afterEach(() => {
      for (const root of createdRoots.splice(0)) {
        if (existsSync(root)) rmSync(root, { recursive: true, force: true });
      }
    });

    describe.each(routes)('%s', (_label, route) => {
      it('the deck left in the skill folder is still reported missing for the requested progress.pptx', async () => {
        const { workRoot, gate } = await closingCheck(route, path.join('slide-deck', 'progress', 'progress.pptx'));
        expect(gate.action).toBe('repair');
        expect(gate.missing).toEqual([
          { claim: { claimed: 'progress.pptx', resolved: path.join(workRoot, 'progress.pptx'), source: 'inferred' }, kind: 'not_on_disk' },
        ]);
      });

      it('the deck written to the requested location passes the closing check', async () => {
        const { gate } = await closingCheck(route, 'progress.pptx');
        expect(gate.action).toBe('pass');
        expect(gate.missing).toEqual([]);
      });
    });
  });
});
