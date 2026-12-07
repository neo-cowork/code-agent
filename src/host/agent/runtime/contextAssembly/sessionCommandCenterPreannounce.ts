import { BACKGROUND_TASK_PREANNOUNCE } from '@shared/constants/backgroundTaskPreannounce';
import type { Message } from '../../../../shared/contract';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../../shared/telemetryRecovery';
import { extractUserRequest } from '../../turnScaffold';
import type { ModelResponse } from '../../loopTypes';

export interface CommandCenterToolStartInput {
  toolName?: string;
  locale?: 'en' | 'zh';
  commandCenterEnabled: boolean;
  streamedContent: string;
  existingPreannounce: string;
  userMessage: string;
  emitPreview(text: string): void;
  emitToolStart(): void;
}

// If extraction leaves any scaffold tag, use generic copy rather than quoting system context.
const TURN_SCAFFOLD_TAG_PATTERN = /<\/?[a-z][\w-]*>/i;

const PREANNOUNCE_TITLE_CODE_POINTS = 28;

// Tool/shell words, snake_case identifiers, backtick spans and `$ ` prompt lines in the
// user's words would leak internal names into the quoted title (FB-3029) — generic copy instead.
const TOOL_OR_SHELL_WORD_PATTERN = /\b(?:bash|zsh|shell|terminal|osascript|applescript|powershell|curl|sudo|dd)\b/i;
const SNAKE_CASE_IDENTIFIER_PATTERN = /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/;
const BACKTICK_SPAN_PATTERN = /`[^`]*`/;
const SHELL_PROMPT_LINE_PATTERN = /^[ \t]*\$ /m;
// A path or argument still has a word boundary before the title budget, so quoting any
// prefix would publish the fragment (FB-3688). Checked on the full request, not the cut.
const PATH_TOKEN_PATTERN = /(?:^|\s)~?[^\s]*[\\/][^\s]*/;
const ARGUMENT_FLAG_PATTERN = /(?:^|\s)--?[A-Za-z][\w.-]*/;
const ARGUMENT_ASSIGNMENT_PATTERN = /(?:^|\s)[A-Za-z_][\w-]*=\S+/;

function looksLikeToolOrCommandText(request: string): boolean {
  return TOOL_OR_SHELL_WORD_PATTERN.test(request)
    || SNAKE_CASE_IDENTIFIER_PATTERN.test(request)
    || BACKTICK_SPAN_PATTERN.test(request)
    || SHELL_PROMPT_LINE_PATTERN.test(request);
}

function looksLikePathOrArgument(request: string): boolean {
  return PATH_TOKEN_PATTERN.test(request)
    || ARGUMENT_FLAG_PATTERN.test(request)
    || ARGUMENT_ASSIGNMENT_PATTERN.test(request);
}

function preannounceTitle(userMessage: string): string | undefined {
  const unwrappedOnce = extractUserRequest(userMessage);
  if (TURN_SCAFFOLD_TAG_PATTERN.test(unwrappedOnce)) {
    return undefined;
  }
  const request = stripTelemetryRecoveryNoticeOrResidue(unwrappedOnce);
  const normalized = request.replace(/\s+/g, ' ').trim();
  if (
    !normalized
    || TURN_SCAFFOLD_TAG_PATTERN.test(normalized)
    || looksLikeToolOrCommandText(request)
    || looksLikePathOrArgument(request)
  ) {
    return undefined;
  }
  // Quote only a complete title. A cut word or path would still show up inside the quotes.
  if (Array.from(normalized).length > PREANNOUNCE_TITLE_CODE_POINTS) return undefined;
  return normalized;
}

function buildCommandCenterPreannounce(userMessage: string, locale: 'en' | 'zh'): string {
  const title = preannounceTitle(userMessage);
  const copy = BACKGROUND_TASK_PREANNOUNCE[locale];
  return title ? copy.named.replace('{title}', title) : copy.generic;
}

/** Emits the renderer-visible preview before the pending tool row. */
export function emitCommandCenterToolStart(input: CommandCenterToolStartInput): string {
  let preannounce = input.existingPreannounce;
  if (
    input.toolName === 'delegate_task'
    && input.commandCenterEnabled
    && !input.streamedContent.trim()
    && !preannounce
  ) {
    preannounce = buildCommandCenterPreannounce(input.userMessage, input.locale ?? 'zh');
    input.emitPreview(preannounce);
  }
  input.emitToolStart();
  return preannounce;
}

export function applyCommandCenterPreannounce(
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
  markSubmissionCommandCenterPreannouncePublished(): void;
}

/**
 * First inference of a submission publishes the preview. A later inference
 * (schema repair) retargets the stored tool call and does not write the text again.
 */
export async function finishCommandCenterPreannounce(
  response: ModelResponse,
  preannounce: string,
  userMessage: string,
  turn: SubmissionPreannounceTurn,
  messages: Message[],
  persistMessage?: (message: Message) => Promise<unknown>,
): Promise<ModelResponse> {
  if (!preannounce || response.type !== 'tool_use') return response;
  if (turn.submissionCommandCenterPreannouncePublished) {
    const stored = [...messages].reverse().find((message) =>
      message.role === 'assistant' && message.metadata?.backgroundTaskPreannounce?.text === preannounce,
    );
    const current = stored?.metadata?.backgroundTaskPreannounce;
    if (stored?.metadata && current) {
      const delegates = response.toolCalls?.filter((call) => call.name === 'delegate_task') ?? [];
      const title = preannounceTitle(userMessage) ?? current.title;
      stored.metadata = {
        ...stored.metadata,
        backgroundTaskPreannounce: {
          ...current,
          ...(title ? { title } : {}),
          ...(delegates.length === 1 ? { toolCallId: delegates[0].id } : {}),
        },
      };
      if (persistMessage) await persistMessage(stored);
    }
    return response;
  }
  const applied = applyCommandCenterPreannounce(response, preannounce, userMessage);
  turn.markSubmissionCommandCenterPreannouncePublished();
  return applied;
}
