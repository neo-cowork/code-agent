// ProposeCanvasOps（ADR-026）：schema/IPC 协议契约 + 校验 + CLI fallback + 阻塞解析。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ToolContext, CanUseToolFn, Logger } from '../../../../../src/host/protocol/tools';

const sendMock = vi.hoisted(() => vi.fn());
const getAllWindowsMock = vi.hoisted(() => vi.fn());
const hasInteractiveRendererMock = vi.hoisted(() => vi.fn());
const notifyNeedsInputMock = vi.hoisted(() => vi.fn());
const estop = vi.hoisted(() => ({ active: false }));
const ui = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../../../src/host/security/emergencyStop', () => ({ isEmergencyStopActive: () => estop.active }));
vi.mock('../../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui }) }),
}));

// 持久捕获 response handler 回调：ipcHost.handle 是 module 级 once-guard，clearAllMocks 会
// 抹掉 vi.fn 记录，故用一个不被清的 holder 捕获注册时的回调（跨 test 存活）。
const captured = vi.hoisted(() => ({ responseCb: undefined as undefined | ((e: unknown, d: unknown) => unknown) }));

vi.mock('../../../../../src/host/platform', () => ({
  ipcHost: {
    handle: (channel: string, cb: (e: unknown, d: unknown) => unknown) => {
      if (channel === 'canvas-proposal:response') captured.responseCb = cb;
    },
  },
  AppWindow: { getAllWindows: getAllWindowsMock, hasInteractiveRenderer: hasInteractiveRendererMock },
}));
vi.mock('../../../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: notifyNeedsInputMock },
}));

import { proposeCanvasOpsModule, executeProposeCanvasOps, computeProposalTimeoutMs } from '../../../../../src/host/tools/modules/design/proposeCanvasOps';
import { IPC_CHANNELS } from '../../../../../src/shared/ipc';
import { INTERACTION_TIMEOUTS } from '../../../../../src/shared/constants';
import { estimateImageCostCny, formatCny } from '../../../../../src/shared/media/imageCost';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}
function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return { sessionId: 's1', workingDir: '/tmp', abortSignal: ctrl.signal, logger: makeLogger(), emit: vi.fn(), ...overrides } as unknown as ToolContext;
}
const allowAll: CanUseToolFn = async () => ({ allow: true });
const validOps = [{ kind: 'addConnector', fromNodeId: 'a', toNodeId: 'b', label: '下一步' }];

beforeEach(() => {
  vi.clearAllMocks();
  estop.active = false;
  ui.language = 'zh';
  getAllWindowsMock.mockReturnValue([]);
  hasInteractiveRendererMock.mockReturnValue(false);
});

describe('schema', () => {
  it('name/category/permission/required 对齐', () => {
    expect(proposeCanvasOpsModule.schema.name).toBe('ProposeCanvasOps');
    expect(proposeCanvasOpsModule.schema.category).toBe('planning');
    expect(proposeCanvasOpsModule.schema.permissionLevel).toBe('execute');
    expect(proposeCanvasOpsModule.schema.requiresPermission).toBe(false);
    expect(proposeCanvasOpsModule.schema.inputSchema.required).toEqual(['ops']);
    const opSchema = proposeCanvasOpsModule.schema.inputSchema.properties!.ops!.items!;
    expect(opSchema.required).toEqual(['kind', 'intent', 'source', 'affectedNodes']);
    expect(opSchema.properties!.source!.enum).toContain('design_acceptance_contract');
    expect(opSchema.properties!.affectedNodes!.items).toEqual({ type: 'string' });
  });
});

