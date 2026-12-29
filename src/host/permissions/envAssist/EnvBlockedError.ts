import type { RunEnvelope } from '../../../shared/contract/durableRun';

type ToolEnvBlockerClass = Extract<NonNullable<RunEnvelope['envBlocked']>, { toolCallId: string }>['class'];

/** A dispatched tool has no terminal result yet; never turn this into complete(false). */
export class EnvBlockedError extends Error {
  readonly class: ToolEnvBlockerClass;
  approvedCallArgs?: unknown;
  noticePublished?: boolean;
  constructor(
    blockerClass: ToolEnvBlockerClass,
    readonly target: string,
    readonly toolCallId: string,
    readonly permissionCode?: 'not_authorized' | 'awaiting_permission',
  ) {
    super('env_blocked');
    this.name = 'EnvBlockedError';
    this.class = blockerClass;
  }
}

export type HelperEnvBlockerClass = 'perm_accessibility' | 'perm_screen_recording';
export type HelperEnvBlockerTarget = 'helperComputer' | 'helperScreen';

export function isHelperEnvBlocker(
  block: { class: string; target?: string } | undefined,
): block is { class: HelperEnvBlockerClass; target: HelperEnvBlockerTarget } {
  return (block?.class === 'perm_accessibility' && block.target === 'helperComputer')
    || (block?.class === 'perm_screen_recording' && block.target === 'helperScreen');
}
