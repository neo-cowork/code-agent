import { BACKGROUND_TASK_PREANNOUNCE } from '@shared/constants/backgroundTaskPreannounce';
import type { Message } from '../../../../shared/contract';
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

// Tool/shell words, snake_case identifiers, backtick spans and `$ ` prompt lines in the
// user's words would leak internal names into the quoted title (FB-3029) — generic copy instead.
const TOOL_OR_SHELL_WORD_PATTERN = /\b(?:bash|zsh|shell|terminal|osascript|applescript|powershell|curl|sudo)\b/i;
// Bare utilities can appear without a path, flag, or even whitespace next to Chinese prose.
const BARE_COMMAND_WORD_PATTERN = /\b(?:dd|ls|rm|pwd|cd|cp|mv|mkdir|rmdir|chmod|chown|grep|sed|awk)\b/i;
const ENGLISH_DEV_COMMAND_WORD_PATTERN = /\b(?:npm|npx|pnpm|yarn|pytest|vitest|git|pip|pip3|python|python3|cargo|docker|kubectl)\b/;
// A single target closes the clause. Multi-word objects like "make test data" stay prose.
const MAKE_TARGET_PATTERN = /\bmake[ \t]+[a-z0-9][a-z0-9._-]*(?=\s*(?:$|[.,;:!?])|\s+then\b)/;
const POLITE_PREFIX_PATTERN = /^\s*(?:please|pls|kindly|(?:can|could|would|will)\s+you(?:\s+please)?)\s+/i;
const PROSE_TASK_VERBS = new Set([
  'add', 'analyze', 'check', 'compare', 'create', 'delete', 'draft', 'edit', 'explain',
  'find', 'fix', 'list', 'make', 'organize', 'plan', 'prepare', 'read', 'research',
  'review', 'rewrite', 'sort', 'summarize', 'translate', 'update', 'write',
]);
const EXPLICIT_COMMAND_PATTERN = /(?:\b(?:run|execute|invoke)\s+(?:(?:the|this)\s+)?command\b|(?:运行|执行|调用)\s*(?:这条\s*)?(?:命令|指令))\s*(?:[:：]\s*)?[a-z]/i;
// Any command, by shape rather than by name: a lowercase ASCII word followed by another
// ASCII word, flag or path (`npm test`, `git status`, `python main.py`). Capitalized and
// mixed-case names (`Apple Notes`, `iPhone 16`) never start one.
const COMMAND_WORD_PAIR_PATTERN = /(?<![\w.-])[a-z][a-z0-9_-]*[ \t]+[\w./~@$"'-]/;
// English prose also has lowercase pairs ("delete the test file"). Restrict the shape
// check to clause starts and run verbs. Known lowercase commands can occur anywhere.
const LEADING_COMMAND_WORD_PAIR_PATTERN = /(?:^|[,:;])[ \t]*[a-z][a-z0-9_-]*[ \t]+[\w./~@$"'-]/m;
const CJK_TEXT_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// A lowercase word right after a run verb is the command itself (`执行 mycli`, `跑一下 pytest`, `run tests`).
const RUN_VERB_COMMAND_PATTERN = /(?:(?:执行|运行|跑|调用)\p{Script=Han}{0,2}|\b(?:[Rr]un|[Ee]xecute|[Ii]nvoke)[ \t])[ \t]*[a-z][a-z0-9_-]*(?![\w-])/u;
// A request that is one ASCII word has nothing to quote but that word (`pytest`, `make`).
const SINGLE_ASCII_TOKEN_PATTERN = /^\s*[!-~]+\s*$/;
const SNAKE_CASE_IDENTIFIER_PATTERN = /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/;
const BACKTICK_SPAN_PATTERN = /`[^`]*`/;
const SHELL_PROMPT_LINE_PATTERN = /^[ \t]*\$ /m;
// A path or argument still has a word boundary before the title budget, so quoting any
// prefix would publish the fragment (FB-3688). Checked on the full request, not the cut.
const PATH_TOKEN_PATTERN = /(?:^|\s)~?[^\s]*[\\/][^\s]*/;
const ARGUMENT_FLAG_PATTERN = /(?<![\w-])--?[A-Za-z]/;
// Pipes, chaining, redirects, home and assignments, even when glued to Chinese text.
const SHELL_OPERATOR_PATTERN = /[|>~=]|&&/;
// A dotted file or host name with a letter-led extension (`main.py`, `notes.md`, `example.com`).
const FILE_NAME_PATTERN = /[\w-]\.[A-Za-z]/;

function looksLikeCommandInvocation(request: string): boolean {
  if (RUN_VERB_COMMAND_PATTERN.test(request) || SINGLE_ASCII_TOKEN_PATTERN.test(request)) return true;
  if (CJK_TEXT_PATTERN.test(request)) return COMMAND_WORD_PAIR_PATTERN.test(request);

  // Classify the first word after a polite opener, even when the opener itself is lowercase.
  const prefix = request.match(POLITE_PREFIX_PATTERN);
  if (!prefix) return LEADING_COMMAND_WORD_PAIR_PATTERN.test(request);
  const rest = request.slice(prefix[0].length);
  const word = rest.match(/^[a-z][\w.-]*/)?.[0];
  if (word && !PROSE_TASK_VERBS.has(word)) return true;
  // Keep checking later clauses without treating the opening prose as a command pair.
  const clause = rest.search(/[,:;\n]/);
  return clause >= 0 && LEADING_COMMAND_WORD_PAIR_PATTERN.test(rest.slice(clause));
}

function looksLikeToolOrCommandText(request: string): boolean {
  return TOOL_OR_SHELL_WORD_PATTERN.test(request)
    || BARE_COMMAND_WORD_PATTERN.test(request)
    || (!CJK_TEXT_PATTERN.test(request) && (ENGLISH_DEV_COMMAND_WORD_PATTERN.test(request) || MAKE_TARGET_PATTERN.test(request)))
    || EXPLICIT_COMMAND_PATTERN.test(request)
    || looksLikeCommandInvocation(request)
    || SNAKE_CASE_IDENTIFIER_PATTERN.test(request)
    || BACKTICK_SPAN_PATTERN.test(request)
    || SHELL_PROMPT_LINE_PATTERN.test(request);
}

function looksLikePathOrArgument(request: string): boolean {
  return PATH_TOKEN_PATTERN.test(request)
    || ARGUMENT_FLAG_PATTERN.test(request)
    || SHELL_OPERATOR_PATTERN.test(request)
    || FILE_NAME_PATTERN.test(request);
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
  const applied = applyCommandCenterPreannounce(response, preannounce, userMessage);
  turn.markSubmissionCommandCenterPreannouncePublished();
  return applied;
}