it.each([
  { language: 'zh', title: '画布修改待确认', body: '1 项画布修改待你确认', args: { ops: validOps } },
  { language: 'en', title: 'Canvas edits need your approval', body: '1 canvas edit waiting for you', args: { ops: validOps } },
  { language: 'en', title: 'Canvas edits need your approval', body: '2 canvas edits waiting for you',
    args: { ops: [...validOps, { ...validOps[0], toNodeId: 'c' }] } },
] as const)('localizes the $language approval notification with body "$body"', async ({ language, title, body, args }) => {
  ui.language = language;
  getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
  hasInteractiveRendererMock.mockReturnValue(true);
  const controller = new AbortController();
  const handler = await proposeCanvasOpsModule.createHandler();
  const execute = handler.execute(args, makeCtx({ abortSignal: controller.signal }), allowAll);
  try {
    await vi.waitFor(() => expect(notifyNeedsInputMock).toHaveBeenCalledTimes(1));
    const notification = notifyNeedsInputMock.mock.calls[0][0];
    expect(notification).toMatchObject({ title, body });
    if (language === 'en') {
      expect(notification.title).toMatch(/^[^㐀-鿿]*$/);
      expect(notification.body).toMatch(/^[^㐀-鿿]*$/);
    }
  } finally {
    controller.abort();
    await execute;
  }
});

describe('IPC 协议契约', () => {
  it('CHANNEL 常量', () => {
    expect(IPC_CHANNELS.CANVAS_PROPOSAL_ASK).toBe('canvas-proposal:ask');
    expect(IPC_CHANNELS.CANVAS_PROPOSAL_RESPONSE).toBe('canvas-proposal:response');
  });

  it('send(CANVAS_PROPOSAL_ASK, {requestId,ops,rationale})', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const handler = await proposeCanvasOpsModule.createHandler();
    const ctrl = new AbortController();
    const p = handler.execute({ ops: validOps, rationale: '画用户流' }, makeCtx({ abortSignal: ctrl.signal }), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    p.catch(() => void 0);
    expect(sendMock).toHaveBeenCalledTimes(1);
    const [channel, payload] = sendMock.mock.calls[0];
    expect(channel).toBe(IPC_CHANNELS.CANVAS_PROPOSAL_ASK);
    expect(payload).toMatchObject({
      rationale: '画用户流',
      ops: [
        expect.objectContaining({
          kind: 'addConnector',
          intent: expect.any(String),
          source: 'agent_inferred',
          affectedNodes: ['a', 'b'],
        }),
      ],
    });
    expect(payload.requestId).toMatch(/^cp-\d+/);
  });

  // H2-R2.b：ASK payload 带 ctx.sessionId，供 renderer 属主隔离闸（跨会话提议被拒）。
  it('send 带 sessionId（renderer 属主隔离闸用）', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const handler = await proposeCanvasOpsModule.createHandler();
    const ctrl = new AbortController();
    const p = handler.execute({ ops: validOps }, makeCtx({ sessionId: 's-design', abortSignal: ctrl.signal }), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    p.catch(() => void 0);
    expect(sendMock.mock.calls[0][1].sessionId).toBe('s-design');
  });

  // 向后兼容：ctx.sessionId 为空时 payload 不带 sessionId 键。
  it('send 不带 sessionId 键（ctx.sessionId 为空时省略，向后兼容）', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const handler = await proposeCanvasOpsModule.createHandler();
    const ctrl = new AbortController();
    const p = handler.execute({ ops: validOps }, makeCtx({ sessionId: '', abortSignal: ctrl.signal }), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    p.catch(() => void 0);
    expect('sessionId' in sendMock.mock.calls[0][1]).toBe(false);
  });
});

