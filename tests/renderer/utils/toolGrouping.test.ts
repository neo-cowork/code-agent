import { describe, expect, it } from 'vitest';
import {
  extractAssistantProgressSummary,
  extractThinkingSummary,
  removePromotedAssistantProgressFromThinking,
  sanitizeThinkingForDisplay,
} from '../../../src/renderer/utils/toolGrouping';
import { isInternalThinkingLine } from '../../../src/renderer/utils/internalThinkingLine';
import * as commandCenterSchemas from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter.schema';

describe('thinking display helpers', () => {
  it('filters runtime diagnostics from displayed thinking', () => {
    const text = [
      '[runtime] 上下文预算跳过 persistent system context #1：预计 6354/6000 tokens',
      '[runtime] 上下文预算保留必需 persistent system context #1：预计 6354/6000 tokens',
      'The user asked me to run the validation command.',
      'I now have the results.',
    ].join('\n');

    expect(sanitizeThinkingForDisplay(text)).toBe(
      'The user asked me to run the validation command.\nI now have the results.',
    );
  });

  // Reasoning recorded in a real run after a dropped contract folder was delegated.
  const argumentPlan = [
    "The user's message is in Chinese, so the title and short_name should be in Chinese (short_name should be 2–4 CJK characters).",
    '',
    "Let's create the delegate_task:",
    '- title: A one-sentence title in Chinese',
    '- short_name: 2–4 CJK characters, e.g., 合同要点',
    '- lane_key, submission_key: some kind of ID',
    '- prompt: Self-contained, including the exact PDF path',
    '- inputs: The path to the PDF',
    '- outputs: Probably the expected output file, e.g., 合同要点.md',
    '',
    'According to the instructions: "When delegating, put the exact PDF path in the task inputs and describe the work in plain language without mentioning tool names: read the PDF document directly, without using shell extraction."',
    '',
    'After that, reply with a single sentence in Chinese.',
  ];

  it('drops the whole argument plan of a delegated task from displayed thinking', () => {
    expect(sanitizeThinkingForDisplay(argumentPlan.join('\n'))).toBe('After that, reply with a single sentence in Chinese.');
    // The plan has no call name in front of it, or marks the keys up.
    expect(sanitizeThinkingForDisplay('I will hand this off.\n1. **title**: 合同要点\n2. `lane_key`: contract\n\n3. prompt: read it\nThen report.'))
      .toBe('I will hand this off.\nThen report.');
  });

  it('never shows part of an argument plan while it is still streaming', () => {
    const full = argumentPlan.join('\n');
    for (let end = 1; end <= full.indexOf('After that'); end += 1) {
      const visible = sanitizeThinkingForDisplay(full.slice(0, end)) ?? '';
      expect(visible).not.toMatch(/short_name|lane_key|submission_key|tool names|^- /m);
    }
  });

  it('keeps ordinary lists and user column names in displayed thinking', () => {
    const text = [
      'The contract says:',
      '- service: weekly cleaning',
      '- fee: 260 yuan per visit',
      'The sheet has order_id and start_date columns.',
      'I should mention the tools the cleaner brings.',
      'The tool names column lists three drills.',
    ].join('\n');
    expect(sanitizeThinkingForDisplay(text)).toBe(text);
  });

  it.each([
    'No mention of internal tool names or paths.',
    'Also I should not mention tool names.',
    'Describe the work in plain words without naming any tool.',
    'Keep internal paths and tool names out of replies.',
    '回复里不要出现工具函数名。',
    'Report concisely and mention the file. No tool names.',
    "I should present it in the user's language (Chinese), plainly, without tool names or internal IDs.",
  ])('hides an echoed reply rule: %s', (line) => {
    expect(isInternalThinkingLine(line)).toBe(true);
  });

  it('hides planned PDF shell commands', () => {
    expect(isInternalThinkingLine('Let me just run pdftotext plainly to confirm the full text.')).toBe(true);
    expect(isInternalThinkingLine('Check the page count with pdfinfo.')).toBe(true);
  });

  it('treats every compound argument of the background task tools as internal', () => {
    const names = Object.values(commandCenterSchemas)
      .flatMap((schema) => Object.keys(schema.inputSchema.properties ?? {}))
      .filter((name) => name.includes('_'));
    expect(names).toContain('lane_key');
    for (const name of [...names, 'file_path']) {
      expect(isInternalThinkingLine(`I need to retry with ${name} specified.`), name).toBe(true);
    }
  });

  it('hides thinking when only runtime diagnostics are present', () => {
    const text = [
      '[runtime] 上下文预算跳过 persistent system context #1：预计 6354/6000 tokens',
      '[runtime] 上下文预算压缩 base prompt：保留必需 game artifact contract',
    ].join('\n');

    expect(sanitizeThinkingForDisplay(text)).toBeUndefined();
    expect(extractThinkingSummary(text)).toBeNull();
  });

  it('compacts streamed thinking whitespace and drops incremental duplicates', () => {
    const text = [
      'The user wants me to run a simple bash command.',
      '',
      '',
      'The user wants me to run a simple bash command and report the output.',
      '',
      '',
      'The output was truncated. Let me get the full output.',
      'The output was truncated. Let me get the full output.',
    ].join('\n');

    expect(sanitizeThinkingForDisplay(text)).toBe(
      'The user wants me to run a simple bash command and report the output.\n\nThe output was truncated. Let me get the full output.',
    );
  });

  it('compacts repeated sentence loops inside one streamed thinking line', () => {
    const repeated = Array.from({ length: 6 }, () =>
      '老公，萌萌看到了。这是我们的聊天记录，显示在 Code Agent 的界面里。'
    ).join('');

    expect(sanitizeThinkingForDisplay(repeated)).toBe(
      '老公，萌萌看到了。这是我们的聊天记录，显示在 Code Agent 的界面里。',
    );
  });

  it('summarizes the first non-runtime thinking line', () => {
    const text = [
      '[runtime] 上下文预算跳过 artifact repair focus：预计 6763/6000 tokens',
      'The user asked me to run the validation command and report the results.',
    ].join('\n');

    expect(extractThinkingSummary(text)).toBe(
      'The user asked me to run the validation command and repor...',
    );
  });

  it('promotes concise action/result thinking into progress prose', () => {
    expect(extractAssistantProgressSummary(
      '找到了问题所在！_check_model_versions_age 函数在 line 150 触发 set -e。让我修复它然后启动团队。',
    )).toBe(
      '找到了问题所在！_check_model_versions_age 函数在 line 150 触发 set -e。修复它然后启动团队。',
    );

    expect(extractAssistantProgressSummary(
      '好，内容团队启动！先初始化团队状态：',
    )).toBe('内容团队启动！先初始化团队状态');
  });

  it('keeps low-signal deliberation inside collapsed thinking only', () => {
    expect(extractAssistantProgressSummary(
      '用户让我启动 agent team 来陪聊天。我需要先检查 agents.sh。',
    )).toBeNull();
  });

  it('removes promoted progress prose from the displayed thinking body', () => {
    const text = [
      '好，内容团队启动！先初始化团队状态：',
      '接下来要调用团队初始化命令。',
    ].join('\n');

    const progress = extractAssistantProgressSummary(text);

    expect(progress).toBe('内容团队启动！先初始化团队状态');
    expect(removePromotedAssistantProgressFromThinking(text, progress)).toBe(
      '接下来要调用团队初始化命令。',
    );
  });

  it('hides the thinking block when all visible thinking was promoted', () => {
    const text = '好，内容团队启动！先初始化团队状态：';
    const progress = extractAssistantProgressSummary(text);

    expect(removePromotedAssistantProgressFromThinking(text, progress)).toBeUndefined();
  });

  it('recognises Chinese progress sentences via regex matchers and normalizes leading phrases', () => {
    const progress = extractAssistantProgressSummary(
      '现在来让我先定位问题所在，正在修复加载失败并准备下一步验证通过。',
    );

    expect(progress).toBe('现在先定位问题所在，正在修复加载失败并准备下一步验证通过。');
  });
});
