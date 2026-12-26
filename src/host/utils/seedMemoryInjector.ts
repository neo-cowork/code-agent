// ============================================================================
// Seed Memory Injector - 会话启动时注入种子记忆
// ============================================================================
// At session start, loads a small "memory index" from the database
// (top N recent memories, ~200 tokens max) and formats it as a concise
// system prompt block for injection before the first model call.
// ============================================================================

import { getDatabase, type MemoryRecord } from '../services';
import { createLogger } from '../services/infra/logger';
import { SEED_INJECTION } from '../../shared/constants';
import { sanitizeMemoryContent } from './sanitizeMemoryContent';
import {
  KNOWLEDGE_INBOX_DECISION_CATEGORY,
  parseKnowledgeInboxDecision,
  shouldSuppressMemoryByInboxDecision,
  type KnowledgeInboxDecisionRecord,
} from '../memory/knowledgeInboxDecision';
import { packMemoryEntries, storedMemoryToEntry } from '../memory/memoryEntryRuntime';
import { tokenizeQuery } from '../memory/memoryEntryScoring';
import { MANUAL_STANDING_PREFERENCE_KINDS, memoryInjectionPauses } from '../memory/memoryUsageEviction';
import type { MemoryEntryScope, MemoryPackResult } from '../../shared/contract/memory';
import { estimateTokens } from '../context/tokenEstimator';
import { withMemoryBackgroundGuidance } from '../memory/memoryContextGuidance';

const logger = createLogger('SeedMemoryInjector');

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

/** Maximum number of memories to query（单一真源：shared/constants 的 SEED_INJECTION） */
const MAX_SEED_MEMORIES = SEED_INJECTION.MAX_ITEMS;

/** Maximum total tokens for the seed memory block (~200 tokens ≈ ~800 chars) */
const MAX_SEED_TOKENS = 200;

/** Character budget retained for the memory packer API.（单一真源：SEED_INJECTION） */
const MAX_SEED_CHARS = SEED_INJECTION.TOTAL_CHARS;

/** Maximum characters per individual memory entry（单一真源：SEED_INJECTION） */
const MAX_ENTRY_CHARS = SEED_INJECTION.PER_ITEM_CHARS;

const USER_MEMORY_KINDS = [
  'user',
  'feedback',
  'project',
  'people',
  'reference',
  'session',
  'pattern',
] as const;

// ----------------------------------------------------------------------------
// Category display labels
// ----------------------------------------------------------------------------

const CATEGORY_LABELS: Record<string, string> = {
  preference: 'Preference',
  pattern: 'Pattern',
  decision: 'Decision',
  context: 'Context',
  insight: 'Insight',
  error_solution: 'Solution',
  user_preference: 'Preference',
  code_pattern: 'Pattern',
  project_knowledge: 'Knowledge',
  conversation: 'Context',
  tool_usage: 'Tool',
  desktop_activity: 'Desktop',
  // preCompact flush 写入的两类记忆（见 contextHooks.flushToMemoryRepository）
  user_requirement: 'Requirement',
  flush_decision: 'Decision',
};

// ----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------

/**
 * Load recent memories from the database and format them as a concise
 * text block suitable for system prompt injection.
 *
 * Returns null if no memories exist or on any error.
 * Designed to be lightweight and non-blocking for the agent loop.
 */
