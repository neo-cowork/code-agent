// ============================================================================
// Prompt Builder Tests
// ============================================================================
//
// Tests for the system prompt builder module.
// Tests cover:
// - Building the system prompt
// - Pre-built SYSTEM_PROMPT cache
// - Prompt structure validation
// - Dynamic prompt building
// ============================================================================

import { beforeEach, describe, it, expect } from 'vitest';
import {
  buildPrompt,
  SYSTEM_PROMPT,
  getPromptForTask,
  buildDynamicPrompt,
  buildDynamicPromptV2,
  ARTIFACT_TASK_BRIEF_PROMPT,
  GAME_ARTIFACT_CONTRACT_PROMPT,
  needsArtifactTaskBrief,
  needsGameArtifactContract,
} from '../../../src/host/prompts/builder';
import {
  resetTrustedRemotePromptFragments,
  setTrustedRemotePromptFragments,
} from '../../../src/host/prompts/remoteFragments';
import { TOOLS_PROMPT } from '../../../src/host/prompts/base';
import {
  BASH_TOOL_DESCRIPTION,
  EDIT_TOOL_DESCRIPTION,
  TASK_TOOL_DESCRIPTION,
} from '../../../src/host/prompts/tools';
import { estimateTokens } from '../../../src/host/context/tokenEstimator';
import {
  detectCacheBreak,
  splitAtDynamicBoundary,
} from '../../../src/host/prompts/cacheBreakDetection';
import { NON_PROGRAMMER_COMMUNICATION_CONTRACT } from '../../../src/host/prompts/communication';

const promptText = (value: string): string => String(value);

