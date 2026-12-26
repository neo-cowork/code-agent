import { randomUUID } from 'node:crypto';
import { CUA_IRREVERSIBLE_GRACE_MS } from '../../shared/constants';
import type { CuaGraceCancel } from '../../shared/contract/surfaceExecution';
import { cuaKeyTokens, irreversibleClickLabel } from './cuaSensitiveStep';

type Reason = CuaGraceCancel['reason'];
const pending = new Map<string, (reason: Reason | 'aborted') => void>();

export function cancelCuaGrace({ graceId, reason }: CuaGraceCancel): void {
  pending.get(graceId)?.(reason);
}

// An empty label selects the localized keyboard template.
function graceLabel(tool: string, params: Record<string, unknown>): string | undefined {
  if (tool !== 'hotkey' && tool !== 'press_key') return irreversibleClickLabel(tool, params);
  const mods = params.modifiers ?? [];
  const keys = tool === 'hotkey' ? params.keys
    : Array.isArray(mods) ? [...(mods as unknown[]), params.key] : [];
  const chord = cuaKeyTokens(keys).map(key => {
    if (['command', 'meta', 'super'].includes(key)) return 'cmd';
    return key === 'enter' ? 'return' : key;
  }).sort().join('+');
  return chord === 'cmd+d+shift' || chord === 'cmd+return' ? '' : undefined;
}

export async function waitForCuaGrace(
  tool: string, params: Record<string, unknown>, toolCallId: string,
  { abortSignal, emitEvent }: { abortSignal?: AbortSignal; emitEvent?: (event: string, data: unknown) => void },
) {
  const label = graceLabel(tool, params);
  if (label === undefined) return;
  const graceId = randomUUID();
  const durationMs = CUA_IRREVERSIBLE_GRACE_MS;
  const emit = (phase: 'start' | 'end') =>
    emitEvent?.('cua_grace_countdown', { phase, toolCallId, graceId, durationMs, label });
  const aborted = { success: false, error: 'Run aborted before desktop step.' };
  if (abortSignal?.aborted) return aborted;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => pending.get(graceId)?.('aborted');
  try {
    const reason = await new Promise<Reason | 'aborted' | undefined>(resolve => {
      pending.set(graceId, resolve);
      abortSignal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => resolve(undefined), durationMs);
      emit('start');
    });
    if (reason === 'aborted' || abortSignal?.aborted) return aborted;
    if (reason) return {
      success: true,
      output: 'The user cancelled this step during the countdown. Neo did NOT perform it. Do not retry on your own. Tell the user and ask what to change.',
      metadata: { code: 'IRREVERSIBLE_STEP_CANCELLED', reason },
    };
  } finally {
    pending.delete(graceId);
    clearTimeout(timer);
    abortSignal?.removeEventListener('abort', abort);
    emit('end');
  }
}
