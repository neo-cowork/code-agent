import type { VoiceWorkItem } from '../../../shared/contract/voice';
import { createLogger } from '../infra/logger';
import type { LedgerState, VoiceOpenAdmission } from './voiceDispatchTypes';
import { explicitVoiceWebOpen } from './voiceWebDestination';

const logger = createLogger('VoiceWorkItemState');

// Both paths bind the request before the first upsert. Only admitted work reaches
// this point. Neither a proposed tool call nor the wording of its reply is evidence.
function admittedOpen(state: LedgerState, workItemId: string): VoiceOpenAdmission | undefined {
  const earlyId = state.earlyFirstStep.utteranceByWorkItem.get(workItemId);
  if (earlyId) {
    const record = state.earlyFirstStep.recordsByUtterance.get(earlyId);
    if (record?.workItemId === workItemId && record.action.kind === 'navigate') {
      return { utteranceId: earlyId, workItemId, url: record.action.url };
    }
  }
  const request = state.runRequests.get(workItemId);
  if (request?.origin !== 'host_routed' || !request.utteranceId) return;
  const url = explicitVoiceWebOpen(request.prompt);
  if (url) return { utteranceId: request.utteranceId, workItemId, url };
}

export function upsertVoiceWorkItem(
  state: LedgerState,
  item: VoiceWorkItem,
): void {
  const first = !state.items.has(item.id);
  state.items.set(item.id, item);
  try {
    state.emit?.(item, first ? admittedOpen(state, item.id) : undefined);
  } catch (error) {
    logger.warn('voice work item emit failed', {
      workItemId: item.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