export function buildSeedMemoryBlock(
  projectPath?: string,
  excludeEntryIds: readonly string[] = [],
  options?: { allowedScopes?: MemoryEntryScope[] },
): string | null {
  try {
    const db = getDatabase();
    if (!db?.isReady) return null;
    const allowedScopes = options?.allowedScopes;
    const blockGlobal = Boolean(allowedScopes && !allowedScopes.includes('global'));
    if (blockGlobal && !projectPath) return null;

    // Query recent memories, preferring high-confidence ones
    const decisions = (db.listMemories({
      category: KNOWLEDGE_INBOX_DECISION_CATEGORY,
      projectPath,
      limit: 100,
      orderBy: 'updated_at',
      orderDir: 'DESC',
    }) || [])
      .map(parseKnowledgeInboxDecision)
      .filter((decision): decision is KnowledgeInboxDecisionRecord => Boolean(decision));

    const candidates = db.listMemories({
      projectPath,
      limit: MAX_SEED_MEMORIES,
      orderBy: 'updated_at',
      orderDir: 'DESC',
    })
      .filter((memory) => (memory.status ?? 'active') === 'active')
      .filter((memory) => memory.type !== 'desktop_activity')
      .filter((memory) => {
        const entry = memory.metadata?.memoryEntry;
        return !(entry && typeof entry === 'object' && 'kind' in entry && entry.kind === 'directive');
      })
      .filter((memory) => !shouldSuppressMemoryByInboxDecision(memory, decisions));

    // 用量淘汰与 packed 注入同口径（N-MEM-EVICT-NEVER-READ-FU1）：stale_used / never_used
    // 的记忆不再经 fallback 回流——否则 packed 路全排除返回 null 时，fallback 会把暂停的
    // 记忆原样注入，暂停形同虚设。memoryInjectionPauses 自身 fail-open（扫描出错返回空
    // 集合并 warn），故这里不重复包 try/catch。调用方的 excludeEntryIds 与 packed 路同口径排除
    // （常驻偏好块已注入的条目不再经回落以「只作背景」的口径重复出现在 <user-memory>）。
    const pausedEntryIds = memoryInjectionPauses(db);
    const excluded = new Set(excludeEntryIds);
    const memories = candidates.filter((memory) => {
      const entry = storedMemoryToEntry(memory);
      if (entry.scope === 'project' && (!projectPath || !entry.projectPath?.trim())) return false;
      if (allowedScopes && !allowedScopes.includes(entry.scope)) return false;
      if (blockGlobal && !memory.projectPath) return false;
      return !pausedEntryIds.has(entry.id) && !excluded.has(entry.id);
    });

    if (!memories || memories.length === 0) {
      logger.debug('[SeedMemory] No memories found, skipping injection');
      return null;
    }

    // Sort: high confidence first, then by recency (already sorted by updated_at DESC)
    const sorted = [...memories].sort((a, b) => {
      // Primary: confidence DESC
      if (b.confidence !== a.confidence) {
        return b.confidence - a.confidence;
      }
      // Secondary: updatedAt DESC (already the query order)
      return b.updatedAt - a.updatedAt;
    });

    // Build entries, respecting token budget
    const entries: string[] = [];
    let block = '## Stored Memories';

    for (const mem of sorted) {
      const entry = formatMemoryEntry(mem);
      const nextBlock = `${block}\n${entry}`;

      if (estimateTokens(nextBlock) > MAX_SEED_TOKENS) {
        break;
      }

      entries.push(entry);
      block = nextBlock;
    }

    if (entries.length === 0) {
      return null;
    }

    logger.info(`[SeedMemory] Injecting ${entries.length} seed memories (~${estimateTokens(block)} tokens)`);

    return withMemoryBackgroundGuidance(block);
  } catch (error) {
    // Memory failures must never block the agent loop
    logger.warn('[SeedMemory] Failed to build seed memory block, skipping', { error: String(error) });
    return null;
  }
}

export async function buildPackedSeedMemoryBlock(options: {
  projectPath?: string;
  sessionId?: string;
  query?: string;
  excludeEntryIds?: string[];
  allowedScopes?: MemoryEntryScope[];
}): Promise<string | null> {
  const packed = await buildPackedSeedMemory(options);
  return packed?.block ?? null;
}

export async function buildPackedSeedMemory(options: {
  projectPath?: string;
  sessionId?: string;
  query?: string;
  excludeEntryIds?: string[];
  allowedScopes?: MemoryEntryScope[];
}): Promise<{ block: string; packed: MemoryPackResult } | null> {
  try {
    const db = getDatabase();
    const memoryDb = db?.isReady ? db : undefined;

    // 用量淘汰（N-MEM-CITEBACK-RANK-EVICT + N-MEM-EVICT-NEVER-READ）：用过但 >30 天没再用、
    // 或从没用过且过了宽限期的记忆不再自动注入。与调用方传入的 excludeEntryIds 取并集；
    // fallback buildSeedMemoryBlock 用同一份 memoryInjectionPauses 过滤（N-MEM-EVICT-NEVER-READ-FU1）。
    const pausedEntryIds = memoryInjectionPauses(memoryDb).keys();

    const packed = await packMemoryEntries({
      query: options.query,
      projectPath: options.projectPath,
      sessionId: options.sessionId,
      excludeEntryIds: [...new Set([...(options.excludeEntryIds || []), ...pausedEntryIds])],
      allowedScopes: options.allowedScopes,
      statuses: ['active'],
      kinds: [...USER_MEMORY_KINDS],
      maxItems: MAX_SEED_MEMORIES,
      perItemCharLimit: MAX_ENTRY_CHARS,
      totalCharBudget: MAX_SEED_CHARS,
      projectPerItemCharLimit: SEED_INJECTION.PROJECT_PER_ITEM_CHARS,
      projectTotalCharBudget: SEED_INJECTION.PROJECT_TOTAL_CHARS,
      requireQueryMatch: true,
    }, memoryDb);

    if (packed.items.length === 0 || !packed.block.trim()) {
      // 有 query token 却没有命中：返回空包让调用方明确"不注入"，而不是 null（null = 降级回落）。
      if (tokenizeQuery(options.query ?? '').length > 0) {
        logger.info('[SeedMemory] No memory matched the query, skipping user-memory injection');
        return { block: '', packed };
      }
      return null;
    }

    const block = `## Packed Memories\n${packed.block}`;
    logger.info(`[SeedMemory] Injecting ${packed.items.length} packed memories (~${estimateTokens(block)} tokens)`);
    return {
      block,
      packed,
    };
  } catch (error) {
    logger.warn('[SeedMemory] Failed to build packed seed memory block, falling back', { error: String(error) });
    return null;
  }
}

