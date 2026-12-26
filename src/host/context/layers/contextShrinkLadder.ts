import type { MessageAttachment } from '../../../shared/contract/message';
import { SCRIPT_RUNTIME } from '../../../shared/constants/scriptRuntime';
import { SPILL_NOTICE_MARKER } from '../../utils/toolResultSpill';
import { ACTIVE_PRUNE_PLACEHOLDER_MARKER, getFreshToolResultMessageIds } from './activeToolResultPrune';
import type { ProjectableMessage } from '../projectionEngine';
import { estimateImageTokens, estimateTokens, truncateToTokenBudget } from '../tokenEstimator';

const TIERS = ['truncate', 'compact', 'drop'] as const;
type ShrinkTier = typeof TIERS[number];

export interface ContextShrinkOptions {
  /** Number of tiers to apply, cumulatively. */
  depth?: number;
  targetTokens: number;
  provider?: string;
  model?: string;
  protectedMessageIds?: ReadonlySet<string>;
}

const TOOL_OUTPUT_TOKENS = 256;
const TURN_EXCERPT_TOKENS = 96;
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

function compactTurn<T extends ProjectableMessage>(messages: T[], options: ContextShrinkOptions): T[] {
  const user = messages[0];
  if (user.role !== 'user') return messages;
  // Keep only bounded excerpts of the old request and its latest textual reply.
  const reply = messages.findLast((message) =>
    message.role === 'assistant' && !toolCallIds(message).length && message.content);
  const sections = [`[Earlier turn excerpt] ${truncateToTokenBudget(user.content, TURN_EXCERPT_TOKENS)}`];
  if (reply) sections.push(`Reply: ${truncateToTokenBudget(reply.content, TURN_EXCERPT_TOKENS)}`);
  const excerpt = { ...user, content: sections.join('\n'), attachments: undefined };
  const compacted = [excerpt, ...messages.filter((message) => message.role === 'system')];
  const count = (items: T[]) => items.reduce((sum, item) => sum + messageTokens(item, options), 0);
  return count(compacted) < count(messages) ? compacted : messages;
}

export function shrinkContext<T extends ProjectableMessage>(messages: T[], options: ContextShrinkOptions) {
  const isProactive = options.depth === undefined;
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

  const count = (items: T[]) => items.reduce((sum, item) => sum + messageTokens(item, options), 3);
  let apiView = messages;
  let totalTokens = count(apiView);
  const tiers: ShrinkTier[] = [];

  for (const tier of TIERS.slice(0, options.depth ?? TIERS.length)) {
    if (isProactive && totalTokens <= options.targetTokens) break;
    tiers.push(tier);
    if (tier === 'truncate') {
      const turns = groupTurns(apiView, protectedIds);
      apiView = turns.flatMap((turn) => turn.protocolProtected ? turn.messages : turn.messages.map((message) => {
        if (
          message.role !== 'tool' || protectedIds.has(message.id)
          || message.toolName === SCRIPT_RUNTIME.PROGRAMMATIC_PARENT
          || message.content.includes(SPILL_NOTICE_MARKER)
          || message.content.startsWith(ACTIVE_PRUNE_PLACEHOLDER_MARKER)
        ) return message;
        const content = truncateToTokenBudget(message.content, TOOL_OUTPUT_TOKENS);
        return estimateTokens(content) < estimateTokens(message.content)
          ? { ...message, content }
          : message;
      }));
    } else {
      // Tier 3 can shed older completed tool exchanges inside a long active
      // user turn. The active request and latest assistant step stay intact.
      const turns = groupTurns(apiView, protectedIds, tier === 'drop');
      if (tier === 'compact') {
        const firstUserTurn = turns.findIndex((turn) => turn.messages[0].role === 'user');
        apiView = turns.flatMap((turn, index) =>
          turn.protected || turn.protocolProtected || index <= firstUserTurn || index >= turns.length - 2
            ? turn.messages
            : compactTurn(turn.messages, options));
      } else {
        const target = isProactive ? options.targetTokens
          : Math.min(options.targetTokens, Math.floor(totalTokens * DROP_TARGET_RATIO));
        for (const turn of turns.slice(0, -1)) {
          if (totalTokens <= target) break;
          if (turn.protected || turn.protocolProtected) continue;
          const retained = turn.messages.filter((message) => message.role === 'system');
          totalTokens -= count(turn.messages) - count(retained);
          turn.messages = retained;
        }
        apiView = turns.flatMap((turn) => turn.messages);
      }
    }
    totalTokens = count(apiView);
  }

  return {
    apiView,
    totalTokens,
    tiers,
    shouldPause: isProactive && tiers.length === TIERS.length && totalTokens > options.targetTokens,
  };
}

/** Zero is the normal request; an absent next depth means all retries were used. */
export function nextShrinkDepth(depth: number | undefined): number | undefined {
  const next = (depth ?? 0) + 1;
  return next <= TIERS.length ? next : undefined;
}
