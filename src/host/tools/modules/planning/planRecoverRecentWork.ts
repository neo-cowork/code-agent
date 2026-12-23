import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { recoverRecentWorkIntoPlanning } from '../../../planning/recoveredWorkOrchestrator';
import { planRecoverRecentWorkSchema as schema } from './planRecoverRecentWork.schema';

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export async function executePlanRecoverRecentWork(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  if (!ctx.planningService) {
    return {
      ok: false,
      error: 'Planning service not available.',
      code: 'NOT_INITIALIZED',
    };
  }

  try {
    const result = await recoverRecentWorkIntoPlanning({
      query: asString(args.query),
      sinceHours: asNumber(args.sinceHours),
      desktopLimit: asNumber(args.desktopLimit),
      workspaceLimit: asNumber(args.workspaceLimit),
      refreshDesktop: asBoolean(args.refreshDesktop),
      refreshArtifacts: asBoolean(args.refreshArtifacts),
    });

    onProgress?.({ stage: 'completing', percent: 100 });
    return {
      ok: true,
      output: result.text,
      meta: { taskCandidates: result.taskCandidates, workspaceMatches: result.workspaceMatches },
    };
  } catch (error) {
    return {
      ok: false,
      error: `Failed to recover recent work: ${error instanceof Error ? error.message : 'Unknown error'}`,
      code: 'DOMAIN_ERROR',
    };
  }
}

class PlanRecoverRecentWorkHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executePlanRecoverRecentWork(args, ctx, canUseTool, onProgress);
  }
}

export const planRecoverRecentWorkModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new PlanRecoverRecentWorkHandler();
  },
};