/**
 * 设置页手写的常驻偏好（source.kind='manual' 且 kind user/feedback）：不按 query 过滤，
 * 每个新会话都注入（N-FIX-FIX-MEMORY-SETTINGS-NO-MANUAL-ADD-ENTRY-FU1）。自动学习的
 * user/feedback 记忆仍走 buildPackedSeedMemory 的 requireQueryMatch（#3692 不变）；
 * 手写的 project/reference 保持 query 命中才注入。排除/预算与 packed 注入同口径；暂停只剩
 * 用户标记「不对/过时了」——全文注入不会触发 MemoryRead，用量淘汰对它们不适用（见 memoryUsageEviction）。
 */
export async function buildPackedManualPreferences(options: {
  projectPath?: string;
  sessionId?: string;
  excludeEntryIds?: string[];
  allowedScopes?: MemoryEntryScope[];
  /** 读取失败时抛错，而不是当成没有。 */
  throwOnError?: boolean;
}): Promise<{ block: string; packed: MemoryPackResult } | null> {
  try {
    const db = getDatabase();
    const memoryDb = db?.isReady ? db : undefined;
    const pausedEntryIds = memoryInjectionPauses(memoryDb).keys();
    const packed = await packMemoryEntries({
      projectPath: options.projectPath,
      sessionId: options.sessionId,
      excludeEntryIds: [...new Set([...(options.excludeEntryIds || []), ...pausedEntryIds])],
      allowedScopes: options.allowedScopes,
      kinds: [...MANUAL_STANDING_PREFERENCE_KINDS],
      sourceKinds: ['manual'],
      statuses: ['active'],
      maxItems: MAX_SEED_MEMORIES,
      perItemCharLimit: MAX_ENTRY_CHARS,
      totalCharBudget: MAX_SEED_CHARS,
      backgroundGuidance: false,
    }, memoryDb);
    if (packed.items.length === 0 || !packed.block.trim()) return null;
    const block = `## User-Stated Preferences\n${packed.block}`;
    logger.info(`[SeedMemory] Injecting ${packed.items.length} user-stated preferences (~${estimateTokens(block)} tokens)`);
    return { block, packed };
  } catch (error) {
    if (options.throwOnError) throw error;
    logger.warn('[SeedMemory] Failed to build manual preference block, skipping', { error: String(error) });
    return null;
  }
}

export async function buildPackedUserDirectives(options: {
  projectPath?: string;
  sessionId?: string;
  excludeEntryIds?: string[];
  allowedScopes?: MemoryEntryScope[];
  /** 读取失败时抛错，而不是当成没有。 */
  throwOnError?: boolean;
}): Promise<{ block: string; packed: MemoryPackResult } | null> {
  try {
    const db = getDatabase();
    const memoryDb = db?.isReady ? db : undefined;
    const packed = await packMemoryEntries({
      projectPath: options.projectPath,
      sessionId: options.sessionId,
      excludeEntryIds: options.excludeEntryIds,
      allowedScopes: options.allowedScopes,
      kinds: ['directive'],
      statuses: ['active'],
      maxItems: MAX_SEED_MEMORIES,
      perItemCharLimit: MAX_ENTRY_CHARS,
      totalCharBudget: MAX_SEED_CHARS,
    }, memoryDb);
    if (packed.items.length === 0 || !packed.block.trim()) return null;
    const block = `## User Directives\n${packed.block}`;
    logger.info(`[SeedMemory] Injecting ${packed.items.length} user directives (~${estimateTokens(block)} tokens)`);
    return { block, packed };
  } catch (error) {
    if (options.throwOnError) throw error;
    logger.warn('[SeedMemory] Failed to build user directives block, skipping', { error: String(error) });
    return null;
  }
}

// ----------------------------------------------------------------------------
// Internal helpers
// ----------------------------------------------------------------------------

/**
 * Format a single memory record as a concise bullet point.
 * E.g.: "- [Preference] [#mem_123]: User prefers TypeScript with strict mode"
 *
 * The `[#<id>]` handle is the memory's MemoryRepository row id — a stable target
 * for the memory_amend tool (update/forget) when the user says a memory is wrong.
 */
function formatMemoryEntry(mem: MemoryRecord): string {
  const label = CATEGORY_LABELS[mem.category] || CATEGORY_LABELS[mem.type] || 'Memory';

  // Use summary if available, otherwise truncate content
  let text = sanitizeMemoryContent(mem.summary || mem.content);

  // Clean up: single line, trim whitespace
  text = text.replace(/\n+/g, ' ').trim();

  // Truncation is handled by sanitizeMemoryContent()

  return `- [${label}] [#${mem.id}]: ${text}`;
}
