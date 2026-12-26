import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { addAndPersistMessage } from '../../../src/host/agent/runtime/contextAssembly/systemContextStack';
import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { createForegroundWake, type ForegroundWakeDependencies } from '../../../src/host/services/commandCenter/foregroundWake';
import { pptSampleRequestedOutputs } from '../../../src/host/services/commandCenter/pptSample';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { PPT_STYLE_COPY } from '../../../src/shared/i18n/pptPreviewTurn';

const store = vi.hoisted(() => ({ addMessageToSession: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => store }));
vi.mock('../../../src/host/services', () => ({ getSessionManager: () => store }));
const ui = vi.hoisted(() => ({ language: 'en' as 'zh' | 'en' }));
vi.mock('../../../src/host/services/commandCenter/sessionTaskResultLocale', () => ({ resolveSessionTaskResultLocale: () => ui.language }));

const directory = '/work/Q3 report/slides-1';
const themes = ['corporate', 'minimal', 'bold-editorial'] as const;
const files = themes.map(theme => path.join(directory, 'theme-samples', `${theme}.png`));
const images = themes.map((theme, i) => `![${theme}](<${files[i]}>)`).join('\n\n');

/** What the model wrote in a real English run. The pictures show none of these colours. */
const recorded = {
  report: '- **corporate** — deep blue with gold accents, formal and boardroom-ready\n'
    + '- **minimal** — clean white with light gray and a teal accent, understated\n'
    + '- **bold-editorial** — black background with hot pink and lime, high-contrast magazine look',
  options: [
    { label: 'corporate (推荐)', description: 'Deep blue with gold accents. Formal and boardroom-ready.' },
    { label: 'minimal', description: 'Clean white with light gray and a teal accent. Understated.' },
    { label: 'bold-editorial', description: 'Black background with hot pink and lime. High-contrast magazine look.' },
  ],
  reply: 'Minimal it is — clean white with a teal accent. [Build the full slide deck in the minimal style](!send)',
};
const correct = {
  report: '- **corporate** — blue accent on a pale background\n- **minimal** — white with a dark accent\n- **bold-editorial** — dark with an amber accent',
  options: [
    { label: 'corporate', description: 'Blue accent on a pale background', recommended: true },
    { label: 'minimal', description: 'White with a dark accent' },
    { label: 'bold-editorial', description: 'Dark with an amber accent' },
  ],
  reply: 'Minimal style chosen. [Build the full slide deck in the minimal style](!send)',
};
type Said = Omit<typeof recorded, 'options'> & { options: Array<{ label: string; description?: string; recommended?: boolean }> };
const INVENTED = /gold|teal|pink|lime|gr[ae]y|金色|青色|粉色/i;

const looks = {
  zh: ['浅色底配蓝色强调', '白底配深色强调', '深色底配琥珀色强调'],
  en: ['pale background with a blue accent', 'white background with a dark accent', 'dark background with an amber accent'],
};
const samplesText = (language: 'zh' | 'en') => [
  language === 'en' ? 'The three style samples are ready. They all show the same slide.' : '三种风格的样张做好了，画的是同一页内容。',
  ...themes.map((theme, i) => `**${theme}**${language === 'en' ? ': ' : '：'}${looks[language][i]}\n![${theme}](<${files[i]}>)`),
].join('\n\n');

class PreviewRun extends TaskManager {
  override async startBackgroundTask(taskId: string, sessionId: string): Promise<void> {
    this.emit('task_started', { type: 'task_started', sessionId, data: { taskId } });
  }
}

