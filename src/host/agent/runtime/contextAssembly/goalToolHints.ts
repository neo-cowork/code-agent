import type { JevSystemOneCall } from '../../../../shared/constants/jevQuestions';
import { PRELOAD_QUESTIONS } from '../../../../shared/constants/jevTurnQuestions';
import { extractUserRequest } from '../../../../shared/utils/turnScaffold';
import { readTurnSignals } from '../../../model/jevTurnSignals';
import { resolveRuntimeTelemetryTurnSource } from '../telemetryTurnSource';
import type { RuntimeContext } from '../runtimeContext';

export type GoalHints = Partial<Record<keyof typeof PRELOAD_QUESTIONS, boolean>>;
type Context = Pick<RuntimeContext, 'messages' | 'turn' | 'control' | 'auxiliaryRun' | 'runId' | 'delegationOrigin' | 'telemetryTurnSource'
  | 'historyVisibility' | 'unattendedTurn' | 'goalMode' | 'foregroundToolFace'>;
const pending = new WeakMap<Context['turn'], {
  id: string; epoch: number; message: object; result: Promise<GoalHints>;
}>();

/** Read only a direct user message. A new steer, rewind or turn invalidates
 * the result even if the next message repeats the same text. */
export async function goalToolHints(runtime: Context, call?: JevSystemOneCall): Promise<GoalHints | undefined> {
  const { turn, control } = runtime;
  const latest = () => runtime.messages.findLast(m => m.role === 'user' && m.visibility !== 'rewound');
  const message = latest();
  if (!runtime.goalMode || runtime.foregroundToolFace || runtime.unattendedTurn || runtime.auxiliaryRun
    || !message || message.isMeta || (message.source && message.source !== 'user') || message.metadata?.memoryTainted
    || message.metadata?.relayedInput || message.metadata?.automation || control.memoryTainted
    || resolveRuntimeTelemetryTurnSource(runtime, message.content) !== 'user'
    || !turn.currentTurnId || message.content.trimStart().startsWith('/')) return;
  // Iteration IDs change after every model call within one run.
  const id = runtime.runId ?? turn.currentTurnId;
  const epoch = control.steerEpoch;
  let entry = pending.get(turn);
  if (entry?.id !== id || entry.message !== message || entry.epoch !== epoch) {
    const text = extractUserRequest(message.content);
    entry = { id, epoch, message, result: readTurnSignals('user', text, PRELOAD_QUESTIONS, call) };
    pending.set(turn, entry);
  }
  const hints = await entry.result;
  if (id !== (runtime.runId ?? turn.currentTurnId) || epoch !== control.steerEpoch || message !== latest()
    || control.isInterrupted || control.isSettled || control.memoryTainted) return;
  if (hints.scripted && hints.orchestrate) return { ...hints, scripted: undefined, orchestrate: undefined };
  return hints;
}
