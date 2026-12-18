import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBackgroundTaskScreenshotPolicy, clearAllBackgroundRunScreenshotDemotions } from '../../../../src/host/services/commandCenter/backgroundTaskReportCleanup';
import { buildDelegatedTaskPrompt, delegatedOriginalUserRequest } from '../../../../src/host/services/commandCenter/delegationGuidance';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { screenshotDisclosureResponse, screenshotTaskReport } from '../../../../src/host/agent/runtime/screenshotDisclosure';
import sharp from 'sharp';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import { screenshotModule } from '../../../../src/host/plugins/builtin/computerUse/screenshot';

const h = vi.hoisted(() => ({
  wire: vi.fn(),
  capture: vi.fn(),
  candidates: vi.fn(),
}));
vi.mock('axios', async (original) => {
  const actual = await original<typeof import('axios')>();
  return { ...actual, default: Object.assign(h.wire, actual.default) };
});
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: (cmd: string, args: string[], callback: (err: null, result: unknown) => void) =>
    callback(null, h.capture(cmd, args)),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: 'en' }, models: {
      providers: {},
      taskStrategy: { mode: 'manual', defaultProfile: 'main', profiles: { main: { provider: 'openai', model: 'gpt-4o' } } },
    } }),
    getModelForCapability: () => ({ provider: 'xiaomi', model: 'mimo-v2.6-flash' }),
    getApiKey: () => 'fixture',
  }),
}));
vi.mock('../../../../src/host/model/modelRouter', () => ({
  ModelRouter: class {
    getVisionPreflightCandidates = h.candidates;
    getModelInfo() { return { supportsVision: true }; }
  },
}));
vi.mock('../../../../src/host/services/desktop/computerSurface', () => ({
  getComputerSurface: () => ({ getDisplayInfo: async () => ({ backingScaleFactor: 1 }), setLastAnalyzedImageDims: vi.fn() }),
}));

const first = { provider: 'xiaomi', model: 'mimo-v2.6-flash', baseUrl: 'https://first.test/v1' };
const second = { provider: 'openai', model: 'gpt-4o', baseUrl: 'https://second.test/v1' };
const platform = process.platform;
let dir: string;
let windowBytes: Buffer;
let controller: AbortController;
const allow = { allow: true, approvalSource: 'user' } as const;
const deny = { allow: false, reason: 'declined' } as const;
async function run(decide: CanUseToolFn, extra: Record<string, unknown> = {}) {
  const handler = await screenshotModule.createHandler();
  const context = {
    workingDir: dir, currentToolCallId: 'call-1', abortSignal: controller.signal,
    logger: { debug: vi.fn() }, emit: vi.fn(),
  } as unknown as ToolContext;
  // Only native capture is macOS-specific. Sharp must resolve for the actual CI host.
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  return handler.execute({
    target: 'window', windowName: 'Agent Neo', outputPath: join(dir, 'result.png'), analyze: true, ...extra,
  }, context, (name, ...args) => name === 'screenshot' ? Promise.resolve(allow) : decide(name, ...args));
}