/** Settles a packaged preview whose worker ends with `conclusion`, and returns the row in the chat and the wake it starts. */
async function finishPreview(conclusion: string, stage: 'preview' | 'ordinary' = 'preview') {
  const sendMessage = vi.fn(async (..._args: unknown[]) => undefined);
  const request: Message = { id: 'request', role: 'user', content: 'Make an 8-slide deck, show me 3 styles first', timestamp: 1 };
  const manager = new PreviewRun();
  const wakeManager = {
    getSessionState: () => ({ status: 'idle' }), getWaitingQueue: () => [], hasActivePrimaryRun: () => false,
    getOrCreateCurrentOrchestrator: () => ({ isProcessing: () => false, sendMessage }), setSessionContext: vi.fn(), setWorkingDirectory: vi.fn(),
    deliverForegroundReply: vi.fn(), on: vi.fn(), onRunIdle: vi.fn(), emitAgentEventForSession: vi.fn(), observeAgentEvents: () => () => undefined,
  };
  const center = new SessionCommandCenter(manager, {
    wakeForegroundBrain: createForegroundWake({
      getTaskManager: () => wakeManager,
      loadSession: async () => ({ id: 'chat', title: 'Q3', type: 'chat', messages: [request], createdAt: 1, updatedAt: 1, todos: [], messageCount: 1 }),
      hasQueuedUserInput: () => false, isVoiceSession: () => false, recordWakeFailureNote: vi.fn(), recordWakeDeferredNote: vi.fn(),
      setTimeout: vi.fn(() => 1), clearTimeout: vi.fn(), logger: { info: vi.fn(), warn: vi.fn() },
    } as unknown as ForegroundWakeDependencies),
  });
  const job = { stage: 'preview' as const, directory };
  try {
    const spawned = await center.spawn({
      sessionId: 'chat', prompt: 'samples', title: 'Style samples', shortName: 'samples', laneKey: 'slides', submissionKey: 'samples',
      workspaceScope: createWorkspaceScope('slides', [{ sourceId: 'project', path: '/work/Q3 report', role: 'primary', access: 'read_write' }]),
      ...(stage === 'preview' ? { options: { mode: 'normal' as const, pptSample: job, requestedOutputs: pptSampleRequestedOutputs(job) } } : {}),
    });
    if (spawned.outcome !== 'started') throw new Error(spawned.outcome);
    manager.emit('task_completed', { type: 'task_completed', sessionId: 'chat', data: { taskId: spawned.task.id, conclusion } });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const [prompt, , , metadata] = sendMessage.mock.calls[0] as [string, unknown, unknown, Message['metadata']];
    const row = store.addMessageToSession.mock.calls.map(([, message]) => message as Message).find(message => message.metadata?.backgroundTaskResult);
    const wake: Message = { id: 'wake', role: 'user', isMeta: true, content: prompt, timestamp: 2, metadata };
    return { row: row!, task: center.list('chat')[0], request, wake };
  } finally {
    center.dispose();
  }
}

/** Sends one model reply with a tool call through the message processor; returns what each reader of it receives. */
async function handle(messages: Message[], content: string, toolCall: ToolCall, beside: ToolCall[] = []) {
  const onEvent = vi.fn();
  const runtime = {
    sessionId: 'chat', messages, workingDirectory: '/work/Q3 report', onEvent, allowedToolNames: ['Read', 'AskUserQuestion'], turnTrace: { record: vi.fn() },
    artifact: ArtifactState.forTest(), stats: RunStatsState.forTest({ totalToolCallCount: 0 } as never),
    control: ControlState.forTest({} as never), contextHealth: ContextHealthState.forTest({} as never),
    turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 'turn', currentIterationSpanId: 'span', toolsUsedInTurn: [] } as never),
    modelConfig: { provider: 'test', model: 'chat', maxTokens: 4096 }, telemetryAdapter: { onTurnEnd: vi.fn() },
    nudgeManager: { checkProgressState: vi.fn(), checkPostForceExecute: vi.fn() }, turnQualityState: {},
  } as unknown as RuntimeContext;
  let executed: ToolCall[] = [];
  const assembly = {
    stripInternalFormatMimicry: (text: string) => text, generateId: () => toolCall.id + '-message', injectSystemMessage: vi.fn(),
    addAndPersistMessage: (message: Message) => addAndPersistMessage({ runtime, recordContextEventsForMessage: vi.fn() } as never, message),
  } as unknown as ContextAssembly;
  const toolEngine = {
    executeToolsWithHooks: vi.fn(async (calls: ToolCall[]) => {
      executed = structuredClone(calls);
      runtime.control.markCancelled(); // The answer is added by the caller; nothing after the card is under test here.
      return [];
    }),
  } as unknown as ToolExecutionEngine;
  const finalizer = { emitTaskProgress: vi.fn(), tryParseTodosFromResponse: vi.fn(), autoAdvanceTodos: vi.fn() } as unknown as RunFinalizer;
  const response: ModelResponse = { type: 'tool_use', content, toolCalls: [...beside, toolCall] };
  await new MessageProcessor(runtime, assembly, finalizer, toolEngine).handleToolResponse(response, false, 1, { endSpan: vi.fn() } as never);
  const live = onEvent.mock.calls.map(([event]) => event).find(event => event.type === 'message')!.data as Message;
  return { runtime, live, stored: runtime.messages.find(message => message.id === live.id)!, executed, card: executed.at(-1)?.arguments ?? {} };
}

