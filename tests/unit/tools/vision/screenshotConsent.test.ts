import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    getSettings: () => ({ models: {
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
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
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
    expect((await run(ask)).ok).toBe(false);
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
