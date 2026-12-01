import type { RunEnvelope } from '../../../shared/contract/durableRun';

type ToolEnvBlockerClass = Extract<NonNullable<RunEnvelope['envBlocked']>, { toolCallId: string }>['class'];

/** A dispatched tool has no terminal result yet; never turn this into complete(false). */
export class EnvBlockedError extends Error {
  readonly class: ToolEnvBlockerClass;
  approvedCallArgs?: unknown;
  constructor(
    blockerClass: ToolEnvBlockerClass,
    readonly target: string,
    readonly toolCallId: string,
  ) {
    super('env_blocked');
    this.name = 'EnvBlockedError';
    this.class = blockerClass;
  }
}