describe('校验', () => {
  it('ops 非数组 → INVALID_ARGS', async () => {
    const h = await proposeCanvasOpsModule.createHandler();
    const r = await h.execute({ ops: 'x' }, makeCtx(), allowAll);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('INVALID_ARGS');
  });

  it('全是非法/破坏性 op（含 deleteNode）→ INVALID_ARGS 且提示只允许白名单', async () => {
    const h = await proposeCanvasOpsModule.createHandler();
    const r = await h.execute({ ops: [{ kind: 'deleteNode', nodeId: 'a' }, { kind: 'addConnector', fromNodeId: 'a', toNodeId: 'a' }] }, makeCtx(), allowAll);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('INVALID_ARGS');
      expect(r.error).toContain('moveNode/addConnector/addShape/renameNode');
    }
  });

  it('急停中 → ESTOP，不发确认', async () => {
    estop.active = true;
    const h = await proposeCanvasOpsModule.createHandler();
    const r = await h.execute({ ops: validOps }, makeCtx(), allowAll);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('ESTOP');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('画布上的确认就是唯一一问：不再经 canUseTool 弹权限卡', async () => {
    const ask = vi.fn<CanUseToolFn>(async () => ({ allow: false, reason: 'blocked' }));
    const h = await proposeCanvasOpsModule.createHandler();
    const r = await h.execute({ ops: validOps }, makeCtx(), ask);
    expect(ask).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });

  it('已 abort → ABORTED', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const h = await proposeCanvasOpsModule.createHandler();
    const r = await h.execute({ ops: validOps }, makeCtx({ abortSignal: ctrl.signal }), allowAll);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('ABORTED');
  });
});

describe('abort 中途（C1）', () => {
  it('等待中 abort → reject + 不泄漏（工具以错误结束，不挂到超时）', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const ctrl = new AbortController();
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: validOps }, makeCtx({ abortSignal: ctrl.signal }), allowAll);
    await new Promise((r) => setTimeout(r, 10)); // 等 send 出去、pending 已挂
    ctrl.abort();
    const r = await p;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('DOMAIN_ERROR'); // reject('aborted') 走统一 catch
  });

  // 审计 MED-3：abort 时广播 CANVAS_PROPOSAL_CANCEL，让 renderer 撤掉审批条——
  // 否则用户后点 Apply 会在无 agent 监听下触发付费生成（孤儿提议烧钱）。
  it('abort → 广播 CANVAS_PROPOSAL_CANCEL（带 requestId）', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const ctrl = new AbortController();
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: validOps }, makeCtx({ abortSignal: ctrl.signal }), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    ctrl.abort();
    await p.catch(() => void 0);
    const cancelCall = sendMock.mock.calls.find((c) => c[0] === IPC_CHANNELS.CANVAS_PROPOSAL_CANCEL);
    expect(cancelCall).toBeTruthy();
    expect(cancelCall![1]).toEqual({ requestId: reqId });
  });
});

describe('CLI fallback', () => {
  it('无交互 renderer → 不 send、明确不假装已应用', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(false);
    const h = await proposeCanvasOpsModule.createHandler();
    const r = await h.execute({ ops: validOps }, makeCtx(), allowAll);
    expect(r.ok).toBe(true);
    expect(sendMock).not.toHaveBeenCalled();
    if (r.ok) {
      expect(r.output).toContain('非交互式设计画布环境');
      expect(r.output).toContain('不要假设提议已应用');
    }
  });
});

