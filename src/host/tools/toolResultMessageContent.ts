import { HostReasonCode, isHostReasonPayload, type HostReasonPayload, type ToolResult } from '../../shared/contract';
import { formatConnectorPresetBlockSentence } from '../../shared/i18n/connectorPresetBlock';
import { isProgramOutcome } from '../agent/scriptRuntime/programOutcomePure';

export const USER_PERMISSION_REPLY_PRIVACY_GUIDANCE = 'Do not repeat absolute paths, tool names, or rule patterns in the user-facing reply.';
export const USER_PERMISSION_DENIED_MODEL_TEXT = `Blocked by your permission deny rule. This action is denied by your settings; do not retry it or try to achieve the same effect another way. The user can change the rule in Settings → Permissions & security. ${USER_PERMISSION_REPLY_PRIVACY_GUIDANCE}`;

type DeniedTextContext = 'chat' | 'unattended';

/**
 * Model text for a result denied by a user permission rule. A native connector action set to Block under
 * Capability Hub > Connectors gets the exact sentence the user sees on the result card (connector, action,
 * location, level to switch to; `unattended` says what the next scheduled run does after the switch); every other
 * rule keeps the generic text. Other steps of the task may have succeeded, so the sentence covers the blocked step
 * and does not replace the rest of the answer.
 */
export function userPermissionDeniedModelText(toolName: unknown, locale: 'zh' | 'en', context: DeniedTextContext = 'chat'): string {
  const sentence = typeof toolName === 'string' ? formatConnectorPresetBlockSentence(toolName, locale, context) : undefined;
  if (!sentence) return USER_PERMISSION_DENIED_MODEL_TEXT;
  return `This step was blocked by the user's own connector setting. When you tell the user about it, in your reply and in any summary you write, use exactly this everyday sentence: “${sentence}” `
    + 'Translate only that sentence for another user language. Do not retry it or try to achieve the same effect another way. '
    + 'Do not mention internal tool names, rule names or English error codes.';
}

/**
 * The gate marks a result (`connectorPresetBlock` + `locale`) only when the Connectors page's own Block row denied it;
 * the sentence is rebuilt from that marker. Every other user rule, and results stored before the marker existed, keep
 * the generic text: a stored modelText may name the rule or a path, and is never replayed as is.
 */
function deniedByUserRuleModelText(reason: HostReasonPayload): string {
  const context = reason.metadata?.connectorPresetBlock;
  if (context !== 'chat' && context !== 'unattended') return USER_PERMISSION_DENIED_MODEL_TEXT;
  return userPermissionDeniedModelText(reason.metadata?.toolName, reason.metadata?.locale === 'en' ? 'en' : 'zh', context);
}

/**
 * Text the model reads for one tool result. `metadata.modelGuidance` is an instruction written for the model; it
 * is kept out of the stored, user-visible `output` and joined back here, on the model side only. A guidance that
 * is itself the complete answer (`modelGuidanceReplacesOutput`) replaces the fact line, as the old combined
 * output did; otherwise it leads the output. Real runs showed the model ignores guidance that only sits in
 * metadata (the providers send `output`, not metadata) or trails a fact line, and then names the wrong place.
 */
export function modelVisibleToolOutput(result: Pick<ToolResult, 'output' | 'error' | 'metadata'>): string {
  const reason = result.metadata?.hostReason;
  if (isHostReasonPayload(reason) && reason.code === HostReasonCode.PermissionDeniedUserRule) return deniedByUserRuleModelText(reason);
  if (isProgramOutcome(result.metadata?.programOutcome)) {
    return JSON.stringify(result.metadata.programOutcome);
  }
  const guidance = result.metadata?.modelGuidance;
  if (typeof guidance !== 'string' || !guidance) return result.output || result.error || '';
  if (result.metadata?.modelGuidanceReplacesOutput === true || !result.output) return guidance;
  return `${guidance}\n\n${result.output}`;
}

/** Keep the existing model-visible JSON in Message.content. The full results are stored in Message.toolResults. */
export function serializeToolResultsForModel(results: ToolResult[]): string {
  return JSON.stringify(results.map(({ userMessage: _userMessage, ...modelResult }) => {
    const { modelGuidance, modelGuidanceReplacesOutput: _replaces, programOutcome, ...metadata } = modelResult.metadata ?? {};
    const reason = metadata.hostReason;
    if (isHostReasonPayload(reason) && reason.code === HostReasonCode.PermissionDeniedUserRule) {
      const text = deniedByUserRuleModelText(reason);
      return { ...modelResult, error: text, ...(modelResult.output ? { output: text } : {}), metadata: { ...metadata, hostReason: { ...reason, modelText: text } } };
    }
    if (isProgramOutcome(programOutcome)) {
      return { ...modelResult, output: modelVisibleToolOutput(modelResult), metadata };
    }
    if (typeof modelGuidance !== 'string') return modelResult;
    return { ...modelResult, output: modelVisibleToolOutput(modelResult), metadata };
  }));
}
