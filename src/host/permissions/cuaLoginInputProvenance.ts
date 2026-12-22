import { CUA_LOGIN_IDENTIFIER_WORDS, CUA_TEXT_INPUT_TOOLS } from '../../shared/constants';
import { isRelayedInputMessage } from '../../shared/contract/message';
import { readCuaClickTargets, readCuaInputFields, readCuaWindowSecureField } from '../mcp/cuaNarration';
import { createLogger } from '../services/infra/logger';
import type { ToolExecutionResult } from '../tools/types';
import { parseCuaToolName } from './cuaAppTarget';
import { cuaLabelMatcher, matchesCuaPasswordLabel } from './cuaSensitiveStep';

const logger = createLogger('CuaLoginInputProvenance');
const identifier = cuaLabelMatcher(CUA_LOGIN_IDENTIFIER_WORDS);

async function appearedInSession(sessionId: string | undefined, value: string): Promise<boolean> {
  if (!sessionId || !value) return false;
  try {
    const { getSessionManager } = await import('../services/infra/sessionManager');
    const messages = await getSessionManager().getMessages(sessionId);
    const contains = (text?: string) => text?.toLowerCase().includes(value);
    return messages.some(message => {
      if (message.role === 'user') {
        if (message.metadata?.delegationSource || isRelayedInputMessage(message)) return false;
        const automation = message.metadata?.automation;
        if (automation) {
          // Only the original handoff text, never generated context or attachments.
          return automation.userAuthoredHandoff === true && automation.event === 'stage_ready'
            && automation.sourceSessionId === sessionId && automation.handoffPrompt === message.content
            && contains(message.content);
        }
        const length = message.metadata?.loopUserPromptLength;
        if (length !== undefined) {
          // Loop turns stay hidden. Never search instructions appended by buildTurnPrompt.
          return message.isMeta && Number.isSafeInteger(length) && length > 0
            && message.content.startsWith('\n\n', length) && contains(message.content.slice(0, length));
        }
        // Direct user follow-ups to a member are stored as hidden system-sourced rows.
        const directUser = !message.isMeta && (!message.source || message.source === 'user');
        if (!directUser && !message.metadata?.memberInput) return false;
        // Only text supplied in the message. Never open paths or search image payloads.
        return contains(message.content) || message.attachments?.some(attachment =>
          attachment.type === 'file' && (contains(attachment.data)
            || attachment.files?.some(file => !file.binary && contains(file.content))),
        );
      }
      if (message.role !== 'tool') return false;
      // Structured results keep model-proposed arguments and call IDs out of the search.
      return message.toolResults?.length
        ? message.toolResults.some(result => contains(result.output))
        : contains(message.content);
    });
  } catch {
    logger.warn('CUA login history unavailable');
    return false;
  }
}

export async function refuseUnprovidedLoginInput(
  toolName: string, params: Record<string, unknown>, sessionId?: string,
): Promise<ToolExecutionResult | null> {
  const tool = parseCuaToolName(toolName);
  if (!tool || !CUA_TEXT_INPUT_TOOLS.has(tool) || typeof params.element_index !== 'number') return null;
  const target = readCuaClickTargets(params)?.target;
  if (!target?.label || !identifier.test(target.label)) return null;
  // A password target can itself contain an account word, e.g. "Account password".
  if (/^AXSecureTextField$/i.test(target.role) || matchesCuaPasswordLabel(target.label)) return null;
  const fields = readCuaInputFields(params) ?? [];
  if (!fields.some(field => field.role === target.role && field.label === target.label)) return null;
  if (!readCuaWindowSecureField(params)?.secure && !fields.some(field => matchesCuaPasswordLabel(field.label))) return null;

  const raw = tool === 'set_value' ? params.value : params.text;
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const provided = await appearedInSession(sessionId, value);
  const label = value && target.label.toLowerCase().includes(value) ? 'account identifier' : target.label;
  logger.info('CUA login input', { tool, label, decision: provided ? 'provided' : 'refused' });
  if (provided) return null;

  const code = 'CUA_INPUT_NOT_PROVIDED_BY_USER';
  return {
    success: false,
    error: `${code} — I did NOT type anything. The user never provided this value for "${label}". Never invent account details or retry with another value. Do not call a question tool. In the final reply say plainly that login did not happen and name the missing information, including "${label}" and any skipped password step.`,
    metadata: { code },
  };
}
