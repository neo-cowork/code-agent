import type { MessageAttachment } from '../../../shared/contract/message';
import { CONTEXT_SHRINK_LEVELS } from '../../../shared/constants';
import { SPILL_NOTICE_MARKER } from '../../utils/toolResultSpill';
import { CompressionState } from '../compressionState';
import { ProjectionEngine, type ProjectableMessage } from '../projectionEngine';
import { recentMessagesStart } from '../recentMessages';
import { estimateImageTokens, estimateTokens, truncateToTokenBudget } from '../tokenEstimator';
import { getFreshToolResultMessageIds } from './activeToolResultPrune';
import { applyContextCollapse } from './contextCollapse';
import { applyToolResultBudget, truncateHeadTail, type ToolResultBudgetConfig } from './toolResultBudget';

export interface ContextShrinkOptions {
  /** Level chosen by the retry counter after a provider rejection. Absent: step up until the target is met. */
  confirmedLevel?: number;
  targetTokens: number;
  provider?: string;
  model?: string;
  protectedMessageIds?: ReadonlySet<string>;
  spillSessionId?: string;
  spillScope?: ToolResultBudgetConfig['spillScope'];
}

export interface ContextShrinkView<T> {
  apiView: T[];
  totalTokens: number;
  /** Most recent user rounds still complete in the view, counting the active one. */
  retainedRounds: number;
}

const TURN_EXCERPT_TOKENS = 96;
const COLLAPSE_EXCERPT_TOKENS = 200;
/** Leaves room for ellipses so an excerpt never exceeds its collapse budget. */
const COLLAPSE_EXCERPT_FILL_RATIO = 0.8;
const DROP_TARGET_RATIO = 0.8;

function toolCallIds(message: ProjectableMessage): string[] {
  return Array.isArray(message.toolCalls)
    ? message.toolCalls.map((call: { id?: unknown }) => call.id)
      .filter((id): id is string => typeof id === 'string')
    : [];
}

function messageTokens(message: ProjectableMessage, options: ContextShrinkOptions): number {
  let total = 4 + estimateTokens(message.content)
    + estimateTokens(typeof message.thinking === 'string' ? message.thinking : '');
  if (Array.isArray(message.toolCalls)) total += estimateTokens(JSON.stringify(message.toolCalls));
  if (Array.isArray(message.responsesOutput)) total += estimateTokens(JSON.stringify(message.responsesOutput));
  if (Array.isArray(message.attachments)) {
    for (const attachment of message.attachments as MessageAttachment[]) {
      if (attachment.type === 'image' || attachment.category === 'image') {
        total += estimateImageTokens(attachment, options.provider, options.model);
      }
    }
  }
  return total;
}

export function countContextTokens(messages: ProjectableMessage[], options: ContextShrinkOptions): number {
  return messages.reduce((sum, message) => sum + messageTokens(message, options), 3);
}

interface Turn<T> {
  messages: T[];
  protected: boolean;
  protocolProtected: boolean;
}

function groupTurns<T extends ProjectableMessage>(
  messages: T[],
  protectedIds: ReadonlySet<string>,
  splitAssistantSteps = false,
): Turn<T>[] {
  const turns: Turn<T>[] = [];
  const calls = new Map<string, Set<Turn<T>>>();
  const results = new Map<string, Set<Turn<T>>>();
  let turn: Turn<T> | undefined;
  const remember = (index: Map<string, Set<Turn<T>>>, id: string, owner: Turn<T>) => {
    const owners = index.get(id) ?? new Set<Turn<T>>();
    owners.add(owner);
    index.set(id, owners);
  };

  for (const message of messages) {
    if (!turn || message.role === 'user' || (splitAssistantSteps && message.role === 'assistant')) {
      turn = { messages: [], protected: false, protocolProtected: false };
      turns.push(turn);
    }
    turn.messages.push(message);
    // Keep system messages in place while allowing adjacent history to shrink.
    if (message.role !== 'system' && protectedIds.has(message.id)) turn.protected = true;
    for (const id of toolCallIds(message)) remember(calls, id, turn);
    if (typeof message.toolCallId === 'string') remember(results, message.toolCallId, turn);
  }

  // A completed exchange in one turn can be removed atomically. Leave pending,
  // orphaned, and cross-turn exchanges intact, including parallel sibling calls.
  for (const [id, owners] of calls) {
    const peers = results.get(id);
    if (owners.size === 1 && peers?.size === 1 && peers.has([...owners][0])) continue;
    for (const owner of owners) owner.protocolProtected = true;
    for (const owner of peers ?? []) owner.protocolProtected = true;
  }
  for (const [id, owners] of results) {
    if (!calls.has(id)) for (const owner of owners) owner.protocolProtected = true;
  }
  return turns;
}

