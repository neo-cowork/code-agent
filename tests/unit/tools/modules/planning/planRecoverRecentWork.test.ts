// ============================================================================
// PlanRecoverRecentWork (native ToolModule) Tests — Wave 3 planning
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ToolContext, CanUseToolFn, Logger } from '../../../../../src/host/protocol/tools';

const recoverRecentWorkIntoPlanningMock = vi.fn();
const publishPlanningStateToRendererMock = vi.fn();

vi.mock('../../../../../src/host/planning/recoveredWorkOrchestrator', () => ({
  recoverRecentWorkIntoPlanning: (...args: unknown[]) => recoverRecentWorkIntoPlanningMock(...args),
}));
vi.mock('../../../../../src/host/planning', () => ({
  publishPlanningStateToRenderer: (...args: unknown[]) => publishPlanningStateToRendererMock(...args),
}));

import { planRecoverRecentWorkModule } from '../../../../../src/host/tools/modules/planning/planRecoverRecentWork';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'sess-1',
    workingDir: '/tmp/test',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: vi.fn(),
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('plan_recover_recent_work schema', () => {
  it('对齐 legacy schema name/category/readOnly', () => {
    expect(planRecoverRecentWorkModule.schema.name).toBe('plan_recover_recent_work');
    expect(planRecoverRecentWorkModule.schema.category).toBe('planning');
    expect(planRecoverRecentWorkModule.schema.permissionLevel).toBe('read');
    expect(planRecoverRecentWorkModule.schema.readOnly).toBe(true);
    expect(planRecoverRecentWorkModule.schema.allowInPlanMode).toBe(true);
  });
});

describe('plan_recover_recent_work behavior', () => {
  it('canUseTool 拒绝 → PERMISSION_DENIED', async () => {
    const handler = await planRecoverRecentWorkModule.createHandler();
    const result = await handler.execute({}, makeCtx(), denyAll);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('PERMISSION_DENIED');
    }
  });

  it('已 abort → ABORTED', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const handler = await planRecoverRecentWorkModule.createHandler();
    const result = await handler.execute({}, makeCtx({ abortSignal: ctrl.signal }), allowAll);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ABORTED');
  });

  it('缺 planningService → NOT_INITIALIZED', async () => {
    const handler = await planRecoverRecentWorkModule.createHandler();
    const result = await handler.execute({}, makeCtx(), allowAll);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('NOT_INITIALIZED');
      expect(result.error).toContain('Planning service not available');
    }
  });

  it('reports clues without emitting task or plan updates', async () => {
    recoverRecentWorkIntoPlanningMock.mockResolvedValue({
      text: 'Sales report', taskCandidates: 1, workspaceMatches: 2,
    });

    const emitFn = vi.fn();
    const handler = await planRecoverRecentWorkModule.createHandler();
    const onProgress = vi.fn();
    const result = await handler.execute(
      { query: 'foo', sinceHours: 12 },
      makeCtx({
        planningService: { name: 'svc' },
        emit: emitFn,
      } as unknown as Partial<ToolContext>),
      allowAll,
      onProgress,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toBe('Sales report');
      expect(result.meta).toEqual({ taskCandidates: 1, workspaceMatches: 2 });
    }

    expect(emitFn).not.toHaveBeenCalled();
    expect(publishPlanningStateToRendererMock).not.toHaveBeenCalled();
    expect(onProgress).toHaveBeenCalledWith({ stage: 'starting', detail: 'plan_recover_recent_work' });
    expect(onProgress).toHaveBeenCalledWith({ stage: 'completing', percent: 100 });
  });

  it('reports an empty search without publishing a plan', async () => {
    recoverRecentWorkIntoPlanningMock.mockResolvedValue({
      text: 'Observed window titles: 0', taskCandidates: 0, workspaceMatches: 0,
    });
    const handler = await planRecoverRecentWorkModule.createHandler();
    const result = await handler.execute(
      {},
      makeCtx({ planningService: { name: 'svc' } } as unknown as Partial<ToolContext>),
      allowAll,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('Observed window titles: 0');
    }
    expect(publishPlanningStateToRendererMock).not.toHaveBeenCalled();
  });

  it('orchestrator throws → DOMAIN_ERROR', async () => {
    recoverRecentWorkIntoPlanningMock.mockRejectedValue(new Error('boom'));
    const handler = await planRecoverRecentWorkModule.createHandler();
    const result = await handler.execute(
      {},
      makeCtx({ planningService: { name: 'svc' } } as unknown as Partial<ToolContext>),
      allowAll,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('DOMAIN_ERROR');
      expect(result.error).toContain('boom');
    }
  });
});
