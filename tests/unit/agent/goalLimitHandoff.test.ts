import { buildRuntime } from './conversationRuntimeHarness';
import { describe, expect, it, vi } from 'vitest';
import { GoalModeController } from '../../../src/host/agent/goalModeController';
import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { createInferenceStream } from '../../../src/host/agent/runtime/contextAssembly/inferenceStream';

const locale = vi.hoisted(() => ({ language: 'zh' }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: locale }) }),
}));

const task = 'Read 项目周报.md and write the next actions as three bullet points into summary.md.';
const stale = '这次先做到这里。\n\n**Done**\nRead 项目周报.md. Wrote summary.md.\n**Not done**\nReview.\n**Continue**\nReply "continue".';

async function run(content: string, prompt = task, language = 'zh') {
  locale.language = language;
  const goalMode = new GoalModeController({ goal: prompt, reviewCondition: 'three bullets', maxTurns: 1, tokenBudget: 100000 });
  const { ctx, runtime, modules } = buildRuntime(false, { goalMode });
  ctx.messages.push({ id: 'prior', role: 'assistant', timestamp: 1, content: 'obsolete.md' });
  const handle = vi.spyOn(MessageProcessor.prototype, 'handleTextResponse');
  let forcedPrompt = '';
  modules.contextAssembly.inference.mockImplementation(async () => {
    forcedPrompt = ctx.control.forceFinalResponsePrompt ?? '';
    const stream = createInferenceStream({ runtime: ctx, inferenceRecovery: { consecutiveStreamBreakRounds: 0 } } as Parameters<typeof createInferenceStream>[0], [], new AbortController());
    await stream.streamCallback({ type: 'text', content });
    expect(stream.onSnapshot).toBeUndefined();
    return stream.finish({ type: 'text', content, contentParts: [{ type: 'text', text: content }] });
  });
  await runtime.run(prompt);
  expect(modules.contextAssembly.inference).toHaveBeenCalledTimes(1);
  expect(modules.toolEngine.executeToolCalls).not.toHaveBeenCalled();
  if (content) expect(handle).toHaveBeenCalledOnce();
  handle.mockRestore();
  expect(ctx.onEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'goal_complete', data: expect.objectContaining({ status: 'aborted', turns: 1, reason: expect.objectContaining({ code: 'GOAL_ABORT_TURN_LIMIT' }) }),
  }));
  const stored = ctx.messages.filter(m => m.role === 'assistant' && m.id !== 'prior');
  expect(stored).toHaveLength(1);
  const message = stored[0];
  expect(ctx.onEvent).toHaveBeenCalledWith({ type: 'message', data: message });
  expect(ctx.onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message_delta', data: expect.objectContaining({ path: 'content', text: stale }) }));
  expect(message.contentParts).toEqual([{ type: 'text', text: message.content }]);
  return { text: message.content, forcedPrompt };
}

describe('goal limit handoff', () => {
  it.each([stale, '', '   '])('replaces mixed-language or empty handoff %#', async content => {
    const { text, forcedPrompt } = await run(content);
    expect(forcedPrompt).toContain('不要调用任何工具');
    expect(text).toContain('**已完成**');
    expect(text).toContain('没有留下可见产出');
    expect(text).toContain('**未完成**');
    expect(text).toContain('**如何继续**');
    expect(text).not.toMatch(/Done|Continue|obsolete|summary.md|已读|已写/i);
  });

  it('keeps quoted examples and foreign filenames', async () => {
    const reply = '这次先做到这里。\n**已完成**\n原文如下\n> Done:\n> Not done:\n> Continue:\n**未完成**\n尚未读取 Done.md。\n**如何继续**\n回复「继续」。';
    expect((await run(reply)).text).toBe(reply);
  });

  it('preserves English headings with a literal Chinese filename', async () => {
    const reply = 'Done: No output.\nNot done: Read 项目周报.md.\nContinue: Reply "continue".';
    const result = await run(reply, task, 'en');
    expect(result.forcedPrompt).toContain('Do NOT make any tool calls');
    expect(result.forcedPrompt).toContain('Never claim a file is missing, empty or not created');
    expect(result.text).toBe(reply);
  });

  it('honors an explicit reply language on the live user turn', async () => {
    const reply = 'Terminé : aucun résultat.\nÀ faire : lire 项目周报.md.\nComment continuer : dites « Continuer ».';
    const prompt = task + ' 请全程用法语回复，包括收尾标题。';
    const result = await run(reply, prompt);
    expect(result.text).toBe(reply);
    expect(result.forcedPrompt).toContain('français');
    expect((await run('', prompt)).text).toContain('**À faire**');
  });

  it('rebuilds stale claims in explicitly requested English', async () => {
    const prompt = task + ' Reply in English.';
    const { text, forcedPrompt } = await run(stale, prompt);
    expect(forcedPrompt).toContain('Do NOT make any tool calls');
    expect(text).not.toMatch(/Read 项目周报\.md|Wrote summary\.md|\p{Script=Han}/u);
    expect(text).toContain('This run left no visible output');
    expect(text).toMatch(/\*\*Done\*\*[\s\S]*\*\*Not done\*\*[\s\S]*\*\*Continue\*\*/);
    const valid = 'Done: Nothing yet.\nNot done: Read 项目周报.md.\nContinue: Reply "continue".';
    expect((await run(valid, prompt)).text).toBe(valid);
  });

  it.each(['不要用英文回复，请用法语回复', '请用法语回复，不要用英文回复', "Reply in French. Don't reply in English."])('ignores negated language in %s', async instruction => {
    const { text, forcedPrompt } = await run('', task + ' ' + instruction);
    expect(forcedPrompt).toContain('Répondez entièrement en français');
    expect(text).toContain('**Terminé**');
    expect(text).toContain('Aucun résultat visible');
    expect(text).toContain('**À faire**');
    expect(text).toContain('**Comment continuer**');
    expect(text).not.toMatch(/Done|Not done|\p{Script=Han}/u);
  });
});

