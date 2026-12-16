import type { AgentEvent, Message } from '../../../shared/contract';
import { DECLINED_COMMAND_RECEIPT } from '../../../shared/i18n/sessionTaskClosingCopy';
import { generateMessageId } from '../../../shared/utils/id';
import { isPostDenialReceiptError } from '../../model/postDenialReceiptError';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import { canonicalToolName, isBashToolName } from '../../tools/toolNames';
import { isFileMutationTool } from '../runtime/toolArtifactRepairPolicy';

// One observer per parent turn. Child tool ids alone are not unique across helpers.
export function observeSpawnDenial(deliver: (event: AgentEvent) => void) {
  const helpers = new Set<string>();
  const calls = new Map<string, string>();
  const parentCalls = new Map<string, string>();
  const denied = new Set<string>();
  const deferred: AgentEvent[] = [];

  function onEvent(event: AgentEvent): void {
    if (event.type === 'tool_call_start') {
      const call = event.data;
      if (!call.parentToolUseId && canonicalToolName(call.name) === 'spawn_agent') helpers.add(call.id);
      if (!call.parentToolUseId && (isBashToolName(call.name) || isFileMutationTool(call.name))) {
        parentCalls.set(call.id, call.name);
      }
      if (call.parentToolUseId && helpers.has(call.parentToolUseId)) {
        calls.set(JSON.stringify([call.parentToolUseId, call.agentId, call.runId, call.id]), call.name);
      }
    } else if (event.type === 'tool_call_end') {
      const result = event.data;
      if (!result.parentToolUseId) {
        const parentTool = parentCalls.get(result.toolCallId);
        parentCalls.delete(result.toolCallId);
        if (parentTool && result.success) denied.clear();
      }
      const child = [result.parentToolUseId, result.agentId, result.runId];
      const key = JSON.stringify([...child, result.toolCallId]);
      const name = calls.get(key);
      calls.delete(key);
      if (name && result.success && (isBashToolName(name) || isFileMutationTool(name))) {
        denied.delete(JSON.stringify(child));
      } else if (name && isBashToolName(name) && !result.success
        && result.metadata?.denialSource === 'user' && result.metadata.executionStarted === false) {
        denied.add(JSON.stringify(child));
      }
    }
    // RUN_FAILED and the rethrown exception describe the same failure. Hold
    // completion until the replacement message has reached session storage.
    const details = event.type === 'error' ? event.data.details as { httpStatus?: unknown } | undefined : undefined;
    const httpStatus = typeof details?.httpStatus === 'number' ? details.httpStatus : undefined;
    const hasFailureMarker = event.type === 'error' && Boolean((event.data as { failure?: unknown }).failure);
    if ((event.type === 'error' && !event.data.parentToolUseId && denied.size
      && (!event.data.code || event.data.code === 'RUN_FAILED')
      && ((!event.data.code && !hasFailureMarker && deferred.length > 0)
        || isPostDenialReceiptError({
          message: event.data.message,
          httpStatus,
          hasFailureMarker,
        })))
      || (event.type === 'agent_complete' && deferred.length)) {
      deferred.push(event);
      return;
    }
    deliver(event);
  }

  async function finish(save: (message: Message) => Promise<void>): Promise<boolean> {
    if (!deferred.length) return false;
    const message: Message = {
      id: generateMessageId(), role: 'assistant', timestamp: Date.now(),
      content: DECLINED_COMMAND_RECEIPT[resolveSessionTaskResultLocale()],
    };
    try {
      await save(message);
    } catch (error) {
      deferred.forEach(deliver);
      throw error;
    }
    deliver({ type: 'message', data: message });
    deliver({ type: 'agent_complete', data: null });
    return true;
  }
  return { onEvent, finish };
}
