import { setTimeout as delay } from 'node:timers/promises';
import { CUA_SCROLL_CHECK } from '../../shared/constants';
import type { ComputerUseStateViewV1 } from '../../shared/contract/desktop';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('CuaScrollOutcome');

export const CUA_SCROLL_UNCHANGED_MESSAGE =
  'The view did not scroll: nothing in the window changed. It may already be at the end, everything may already fit in the window, or this target may not be scrollable. Do not repeat the same scroll or report it as done: use what is shown, or scroll a different target.';
export const CUA_SCROLL_UNCHECKED_NOTE =
  'Could not check whether the view scrolled. Observe with a screenshot before scrolling again.';

interface CuaScrollObservation {
  view: ComputerUseStateViewV1;
  screenshot?: { data: string };
  /** The caller limited the element tree, so it cannot be compared with a full one. */
  treeCapped?: boolean;
}

/** `changed` only means the window looks different: a clock may have ticked. */
export type CuaScrollOutcome = 'changed' | 'unchanged' | 'unchecked';

function elementLayout(view: ComputerUseStateViewV1): string {
  return JSON.stringify(view.elements.map(({ role, label, value, frame }) => [role, label, value, frame]));
}

function compareWindows(before: CuaScrollObservation, after: CuaScrollObservation): CuaScrollOutcome {
  const treesComparable = ![before, after].some((item) => item.treeCapped || item.view.degraded);
  if (treesComparable && elementLayout(before.view) !== elementLayout(after.view)) return 'changed';
  // Equal elements alone prove nothing: a canvas scrolls without moving any of them.
  if (!before.screenshot || !after.screenshot) return 'unchecked';
  return before.screenshot.data === after.screenshot.data ? 'unchanged' : 'changed';
}

/** The caller only learns that the look after an action is missing, so the reason goes to the log. */
export async function warnIfLookFails<T>(
  action: string,
  context: { abortSignal?: AbortSignal; privateGoalPayload?: unknown },
  look: () => Promise<T>,
): Promise<T> {
  try {
    return await look();
  } catch (cause) {
    logger.warn('Observation after a desktop action failed', {
      action,
      aborted: context.abortSignal?.aborted === true,
      reason: context.privateGoalPayload ? 'redacted' : cause instanceof Error ? cause.message : String(cause),
    });
    throw cause;
  }
}

/**
 * Compares the whole window around a delivered scroll. Scrolling can finish after the
 * driver returns, so an unchanged window is observed again within a short limit.
 */
export async function checkCuaScroll<T extends CuaScrollObservation>(input: {
  before: T;
  after: T | undefined;
  observe: () => Promise<T>;
  signal?: AbortSignal;
}): Promise<{ outcome: CuaScrollOutcome; successor: T | undefined }> {
  let successor = input.after;
  let outcome = successor ? compareWindows(input.before, successor) : 'unchecked';
  const deadline = Date.now() + CUA_SCROLL_CHECK.WINDOW_MS;
  for (const delayMs of CUA_SCROLL_CHECK.RECHECK_DELAYS_MS) {
    if (outcome !== 'unchanged' || Date.now() + delayMs > deadline) break;
    try {
      await delay(delayMs, undefined, { signal: input.signal });
      successor = await input.observe();
    } catch {
      return { outcome: 'unchecked', successor };
    }
    outcome = compareWindows(input.before, successor);
  }
  return { outcome, successor };
}
