import { BACKGROUND_TASK_PREANNOUNCE } from '@shared/constants/backgroundTaskPreannounce';
import type { Message } from '../../../../shared/contract';
import { detectMessageLanguage } from '../../../../shared/sessionTitlePrompt';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../../shared/telemetryRecovery';
import { extractUserRequest } from '../../turnScaffold';
import type { ModelResponse } from '../../loopTypes';
import { userFacingMessage } from '../narrationSuppression';

export interface CommandCenterToolStartInput {
  toolName?: string;
  locale?: 'en' | 'zh';
  commandCenterEnabled: boolean;
  streamedContent: string;
  existingPreannounce: string;
  /** Transcript used to tell a schema repair of the published call from a later delegation. */
  messages?: readonly Message[];
  userMessage: string;
  emitPreview(text: string): void;
  emitToolStart(): void;
}

// If extraction leaves any scaffold tag, use generic copy rather than quoting system context.
const TURN_SCAFFOLD_TAG_PATTERN = /<\/?[a-z][\w-]*>/i;

const PREANNOUNCE_TITLE_CODE_POINTS = 30;

// Only wording with CJK text and no Latin letter, full-width forms included, may be quoted.
// A command and a product name have the same shape (`Make Lint`, `Apple Notes`), so no
// spelling rule or name list can tell which one the user typed (FB-3029, FB-3688).
const CJK_TEXT_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LATIN_LETTER_PATTERN = /\p{Script=Latin}/u;
// Command syntax that needs no letters: backtick spans, `$ ` prompt lines, paths, pipes,
// chaining, redirects, home and assignments. Checked on the full request, not on a cut.
const BACKTICK_SPAN_PATTERN = /`[^`]*`/;
const SHELL_PROMPT_LINE_PATTERN = /^[ \t]*\$ /m;
const PATH_TOKEN_PATTERN = /(?:^|\s)~?[^\s]*[\\/][^\s]*/;
const SHELL_OPERATOR_PATTERN = /[|>~=]|&&/;

function hasLetterFreeCommandSyntax(request: string): boolean {
  return BACKTICK_SPAN_PATTERN.test(request)
    || SHELL_PROMPT_LINE_PATTERN.test(request)
    || PATH_TOKEN_PATTERN.test(request)
    || SHELL_OPERATOR_PATTERN.test(request);
}

function preannounceTitle(userMessage: string): string | undefined {
  const unwrappedOnce = extractUserRequest(userMessage);
  // Checked before recovery stripping, which can drop a leftover block and hide the tag.
  if (TURN_SCAFFOLD_TAG_PATTERN.test(unwrappedOnce)) {
    return undefined;
  }
  const request = stripTelemetryRecoveryNoticeOrResidue(unwrappedOnce);
  if (
    !CJK_TEXT_PATTERN.test(request)
    || LATIN_LETTER_PATTERN.test(request)
    || hasLetterFreeCommandSyntax(request)
  ) {
    return undefined;
  }
  const normalized = request.replace(/\s+/g, ' ').trim();
  // Quote only a complete title. A cut word or path would still show up inside the quotes.
  if (Array.from(normalized).length > PREANNOUNCE_TITLE_CODE_POINTS) return undefined;
  return normalized;
}

function buildCommandCenterPreannounce(userMessage: string, locale: 'en' | 'zh'): string {
  const title = preannounceTitle(userMessage);
  const copy = BACKGROUND_TASK_PREANNOUNCE[locale];
  return title ? copy.named.replace('{title}', title) : copy.generic;
}

/**
 * The newest tool result is an open schema repair of this preview when it failed
 * validation, still accepts a retry, and no user message has arrived since the
 * preview was published. A later delegation or an interjection is not that repair.
 */
function openSchemaRepairOwner(messages: readonly Message[] | undefined, previewText: string): Message | undefined {
  if (!messages?.length || !previewText) return undefined;
  let newestToolIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role;
    if (role === 'user') return undefined;
    if (role === 'tool') {
      newestToolIndex = i;
      break;
    }
  }
  if (newestToolIndex < 0) return undefined;
  const failedId = (messages[newestToolIndex].toolResults ?? []).find((result) => (
    result.metadata?.validationFailed === true && result.metadata.repairExhausted !== true
  ))?.toolCallId;
  if (!failedId) return undefined;
  for (let i = newestToolIndex - 1; i >= 0; i--) {
    const candidate = messages[i];
    if (candidate.role === 'user') return undefined;
    if (candidate.role !== 'assistant') continue;
    const preview = candidate.metadata?.backgroundTaskPreannounce;
    if (preview?.text === previewText && preview.toolCallId === failedId) return candidate;
  }
  return undefined;
}

/** Emits the renderer-visible preview before the pending tool row. */
export function emitCommandCenterToolStart(input: CommandCenterToolStartInput): string {
  let preannounce = input.existingPreannounce;
  const canPreview = input.toolName === 'delegate_task'
    && input.commandCenterEnabled
    && !input.streamedContent.trim();
  if (canPreview && !preannounce) {
    preannounce = buildCommandCenterPreannounce(input.userMessage, input.locale ?? 'zh');
    input.emitPreview(preannounce);
  } else if (canPreview && preannounce && !openSchemaRepairOwner(input.messages, preannounce)) {
    preannounce = buildCommandCenterPreannounce(input.userMessage, input.locale ?? 'zh');
    input.emitPreview(preannounce);
  }
  input.emitToolStart();
  return preannounce;
}

function isNativeScreenTeachingDelegate(response: ModelResponse): boolean {
  const delegates = response.toolCalls?.filter((call) => call.name === 'delegate_task') ?? [];
  return delegates.some((call) => {
    const prompt = typeof call.arguments?.prompt === 'string' ? call.arguments.prompt : '';
    return prompt.includes('point_on_screen')
      && (prompt.includes('get_window_state') || prompt.includes('list_windows'));
  });
}

function applyCommandCenterPreannounce(
  response: ModelResponse,
  preannounce: string,
  userMessage = '',
): ModelResponse {
  if (!preannounce || response.type !== 'tool_use') return response;
  const delegates = response.toolCalls?.filter((call) => call.name === 'delegate_task');
  response.backgroundTaskPreannounce = {
    text: preannounce,
    title: preannounceTitle(userMessage),
    ...(delegates?.length === 1 ? { toolCallId: delegates[0].id } : {}),
  };
  const modelContent = response.content?.trim();
  response.content = modelContent ? `${preannounce}\n${modelContent}` : preannounce;
  response.contentParts = [
    { type: 'text', text: preannounce },
    ...(modelContent ? [{ type: 'text' as const, text: modelContent }] : []),
    ...(response.toolCalls ?? []).map((toolCall) => ({
      type: 'tool_call' as const,
      toolCallId: toolCall.id,
    })),
  ];
  return response;
}

interface SubmissionPreannounceTurn {
  readonly submissionCommandCenterPreannouncePublished: boolean;
  /** Preview sentence streamed during this inference. Empty when this pass reused one. */
  readonly commandCenterPreannounceThisInference?: string;
  markSubmissionCommandCenterPreannouncePublished(): void;
}

/**
 * First inference of a submission publishes the preview. Only the schema repair
 * of that same call retargets its tool id. A later delegation or interjection
 * keeps the published preview and can announce itself.
 */
export async function finishCommandCenterPreannounce(
  response: ModelResponse,
  preannounce: string,
  userMessage: string,
  turn: SubmissionPreannounceTurn,
  messages: Message[],
  persistMessage?: (message: Message) => Promise<unknown>,
  options?: { locale?: 'en' | 'zh'; emitExtra?: (delta: string) => void },
): Promise<ModelResponse> {
  if (!preannounce || response.type !== 'tool_use') return response;
  const emitted = turn.commandCenterPreannounceThisInference ?? '';
  if (!emitted) {
    const owner = openSchemaRepairOwner(messages, preannounce);
    const current = owner?.metadata?.backgroundTaskPreannounce;
    if (owner?.metadata && current) {
      const delegates = response.toolCalls?.filter((call) => call.name === 'delegate_task') ?? [];
      if (delegates.length === 1) {
        owner.metadata = {
          ...owner.metadata,
          backgroundTaskPreannounce: { ...current, toolCallId: delegates[0].id },
        };
        // The callback writes the row as given. The in-memory copy still has the
        // model-facing sentence; a suppressed narration must stay blank in the store.
        if (persistMessage) await persistMessage(userFacingMessage(owner));
      }
      return response;
    }
    if (turn.submissionCommandCenterPreannouncePublished) return response;
  }
  if (!response.content?.trim() && isNativeScreenTeachingDelegate(response)) {
    const lang = detectMessageLanguage(userMessage) ?? options?.locale ?? 'zh';
    const bringFront = BACKGROUND_TASK_PREANNOUNCE[lang].screenTeachingBringFront;
    if (!preannounce.includes(bringFront)) {
      // Keep bring-to-front guidance in response body rather than inside
      // backgroundTaskPreannounce.text, because TraceNodeRenderer replaces
      // the preannounce.text prefix with the localized generic copy on settle.
      response.content = bringFront;
      options?.emitExtra?.(`\n${bringFront}`);
    }
  }
  const applied = applyCommandCenterPreannounce(response, preannounce, userMessage);
  turn.markSubmissionCommandCenterPreannouncePublished();
  return applied;
}
