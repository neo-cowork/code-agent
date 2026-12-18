// ============================================================================
// ProposeVideoOps（2b）—— agent 在设计会话生成视频。
// 覆盖：参数校验 / 权限 / abort / 模型解析+时长 clamp / 会话区成本确认 fail-closed
// （取消不发出图请求、不花钱）/ applied·rejected·failed 三态回灌。
// ============================================================================
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ToolContext, CanUseToolFn, Logger } from '../../../../../src/host/protocol/tools';

const sendMock = vi.hoisted(() => vi.fn());
const getAllWindowsMock = vi.hoisted(() => vi.fn());
const hasInteractiveRendererMock = vi.hoisted(() => vi.fn());
const ipcMainHandleMock = vi.hoisted(() => vi.fn());
const confirmMock = vi.hoisted(() => vi.fn());
const settingsMock = vi.hoisted(() => {
  const fn = vi.fn<() => unknown>();
  fn.mockReturnValue({ ui: { language: 'zh' } });
  return fn;
});
const responseHandlerRef = vi.hoisted(() => ({ fn: undefined as undefined | ((e: unknown, r: unknown) => Promise<void>) }));
ipcMainHandleMock.mockImplementation((channel: string, fn: (e: unknown, r: unknown) => Promise<void>) => {
  if (channel === 'canvas-video:response') responseHandlerRef.fn = fn;
});

vi.mock('../../../../../src/host/platform', () => ({
  ipcHost: { handle: ipcMainHandleMock },
  AppWindow: { getAllWindows: getAllWindowsMock, hasInteractiveRenderer: hasInteractiveRendererMock },
}));
vi.mock('../../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: settingsMock }),
}));
vi.mock('../../../../../src/host/tools/modules/design/generationCostConfirm', () => ({
  confirmGenerationCost: confirmMock,
}));

import { proposeVideoOpsModule } from '../../../../../src/host/tools/modules/design/proposeVideoOps';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}
function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'sess-1',
    workingDir: '/tmp',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: vi.fn(),
    ...overrides,
  } as unknown as ToolContext;
}
const allow: CanUseToolFn = async () => ({ allow: true });
const deny: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

beforeEach(() => {
  vi.clearAllMocks();
  getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
  hasInteractiveRendererMock.mockReturnValue(true);
  confirmMock.mockResolvedValue(true);
  settingsMock.mockReturnValue({ ui: { language: 'zh' } });
});

async function run(args: Record<string, unknown>, ctx = makeCtx(), perm = allow) {
  const handler = await proposeVideoOpsModule.createHandler();
  return handler.execute(args, ctx, perm);
}

describe('ProposeVideoOps 默认模型', () => {
  it.each([
    ['没点名模型时用设置页的默认', { mode: 't2v' }, 'MiniMax-Hailuo-02', 'MiniMax-Hailuo-02'],
    ['点名了合法模型就用点名的', { mode: 't2v', model: 'wan2.7-t2v' }, 'MiniMax-Hailuo-02', 'wan2.7-t2v'],
    ['设置页的默认不支持这种方式时用内置的', { mode: 't2v' }, 'wanx2.1-i2v-turbo', 'wan2.7-t2v'],
  ])('%s，费用确认也按同一个模型算', async (_name, args, defaultVideoModelId, expected) => {
    settingsMock.mockReturnValue({ ui: { language: 'en' }, design: { defaultVideoModelId } });
    confirmMock.mockResolvedValue(false);
    await run({ prompt: 'a cat', ...args });
    expect(confirmMock.mock.calls[0][0].detail).toContain(expected);
  });
});