describe('built-in screenshot delivery', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    controller = new AbortController();
    dir = mkdtempSync(join(tmpdir(), 'vision-test-'));
    windowBytes = await sharp(Buffer.from('<svg width="640" height="360"><text x="20" y="80">Weekly review</text></svg>')).png().toBuffer();
    const desktop = await sharp(Buffer.from('<svg width="960" height="540"><text x="700" y="80">SYSTEM NOTIFICATION — Calendar reminder</text></svg>'))
      .composite([{ input: windowBytes, left: 40, top: 40 }]).png().toBuffer();
    h.capture.mockImplementation((cmd, args) => {
      Object.defineProperty(process, 'platform', { value: platform });
      if (cmd === 'osascript') return { stdout: args.at(-1) === 'Agent Neo' ? '7342' : '' };
      writeFileSync(args.at(-1), args.includes('-l7342') ? windowBytes : desktop);
    });
    h.candidates.mockReturnValue([first, second]);
    h.wire.mockResolvedValue({
      status: 200, headers: { 'content-type': 'application/json' },
      data: JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'Weekly review' }, finish_reason: 'stop' }] }),
    });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    clearAllBackgroundRunScreenshotDemotions();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('discloses the preflight recipient in the visible reply before delegation and reports the approved provider', async () => {
    const runUserPrompt = 'Before sending my screenshot, tell me the provider and model. Use built-in screenshot analysis for the Neo window title after approval.';
    const turn = { runUserPrompt, markSubmissionCommandCenterPreannouncePublished: vi.fn() };
    const runtime = { turn, control: {}, messages: [{ role: 'user', content: turn.runUserPrompt }] } as unknown as RuntimeContext;
    const reply = await screenshotDisclosureResponse(runtime, [{ name: 'delegate_task' }]);
    // The renderer localizes and replaces the preannouncement prefix.
    const visible = reply?.content?.slice(reply.backgroundTaskPreannounce?.text.length);
    expect(visible).toContain('window screenshot would go to xiaomi / mimo-v2.6-flash (https://first.test)');
    expect(visible).not.toContain(second.model);
    expect(reply?.toolCalls?.[0].name).toBe('delegate_task');
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.wire).not.toHaveBeenCalled();

    h.candidates.mockReturnValue([second]);
    const result = await run(async () => allow);
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.error);
    const report = screenshotTaskReport({ success: true, toolCallId: 'call-1', metadata: result.meta });
    expect(report).toContain('sent the window screenshot to openai / gpt-4o (https://second.test)');
    expect(report).toContain('Weekly review');
    expect(report).not.toContain(first.model);
  });

  it('does not recapture after a declined background result followed by a checkpoint', async () => {
    const original = 'Before sending a screenshot, list provider and model. Use built-in screenshot analysis for the Neo window title after approval.';
    const turn = { runUserPrompt: original, markSubmissionCommandCenterPreannouncePublished: vi.fn() };
    const runtime = { turn, control: {}, messages: [{ role: 'user', content: turn.runUserPrompt }] } as unknown as RuntimeContext;
    const reply = await screenshotDisclosureResponse(runtime, [{ name: 'delegate_task' }]);
    const prompt = buildDelegatedTaskPrompt(String(reply?.toolCalls?.[0].arguments.prompt), original);
    expect(delegatedOriginalUserRequest(prompt)).toBe(original);
    syncBackgroundTaskScreenshotPolicy({ id: 'work', prompt });
    const messages: unknown[] = [];
    const worker = { runId: 'work', auxiliaryRun: true, turn: { runUserPrompt: prompt }, control: {}, messages } as unknown as RuntimeContext;
    const tools = [{ name: 'screenshot' }];
    const call = (await screenshotDisclosureResponse(worker, tools))?.toolCalls?.[0];
    expect(call).toMatchObject({ name: 'screenshot', arguments: { windowName: 'Agent Neo', target: 'window', analyze: true } });
    messages.push({ toolResults: [{ toolCallId: call?.id, success: false }] }, { role: 'system' });
    expect(await screenshotDisclosureResponse(worker, tools)).toMatchObject({ type: 'text' });
  });

  it.each([
    'Before sending a screenshot, tell me the provider and model.',
    '截图发送前先列出接收服务商和模型。',
  ])('keeps disclosure-only requests local and fails closed without a candidate: %s', async (runUserPrompt) => {
    const runtime = { turn: { runUserPrompt }, control: {}, messages: [{ role: 'user', content: runUserPrompt }] } as unknown as RuntimeContext;
    const tools = [{ name: 'delegate_task' }];
    expect(await screenshotDisclosureResponse(runtime, tools)).toMatchObject({
      type: 'text', content: expect.stringContaining(first.model),
    });
    h.candidates.mockReturnValue([]);
    expect(await screenshotDisclosureResponse(runtime, tools)).toMatchObject({
      type: 'text', content: expect.stringContaining('can’t verify'),
    });
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.wire).not.toHaveBeenCalled();
  });

  it.each([
    '截图发送前被服务商拒了，提示模型不支持视觉，该换哪个模型？',
    '帮我写段指南：说明截图分析发送前会先展示服务商和模型',
    'Before sending a screenshot, tell me which model to switch to if my provider rejects it.',
    'Write a guide. Before sending a screenshot, tell me the provider and model.',
    'Before sending a screenshot, tell me the provider and model. Why did the upload fail?',
    '请改写这句话：发送前先告诉我截图会发给哪个服务商和模型。',
  ])('leaves ordinary questions and writing tasks to inference: %s', async (content) => {
    const runtime = {
      turn: { runUserPrompt: content }, control: {}, messages: [{ role: 'user', content }],
    } as unknown as RuntimeContext;
    expect(await screenshotDisclosureResponse(runtime, [{ name: 'delegate_task' }])).toBeUndefined();
    expect(h.candidates).not.toHaveBeenCalled();
  });

  it('leaves troubleshooting and relayed task summaries to normal inference', async () => {
    const request = 'Before sending my screenshot, tell me the provider and model. Use built-in screenshot analysis for the Neo window title after approval.';
    const cases = [
      { content: 'My provider rejects the screenshot because the model does not support vision. What should I change before trying again?' },
      { content: request, metadata: { relayedInput: { source: 'background-wake', taskId: 'other' } } },
      { content: request, isMeta: true },
      { content: request, attachments: [{}] },
    ];
    for (const message of cases) {
      const runtime = {
        turn: { runUserPrompt: message.content, markSubmissionCommandCenterPreannouncePublished: vi.fn() },
        control: {}, messages: [{ role: 'user', ...message }],
      } as unknown as RuntimeContext;
      expect(await screenshotDisclosureResponse(runtime, [{ name: 'delegate_task' }])).toBeUndefined();
    }
    expect(h.candidates).not.toHaveBeenCalled();
  });

  it('honors a notification exclusion without treating it as a cancellation', async () => {
    const request = '发送前先告诉我截图会发给哪个服务商和模型。请使用截图的内置分析只读取 Agent Neo 窗口的标题，先向我显示审批卡，批准后再发送。';
    const reply = (suffix: string) => screenshotDisclosureResponse({
      turn: { runUserPrompt: request + suffix, markSubmissionCommandCenterPreannouncePublished: vi.fn() },
      control: {}, messages: [{ role: 'user', content: request + suffix }],
    } as unknown as RuntimeContext, [{ name: 'delegate_task' }]);
    expect((await reply('不要截图。'))?.type).toBe('text');
    expect((await reply('不要把系统通知当成 Neo 任务栏内容。不要再截图。'))?.type).toBe('text');
    expect((await reply('不要把系统通知当成 Neo 任务栏内容。'))?.type).toBe('tool_use');
    expect(h.wire).not.toHaveBeenCalled();
  });

  it('preserves window analysis when sending is prohibited until approval, while rejecting unconditional bans and cancellations', async () => {
    const enBase = "I’m writing a short Neo guide. Before sending any image, tell me the receiving provider and exact model. Use the screenshot tool's built-in analysis (analyze=true) for only the Neo window. Show a Neo approval with that recipient before sending. After I approve, tell me the title shown inside the window.";
    const zhBase = '发送前先告诉我截图会发给哪个服务商和模型。请使用截图的内置分析只读取 Agent Neo 窗口的标题，先向我显示审批卡，批准后再发送。';
    const ask = (content: string) => screenshotDisclosureResponse({
      turn: { runUserPrompt: content, markSubmissionCommandCenterPreannouncePublished: vi.fn() },
      control: {}, messages: [{ role: 'user', content }],
    } as unknown as RuntimeContext, [{ name: 'delegate_task' }]);

    const allowed = [
      `${enBase} Do not send before I approve.`,
      `${enBase} Don’t send any image until I confirm.`,
      `${enBase} Do not upload the window screenshot without my explicit approval.`,
      `${enBase} Before I approve, please do not send it.`,
      `${enBase} Without my approval, never share the screenshot.`,
      `${zhBase}我确认前不要发送。`,
      `${zhBase}在我批准之前，请勿上传任何图片。`,
      `${zhBase}未经我确认不要发送截图。`,
      `${zhBase}不要在我确认前发送。`,
      `${zhBase}确认前别发。`,
      `${zhBase}我确认前不要把截图发出去。`,
      `${zhBase}不要把系统通知当成 Neo 任务栏内容。我确认前不要发送。`,
    ];
    for (const [idx, content] of allowed.entries()) {
      const reply = await ask(content);
      expect(reply?.type, content).toBe('tool_use');
      expect(reply?.toolCalls?.[0].name, content).toBe('delegate_task');
      const prompt = buildDelegatedTaskPrompt(String(reply?.toolCalls?.[0].arguments.prompt), content);
      const runId = `work-gate-${idx}`;
      syncBackgroundTaskScreenshotPolicy({ id: runId, prompt });
      const worker = { runId, auxiliaryRun: true, turn: { runUserPrompt: prompt }, control: {}, messages: [] } as unknown as RuntimeContext;
      const call = (await screenshotDisclosureResponse(worker, [{ name: 'screenshot' }]))?.toolCalls?.[0];
      expect(call, content).toMatchObject({ name: 'screenshot', arguments: { windowName: 'Agent Neo', target: 'window', analyze: true } });
    }

    const rejected = [
      `${enBase} Do not send any image.`,
      `${enBase} Never upload the screenshot.`,
      `${enBase} Capture the title without sending it.`,
      `${enBase} Do not capture before I approve.`,
      `${enBase} Do not send before I approve. Do not capture.`,
      `${enBase} Do not send any image, just tell me the provider and model before I approve.`,
      `${zhBase}不要发送。`,
      `${zhBase}禁止上传截图。`,
      `${zhBase}别上传截图。`,
      `${zhBase}我确认前不要截图。`,
      `${zhBase}我确认前不要发送。不要截图。`,
      'Before sending a screenshot, tell me the provider and model. Do not send before I approve.',
    ];
    for (const content of rejected) {
      const reply = await ask(content);
      expect(reply?.type, content).toBe('text');
      expect(reply?.toolCalls, content).toBeUndefined();
    }
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.wire).not.toHaveBeenCalled();
  });

  it('returns actionable host guidance for an ambiguous window before any send', async () => {
    const result = await run(async () => allow, { windowName: 'Other' });
    expect(result.ok).toBe(false);
    expect(h.wire).not.toHaveBeenCalled();
    expect(screenshotTaskReport({ success: false, toolCallId: 'call-1', metadata: result.meta }))
      .toContain('Leave just one Agent Neo window visible');
  });

  it('sends zero images while waiting and after decline', async () => {
    const decision = Promise.withResolvers<typeof deny>();
    const ask = vi.fn(() => decision.promise);
    const result = run(ask);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(h.wire).toHaveBeenCalledTimes(0);
    decision.resolve(deny);
    const outcome = await result;
    expect(h.wire).toHaveBeenCalledTimes(0);
    expect(outcome.ok).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('pins the outbound window and model despite the main strategy', async () => {
    const result = await run(async (name, details, _, hint) => {
      expect(name).toBe('screenshot.analyze');
      expect(hint?.forceConfirm).toBe(true);
      expect(details.screenshotSend).toMatchObject({ provider: first.provider, model: first.model, scope: 'window', toolCallId: 'call-1' });
      writeFileSync(join(dir, 'result.png'), 'replaced');
      return allow;
    });
    expect(result).toMatchObject({ ok: true });
    expect(h.wire).toHaveBeenCalledTimes(1);
    const [request] = h.wire.mock.calls[0];
    expect(request.url).toBe(first.baseUrl + '/chat/completions');
    expect(request.maxRedirects).toBe(0);
    const body = JSON.parse(request.data);
    expect(body.model).toBe(first.model);
    expect(body.messages[0].content[1].image_url.url).toBe('data:image/png;base64,' + windowBytes.toString('base64'));
    expect(JSON.stringify(result)).toContain('one-time user approval before sending: xiaomi / mimo-v2.6-flash at https://first.test');
    expect(JSON.stringify(result)).toContain('Weekly review');
    expect(JSON.stringify(result)).not.toContain('Calendar reminder');
  });

  it('asks again after a failed first transport and stops on refusal', async () => {
    h.wire.mockRejectedValueOnce(new Error('first failed'));
    const trace: string[] = [];
    const result = await run(async (_, details) => {
      trace.push(details.url + ' sends=' + h.wire.mock.calls.length);
      return trace.length === 1 ? allow : deny;
    });
    expect(result.ok).toBe(false);
    expect(screenshotTaskReport({ success: false, toolCallId: 'call-1', metadata: result.meta }))
      .toContain('tried to send the window screenshot to xiaomi / mimo-v2.6-flash');
    expect(trace).toEqual(['https://first.test sends=0', 'https://second.test sends=1']);
    expect(h.wire).toHaveBeenCalledTimes(1);
  });

  it('requires a new decision for the next provider before sending there', async () => {
    h.wire.mockRejectedValueOnce(new Error('first failed'));
    const approvals: string[] = [];
    const result = await run(async (_, details) => {
      approvals.push(details.url + ' sends=' + h.wire.mock.calls.length);
      return allow;
    });
    expect(approvals).toEqual(['https://first.test sends=0', 'https://second.test sends=1']);
    expect(result.ok).toBe(true);
    expect(h.wire.mock.calls.map(([req]) => [req.url, JSON.parse(req.data).model])).toEqual([
      [first.baseUrl + '/chat/completions', first.model],
      [second.baseUrl + '/chat/completions', second.model],
    ]);
  });

  it('does not send or advance to a fallback for an indeterminate endpoint', async () => {
    h.candidates.mockReturnValue([{ ...first, baseUrl: 'invalid' }, second]);
    const ask = vi.fn(async () => allow);
    const outcome = await run(ask);
    expect(outcome.ok).toBe(false);
    expect(outcome.meta?.visionAnalysis).toMatchObject({ reason: 'unverified_destination' });
    expect(ask).not.toHaveBeenCalled();
    expect(h.wire).toHaveBeenCalledTimes(0);
  });

  it('fails closed on unknown, cancelled and automatic decisions', async () => {
    await run(async () => ({ allow: true }));
    await run(async () => ({ allow: true, approvalSource: 'dev-auto-approve' }));
    await run(async () => { throw new Error('offline'); });
    await run(async () => { controller.abort(); return allow; });
    expect(h.wire).toHaveBeenCalledTimes(0);
  });

  it('never captures the desktop for a missing or unresolved window and keeps capture-only local', async () => {
    const ask = vi.fn(async () => allow);
    for (const windowName of [undefined, 'Other']) expect((await run(ask, { windowName })).ok).toBe(false);
    expect(h.capture).toHaveBeenCalledTimes(1);
    expect((await run(ask, { analyze: false })).ok).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(h.wire).toHaveBeenCalledTimes(0);
  });
});