const ask = (options: Said['options'], id = 'style'): ToolCall => ({
  id, name: 'AskUserQuestion',
  arguments: { questions: [{ header: 'Style', question: 'Which style should the 8-slide deck use?', options }] },
});

beforeEach(() => { ui.language = 'en'; store.addMessageToSession.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the three packaged styles are described as they are rendered', () => {
  it.each<[string, 'zh' | 'en', Said, string]>([
    ['recorded wrong colours beside all images', 'en', recorded, `${images}\n\n${recorded.report}`],
    ['recorded wrong colours and no image', 'en', recorded, recorded.report],
    ['recorded wrong colours in the Chinese UI', 'zh', recorded, `${images}\n\n${recorded.report}`],
    ['correct colours beside all images', 'en', correct, `${images}\n\n${correct.report}`],
  ])('from the task report to the confirmation: %s', async (_what, language, said, content) => {
    ui.language = language;
    const { row, task, request, wake } = await finishPreview(`Here are the three style options.\n\n${images}\n\n${said.report}`);
    // The foreground model retells this report, and the chat shows it when no sample message follows.
    expect(row.metadata?.backgroundTaskResult?.summary).toBe(samplesText(language));
    expect(row.content).toContain(samplesText(language));
    expect(task.summary).not.toMatch(INVENTED);
    expect(wake.metadata?.pptSamples).toEqual(files);
    expect(wake.content).toContain(looks[language][0]);
    expect(wake.content).not.toMatch(INVENTED);

    const { runtime, live, stored, card } = await handle([request, wake], content, ask(said.options));
    const copy = PPT_STYLE_COPY[language];
    const options = themes.map((label, i) => ({ label, description: looks[language][i], ...(i === 0 ? { recommended: true } : {}) }));
    expect(card).toEqual({ questions: [{ header: copy.header, question: copy.question, options, multiSelect: false }] });
    expect(stored.toolCalls?.[0].arguments).toEqual(card);
    expect(live.toolCalls?.[0].arguments).toEqual(card);
    expect(stored.content).toBe(samplesText(language));
    expect(live.content).toBe(samplesText(language));

    runtime.messages.push({ id: 'answer', role: 'tool', content: '', timestamp: 4, toolResults: [{ toolCallId: 'style', success: true, output: `User responses:\n[${copy.header}]: minimal` }] });
    const reply: Message = { id: 'reply', role: 'assistant', content: said.reply, timestamp: 5 };
    await addAndPersistMessage({ runtime, recordContextEventsForMessage: vi.fn() } as never, reply);
    expect(reply.content).toBe(language === 'en'
      ? 'The deck will use the minimal style (white background with a dark accent). Press the button below to start building it.\n\n[Build the full slide deck in the minimal style](!send)'
      : '已选定 minimal 风格（白底配深色强调），点下面的按钮就开始合成整套 PPT。\n\n[用 minimal 合成整套 PPT](!send)');
  });

  it.each([
    ['en', 'Just go ahead', 'minimal (Recommended)', 'Just build it (recommended style)', 'Uses minimal: white background with a dark accent'],
    ['zh', '直接做（推荐）', 'minimal（推荐）', '直接做（用推荐风格）', '用 minimal：白底配深色强调'],
  ] as const)('keeps the offer to go ahead with the recommended style in the %s UI', async (language, goAhead, recommended, label, description) => {
    ui.language = language;
    const { request, wake } = await finishPreview(images);
    const { runtime, card } = await handle([request, wake], images, ask([
      { label: 'corporate' }, { label: recommended }, { label: 'bold-editorial' }, { label: goAhead, recommended: goAhead === 'Just go ahead', description: 'Builds minimal in teal' },
    ]));
    const { options } = (card.questions as Array<{ options: Said['options'] }>)[0];
    expect(options.filter(option => option.recommended).map(option => option.label)).toEqual(['minimal']);
    expect(options[3]).toEqual({ label, description });
    // Taking that offer chooses the recommended style.
    runtime.messages.push({ id: 'answer', role: 'tool', content: '', timestamp: 4, toolResults: [{ toolCallId: 'style', success: true, output: `User responses:\n[${PPT_STYLE_COPY[language].header}]: ${label}` }] });
    const reply: Message = { id: 'reply', role: 'assistant', content: 'On it.', timestamp: 5 };
    await addAndPersistMessage({ runtime, recordContextEventsForMessage: vi.fn() } as never, reply);
    expect(reply.content).toContain(language === 'en' ? 'use the minimal style (white background' : '已选定 minimal 风格（白底');
  });

  it('opens the card alone when the model updates its task list in the same message, as in a real run', async () => {
    const { request, wake } = await finishPreview(images);
    const { stored, live, executed } = await handle([request, wake], images, ask(recorded.options), [{ id: 'todo', name: 'task_update', arguments: { status: 'completed', taskId: '1' } }]);
    expect(executed.map(call => call.name)).toEqual(['AskUserQuestion']);
    expect(stored.toolCalls?.map(call => call.id)).toEqual(['style']);
    expect(live.content).toBe(samplesText('en'));
  });

  it('leaves the report and the question of any other task as the model wrote them', async () => {
    const { row, request, wake } = await finishPreview(`Done.\n\n${recorded.report}`, 'ordinary');
    expect(row.content).toContain('teal accent');
    expect(wake.metadata?.pptSamples).toBeUndefined();
    const question = ask(recorded.options);
    const { stored, card } = await handle([request, wake], 'Pick a style.', structuredClone(question));
    expect(card).toEqual(question.arguments);
    expect(stored.content).toBe('Pick a style.');
    const both = await handle([request, wake], 'Pick a style.', structuredClone(question), [{ id: 'notes', name: 'Read', arguments: { file_path: '/work/Q3 report/notes.md' } }]);
    expect(both.executed.map(call => call.name)).toEqual(['Read', 'AskUserQuestion']);
  });

  it('names the colours of the packaged themes', () => {
    const script = readFileSync(path.resolve('resources/skills/frontend-slides/scripts/merge-to-pptx-hybrid.bundle.mjs'), 'utf8');
    const rgb = (hex: string) => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    const light = (hex: string) => rgb(hex).reduce((sum, part) => sum + part, 0) / 765;
    const seen = themes.map(theme => {
      const [, background, accent] = new RegExp(`\\n  "?${theme}"?: \\{[^{]*?background: "(\\w{6})",\\s*accent: "(\\w{6})"`).exec(script) ?? [];
      const [red, green, blue] = rgb(accent);
      const base = background === 'FFFFFF' ? 'white' : light(background) > 0.9 ? 'pale' : light(background) < 0.15 ? 'dark' : background;
      const tint = light(accent) < 0.15 ? 'a dark' : blue > 1.5 * green && blue > 2 * red ? 'a blue' : red > green && green > 3 * blue ? 'an amber' : accent;
      return `${base} background with ${tint} accent`;
    });
    expect(seen).toEqual(looks.en);
    expect(themes.map(theme => PPT_STYLE_COPY.en.looks[theme])).toEqual(looks.en);
    expect(themes.map(theme => PPT_STYLE_COPY.zh.looks[theme])).toEqual(looks.zh);
  });
});