describe('二刀：含付费生成', () => {
  it('computeProposalTimeoutMs：纯 Layer1 用 USER_QUESTION，每张生成加一份出图预算', () => {
    expect(computeProposalTimeoutMs([{ kind: 'addConnector', fromNodeId: 'a', toNodeId: 'b' }] as never)).toBe(INTERACTION_TIMEOUTS.USER_QUESTION);
    expect(computeProposalTimeoutMs([
      { kind: 'generateImage', prompt: 'a' },
      { kind: 'generateImage', prompt: 'b' },
      { kind: 'moveNode', nodeId: 'n', x: 0, y: 0 },
    ] as never)).toBe(INTERACTION_TIMEOUTS.USER_QUESTION + 2 * INTERACTION_TIMEOUTS.CANVAS_PROPOSAL_GEN_BUDGET);
  });

  it('generateImage 是合法 op：不被 INVALID_ARGS 剥光（接受文生图提议）', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: [{ kind: 'generateImage', prompt: '一张登录页' }] }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    p.catch(() => void 0);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][1].ops[0]).toMatchObject({ kind: 'generateImage', prompt: '一张登录页' });
  });

  it('ADR-027 自主：apply 回灌 autonomy → 输出「自动应用」+ 剩余预算；未耗尽提示继续发散', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: [{ kind: 'generateImage', prompt: 'a' }] }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, { requestId: reqId, verdict: 'apply', appliedCount: 1, skippedCount: 0, costCny: 0.14, autonomy: { remainingVariants: 2, remainingCny: 0.36, exhausted: false } });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain('自动应用');
      expect(r.output).toContain('剩余 2 个变体');
      expect(r.output).toContain('继续提议');
    }
  });

  it('ADR-027 自主：耗尽 → 输出提示停止让用户挑选', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: [{ kind: 'generateImage', prompt: 'a' }] }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, { requestId: reqId, verdict: 'apply', appliedCount: 1, skippedCount: 0, costCny: 0.14, autonomy: { remainingVariants: 0, remainingCny: 0.08, exhausted: true } });
    const r = await p;
    if (r.ok) {
      expect(r.output).toContain('耗尽');
      expect(r.output).toContain('挑选');
    }
  });

  it('出图失败 → 输出失败原因，不说成用户跳过', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: [{ kind: 'generateImage', prompt: 'a' }] }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, { requestId: reqId, verdict: 'apply', appliedCount: 0, skippedCount: 1, generateFailure: { count: 1, reason: '连接出图服务失败' } });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain('连接出图服务失败');
      expect(r.output).toContain('画布没有变化');
      expect(r.output).not.toContain('跳过');
    }
  });

  it('apply 回灌 costCny → 输出含实际花费', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: [{ kind: 'generateImage', prompt: 'a' }] }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, { requestId: reqId, verdict: 'apply', appliedCount: 1, skippedCount: 0, costCny: 0.14 });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toContain('实际花费 ¥0.14');
  });

  it('approve 回灌 generatedImages → 附带图片路径、单张重生成价及先看图核验与不自动重生成规则', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const p = executeProposeCanvasOps(
      { ops: [{ kind: 'generateImage', prompt: '傍晚餐厅' }] },
      makeCtx(),
    );
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    const imgPath = '/tmp/ws/design/run-1/assets/gen-101.png';
    await captured.responseCb!(null, {
      requestId: reqId,
      verdict: 'apply',
      appliedCount: 1,
      skippedCount: 0,
      costCny: 0.5,
      generatedImages: [{ path: imgPath, costCny: 0.5 }],
    });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain(imgPath);
      expect(r.output).toContain('¥0.50');
      expect(r.output).toContain('image_analyze');
      expect(r.output).toContain('select:image_analyze');
      expect(r.output).toContain('陈述的数量须与列出的未达成条目一致');
      expect(r.output).toContain('不要自动再次提议或重新生成');
      expect(r.output).toContain('严禁向用户输出文件路径');
    }
  });

  it('generatedImages 引导包含无法看图时的兜底规则（只说已放画布请用户查看，不描述画面内容）', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const p = executeProposeCanvasOps(
      { ops: [{ kind: 'generateImage', prompt: '傍晚餐厅' }] },
      makeCtx(),
    );
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, {
      requestId: reqId,
      verdict: 'apply',
      appliedCount: 1,
      skippedCount: 0,
      generatedImages: [{ path: '/tmp/ws/design/run-1/assets/gen-102.png' }],
    });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain('无法看图');
      expect(r.output).toContain('只说明图片已生成并放到画布上');
      expect(r.output).toContain('不要描述画面内容');
      // 缺省 costCny 时回退 estimateImageCostCny()
      expect(r.output).toContain(formatCny(estimateImageCostCny()));
    }
  });

  it('部分成功部分失败时保留既有失败句与「不要自动重试」，同时为成功图片附看图引导', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const p = executeProposeCanvasOps(
      { ops: [{ kind: 'generateImage', prompt: 'a' }, { kind: 'generateImage', prompt: 'b' }] },
      makeCtx(),
    );
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    const okPath = '/tmp/ws/design/run-1/assets/gen-ok.png';
    await captured.responseCb!(null, {
      requestId: reqId,
      verdict: 'apply',
      appliedCount: 1,
      skippedCount: 1,
      costCny: 0.14,
      generatedImages: [{ path: okPath, costCny: 0.14 }],
      generateFailure: { count: 1, reason: '服务超时' },
    });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain('服务超时');
      expect(r.output).toContain('不要自动重试');
      expect(r.output).toContain(okPath);
      expect(r.output).toContain('image_analyze');
    }
  });

  it.each([false, true])('ADR-027 自主出图先核验并保留预算指引 exhausted=%s', async (exhausted) => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const p = executeProposeCanvasOps(
      { ops: [{ kind: 'generateImage', prompt: 'a' }] },
      makeCtx(),
    );
    await vi.waitFor(() => expect(notifyNeedsInputMock).toHaveBeenCalled());
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, {
      requestId: reqId,
      verdict: 'apply',
      appliedCount: 1,
      skippedCount: 0,
      costCny: 0.14,
      generatedImages: [{ path: '/tmp/ws/design/run-1/assets/gen-auto.png', costCny: 0.14 }],
      autonomy: { remainingVariants: exhausted ? 0 : 1, remainingCny: 0.36, exhausted },
    });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain('自动应用');
      expect(r.output).toContain('/tmp/ws/design/run-1/assets/gen-auto.png（重生成约 ¥0.14）');
      expect(r.output).toContain('回复用户前必须先看图核验');
      expect(r.output).toContain('每张图片各调用一次 image_analyze');
      expect(r.output).toContain('把用户的具体要求写入 prompt 逐项核对');
      expect(r.output).toContain('按上面对应金额告知再重生成一张大约花费多少');
      expect(r.output).toContain('不要自动再次提议或重新生成这张未达标的图片');
      expect(r.output).toContain('若无法看图（无 image_analyze/ToolSearch 或调用失败）');
      expect(r.output).toContain('只说明图片已生成并放到画布上，请用户在画布上查看确认，不要描述画面内容');
      if (exhausted) {
        expect(r.output).toContain('自主信封已耗尽（剩 0 个变体 / ¥0.36）。停止生成');
        expect(r.output).not.toContain('可继续提议');
      } else {
        expect(r.output).toContain('自主信封剩余 1 个变体 / ¥0.36。可继续提议下一个**明显不同方向**的变体');
      }
    }
  });
});

describe('阻塞解析（apply / reject）', () => {
  it('apply：回灌 appliedCount/skippedCount → 输出已应用文案', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: validOps }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    // 取 send 出去的 requestId，模拟 renderer 回 apply
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    expect(typeof captured.responseCb).toBe('function');
    await captured.responseCb!(null, { requestId: reqId, verdict: 'apply', appliedCount: 1, skippedCount: 0 });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.output).toContain('用户已批准并应用：1 项');
  });

  it('reject：带 feedback → 输出拒绝 + 意见', async () => {
    getAllWindowsMock.mockReturnValue([{ webContents: { send: sendMock } }]);
    hasInteractiveRendererMock.mockReturnValue(true);
    const h = await proposeCanvasOpsModule.createHandler();
    const p = h.execute({ ops: validOps }, makeCtx(), allowAll);
    await new Promise((r) => setTimeout(r, 10));
    const reqId = sendMock.mock.calls[0][1].requestId as string;
    await captured.responseCb!(null, { requestId: reqId, verdict: 'reject', feedback: '连错了' });
    const r = await p;
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.output).toContain('拒绝');
      expect(r.output).toContain('连错了');
    }
  });
});