/** Keep head, tail and error lines. Fall back to the head when one long line would leave nothing. */
function capText(text: string, maxTokens: number): string {
  const capped = truncateHeadTail(text, maxTokens);
  return estimateTokens(capped) < maxTokens / 4 ? truncateToTokenBudget(text, maxTokens) : capped;
}

/** Cap a result with its archive notice included. The notice stays whole, so the full output can be read back. */
function capWithNotice(text: string, maxTokens: number, notice: string): string {
  let budget = maxTokens - estimateTokens(notice);
  while (budget > 0) {
    const capped = capText(text, budget) + notice;
    const excess = estimateTokens(capped) - maxTokens;
    if (excess <= 0) return capped;
    budget -= excess;
  }
  return notice;
}

/** Cap every unprotected tool result at the level's budget. Full output stays recoverable from its archive. */
function capToolResults<T extends ProjectableMessage>(
  messages: T[],
  state: CompressionState,
  maxTokensPerResult: number,
  protectedMessageIds: Set<string>,
  options: ContextShrinkOptions,
): T[] {
  const copies = messages.map((message) => {
    // An earlier layer already archived this output. Shorten the body and keep its pointer.
    const notice = message.role === 'tool' && !protectedMessageIds.has(message.id)
      ? message.content.lastIndexOf(`\n${SPILL_NOTICE_MARKER}`) : -1;
    if (notice < 0 || estimateTokens(message.content) <= maxTokensPerResult) return { ...message };
    return {
      ...message,
      content: capWithNotice(message.content.slice(0, notice), maxTokensPerResult, message.content.slice(notice)),
    };
  });
  applyToolResultBudget(copies, state, {
    maxTokensPerResult,
    protectedMessageIds,
    fit: capWithNotice,
    spillSessionId: options.spillSessionId,
    spillScope: options.spillScope,
  });
  return copies;
}

/**
 * Collapse completed tool rounds of at least minSpanSize messages into short extracts.
 * A round goes as a whole, so no call or result is left without its partner.
 */
async function collapseToolRounds<T extends ProjectableMessage>(
  messages: T[],
  minSpanSize: number,
  protectedMessageIds: Set<string>,
): Promise<{ messages: T[]; collapsedIds: Set<string> }> {
  // The scratch state keeps these extracts out of later, unpressured requests.
  const collapse = new CompressionState();
  await applyContextCollapse(
    messages.map((message, turnIndex) => ({
      ...message,
      turnIndex,
      content: typeof message.toolName === 'string' ? `${message.toolName}: ${message.content}` : message.content,
    })),
    collapse,
    {
      minSpanSize,
      maxSummaryTokens: COLLAPSE_EXCERPT_TOKENS,
      protectedMessageIds,
      summarize: async (span) => {
        const budget = Math.floor(COLLAPSE_EXCERPT_TOKENS * COLLAPSE_EXCERPT_FILL_RATIO);
        const share = Math.max(1, Math.floor(budget / span.length));
        const lines = span.map((message) => truncateToTokenBudget(message.content, share)).filter(Boolean);
        return truncateToTokenBudget(lines.join('\n'), budget);
      },
    },
  );
  const collapsedIds = new Set(collapse.getSnapshot().collapsedSpans.map((span) => span.messageIds[0]));
  if (collapsedIds.size === 0) return { messages, collapsedIds };
  const projected = new ProjectionEngine().projectMessages(messages, collapse) as T[];
  return {
    messages: projected.map((message) => collapsedIds.has(message.id)
      ? { ...message, thinking: undefined, responsesOutput: undefined }
      : message),
    collapsedIds,
  };
}

