import { resolve as resolvePath } from 'node:path';
import { INTERACTIVE_SCRIPT } from '../../../../shared/constants/interactiveScript';
import { SCRIPT_RUNTIME } from '../../../../shared/constants/scriptRuntime';
import { INTERACTION_TIMEOUTS } from '../../../../shared/constants/timeouts';
import type { ProgramCall, ProgramFailure, ToolContext, ToolModule, ToolResult } from '../../../protocol/tools';
import { runCodeSchema } from './runCode.schema';

type Standing = ReturnType<ProgramCall['state']>;
// By shape here only: the nested chain issues this value itself, never the script.
const isFailure = (value: unknown): value is ProgramFailure => Boolean(value) && typeof value === 'object'
  && (value as { ok?: unknown }).ok === false && typeof (value as { code?: unknown }).code === 'string';

const stopped = (code: string, meta?: Record<string, unknown>): ToolResult<never> =>
  ({ ok: false, error: code, code, ...(meta ? { meta } : {}) });
// A standing other than `valid` names its own terminal state. A valid plan that is no
// longer handed over was already consumed by an earlier start of the same call.
const closed = (standing: Standing): ToolResult<never> =>
  stopped(standing === 'valid' ? 'PROGRAM_REVOKED' : `PROGRAM_${standing.toUpperCase()}`);

/**
 * Synchronous program: one call, one result. The model supplies only a body, a short
 * purpose and an optional timeout. Everything else is the host's: the plan the request
 * bound, the children it may call and the budget the run still holds. Nothing here
 * writes a journal, starts background work or returns before the program ends.
 */
async function runCode(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult<unknown>> {
  const call = ctx.programCall;
  if (!call || !ctx.currentToolCallId) return stopped('PROGRAM_UNBOUND');
  const plan = call.take();
  if (!plan) return closed(call.state());

  // The plan was assembled for one session, turn and workspace. An executor pointed
  // somewhere else since is drift, never a plan for somewhere else.
  if (ctx.sessionId !== plan.scope.sessionId || ctx.turnId !== plan.scope.turnId
      || resolvePath(ctx.workingDir) !== resolvePath(plan.scope.workspace)) {
    return stopped('PROGRAM_DRIFT');
  }
  const { code, purpose, timeoutMs } = args;
  if (Object.keys(args).some(key => key !== 'code' && key !== 'purpose' && key !== 'timeoutMs')
      || typeof code !== 'string' || typeof purpose !== 'string' || purpose.length > INTERACTIVE_SCRIPT.purposeChars
      || (timeoutMs !== undefined
        && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1))) {
    return stopped('INVALID_ARGS');
  }

  const started = Date.now();
  const activeMs = Math.min(timeoutMs ?? INTERACTIVE_SCRIPT.activeMs, INTERACTIVE_SCRIPT.activeMs);
  const controller = new AbortController();
  // The program ends the moment its plan stops standing: identity, workspace or version
  // moved, or current authorization no longer admits what the request bound.
  const settle = (standing: Standing) => {
    if (standing !== 'valid' && !controller.signal.aborted) controller.abort(`PROGRAM_${standing.toUpperCase()}`);
  };
  const watch = setInterval(() => settle(call.state()), SCRIPT_RUNTIME.PROGRAMMATIC_RECHECK_MS);
  try {
    const outcome = await plan.turn.run({
      code, parentId: ctx.currentToolCallId, depth: 0, names: plan.children, timeoutMs: activeMs,
      remainingOutputBytes: plan.remainingOutputBytes,
      allowOversizeOutput: true,
      signal: AbortSignal.any([ctx.abortSignal, controller.signal]),
      // Waits for a person are timed by the approval policy and never move this deadline.
      deadlineAt: started + activeMs + INTERACTION_TIMEOUTS.PARKED_APPROVAL,
      read: async (name, input, signal) => {
        // Each child is checked again the moment it is asked for, then runs the same
        // executor pipeline as a direct call: hooks, queue, permission, limits, cancel.
        // Only the request's own children: no other tool, and never a program, is
        // reachable from inside one. This closes direct and indirect relaunch here,
        // beside the kernel's name list and the executor's own refusal.
        settle(call.state());
        if (!plan.children.includes(name) || signal.aborted || !ctx.executeTool) throw Error('TOOL_FAILED');
        const response = await ctx.executeTool(name, input, { signal });
        settle(call.state());
        // The chain is closed, or the program is ending: nothing is left to go on with.
        if (signal.aborted) throw Error('TOOL_FAILED');
        if (response.success) {
          if (response.result === undefined) throw Error('TOOL_FAILED');
          return response.result;
        }
        const failure = response.result;
        // A child that ran and failed, or one that is worth asking again, is a value
        // the script may branch on. The host keeps what it left unresolved. A child
        // refused before it ran is not: the chain closed with it and the program ends.
        if (!isFailure(failure) || (failure.execution === 'not_started' && !failure.retryable)) throw Error('TOOL_FAILED');
        return failure;
      },
    });
    if (outcome.ok) {
      return {
        ok: true,
        output: outcome.result,
        meta: {
          program: {
            terminal: 'completed',
            stats: outcome.stats,
            ...(plan.remainingOutputBytes !== undefined ? { remainingOutputBytes: plan.remainingOutputBytes } : {}),
          },
        },
      };
    }
    // The runtime commits its first terminal state and ignores the rest. `STOPPED` only
    // says that a signal fired, so when the host fired it the host names the reason.
    const terminal = outcome.error === 'STOPPED' && controller.signal.aborted
      ? String(controller.signal.reason)
      : outcome.error;
    const cancelled = outcome.error === 'STOPPED' && !controller.signal.aborted && ctx.abortSignal.aborted;
    // A refusal from before the process existed carries no sample.
    const stats = 'stats' in outcome ? outcome.stats : undefined;
    return stopped(terminal, {
      program: {
        terminal,
        ...(cancelled ? { cancelled: true } : {}),
        ...(stats ? { stats } : {}),
        ...(plan.remainingOutputBytes !== undefined ? { remainingOutputBytes: plan.remainingOutputBytes } : {}),
      },
    });
  } finally {
    clearInterval(watch);
  }
}

export const runCodeModule: ToolModule<Record<string, unknown>, unknown> = {
  schema: runCodeSchema,
  createHandler() {
    return { schema: runCodeSchema, execute: runCode };
  },
};
