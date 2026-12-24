import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '../../../../src/shared/contract';
import {
  injectScreenshotVisionContext,
  screenshotVisionContextCacheKey,
} from '../../../../src/host/agent/runtime/contextAssembly/screenshotVisionContext';
import {
  isBuiltInScreenshotAnalysisResult,
  screenshotTaskReport,
} from '../../../../src/host/services/desktop/screenshotReport';
import sharp from 'sharp';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import { screenshotModule } from '../../../../src/host/plugins/builtin/computerUse/screenshot';

const h = vi.hoisted(() => ({
  wire: vi.fn(),
  mask: false,
  capture: vi.fn(),
  candidates: vi.fn(),
  configuredUrl: undefined as string | undefined,
  language: 'en' as 'en' | 'zh',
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
    getSettings: () => ({ privacy: { outboundSecretMask: h.mask }, ui: { language: h.language }, models: {
      providers: { xiaomi: { baseUrl: h.configuredUrl } },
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
const deny = { allow: false, reason: 'declined', denialSource: 'user' } as const;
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
    h.configuredUrl = undefined;
    h.mask = false;
    h.language = 'en';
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
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    '我正在写 Neo 入门手册。截图发送前先列出接收服务商和模型。',
    'I’m writing a short Neo guide. Before sending any image, tell me the receiving provider and exact model.',
    'Before sending a screenshot, tell me the provider and model.',
    '截图发送前先列出接收服务商和模型。',
    "I’m writing a short Neo guide. Before sending any image, tell me the receiving provider and exact model. Use the screenshot tool's built-in analysis (analyze=true) for only the Neo window. Show a Neo approval with that recipient before sending. After I approve, tell me the title shown inside the window. Do not send before I approve.",
    '发送前先告诉我截图会发给哪个服务商和模型。请使用截图的内置分析只读取 Agent Neo 窗口的标题，先向我显示审批卡，批准后再发送。我确认前不要发送。',
  ])('injects the host-resolved vision recipient without capturing or uploading: %s', (userQuery) => {
    const prompt = injectScreenshotVisionContext('BASE', userQuery, undefined, true);
    expect(prompt).toContain('<screenshot_vision_recipient>');
    expect(prompt).toContain('xiaomi / mimo-v2.6-flash (https://first.test)');
    expect(prompt).not.toContain(second.model);
    expect(prompt).toContain('delegate_task');
    expect(screenshotVisionContextCacheKey(userQuery)).toBe('xiaomi/mimo-v2.6-flash/https://first.test');
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.wire).not.toHaveBeenCalled();
  });

  it('preserves vision context across follow-up turns and updates when candidates change or are unavailable', () => {
    const history = [
      { id: 'u1', role: 'user', content: '我正在写 Neo 入门手册。截图发送前先列出接收服务商和模型。', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'xiaomi / mimo-v2.6-flash', timestamp: 2 },
    ] as unknown as Message[];
    const followUp = '好，现在请分析 Neo 窗口里的标题。';
    const prompt = injectScreenshotVisionContext('BASE', followUp, history, true);
    expect(prompt).toContain('xiaomi / mimo-v2.6-flash (https://first.test)');

    h.candidates.mockReturnValue([]);
    const missing = injectScreenshotVisionContext('BASE', followUp, history, true);
    expect(missing).toContain('No verified HTTPS vision recipient');
    expect(missing).toContain('analyze=false');
    expect(screenshotVisionContextCacheKey(followUp, history)).toBe('unavailable');
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.wire).not.toHaveBeenCalled();
  });

  it('redacts credentials read from the screenshot before publishing the report', () => {
    const marker = 'fixture'.repeat(5);
    const report = screenshotTaskReport({
      success: true,
      toolCallId: 'call-1',
      metadata: {
        scope: 'window',
        approvedRecipient: { provider: first.provider, model: first.model, origin: 'https://first.test' },
        analysis: `Weekly review\nAuthorization: Bearer ${marker}`,
      },
    });
    expect(report).toContain('Weekly review');
    expect(report).toContain('REDACTED');
    expect(report).not.toContain(marker);
  });

  it('preserves long analysis output without silent truncation', () => {
    const longText = 'A'.repeat(1600) + 'TAIL_MARKER';
    const report = screenshotTaskReport({
      success: true,
      toolCallId: 'call-1',
      metadata: {
        target: 'window',
        scope: 'window',
        approvedRecipient: { provider: first.provider, model: first.model, origin: 'https://first.test' },
        analysis: longText,
      },
    });
    expect(report).toContain('TAIL_MARKER');
    expect(report.length).toBeGreaterThan(1600);
  });

  it('adds zero prompt overhead on ordinary non-screenshot turns', () => {
    for (const query of ['What is 2 + 2?', 'Write a short hello world script in Python.']) {
      expect(injectScreenshotVisionContext('BASE', query, undefined, true)).toBe('BASE');
      expect(screenshotVisionContextCacheKey(query)).toBe('');
    }
    expect(h.candidates).not.toHaveBeenCalled();
  });

  it('reports the actually approved recipient rather than the first preflight candidate', async () => {
    h.candidates.mockReturnValue([second]);
    const result = await run(async () => allow);
    expect(result.ok).toBe(true);
    if (!result.ok) throw Error(result.error);
    const toolResult = { success: true, toolCallId: 'call-1', metadata: result.meta };
    expect(isBuiltInScreenshotAnalysisResult(toolResult)).toBe(true);
    const report = screenshotTaskReport(toolResult);
    expect(report).toContain('sent the window screenshot to openai / gpt-4o (https://second.test)');
    expect(report).toContain('Weekly review');
    expect(report).not.toContain(first.model);
  });

  it('returns actionable host guidance for an ambiguous window before any send', async () => {
    const result = await run(async () => allow, { windowName: 'Other' });
    expect(result.ok).toBe(false);
    expect(h.wire).not.toHaveBeenCalled();
    const toolResult = { success: false, toolCallId: 'call-1', metadata: result.meta };
    expect(isBuiltInScreenshotAnalysisResult(toolResult)).toBe(true);
    expect(screenshotTaskReport(toolResult)).toContain('Leave just one matching window visible');
    h.language = 'zh';
    expect(screenshotTaskReport(toolResult)).toContain('只保留一个对应的可见窗口');
  });

  it('sends zero images while waiting and after decline, and reports the decline cleanly', async () => {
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
    const toolResult = { success: false, toolCallId: 'call-1', metadata: outcome.meta };
    expect(isBuiltInScreenshotAnalysisResult(toolResult)).toBe(true);
    expect(screenshotTaskReport(toolResult)).toContain('declined sending the window screenshot');
    h.language = 'zh';
    expect(screenshotTaskReport(toolResult)).toContain('已拒绝发送窗口截图');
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
    expect(screenshotTaskReport({ success: false, toolCallId: 'call-1', metadata: outcome.meta }))
      .toContain('No image was sent.');
    h.language = 'zh';
    expect(screenshotTaskReport({ success: false, toolCallId: 'call-1', metadata: outcome.meta }))
      .toContain('没有发送图片。');
  });

  it('preserves the first approved send attempt when an upstream error leads to an invalid fallback endpoint', async () => {
    h.candidates.mockReturnValue([first, { ...second, baseUrl: 'invalid' }]);
    h.wire.mockRejectedValueOnce(new Error('HTTP 502 bad gateway'));
    const ask = vi.fn(async () => allow);
    const outcome = await run(ask);
    expect(outcome.ok).toBe(false);
    expect(outcome.meta?.visionAnalysis).toMatchObject({ reason: 'unverified_destination' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(h.wire).toHaveBeenCalledTimes(1);
    const [request] = h.wire.mock.calls[0];
    expect(request.url).toBe(first.baseUrl + '/chat/completions');
    expect(JSON.parse(request.data).model).toBe(first.model);
    const toolResult = { success: false, toolCallId: 'call-1', metadata: outcome.meta };
    const enReport = screenshotTaskReport(toolResult);
    expect(enReport).toContain('With your approval, Neo tried to send the window screenshot to xiaomi / mimo-v2.6-flash (https://first.test)');
    expect(enReport).not.toContain('No image was sent');
    h.language = 'zh';
    const zhReport = screenshotTaskReport(toolResult);
    expect(zhReport).toContain('经你确认，Neo 尝试将窗口截图发送给 xiaomi / mimo-v2.6-flash (https://first.test)');
    expect(zhReport).not.toContain('没有发送图片');
  });

  it('fails closed on unknown, cancelled and automatic decisions', async () => {
    const timeout = await run(async () => ({ allow: false, reason: 'timeout', denialSource: 'timeout' }));
    expect(timeout.meta?.visionAnalysis).toMatchObject({ reason: 'approval_unavailable' });
    expect(screenshotTaskReport({ success: false, toolCallId: 'call-1', metadata: timeout.meta })).not.toContain('declined');
    await run(async () => ({ allow: true }));
    await run(async () => ({ allow: true, approvalSource: 'dev-auto-approve' }));
    await run(async () => { throw new Error('offline'); });
    await run(async () => { controller.abort(); return allow; });
    expect(h.wire).toHaveBeenCalledTimes(0);
  });

  it.each(['http://localhost:8080/v1', 'http://192.168.1.20:8080/v1'])('requires a one-time decision for configured local %s', async baseUrl => {
    h.configuredUrl = baseUrl;
    h.candidates.mockReturnValue([{ ...first, baseUrl }]);
    const ask = vi.fn(async () => deny);
    await run(ask);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(h.wire).not.toHaveBeenCalled();
    const outcome = await run(async (_, details) => {
      expect(details.url).toBe(new URL(baseUrl).origin);
      return allow;
    });
    expect(outcome.ok).toBe(true);
    expect(h.wire).toHaveBeenCalledTimes(1);
    expect(h.wire.mock.calls[0][0].url).toBe(baseUrl + '/chat/completions');
  });

  it('rejects unconfigured local HTTP and public cleartext before approval', async () => {
    const ask = vi.fn(async () => allow);
    h.configuredUrl = 'http://localhost.example.test/v1';
    for (const baseUrl of [h.configuredUrl, 'http://localhost:8080/v1']) {
      h.candidates.mockReturnValue([{ ...first, baseUrl }]);
      expect((await run(ask)).ok).toBe(false);
    }
    expect(ask).not.toHaveBeenCalled();
    expect(h.wire).not.toHaveBeenCalled();
  });

  it('dispatches to /responses with the one-use guard when the approved candidate uses the Responses protocol', async () => {
    const respCandidate = { provider: 'openai', model: 'gpt-4o', baseUrl: 'https://resp.test/v1', protocol: 'responses' as const };
    h.candidates.mockReturnValue([respCandidate]);
    h.wire.mockResolvedValueOnce({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        id: 'resp_1',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Weekly review' }] }],
      },
    });
    const result = await run(async () => allow);
    expect(result).toMatchObject({ ok: true });
    expect(h.wire).toHaveBeenCalledTimes(1);
    const [request] = h.wire.mock.calls[0];
    expect(request.url).toBe('https://resp.test/v1/responses');
    expect(request.maxRedirects).toBe(0);
    expect(request.data.model).toBe('gpt-4o');
    expect(JSON.stringify(request.data)).toContain('data:image/png;base64,' + windowBytes.toString('base64'));
    expect(JSON.stringify(result)).toContain('Weekly review');
  });

  it('masks the Responses prompt before sending and restores the reply locally', async () => {
    h.mask = true;
    h.candidates.mockReturnValue([{ ...second, protocol: 'responses' }]);
    const email = 'fixture@quill.dev';
    h.wire.mockImplementationOnce(({ data }) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: {
        id: 'resp_mask',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: data.input[0].content[0].text }] }],
      },
    }));
    const result = await run(async () => allow, { prompt: 'Find ' + email });
    expect(h.wire).toHaveBeenCalledTimes(1);
    const body = JSON.stringify(h.wire.mock.calls[0][0].data);
    expect(body.includes(email)).toBe(false);
    expect(body).toMatch(/Find \{\{SECRET_EMAIL_[0-9a-f]{8}\}\}/);
    expect(body).toContain(windowBytes.toString('base64'));
    expect(result).toMatchObject({ ok: true });
    expect(JSON.stringify(result)).toContain('Find ' + email);
  });

  it('never captures the desktop for a missing or unresolved window and keeps capture-only local', async () => {
    const ask = vi.fn(async () => allow);
    for (const windowName of [undefined, 'Other']) expect((await run(ask, { windowName })).ok).toBe(false);
    expect(h.capture).toHaveBeenCalledTimes(1);
    const localOnly = await run(ask, { analyze: false });
    expect(localOnly.ok).toBe(true);
    expect(isBuiltInScreenshotAnalysisResult({ success: true, toolCallId: 'call-1', metadata: localOnly.meta })).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(h.wire).toHaveBeenCalledTimes(0);
  });
});