function compactTurn<T extends ProjectableMessage>(
  messages: T[],
  isAnchor: (message: T) => boolean,
  options: ContextShrinkOptions,
): T[] {
  const user = messages[0];
  if (user.role !== 'user') return messages;
  // Keep only bounded excerpts of the old request and its latest textual reply.
  const reply = messages.findLast((message) =>
    message.role === 'assistant' && !toolCallIds(message).length && message.content);
  const sections = [`[Earlier turn excerpt] ${truncateToTokenBudget(user.content, TURN_EXCERPT_TOKENS)}`];
  if (reply) sections.push(`Reply: ${truncateToTokenBudget(reply.content, TURN_EXCERPT_TOKENS)}`);
  const excerpt = { ...user, content: sections.join('\n'), attachments: undefined };
  const compacted = [excerpt, ...messages.filter(isAnchor)];
  return countContextTokens(compacted, options) < countContextTokens(messages, options) ? compacted : messages;
}

function countRetainedRounds<T extends ProjectableMessage>(before: T[], after: T[]): number {
  const survivors = new Map(after.map((message) => [message.id, message]));
  let rounds = 0;
  let intact = true;
  for (const message of before.toReversed()) {
    if (message.role === 'system') continue;
    const survivor = survivors.get(message.id);
    // Shortened tool output still counts. A dropped or excerpted message does not.
    if (survivor?.role !== message.role || (message.role === 'user' && survivor.content !== message.content)) {
      intact = false;
    }
    if (message.role !== 'user') continue;
    // The active request and its latest step always stay, even when older steps were shed.
    if (rounds > 0 && !intact) break;
    rounds += 1;
    intact = true;
  }
  return Math.max(1, rounds);
}

/**
 * Apply one level of CONTEXT_SHRINK_LEVELS. Every level starts from the same messages,
 * so its own three values take effect directly and a later level is never looser.
 */
export async function shrinkContext<T extends ProjectableMessage>(
  state: CompressionState,
  level: number,
  messages: T[],
  options: ContextShrinkOptions,
): Promise<ContextShrinkView<T>> {
  const { preserveRecentCount, maxTokensPerResult, minSpanSize } = CONTEXT_SHRINK_LEVELS[level];
  const protectedIds = getFreshToolResultMessageIds(messages);
  const activeUser = messages.findLast((message) => message.role === 'user');
  if (activeUser) protectedIds.add(activeUser.id);
  for (const message of messages) {
    if (
      options.protectedMessageIds?.has(message.id)
      || options.protectedMessageIds?.has(message.sourceMessageId ?? message.id)
      || message.preserveObservation === true
      || typeof message.evidenceKind === 'string'
    ) {
      protectedIds.add(message.id);
    }
  }
  const lockedIds = new Set(protectedIds);
  for (const turn of groupTurns(messages, protectedIds)) {
    if (turn.protocolProtected) for (const message of turn.messages) lockedIds.add(message.id);
  }
  // Beyond the per-result cap, the level's most recent messages stay as they are.
  const recent = messages.slice(recentMessagesStart(messages, preserveRecentCount));
  const keptIds = new Set([...protectedIds, ...recent.map((message) => message.id)]);
  // Collapse before capping: a capped round would look too small to be worth collapsing.
  const collapsed = await collapseToolRounds(messages, minSpanSize, new Set([...lockedIds, ...keptIds]));
  let apiView = capToolResults(collapsed.messages, state, maxTokensPerResult, lockedIds, options);
  const isAnchor = (message: T) => message.role === 'system' && !collapsed.collapsedIds.has(message.id);

  if (level > 0) {
    const turns = groupTurns(apiView, keptIds);
    const firstUserTurn = turns.findIndex((turn) => turn.messages[0].role === 'user');
    apiView = turns.flatMap((turn, index) =>
      turn.protected || turn.protocolProtected || index <= firstUserTurn
        ? turn.messages
        : compactTurn(turn.messages, isAnchor, options));
  }

  let totalTokens = countContextTokens(apiView, options);
  if (level === CONTEXT_SHRINK_LEVELS.length - 1) {
    const target = options.confirmedLevel === undefined ? options.targetTokens
      : Math.min(options.targetTokens, Math.floor(totalTokens * DROP_TARGET_RATIO));
    // Drop oldest first, splitting a long active request into its assistant steps.
    const turns = groupTurns(apiView, keptIds, true);
    for (const turn of turns) {
      if (totalTokens <= target) break;
      if (turn.protected || turn.protocolProtected) continue;
      const retained = turn.messages.filter(isAnchor);
      totalTokens -= countContextTokens(turn.messages, options) - countContextTokens(retained, options);
      turn.messages = retained;
    }
    apiView = turns.flatMap((turn) => turn.messages);
  }

  return { apiView, totalTokens, retainedRounds: countRetainedRounds(messages, apiView) };
}