describe('explicit handoff language across the goal limit', () => {
  const french = [
    '**Terminé**', 'Aucun résultat visible pour le moment.', '',
    '**À faire**', 'La tâche reste à terminer.', '',
    '**Comment continuer**', 'Répondez « Continuer » pour reprendre.',
  ].join('\n');
  const japanese = [
    '**完了したこと**', 'まだ成果物はありません。', '',
    '**残っていること**', '作業はまだ完了していません。', '',
    '**再開するには**', '「続けて」と返信してください。',
  ].join('\n');

  for (const [label, content] of [['stale', stale], ['blank', '']] as const) {
    it.each([
      ['回复请使用法语。', 'Répondez entièrement en français', french],
      ['请用日语回复', '日本語', japanese],
      ['回复请使用“法语”。', 'Répondez entièrement en français', french],
      ['请用「日语」回复。', '日本語', japanese],
      ["请用'日语'回复。", '日本語', japanese],
      ['Reply in "French".', 'Répondez entièrement en français', french],
    ])('%s overrides Chinese for ' + label, async (instruction, directive, expected) => {
      const { text, forcedPrompt } = await run(content, task + ' ' + instruction);
      expect(text).toBe(expected);
      expect(text).not.toMatch(/summary\.md|项目周报|obsolete|Read|Wrote/);
      expect(forcedPrompt).toContain(directive);
    });
  }

  it('honors reply-first instructions and preserves valid Japanese with a Chinese filename', async () => {
    const reply = 'まだ「项目周报.md」を読んでいません。「続けて」と返信してください。';
    const result = await run(reply, task + ' 回答请使用日文。', 'en');
    expect(result.forcedPrompt).toContain('日本語');
    expect(result.text).toBe(reply);
    expect((await run('', task + ' Respond in Japanese.', 'en')).text).toBe(japanese);
  });

  it.each([stale, ''])('distinguishes data modifiers from reply switches %#', async content => {
    const prompt = '请用法语回复，读取项目周报.md，输出用英文命名的项目数量。';
    const result = await run(content, prompt);
    expect(result.text).toBe(french);
    expect(result.forcedPrompt).toContain('Répondez entièrement en français');
    expect((await run(content, '请用法语回复，读取项目周报.md，输出用英文。')).text).toContain('**Continue**');
  });

  it('does not take language instructions from a quotation or filename', async () => {
    const { text } = await run(stale, '请阅读 `请用日语回复.md`，摘录“回复请使用法语。”');
    expect(text).toContain('**如何继续**');
  });

  it.each([
    '请摘录「请用“法语”回复」。',
    '请阅读“请用「日语」回复.md”。',
    '回复请使用“法语”.md 中的样式。',
    "Quote 'Reply in French.'",
  ])('keeps quoted material opaque in %s', async prompt => {
    const { text, forcedPrompt } = await run('', prompt);
    expect(text).toContain('**如何继续**');
    expect(forcedPrompt).not.toMatch(/français|日本語/);
  });

  it('uses the last affirmative language and ignores exclusions in either order', async () => {
    expect((await run(stale, '请用日语回复，回复改用法语。')).text).toBe(french);
    expect((await run('', '回复请使用法语，不要用日语回复。')).text).toBe(french);
    expect((await run('', '请用日语回复，回复不要使用法语。')).text).toBe(japanese);
  });
});

describe('file work without tool results', () => {
  const prompt = '请读取项目周报.md，把下周要做的事整理成三条要点写入 例会清单.md。请用「日语」回复。';
  const unsupported = '**未完了**\nどちらも実際のファイルはまだ作られていないため、中身は空・未作成のままです。';

  it.each([
    ['「項目周報.md」は存在しません。', '请用「日语」回复。', '「例会清单.md」への書き込み'],
    ['文件不存在。', '', '本次还没有读取「项目周报.md」'],
    ['The file is empty.', 'Reply in English.', "I haven't read “项目周报.md”"],
    ['Le fichier est vide.', 'Reply in French.', 'Je n’ai pas encore lu « 项目周报.md »'],
  ])('does not infer file state from inactivity: %s', async (claim, instruction, pending) => {
    const { text } = await run(claim, prompt.replace('请用「日语」回复。', instruction));
    expect(text).not.toContain(claim);
    expect(text).toContain(pending);
  });

  it('keeps quoted examples and literal filenames intact', async () => {
    const reply = '「ファイルは未作成です」は引用です。「未作成.md」はまだ読んでいません。';
    expect((await run(reply, prompt)).text).toBe(reply);
  });

  it.each([unsupported, ''])('reports pending operations without inventing file state %#', async content => {
    const { text, forcedPrompt } = await run(content, prompt);
    expect(text).not.toMatch(/作られていない|未作成|存在しない|中身は空|見つかりません/);
    expect(text).toContain('**完了したこと**');
    expect(text).toContain('**残っていること**');
    expect(text).toContain('「项目周报.md」の読み取り');
    expect(text).toContain('「例会清单.md」への書き込み');
    expect(text).toContain('まだ行っていません');
    expect(text).toContain('「続けて」と返信してください。');
    expect(forcedPrompt).toContain('本次运行的工具结果');
    expect(forcedPrompt).toContain('文件不存在、为空或尚未创建');
  });
});
