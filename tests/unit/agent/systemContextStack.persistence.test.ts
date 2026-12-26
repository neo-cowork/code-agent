import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import {
  createChildRunTraceContext,
  createRunTraceContext,
  withRunTraceContext,
} from '../../../src/host/telemetry/runTraceContext';

const sessionManagerState = vi.hoisted(() => ({
  addMessage: vi.fn(),
  addMessageToSession: vi.fn(),
}));

const ledgerState = vi.hoisted(() => ({
  upsertEvents: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManagerState,
}));

vi.mock('../../../src/host/context/contextEventLedger', () => ({
  getContextEventLedger: () => ledgerState,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  MAX_PERSISTENT_SYSTEM_CONTEXT_TOKENS: 8000,
  MAX_PERSISTENT_SYSTEM_CONTEXT_ITEMS: 20,
  MAX_PERSISTENT_SYSTEM_CONTEXT_ITEM_TOKENS: 1000,
  normalizePersistentSystemContextKey: (content: string) => content.trim().replace(/\s+/g, ' '),
}));

import { backgroundWakePromptHead } from '../../../src/host/agent/runtime/backgroundWakeMessage';
import { userFacingMessage } from '../../../src/host/agent/runtime/narrationSuppression';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { createInferenceStream } from '../../../src/host/agent/runtime/contextAssembly/inferenceStream';
import { addAndPersistMessage, STREAM_BREAK_SEGMENT_MARKER } from '../../../src/host/agent/runtime/contextAssembly/systemContextStack';

function makeCtx(sessionId: string): any {
  return {
    runtime: {
      sessionId,
      agentId: 'agent-1',
      messages: [],
    },
    recordContextEventsForMessage: vi.fn(),
  };
}

const ui = vi.hoisted(() => ({ language: 'zh' }));
vi.mock('../../../src/host/services/core/configService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/services/core/configService')>(),
  getConfigService: () => ({ getSettings: () => ({ ui: { language: ui.language } }) }),
}));

const pptThemes = ['corporate', 'minimal', 'bold-editorial'];
const pptSamples = pptThemes.map((theme) => `/work/Q3 report/slides-1/theme-samples/${theme}.png`);
const pptImages = pptThemes.map((theme, i) => `![${theme}](<${pptSamples[i]}>)`);
/** What the host writes over the style card, and after the choice: the look of each packaged theme as it is rendered. */
const pptLooks = {
  zh: ['浅色底配蓝色强调', '白底配深色强调', '深色底配琥珀色强调'],
  en: ['pale background with a blue accent', 'white background with a dark accent', 'dark background with an amber accent'],
};
const samplesText = (language: 'zh' | 'en') => [
  language === 'en' ? 'The three style samples are ready. They all show the same slide.' : '三种风格的样张做好了，画的是同一页内容。',
  ...pptThemes.flatMap((theme, i) => [pptImages[i], `**${theme}**${language === 'en' ? ': ' : '：'}${pptLooks[language][i]}`]),
].join('\n\n');
const chosenText = (language: 'zh' | 'en', theme: string) => {
  const look = pptLooks[language][pptThemes.indexOf(theme)];
  return language === 'en'
    ? `The deck will use the ${theme} style (${look}). Press the button below to start building it.\n\n[Build the full slide deck in the ${theme} style](!send)`
    : `已选定 ${theme} 风格（${look}），点下面的按钮就开始合成整套 PPT。\n\n[用 ${theme} 合成整套 PPT](!send)`;
};

/** A packaged preview wake as foregroundWake starts it: the user's request, then the hidden Chinese prompt. */
function makePptWake(request: string) {
  const ctx = makeCtx('ppt-wake');
  ctx.generateId = () => 'ppt-partial';
  const prompt = `${backgroundWakePromptHead('Style samples', '完成')}${pptImages.join('\n\n')}`;
  const onEvent = vi.fn();
  Object.assign(ctx.runtime, { workingDirectory: '/trip', runId: 'ppt-wake', control: {}, turn: new TurnState(), onEvent });
  // As in a live run: the model-facing prompt carries turn context around the wake text.
  ctx.runtime.turn.beginRun(wrapWithTurnSystemContext(['<session_command_center>\n后台任务由宿主安排。\n</session_command_center>'], prompt));
  ctx.runtime.messages.push(
    { id: 'request', role: 'user', content: request, timestamp: 0 },
    { id: 'wake', role: 'user', isMeta: true, content: prompt, timestamp: 1, metadata: { relayedInput: { source: 'background-wake', taskId: 'ppt-task' }, pptSamples } },
  );
  return { ctx, onEvent };
}