describe('ProposeVideoOps validation', () => {
  it('非法 mode → INVALID_ARGS', async () => {
    const r = await run({ mode: 'xxx' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
  });
  it('t2v 缺 prompt → INVALID_ARGS', async () => {
    const r = await run({ mode: 't2v' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
  });
  it('i2v 缺 baseNodeId → INVALID_ARGS', async () => {
    const r = await run({ mode: 'i2v' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
  });
  it('报价确认就是授权：不再经 canUseTool 问第二遍', async () => {
    confirmMock.mockResolvedValue(false);
    const perm = vi.fn(deny);
    await run({ mode: 't2v', prompt: 'a cat' }, makeCtx(), perm);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(perm).not.toHaveBeenCalled();
  });
  it('已 abort → ABORTED', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await run({ mode: 't2v', prompt: 'a cat' }, makeCtx({ abortSignal: ctrl.signal }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('ABORTED');
  });
});

describe('ProposeVideoOps 成本确认 fail-closed', () => {
  it('用户未确认成本 → 不发出图请求、不花钱', async () => {
    const answer = { header: '成本确认', question: '本次生成视频将消耗 ¥0.15，是否继续？', answer: '取消' };
    confirmMock.mockImplementationOnce(async ({ onAnswer }) => {
      onAnswer(answer);
      return false;
    });
    const r = await run({ mode: 't2v', prompt: 'a cat' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toContain('未确认');
    expect(r.meta).toEqual({ generationCostAnswer: answer });
    // 关键：没有发起 CANVAS_VIDEO_ASK（不进 renderer 出图路径）
    expect(sendMock).not.toHaveBeenCalledWith('canvas-video:ask', expect.anything());
  });
});

// FB-1285：媒介键不再传中文自由文本；en UI 下明细全英文（模型用 ASCII id 而非中文 label）。
const CJK = /[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af\uff01-\uff60]/;

describe('ProposeVideoOps 成本确认参数语言', () => {
  it('④en UI：mediaLabel=video，明细用模型 id，无中文', async () => {
    settingsMock.mockReturnValue({ ui: { language: 'en' } });
    confirmMock.mockResolvedValue(false); // 拿到参数即 fail-closed 返回，不进 renderer 等待
    const r = await run({ mode: 't2v', prompt: 'a cat' });
    expect(r.ok).toBe(true);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    const arg = confirmMock.mock.calls[0][0];
    expect(arg.mediaLabel).toBe('video');
    expect(arg.detail).toBe('t2v · 5s · wan2.7-t2v');
    expect(arg.mediaLabel).not.toMatch(CJK);
    expect(arg.detail).not.toMatch(CJK);
    expect(arg.estCny).toBeGreaterThan(0);
    expect(arg.sessionId).toBe('sess-1');
  });

  it('④zh UI：明细保持现状（中文模型 label）', async () => {
    confirmMock.mockResolvedValue(false);
    await run({ mode: 't2v', prompt: 'a cat' });
    const arg = confirmMock.mock.calls[0][0];
    expect(arg.mediaLabel).toBe('video');
    expect(arg.detail).toBe('t2v · 5s · 通义万相 文生视频');
  });
});

describe('ProposeVideoOps 出图请求', () => {
  it('确认后发 CANVAS_VIDEO_ASK：模型解析+时长 clamp，applied 回灌成功', async () => {
    // 非法 model + 越界 durationSec → 回退 wan2.7-t2v + clamp 到 15s（max）
    const promise = run({ mode: 't2v', prompt: 'a cat', model: 'bogus', durationSec: 99 });
    await new Promise((r) => setTimeout(r, 5));

    const askCall = sendMock.mock.calls.find((c) => c[0] === 'canvas-video:ask');
    expect(askCall).toBeDefined();
    const req = askCall![1];
    expect(req.model).toBe('wan2.7-t2v');
    expect(req.durationSec).toBe(15);
    expect(req.mode).toBe('t2v');
    expect(req.sessionId).toBe('sess-1');
    expect(typeof req.requestId).toBe('string');
    // WP3-1 幂等：确认成本后铸造 commandId（付费命令身份），与 requestId（UI 往返关联）分离。
    expect(typeof req.commandId).toBe('string');
    expect(req.commandId).toMatch(/^gencmd-/);
    expect(req.commandId).not.toBe(req.requestId);

    expect(responseHandlerRef.fn).toBeDefined();
    await responseHandlerRef.fn?.({}, { requestId: req.requestId, status: 'applied', costCny: 0.7, durationSec: 15 });
    const r = await promise;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toContain('已生成');
  });

  it('属主隔离 rejected → ok 但说明被隔离', async () => {
    const promise = run({ mode: 't2v', prompt: 'a cat' });
    await new Promise((r) => setTimeout(r, 5));
    const req = sendMock.mock.calls.find((c) => c[0] === 'canvas-video:ask')![1];
    await responseHandlerRef.fn?.({}, { requestId: req.requestId, status: 'rejected', error: '画布属另一会话' });
    const r = await promise;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toContain('隔离');
  });

  it('出图失败 failed → DOMAIN_ERROR', async () => {
    const promise = run({ mode: 't2v', prompt: 'a cat' });
    await new Promise((r) => setTimeout(r, 5));
    const req = sendMock.mock.calls.find((c) => c[0] === 'canvas-video:ask')![1];
    await responseHandlerRef.fn?.({}, { requestId: req.requestId, status: 'failed', error: '余额不足' });
    const r = await promise;
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('DOMAIN_ERROR');
      expect(r.error).toContain('余额不足');
    }
  });
});
