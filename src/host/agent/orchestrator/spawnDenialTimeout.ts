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
  const pending = new Map<string, boolean>();
  let candidate: string | undefined;
  let denied = false;
  let otherExecution = false;
  const deferred: AgentEvent[] = [];

  function callKey(id: string, scope: { parentToolUseId?: string; agentId?: string; runId?: string }) {
    return JSON.stringify([scope.parentToolUseId, scope.agentId, scope.runId, id]);
  }

  function onEvent(event: AgentEvent): void {
    if (event.type === 'tool_call_start') {
      // Only the latest tool can explain the failure. Replay any held events
      // before forwarding new work, even if it belongs to another helper.
      deferred.splice(0).forEach(deliver);
      denied = false;
      const call = event.data;
      if (!call.parentToolUseId && canonicalToolName(call.name) === 'spawn_agent') helpers.add(call.id);
      const key = callKey(call.id, call);
      const bash = isBashToolName(call.name);
      candidate = bash && call.parentToolUseId && helpers.has(call.parentToolUseId) ? key : undefined;
      if (bash || isFileMutationTool(call.name)) {
        // Only literal directory queries can be discounted. Approval shortcuts
        // also cover tools with optional output files, so are insufficient here.
        const command = call.arguments?.command;
        const listing = bash && typeof command === 'string'
          && /^(?:ls|pwd)(?:[ \t]+[a-zA-Z0-9_./-]+)*$/.test(command.trim());
        pending.set(key, listing);
      }
    } else if (event.type === 'tool_call_end') {
      const result = event.data;
      const key = callKey(result.toolCallId, result);
      const listing = pending.get(key);
      if (pending.delete(key)) {
        // A parallel or earlier command may have created a file even on failure.
        // A listing must have finished before the denial to be unrelated.
        const refused = !result.success && result.metadata?.denialSource === 'user'
          && result.metadata.executionStarted === false;
        if (!refused && !(listing && result.success && !denied)) otherExecution = true;
        if (key === candidate) denied = refused;
      }
    }
    // RUN_FAILED and the rethrown exception describe the same failure. Hold
    // completion until the replacement message has reached session storage.
    const details = event.type === 'error' ? event.data.details as { httpStatus?: unknown } | undefined : undefined;
    const httpStatus = typeof details?.httpStatus === 'number' ? details.httpStatus : undefined;
    const hasFailureMarker = event.type === 'error' && Boolean((event.data as { failure?: unknown }).failure);
    if ((event.type === 'error' && !event.data.parentToolUseId && denied && !otherExecution && pending.size === 0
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