const styleQuestion = (labels: string[]) => ({
  id: 'style', name: 'AskUserQuestion',
  arguments: { questions: [{ header: 'Style', question: 'Which style?', options: labels.map((label) => ({ label })) }] },
});

describe('systemContextStack.addAndPersistMessage', () => {
  beforeEach(() => {
    ui.language = 'zh';
    delete process.env.CODE_AGENT_CLI_MODE;
    sessionManagerState.addMessage.mockReset();
    sessionManagerState.addMessageToSession.mockReset();
    ledgerState.upsertEvents.mockReset();
  });

  it('holds split wake drafts out of deltas, cancellation partials and reconnect snapshots until clean publication', async () => {
    const ctx = makeCtx('wake-stream');
    const onEvent = vi.fn();
    const turn = new TurnState();
    Object.assign(ctx.runtime, { workingDirectory: '/trip', runId: 'wake', control: {}, turn, onEvent });
    ctx.runtime.messages.push({
      role: 'user', content: 'Report',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'trip' } },
    });
    const stream = createInferenceStream(ctx, [], new AbortController());
    const content = '/trip/out.md [Next](!send) [Save](!add) [Task](!ticket)\n\n';
    await stream.streamCallback('/tri');
    await stream.streamCallback({ type: 'text', content: 'p/out.md [Next](!se' });
    await stream.streamCallback({ type: 'text', content: content.slice(content.indexOf('nd)')) });
    await stream.streamCallback({ type: 'reasoning', content });
    const response = await stream.finish({ type: 'text', content });
    stream.settle(true);
    expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message_delta' }));
    expect(turn.lastStreamedContent).toBe('');
    expect(stream.onSnapshot).toBeUndefined();
    const reply: Message = { id: 'result', role: 'assistant', timestamp: 1, thinking: content, content: response.content ?? '' };
    await addAndPersistMessage(ctx, reply);
    expect(reply.thinking?.trim()).toBe('out.md Next Save Task');
    expect(reply.content.trim()).toBe('out.md Next Save Task');

    ctx.runtime.messages.push({ role: 'user', content: 'Report' });
    const foreground = createInferenceStream(ctx, [], new AbortController());
    await foreground.streamCallback(content);
    await foreground.finish({ type: 'text', content });
    foreground.settle(true);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: expect.stringContaining('[Next](!send)') }),
    }));
  });

  it('publishes and saves only the clean wake segment before B2 resumes, retaining a clean partial on error', async () => {
    const ctx = makeCtx('wake-break');
    const onEvent = vi.fn();
    const turn = new TurnState();
    ctx.generateId = () => 'partial';
    Object.assign(ctx.runtime, { workingDirectory: '/trip', control: {}, turn, onEvent });
    ctx.runtime.messages.push({
      role: 'user', content: 'Report',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'trip' } },
    });
    const stream = createInferenceStream(ctx, [], new AbortController());
    await stream.streamCallback('/trip/out.md [Next](!se');
    await stream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await stream.streamCallback('nd)');
    await stream.streamCallback({ type: 'reconnecting', segment: 'b2', attempt: 2 });
    await stream.streamCallback({ type: 'stream_break' });
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
      'stream_reconnecting', 'message_delta', 'stream_reconnecting',
    ]);
    expect(onEvent.mock.calls[1][0].data.text).toBe('out.md Next');
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('wake-break', expect.objectContaining({
      content: 'out.md Next' + STREAM_BREAK_SEGMENT_MARKER,
    }));
    expect(turn.lastStreamedContent).toBe('');
    await stream.streamCallback('/trip/more.md [Save](!add)');
    stream.settle(false);
    expect(turn.lastStreamedContent).toBe('more.md Save');
    expect(onEvent).toHaveBeenCalledTimes(3);
  });

  it('cleans wake narration around tool calls without rewriting tool arguments or order', async () => {
    const ctx = makeCtx('wake-tools');
    ctx.runtime.workingDirectory = '/trip';
    ctx.runtime.messages.push({
      role: 'user', content: 'Report',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'trip' } },
    });
    const reply: Message = {
      id: 'intermediate', role: 'assistant', timestamp: 1, content: '/trip/out.md [Next](!send)',
      toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: '/trip/out.md' } }],
      contentParts: [
        { type: 'text', text: '/trip/out.md ' },
        { type: 'tool_call', toolCallId: 'read' },
        { type: 'text', text: '[Next](!send)' },
      ],
    };
    await addAndPersistMessage(ctx, reply);
    expect(reply.content).toBe('out.md Next');
    expect(reply.contentParts).toEqual([
      { type: 'text', text: 'out.md ' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'text', text: 'Next' },
    ]);
    expect(reply.toolCalls?.[0].arguments.path).toBe('/trip/out.md');
  });

  it('cleans regenerated background wake replies before persistence and leaves later foreground replies alone', async () => {
    const ctx = makeCtx('wake-session');
    ctx.runtime.workingDirectory = '/trip';
    ctx.runtime.messages.push({
      role: 'user', content: '后台任务 行程 已完成，结果摘要：trip-summary.md',
      metadata: { relayedInput: { source: 'background-wake' } },
    });
    const content = `/trip/trip-summary.md ${homedir()}/Documents/x.md [Next](!send)`;
    const reply: Message = {
      id: 'reply', role: 'assistant', timestamp: 123, content, contentParts: [{ type: 'text', text: content }],
    };
    await addAndPersistMessage(ctx, reply);
    const clean = 'trip-summary.md ~/Documents/x.md Next';
    expect(reply.content).toBe(clean);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('wake-session', expect.objectContaining({
      content: clean, contentParts: [{ type: 'text', text: clean }],
    }));

    ctx.runtime.messages.push({ role: 'user', content: 'What next?' });
    const ordinary: Message = { id: 'ordinary', role: 'assistant', timestamp: 125, content };
    await addAndPersistMessage(ctx, ordinary);
    expect(ordinary.content).toBe(content);
  });

  it('keeps only the chosen PPT sample compose link clickable in a packaged preview wake', async () => {
    const ctx = makeCtx('ppt-wake-compose');
    ctx.generateId = () => 'ppt-partial';
    const onEvent = vi.fn();
    const turn = new TurnState();
    Object.assign(ctx.runtime, { workingDirectory: '/trip', runId: 'ppt-wake', control: {}, turn, onEvent });
    ctx.runtime.messages.push(
      {
        role: 'user',
        content: '后台任务 样张 已完成',
        metadata: { relayedInput: { source: 'background-wake', taskId: 'ppt-task' }, pptSamples },
      },
      {
        id: 'ask',
        role: 'assistant',
        timestamp: 1,
        content: '',
        toolCalls: [{
          id: 'style',
          name: 'AskUserQuestion',
          arguments: { questions: [{ header: '风格', question: '选风格', options: [{ label: 'corporate' }, { label: 'minimal' }, { label: 'bold-editorial' }] }] },
        }],
      },
      {
        id: 'answer',
        role: 'tool',
        timestamp: 2,
        content: '',
        toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[风格]: minimal' }],
      },
    );

    const content = '已选定 minimal 风格，/trip/out.md [用 minimal 合成整套 PPT](!send) [用 corporate 合成整套 PPT](!send) [Next](!send)';
    const expected = '已选定 minimal 风格，out.md [用 minimal 合成整套 PPT](!send) 用 corporate 合成整套 PPT Next';
    const stream = createInferenceStream(ctx, [], new AbortController());
    await stream.streamCallback('已选定 minimal 风格，/trip/out.md [用 minimal 合成整套 PPT](!se');
    await stream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await stream.streamCallback({ type: 'text', content: 'nd) [用 corporate 合成整套 PPT](!send) [Next](!send)' });
    await stream.streamCallback({ type: 'reconnecting', segment: 'b2', attempt: 2 });
    await stream.streamCallback({ type: 'stream_break' });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: expected }),
    }));
    const reply: Message = {
      id: 'ppt-choice-reply', role: 'assistant', timestamp: 3, thinking: content, content,
      contentParts: [{ type: 'text', text: content }],
    };
    await addAndPersistMessage(ctx, reply);
    expect(reply.content).toBe(chosenText('zh', 'minimal'));
    expect(reply.contentParts).toEqual([{ type: 'text', text: chosenText('zh', 'minimal') }]);
    expect(reply.thinking).toBe('已选定 minimal 风格，out.md 用 minimal 合成整套 PPT 用 corporate 合成整套 PPT Next');

    // Without pptSamples, even the identical compose link text stays unwrapped.
    const otherCtx = makeCtx('other-wake-compose');
    otherCtx.generateId = () => 'other-partial';
    const otherOnEvent = vi.fn();
    Object.assign(otherCtx.runtime, { workingDirectory: '/trip', runId: 'other-wake', control: {}, turn: new TurnState(), onEvent: otherOnEvent });
    otherCtx.runtime.messages.push({
      role: 'user',
      content: '后台任务 其他 已完成',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'other-task' } },
    });
    const otherStream = createInferenceStream(otherCtx, [], new AbortController());
    await otherStream.streamCallback('[用 minimal 合成整套 PPT](!send)');
    await otherStream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await otherStream.streamCallback({ type: 'stream_break' });
    expect(otherOnEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: '用 minimal 合成整套 PPT' }),
    }));
    const otherReply: Message = { id: 'other-reply', role: 'assistant', timestamp: 4, content: '[用 minimal 合成整套 PPT](!send)' };
    await addAndPersistMessage(otherCtx, otherReply);
    expect(otherReply.content).toBe('用 minimal 合成整套 PPT');
  });

  const words = 'The three style samples are ready, the same slide drawn in each style, so pick the one you like best.';
  // The captions of a real English run: none of these colours is in the pictures.
  const wrong = ['- **corporate** — deep blue with gold accents, formal and boardroom-ready', '- **minimal** — clean white with light gray and a teal accent, understated',
    '- **bold-editorial** — black background with hot pink and lime, high-contrast magazine look'].join('\n');
  const right = '- **corporate** — blue accent on a pale background\n- **minimal** — white with a dark accent\n- **bold-editorial** — dark with an amber accent';
  const bare = pptImages.map((image) => image.replace('(<', '(').replace('>)', ')'));
  it.each([
    ['no text at all', 'en', ''],
    ['text without images', 'en', words],
    ['one image of three', 'en', `${words}\n\n${pptImages[1]}`],
    ['images under relative paths', 'en', `${words}\n\n![a](slides-1/theme-samples/minimal.png)`],
    ['bare paths that contain spaces', 'en', `${words}\n\n${bare.join('\n\n')}`],
    ['all images and wrong colours', 'en', `${pptImages.join('\n\n')}\n\n${wrong}`],
    ['no images and wrong colours', 'en', wrong],
    ['all images and right colours', 'en', `${pptImages.join('\n\n')}\n\n${right}`],
    ['English text hidden from a Chinese user', 'zh', words],
  ] as const)('puts the three samples and what each looks like into the style question message when the reply has %s', async (_what, language, content) => {
    ui.language = language;
    const { ctx } = makePptWake(language === 'en' ? 'Make a deck, show me 3 styles first' : '先给我看 3 种风格的样张');
    const call = styleQuestion(pptThemes);
    const ask: Message = {
      id: 'ask', role: 'assistant', timestamp: 2, content, toolCalls: [call],
      contentParts: [...(content ? [{ type: 'text' as const, text: content }] : []), { type: 'tool_call', toolCallId: call.id }],
    };
    await addAndPersistMessage(ctx, ask);

    const expected = samplesText(language);
    expect(ask.content).toBe(expected);
    expect(ask.contentParts).toEqual([{ type: 'text', text: expected }, { type: 'tool_call', toolCallId: 'style' }]);
    expect(ask.metadata?.narrationSuppressed).toBeUndefined();
    expect(userFacingMessage(ask).content).toBe(expected);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('ppt-wake', expect.objectContaining({ id: 'ask', content: expected }));
  });

  it('shows the samples and their looks once per preview wake, and leaves any other wake alone', async () => {
    ui.language = 'en';
    const { ctx } = makePptWake('Make a deck, show me 3 styles first');
    const chat = async (id: string, content: string, toolCalls: Message['toolCalls']) => {
      const message: Message = { id, role: 'assistant', timestamp: 2, content, toolCalls };
      await addAndPersistMessage(ctx, message);
      return userFacingMessage(message).content;
    };
    // Images and invented colours beside a look into the folder stay out of the chat: the question brings the samples.
    expect(await chat('look', `${pptImages.join('\n\n')}\n\n${wrong}`, [{ id: 'ls', name: 'ListDirectory', arguments: { path: '.' } }])).toBe('');
    expect(await chat('ask', wrong, [styleQuestion(pptThemes)])).toBe(samplesText('en'));
    expect(await chat('again', wrong, [{ ...styleQuestion(pptThemes), id: 'again' }])).toBe('');
    expect(sessionManagerState.addMessageToSession).toHaveBeenLastCalledWith('ppt-wake', expect.objectContaining({ id: 'again', content: '' }));

    const other = makeCtx('other-wake');
    Object.assign(other.runtime, { workingDirectory: '/trip', turn: new TurnState() });
    other.runtime.messages.push({ id: 'wake', role: 'user', isMeta: true, content: 'done', timestamp: 1, metadata: { relayedInput: { source: 'background-wake', taskId: 'other' } } });
    const question: Message = { id: 'q', role: 'assistant', timestamp: 2, content: 'Pick a paper size.', toolCalls: [styleQuestion(['A4', 'Letter'])] };
    await addAndPersistMessage(other, question);
    expect(userFacingMessage(question).content).toBe('Pick a paper size.');
  });

  it.each([
    ['en', '[Build the full slide deck in the bold-editorial style](!send)', '[Build the full slide deck in the bold-editorial style](!send)'],
    ['en', '[Build the full slide deck in the Bold-Editorial style](!send)', '[Build the full slide deck in the bold-editorial style](!send)'],
    ['en', '[用 bold-editorial 合成整套 PPT](!send)', '[Build the full slide deck in the bold-editorial style](!send)'],
    ['en', '[Build the full slide deck in the minimal style](!send)', 'Build the full slide deck in the minimal style'],
    ['en', '[Continue](!send)', 'Continue'],
    ['en', 'Press the button below.', 'Press the button below.'],
    ['zh', '[用 bold-editorial 合成整套 PPT](!send)', '[用 bold-editorial 合成整套 PPT](!send)'],
    ['zh', '[Build the full slide deck in the bold-editorial style](!send)', '[用 bold-editorial 合成整套 PPT](!send)'],
  ] as const)('shows the compose button in the %s UI for %s', async (language, link, expected) => {
    ui.language = language;
    const { ctx, onEvent } = makePptWake('Make a deck, show me 3 styles first');
    ctx.runtime.messages.push(
      { id: 'ask', role: 'assistant', timestamp: 2, content: pptImages.join('\n\n'), toolCalls: [styleQuestion(['Corporate', 'Minimal', 'Bold Editorial'])] },
      { id: 'answer', role: 'tool', timestamp: 3, content: '', toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[Style]: Bold Editorial' }] },
    );
    const stream = createInferenceStream(ctx, [], new AbortController());
    await stream.streamCallback({ type: 'text', content: `Chosen. ${link}` });
    await stream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await stream.streamCallback({ type: 'stream_break' });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: `Chosen. ${expected}` }),
    }));
    const said = `Bold it is, black with hot pink and lime. ${link}`;
    const reply: Message = { id: 'reply', role: 'assistant', timestamp: 4, content: said, contentParts: [{ type: 'text', text: said }] };
    await addAndPersistMessage(ctx, reply);
    // Whatever the model wrote after the choice, the host confirms the style as it is rendered and offers its button.
    const saved = chosenText(language, 'bold-editorial');
    expect(reply.content).toBe(saved);
    expect(reply.contentParts).toEqual([{ type: 'text', text: saved }]);
  });

  const themed = [{ label: 'corporate (推荐)', description: '' }, { label: 'minimal', description: '' }, { label: 'bold-editorial', description: '' }];
  const unmarked = [{ label: 'corporate', description: '' }, ...themed.slice(1)];
  it.each([
    ['the option marked as recommended', themed, { label: 'Just build it (recommended style)', description: 'A minimal effort choice.' }, 'corporate'],
    ['the theme its own text names', unmarked, { label: '直接做（用推荐风格）', description: 'Build on the recommended style, which is corporate.' }, 'corporate'],
    ['no theme when nothing says which one', unmarked, { label: 'Just build it (recommended style)', description: 'Skip the choice.' }, undefined],
    ['no theme for any other extra option', themed, { label: 'None of these', description: 'Show me other styles than corporate.' }, undefined],
  ])('reads the fourth style option as %s', async (_what, options, extra, theme) => {
    ui.language = 'en';
    const { ctx } = makePptWake('Make a deck, show me 3 styles first');
    ctx.runtime.messages.push(
      { id: 'ask', role: 'assistant', timestamp: 2, content: pptImages.join('\n\n'), toolCalls: [{ id: 'style', name: 'AskUserQuestion', arguments: { questions: [{ header: 'Style', question: 'Which style?', options: [...options, extra] }] } }] },
      { id: 'answer', role: 'tool', timestamp: 3, content: '', toolResults: [{ toolCallId: 'style', success: true, output: `User responses:\n[Style]: ${extra.label}` }] },
    );
    const reply: Message = { id: 'reply', role: 'assistant', timestamp: 4, content: 'Got it.' };
    await addAndPersistMessage(ctx, reply);
    expect(reply.content).toBe(theme ? chosenText('en', theme) : 'Got it.');
  });

  describe('one language per wake report: file-link labels', () => {
    // 真跑里出过：用户存了中文回复偏好、这次写明 Reply in English，汇报正文是英文，末尾却是「[打开 trip-summary.md](!open:…)」。
    // 通知里点名链接文字的语言只能降低比例（50 次真跑仍有 1 次），所以落库前再兜一次：正文没有中文时，中文链接文字换成文件名。
    const wakeReply = async (content: string, wake = true) => {
      const dir = mkdtempSync(join(tmpdir(), 'wake-link-label-'));
      try {
        writeFileSync(join(dir, 'trip-summary.md'), '# Trip Summary\n');
        writeFileSync(join(dir, '季度报告.md'), '# 季度报告\n');
        const ctx = makeCtx('wake-link-label');
        ctx.runtime.workingDirectory = dir;
        ctx.runtime.messages.push(wake
          ? { role: 'user', content: '后台任务 Trip Summary 已完成，结果摘要：done', metadata: { relayedInput: { source: 'background-wake' } } }
          : { role: 'user', content: 'Reply in English. Where is the summary?' });
        const reply: Message = { id: 'reply', role: 'assistant', timestamp: 1, content, contentParts: [{ type: 'text', text: content }] };
        await addAndPersistMessage(ctx, reply);
        expect(reply.contentParts).toEqual([{ type: 'text', text: reply.content }]);
        expect(sessionManagerState.addMessageToSession).toHaveBeenLastCalledWith('wake-link-label', expect.objectContaining({ content: reply.content }));
        return reply.content;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const englishReport = 'Done — `trip-summary.md` is written in the workspace with three bullets.\n\nI read the file back to confirm the content matches.\n\n';

    it('relabels a Chinese file-link label under an English report with the file name', async () => {
      const clean = await wakeReply(`${englishReport}[打开 trip-summary.md](!open:trip-summary.md)`);
      expect(clean).toBe(`${englishReport}[trip-summary.md](!open:trip-summary.md)`);
      expect(clean).not.toMatch(/\p{Script=Han}/u);
    });

    it('relabels a Chinese preview label and a label that carries no file name', async () => {
      expect(await wakeReply(`${englishReport}[打开预览](!preview:trip-summary.md) or [查看文件](!open:trip-summary.md)`))
        .toBe(`${englishReport}[trip-summary.md](!preview:trip-summary.md) or [trip-summary.md](!open:trip-summary.md)`);
    });

    it('keeps a Chinese file name, and only drops the Chinese words around it', async () => {
      expect(await wakeReply(`${englishReport}[季度报告.md](!open:季度报告.md)`)).toBe(`${englishReport}[季度报告.md](!open:季度报告.md)`);
      expect(await wakeReply(`${englishReport}[打开 季度报告.md](!open:季度报告.md)`)).toBe(`${englishReport}[季度报告.md](!open:季度报告.md)`);
    });

    it('leaves Chinese reports, English labels and code untouched', async () => {
      const chinese = '摘要已写好，三条要点确认无误。\n\n[打开 trip-summary.md](!open:trip-summary.md)';
      expect(await wakeReply(chinese)).toBe(chinese);
      const english = `${englishReport}[Open trip-summary.md](!open:trip-summary.md)`;
      expect(await wakeReply(english)).toBe(english);
      const code = `${englishReport}Use \`[打开 trip-summary.md](!open:trip-summary.md)\` as the link form.\n\n\`\`\`md\n[打开 trip-summary.md](!open:trip-summary.md)\n\`\`\``;
      expect(await wakeReply(code)).toBe(code);
    });

    it('does not touch ordinary foreground replies', async () => {
      const content = `${englishReport}[打开 trip-summary.md](!open:trip-summary.md)`;
      expect(await wakeReply(content, false)).toBe(content);
    });
  });

  it('persists to ctx.runtime.sessionId instead of the global current session', async () => {
    const ctx = makeCtx('runtime-session-1');
    const message: Message = {
      id: 'message-1',
      role: 'assistant',
      content: 'hello',
      timestamp: 123,
    };

    await addAndPersistMessage(ctx, message);

    expect(ctx.runtime.messages).toEqual([message]);
    expect(ctx.recordContextEventsForMessage).toHaveBeenCalledWith(message);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('runtime-session-1', message);
    expect(sessionManagerState.addMessage).not.toHaveBeenCalled();
  });

  it('marks messages as meta when the run is hidden from user history', async () => {
    const ctx = makeCtx('runtime-session-1');
    ctx.runtime.historyVisibility = 'meta';
    const message: Message = {
      id: 'message-1',
      role: 'assistant',
      content: 'loop reply',
      timestamp: 123,
    };

    await addAndPersistMessage(ctx, message);

    expect(message.isMeta).toBe(true);
    expect(ctx.runtime.messages).toEqual([message]);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('runtime-session-1', message);
  });

  describe('converted background Bash that fails (meta run)', () => {
    // 与落库层同口径：按 id 幂等写（重复写 = 更新），回放时只取非 meta 行。
    function makeLedgerCtx() {
      const ledger = new Map<string, Message>();
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.historyVisibility = 'meta';
      ctx.runtime.persistMessage = async (message: Message) => {
        ledger.set(message.id, { ...message });
      };
      const visibleReplay = () => [...ledger.values()].filter((message) => !message.isMeta);
      return { ctx, visibleReplay };
    }
    const delegatedPrompt: Message = { id: 'delegated-prompt', role: 'user', content: 'run check.sh and report', timestamp: 1 };
    const bashCall: Message = {
      id: 'assistant-bash',
      role: 'assistant',
      content: '',
      timestamp: 2,
      toolCalls: [{ id: 'call-1', name: 'Bash', arguments: { command: './check.sh' } }],
    };

    it('keeps the failed command line visible in the restored replay', async () => {
      const { ctx, visibleReplay } = makeLedgerCtx();
      await addAndPersistMessage(ctx, { ...delegatedPrompt });
      await addAndPersistMessage(ctx, { ...bashCall });
      await addAndPersistMessage(ctx, {
        id: 'tool-result',
        role: 'tool',
        content: '',
        timestamp: 3,
        toolResults: [{ toolCallId: 'call-1', success: false, error: 'exit 3', metadata: { code: 'COMMAND_FAILED', output: 'missing: brief.pdf' } }],
      });

      const visible = visibleReplay();
      expect(visible.map((message) => message.id)).toEqual(['assistant-bash', 'tool-result']);
      expect(visible[0].toolCalls?.[0].arguments).toEqual({ command: './check.sh' });
    });

    it('does not leak the background run narration next to the failed command', async () => {
      const { ctx, visibleReplay } = makeLedgerCtx();
      await addAndPersistMessage(ctx, { ...bashCall, content: 'The blocked call used command substitution; rerunning in plain form.' });
      await addAndPersistMessage(ctx, {
        id: 'tool-result',
        role: 'tool',
        content: '',
        timestamp: 3,
        toolResults: [{ toolCallId: 'call-1', success: false, error: 'exit 3', metadata: { code: 'COMMAND_FAILED', output: 'missing: brief.pdf' } }],
      });

      const visible = visibleReplay();
      expect(visible[0].toolCalls?.[0].arguments).toEqual({ command: './check.sh' });
      expect(JSON.stringify(visible)).not.toContain('rerunning in plain form');
    });

    it('keeps the delegated prompt and a successful probe hidden', async () => {
      const { ctx, visibleReplay } = makeLedgerCtx();
      await addAndPersistMessage(ctx, { ...delegatedPrompt });
      await addAndPersistMessage(ctx, { ...bashCall });
      await addAndPersistMessage(ctx, {
        id: 'tool-result',
        role: 'tool',
        content: '',
        timestamp: 3,
        toolResults: [{ toolCallId: 'call-1', success: true, output: 'ok' }],
      });

      expect(visibleReplay()).toEqual([]);
    });
  });

  it('fills correlation.turnId from runtime turn when ALS has no turnId', async () => {
    const ctx = makeCtx('runtime-session-1');
    ctx.runtime.turn = { currentTurnId: 'turn-from-ctx' };
    const message: Message = {
      id: 'message-assistant-1',
      role: 'assistant',
      content: 'hello',
      timestamp: 123,
    };

    await addAndPersistMessage(ctx, message);

    expect(message.metadata).toMatchObject({
      correlation: { turnId: 'turn-from-ctx' },
    });
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith(
      'runtime-session-1',
      expect.objectContaining({ metadata: message.metadata }),
    );
  });

  it('persists actual turn and trace correlation with tool messages', async () => {
    const ctx = makeCtx('runtime-session-1');
    const message: Message = {
      id: 'message-tool-1',
      role: 'tool',
      content: '[{"toolCallId":"tool-1","success":true}]',
      timestamp: 123,
      toolResults: [{ toolCallId: 'tool-1', success: true }],
    };
    const run = createRunTraceContext({
      runId: 'run-1',
      sessionId: 'runtime-session-1',
      attempt: 1,
      ownerEpoch: 1,
      engine: 'native',
      workspace: '/tmp/context-stack',
      processInstanceId: 'process-1',
    });
    const turn = createChildRunTraceContext(run, { turnId: 'turn-1' });

    await withRunTraceContext(turn, () => addAndPersistMessage(ctx, message));

    expect(message.metadata).toMatchObject({
      correlation: { turnId: 'turn-1', traceId: run.traceId },
    });
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith(
      'runtime-session-1',
      expect.objectContaining({ metadata: message.metadata }),
    );
  });

  // T-016 fail-closed：磁盘满 / DB 锁竞争时不能带着「记录里不存在的消息」继续跑，
  // 否则紧接着 dispatch 的那批工具会留下无从追溯的副作用。
  describe('落库失败时 fail-closed', () => {
    const message = (): Message => ({
      id: 'message-1',
      role: 'assistant',
      content: 'about to call tools',
      timestamp: 123,
    });

    it('两条写入路径都失败时抛，且给的是人话不是堆栈', async () => {
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.persistMessage = vi.fn().mockRejectedValue(new Error('SQLITE_BUSY'));
      sessionManagerState.addMessageToSession.mockRejectedValue(new Error('ENOSPC: no space left on device'));

      const error = await addAndPersistMessage(ctx, message()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).name).toBe('MessagePersistenceError');
      expect((error as Error).message).toContain('对话记录写入失败');
      expect((error as Error).message).not.toContain('SQLITE_BUSY');
      expect((error as Error).message).not.toContain('ENOSPC');
      // 两条路径都真的试过了才算「都失败」
      expect(ctx.runtime.persistMessage).toHaveBeenCalledTimes(1);
      expect(sessionManagerState.addMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('只有 callback 失败、降级路径成功时照常返回（现有降级行为不变）', async () => {
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.persistMessage = vi.fn().mockRejectedValue(new Error('callback down'));
      sessionManagerState.addMessageToSession.mockResolvedValue(undefined);

      await expect(addAndPersistMessage(ctx, message())).resolves.toBeUndefined();
      expect(sessionManagerState.addMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('正常落库时不抛（正例）', async () => {
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.persistMessage = vi.fn().mockResolvedValue(undefined);

      await expect(addAndPersistMessage(ctx, message())).resolves.toBeUndefined();
      // callback 成功就不该再走降级
      expect(sessionManagerState.addMessageToSession).not.toHaveBeenCalled();
    });

    it('无 callback 且无 sessionId 的运行时不抛——它压根没打算写库，不是故障', async () => {
      const ctx = makeCtx('');

      await expect(addAndPersistMessage(ctx, message())).resolves.toBeUndefined();
      expect(sessionManagerState.addMessageToSession).not.toHaveBeenCalled();
    });
  });
});