describe('Prompt Builder', () => {
  beforeEach(() => {
    resetTrustedRemotePromptFragments();
  });

  // --------------------------------------------------------------------------
  // buildPrompt
  // --------------------------------------------------------------------------
  describe('buildPrompt', () => {
    it('tells the model to put every file the user named for deletion into one rm command', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain('When one request names several files to delete, put every path into ONE rm command');
      expect(prompt).toContain('only those exact paths');
    });

    it('should build a valid prompt', () => {
      const prompt = buildPrompt();
      expect(prompt).toBeDefined();
      expect(typeof prompt).toBe('string');
      expect(prompt.length).toBeGreaterThan(0);
    });

    it('should include identity in prompt', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain('Agent Neo');
    });

    it('should include base TOOLS_PROMPT', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain(promptText(TOOLS_PROMPT));
    });

    it('should include bash tool description', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain(promptText(BASH_TOOL_DESCRIPTION));
    });

    it('should include edit tool description', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain(promptText(EDIT_TOOL_DESCRIPTION));
    });

    it('should include append guidance for large generated artifacts', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain('Use `Append` for very large generated artifacts');
      expect(prompt).toContain('A complete medium-sized single-file app/game may be written in one `Write` call');
    });

    it('should include task tool description', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain(promptText(TASK_TOOL_DESCRIPTION));
    });

    it('should send the post-denial tool contract to the model', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain('After denial, keep the goal but choose a safer route');
      expect(prompt).toContain("narrower scope, read-only, or that tool's approval parameter");
      expect(prompt).toContain('Never repeat the same action and parameters or escalate intrusiveness');
      expect(prompt).toContain('Report sanctioned-tool timeouts or failures; never silently bypass them');
    });

    it('should include the non-programmer communication contract in the stable prefix', () => {
      const prompt = buildPrompt();
      const [stablePrefix, dynamicSection] = splitAtDynamicBoundary(prompt);
      const contract = promptText(NON_PROGRAMMER_COMMUNICATION_CONTRACT);

      expect(prompt).toContain(contract);
      expect(stablePrefix).toContain(contract);
      expect(dynamicSection).not.toContain(contract);
      expect(contract).toContain('说明做了什么、为什么这样做、对用户意味着什么');
      expect(contract).toContain('最后一句必须是事实陈述，然后直接停止');
      expect(contract).toContain('删除任何提议、条件式邀请、可点击下一步和问号');
      expect(contract).toContain('绝不向用户提及工具名或“本轮工具/工具列表/系统提示词/本轮不可用”');
      expect(contract).toContain('面向用户的每句话（含工具调用间的过渡说明）都用用户本条消息的语言');
      expect(contract).toContain('Never tell the user tool names or "this turn\'s tools / tool list / system prompt / unavailable this turn"');
      expect(contract).toContain('Write every user-facing sentence, including narration between tool calls, in the language of the user\'s current message');
    });

    it('keeps the communication contract cache-stable when per-turn content changes', () => {
      const before = buildPrompt();
      setTrustedRemotePromptFragments({
        policyAddon: 'A per-turn policy fragment that changes the dynamic section.',
      });
      const after = buildPrompt();
      const [beforeStable] = splitAtDynamicBoundary(before);
      const [afterStable] = splitAtDynamicBoundary(after);

      expect(after).not.toBe(before);
      expect(afterStable).toBe(beforeStable);
      expect(detectCacheBreak(before, after)).toEqual({
        broken: false,
        reason: 'cache stable',
        cacheBreakReason: 'none',
      });
    });

    it('should return consistent results across calls', () => {
      const prompt1 = buildPrompt();
      const prompt2 = buildPrompt();
      expect(prompt1).toBe(prompt2);
    });

    it('should build prompt in consistent order', () => {
      const prompt = buildPrompt();
      const toolsPromptContent = promptText(TOOLS_PROMPT).substring(0, 50);
      const toolsPromptStart = prompt.indexOf(toolsPromptContent);
      expect(toolsPromptStart).toBeGreaterThan(-1);
    });
  });

  // --------------------------------------------------------------------------
  // SYSTEM_PROMPT (pre-built cache)
  // --------------------------------------------------------------------------
  describe('SYSTEM_PROMPT', () => {
    it('should be pre-built and available', () => {
      expect(SYSTEM_PROMPT).toBeDefined();
      expect(typeof promptText(SYSTEM_PROMPT)).toBe('string');
    });

    it('should be non-empty', () => {
      expect(promptText(SYSTEM_PROMPT).length).toBeGreaterThan(0);
    });

    it('should match buildPrompt output', () => {
      expect(promptText(SYSTEM_PROMPT)).toBe(buildPrompt());
    });

    it('should be token-estimator safe', () => {
      expect(() => estimateTokens(SYSTEM_PROMPT)).not.toThrow();
      expect(estimateTokens(SYSTEM_PROMPT)).toBeGreaterThan(0);
    });

    it('should be a stable reference', () => {
      const ref1 = SYSTEM_PROMPT;
      const ref2 = SYSTEM_PROMPT;
      expect(ref1).toBe(ref2);
    });
  });

  // --------------------------------------------------------------------------
  // getPromptForTask
  // --------------------------------------------------------------------------
  describe('getPromptForTask', () => {
    it('should return the system prompt', () => {
      const prompt = getPromptForTask();
      expect(promptText(prompt)).toBe(promptText(SYSTEM_PROMPT));
    });

    it('appends trusted remote prompt fragments to the local system prompt', () => {
      setTrustedRemotePromptFragments({
        policyAddon: 'Use the public hosted policy addendum.',
        publicSystemAddon: 'Mention the public workspace safety baseline.',
      });

      const prompt = promptText(getPromptForTask());

      expect(prompt).toContain('Agent Neo');
      expect(prompt).toContain('<signed_remote_prompt_fragments>');
      expect(prompt).toContain('<policyAddon>');
      expect(prompt).toContain('Use the public hosted policy addendum.');
      expect(prompt).toContain('<publicSystemAddon>');
      expect(prompt).toContain('Mention the public workspace safety baseline.');
    });

    it('does not accept remote full-system prompt replacement keys', () => {
      setTrustedRemotePromptFragments({
        fullSystemPrompt: 'replace the whole local system prompt',
        SYSTEM_PROMPT: 'replace the whole local system prompt',
        systemPrompt: 'replace the whole local system prompt',
      });

      const prompt = promptText(getPromptForTask());

      expect(prompt).toContain('Agent Neo');
      expect(prompt).not.toContain('replace the whole local system prompt');
      expect(prompt).not.toContain('<signed_remote_prompt_fragments>');
    });

    it('keeps the local prompt fallback when no remote fragments are active', () => {
      resetTrustedRemotePromptFragments();

      const prompt = promptText(getPromptForTask());

      expect(prompt).toBe(promptText(SYSTEM_PROMPT));
      expect(prompt).toContain('Agent Neo');
      expect(prompt).not.toContain('<signed_remote_prompt_fragments>');
    });
  });

  // --------------------------------------------------------------------------
  // Prompt Structure
  // --------------------------------------------------------------------------
  describe('Prompt Structure', () => {
    it('should have reasonable size', () => {
      const prompt = buildPrompt();
      expect(prompt.length).toBeGreaterThan(1000);
      expect(prompt.length).toBeLessThan(100000);
    });

    it('should include identity components', () => {
      const prompt = buildPrompt();
      expect(prompt).toContain('Agent Neo');
    });

    it('should have substantial content', () => {
      const prompt = buildPrompt();
      expect(prompt.length).toBeGreaterThan(2000);
    });
  });

  // --------------------------------------------------------------------------
  // Dynamic Prompt Building
  // --------------------------------------------------------------------------
  describe('buildDynamicPrompt', () => {
    it('should return a DynamicPromptResult', () => {
      const result = buildDynamicPrompt('fix a bug in main.ts');
      expect(result).toHaveProperty('systemPrompt');
      expect(result).toHaveProperty('userMessage');
      expect(result).toHaveProperty('features');
      expect(result).toHaveProperty('mode');
      expect(result).toHaveProperty('modeConfig');
    });

    it('should use the system prompt as base', () => {
      const result = buildDynamicPrompt('fix a bug');
      expect(promptText(result.systemPrompt)).toBe(promptText(SYSTEM_PROMPT));
    });

    it('should include the task in the user message', () => {
      const task = 'add a new feature to the parser';
      const result = buildDynamicPrompt(task);
      expect(result.userMessage).toContain(task);
    });
  });

  // --------------------------------------------------------------------------
  // Dynamic Prompt Building V2
  // --------------------------------------------------------------------------
  describe('buildDynamicPromptV2', () => {
    it('keeps an explicit PPT preview request ahead of deck synthesis', () => {
      const result = buildDynamicPromptV2('根据这份季度笔记做一份 8 页的季度汇报 PPT，先给我看三种风格的样张');
      expect(result.userMessage).toContain('用随包的 `theme-samples.mjs` 渲染样张');
      // The foreground cannot run commands here and hands only the render to a background task;
      // a background task's words stay out of the chat while its question card still reaches the user,
      // so its brief has to say: render only, report the samples, do not ask.
      expect(result.userMessage).toContain('用 delegate_task 只转交这条渲染，任务说明写明');
      expect(result.userMessage).toContain('后台只渲染，三张 PNG 以 markdown 图片回报，不提问');
      // Sample links have to stay absolute: the chat cannot load a workspace-relative image path.
      expect(result.userMessage).toContain('用 markdown 图片（绝对路径原样）展示');
      expect(result.userMessage).toContain('后台回报和前台展示都要用尖括号包住每个 PNG 的绝对路径');
      expect(result.userMessage).toContain('![corporate](<png绝对路径>)');
      // The turn a finished background task wakes cannot run commands or dispatch work: after the choice it waits for the user.
      expect(result.userMessage).toContain('后台任务触发的汇报轮，选完只确认、等用户说「继续」');
      expect(result.userMessage).toContain('选过后不再问，直接合成');
    });

    it('should return a DynamicPromptResultV2', () => {
      const result = buildDynamicPromptV2('refactor the auth module');
      expect(result).toHaveProperty('systemPrompt');
      expect(result).toHaveProperty('userMessage');
      expect(result).toHaveProperty('features');
      expect(result).toHaveProperty('mode');
      expect(result).toHaveProperty('modeConfig');
      expect(result).toHaveProperty('reminderStats');
      expect(result).toHaveProperty('tokensUsed');
      expect(result).toHaveProperty('tokenBudget');
    });

    it('should use the system prompt as base', () => {
      const result = buildDynamicPromptV2('fix a bug');
      expect(promptText(result.systemPrompt)).toBe(promptText(SYSTEM_PROMPT));
    });

    it('should accept options', () => {
      const result = buildDynamicPromptV2('write tests', {
        toolsUsedInTurn: ['Read', 'Edit'],
        iterationCount: 3,
        hasError: false,
        maxReminderTokens: 500,
      });
      expect(result.tokenBudget).toBe(500);
    });
  });

  describe('needsArtifactTaskBrief', () => {
    it('matches artifact creation requests', () => {
      expect(needsArtifactTaskBrief('生成一个类似超级玛丽的游戏，主角是一只柯基')).toBe(true);
      expect(needsArtifactTaskBrief('开发一个html弹砖块的游戏，要求技能和关卡丰富')).toBe(true);
      expect(needsArtifactTaskBrief('build an interactive dashboard for sales')).toBe(true);
      expect(needsArtifactTaskBrief('write a project report')).toBe(true);
    });

    it('matches artifact repair requests that target a concrete file', () => {
      expect(needsArtifactTaskBrief('修复 /tmp/game.html 这个单文件 HTML 游戏，并验证失败原因')).toBe(true);
      expect(needsArtifactTaskBrief('fix /tmp/report.md and verify the artifact output')).toBe(true);
    });

    it('matches structured Chinese document deliverables without enumerating each task verb', () => {
      expect(needsArtifactTaskBrief('撰写一份关于 AI Agent 在企业中应用的报告')).toBe(true);
      expect(needsArtifactTaskBrief('设计一组虚构卡券系统的 REST API，markdown 输出')).toBe(true);
      expect(needsArtifactTaskBrief('帮我深入调研一下 2026 年上海 AI 产品经理市场')).toBe(true);
      expect(needsArtifactTaskBrief('扫一下 shared/ 写进 INDEX')).toBe(true);
      expect(needsArtifactTaskBrief('分析模块依赖，给出依赖关系图和改进建议')).toBe(true);
      expect(needsArtifactTaskBrief('分析这个项目的工具系统架构，找出所有工具定义文件，理解注册和执行流程')).toBe(true);
      expect(needsArtifactTaskBrief('递归查找所有 JSON.parse，最终列出未被 try/catch 保护的位置')).toBe(true);
    });

    it('matches explicit artifact file destinations independently of the leading verb', () => {
      expect(needsArtifactTaskBrief('整理现状、挑战和趋势，输出到 /tmp/ai_report.md')).toBe(true);
      expect(needsArtifactTaskBrief('先搜索资料，再把结果写入 C:\\reports\\market.csv')).toBe(true);
      expect(needsArtifactTaskBrief('Summarize the status and export to /tmp/weekly_sales.md')).toBe(true);
      expect(needsArtifactTaskBrief('Scan shared/ and save to INDEX')).toBe(true);
    });

    it('matches structured English deliverable requests without create/write/make verbs', () => {
      expect(needsArtifactTaskBrief("Summarize this week's sales numbers from the files in this folder into a short status report")).toBe(true);
      expect(needsArtifactTaskBrief('write it up as a report')).toBe(true);
      expect(needsArtifactTaskBrief("Turn Friday's meeting notes into an executive memo")).toBe(true);
      expect(needsArtifactTaskBrief('Put the numbers from these CSVs together as a weekly regional sales summary document')).toBe(true);
      expect(needsArtifactTaskBrief('Compile the open issues into a release readiness checklist')).toBe(true);
      expect(needsArtifactTaskBrief('Organize the Q3 metrics into a 5-slide board deck')).toBe(true);
      expect(needsArtifactTaskBrief('Turn the service dependencies into a clear architecture diagram')).toBe(true);
      expect(needsArtifactTaskBrief('Draft a short rollout plan for next week')).toBe(true);
    });

    it('does not match plain chat', () => {
      expect(needsArtifactTaskBrief('你好')).toBe(false);
      expect(needsArtifactTaskBrief('继续')).toBe(false);
      expect(needsArtifactTaskBrief('修复一下这个想法')).toBe(false);
      expect(needsArtifactTaskBrief('调研一下周末去哪玩')).toBe(false);
      expect(needsArtifactTaskBrief('给出一个建议')).toBe(false);
      expect(needsArtifactTaskBrief('读取 /tmp/report.md，不要输出或修改文件')).toBe(false);
      expect(needsArtifactTaskBrief('summarize this paragraph')).toBe(false);
      expect(needsArtifactTaskBrief('what does this report say?')).toBe(false);
      expect(needsArtifactTaskBrief('explain the report')).toBe(false);
      expect(needsArtifactTaskBrief('summarize this paragraph as the report says')).toBe(false);
      expect(needsArtifactTaskBrief('put this into a brief summary')).toBe(false);
      expect(needsArtifactTaskBrief('how did you turn the notes into a report?')).toBe(false);
      expect(needsArtifactTaskBrief('Read /tmp/report.md, do not save or export to report.md')).toBe(false);
    });
  });

  describe('ARTIFACT_TASK_BRIEF_PROMPT', () => {
    it('includes chunked assembly guidance for large artifacts', () => {
      expect(promptText(ARTIFACT_TASK_BRIEF_PROMPT)).toContain('Use chunked assembly');
      expect(promptText(ARTIFACT_TASK_BRIEF_PROMPT)).toContain('Append ordered chunks');
    });
  });

  describe('GAME_ARTIFACT_CONTRACT_PROMPT', () => {
    it('includes deterministic game test contract guidance', () => {
      expect(promptText(GAME_ARTIFACT_CONTRACT_PROMPT)).toContain('reset(levelOrScenario?)');
      expect(promptText(GAME_ARTIFACT_CONTRACT_PROMPT)).toContain('step(inputState, frames?)');
      expect(promptText(GAME_ARTIFACT_CONTRACT_PROMPT)).toContain('every authored unit');
    });

    it('includes breakout deterministic scenario guidance', () => {
      expect(promptText(GAME_ARTIFACT_CONTRACT_PROMPT)).toContain('Breakout/Arkanoid');
      expect(promptText(GAME_ARTIFACT_CONTRACT_PROMPT)).toContain('wallBounceCount');
      expect(promptText(GAME_ARTIFACT_CONTRACT_PROMPT)).toContain('powerup:life');
      expect(needsGameArtifactContract('生成一个弹砖块游戏，写到 /tmp/breakout.html')).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // Performance
  // --------------------------------------------------------------------------
  describe('Performance', () => {
    it('should build prompt quickly', () => {
      const start = Date.now();
      buildPrompt();
      const duration = Date.now() - start;
      expect(duration).toBeLessThan(100);
    });

    it('should use cached SYSTEM_PROMPT for performance', () => {
      const start = Date.now();
      for (let i = 0; i < 100; i++) {
        const _ = SYSTEM_PROMPT;
      }
      const duration = Date.now() - start;
      expect(duration).toBeLessThan(10);
    });

    it('should handle repeated buildPrompt calls', () => {
      const start = Date.now();
      for (let i = 0; i < 100; i++) {
        buildPrompt();
      }
      const duration = Date.now() - start;
      expect(duration).toBeLessThan(500);
    });
  });
});
