// Seed 注入的用量淘汰（N-MEM-CITEBACK-RANK-EVICT + N-MEM-EVICT-NEVER-READ）：
// - 用过（accessCount > 0）但超过 MEMORY.SEED_STALE_USED_MS 没再用过 ⇒ stale_used；
// - 从没被 MemoryRead 用过（accessCount 0）且自 max(创建时间, 上线日) 起超过
//   MEMORY.SEED_NEVER_USED_GRACE_MS ⇒ never_used（爸 10-14 定 B：「用过」只认 MemoryRead，
//   注入本身不算用）。
// 两类都只退出 buildPackedSeedMemory 的自动注入：不删行、不改排序/打分，MemoryRead 与
// 搜索照常返回；面板显示原因，「恢复」记一次使用即回到注入集合。
// 设置页手写的常驻偏好不吃这两类用量原因（见 MANUAL_STANDING_PREFERENCE_KINDS），用户负反馈照常。
// fail-open：任何错误都退回空集合并 warn 带原因。

import { createLogger } from '../services/infra/logger';
import { MEMORY } from '../../shared/constants';
import type { MemoryEntryInjectionPause, MemoryEntryKind } from '../../shared/contract/memory';
import { memoryEntryMetadata } from './memoryEntryMetadata';
import { storedMemoryToEntry, type MemoryEntryDatabase } from './memoryEntryRuntime';
import { readInjectionFeedback } from './memoryInjectionFeedback';

const logger = createLogger('MemoryUsageEviction');

/** 与 listUnifiedMemoryEntries 的 DB 侧候选窗口同宽：只在这个窗口内找用量淘汰 */
const SCAN_LIMIT = 500;

/**
 * 设置页手写（source manual）的这几类条目是常驻偏好：buildPackedManualPreferences 每个新会话
 * 全文注入，模型用不着再 MemoryRead，用量恒为 0。按用量淘汰会让它们约 30 天后静默失效，
 * 所以 never_used / stale_used 对它们不适用；用户标记「不对/过时了」照常暂停。
 * 注入侧（packer 的 kinds）与这里共用这一份，两边不会漂。
 */
export const MANUAL_STANDING_PREFERENCE_KINDS: readonly MemoryEntryKind[] = ['user', 'feedback'];

type EvictionRow = ReturnType<MemoryEntryDatabase['listMemories']>[number];

/** 镜像行 metadata.memoryEntry 的 sourceKind/kind 由手写创建与镜像重建写入（光文件 source: manual）。 */
function isManualStandingPreference(row: EvictionRow): boolean {
  const meta = memoryEntryMetadata(row);
  return meta?.sourceKind === 'manual'
    && MANUAL_STANDING_PREFERENCE_KINDS.includes(meta.kind as MemoryEntryKind);
}

function scanRows(db: MemoryEntryDatabase): EvictionRow[] {
  return db.listMemories({
    includeArchived: true,
    includeCandidates: true,
    limit: SCAN_LIMIT,
    orderBy: 'updated_at',
    orderDir: 'DESC',
  });
}

function pauseFor(row: EvictionRow, now: number): MemoryEntryInjectionPause | null {
  // 用户负反馈（N-MEM-SOURCE-WRONG-FEEDBACK）优先于用量原因：标记「不对/过时了」即刻停注入，
  // 不受宽限期与最近使用影响；since = 标记时刻。
  const feedback = readInjectionFeedback(row.metadata);
  if (feedback?.kind) {
    return {
      reason: feedback.kind === 'wrong' ? 'user_wrong' : 'user_outdated',
      since: feedback.at ?? row.updatedAt,
    };
  }
  if (isManualStandingPreference(row)) return null;
  if (row.accessCount > 0) {
    // lastAccessedAt 判 typeof：DB 列可空，null 会被 as 掩盖，`null < cutoff` 在数值比较里成真。
    if (typeof row.lastAccessedAt === 'number' && row.lastAccessedAt < now - MEMORY.SEED_STALE_USED_MS) {
      return { reason: 'stale_used', since: row.lastAccessedAt + MEMORY.SEED_STALE_USED_MS };
    }
    return null;
  }
  const start = Math.max(row.createdAt, MEMORY.NEVER_USED_EVICTION_SINCE);
  if (start < now - MEMORY.SEED_NEVER_USED_GRACE_MS) {
    return { reason: 'never_used', since: start + MEMORY.SEED_NEVER_USED_GRACE_MS };
  }
  return null;
}

/**
 * 应从 seed 注入中剔除的条目及原因。Entry id 与 packer 同源：storedMemoryToEntry(row).id。
 */
export function memoryInjectionPauses(
  db: MemoryEntryDatabase | undefined,
  now: number = Date.now(),
): Map<string, MemoryEntryInjectionPause> {
  const pauses = new Map<string, MemoryEntryInjectionPause>();
  if (!db) return pauses;
  try {
    for (const row of scanRows(db)) {
      const pause = pauseFor(row, now);
      if (pause) pauses.set(storedMemoryToEntry(row).id, pause);
    }
    // r2（N-MEM-SOURCE-WRONG-FEEDBACK）：用户负反馈不随窗口丢——标记行被 500 条更新的
    // DB 行挤出扫描窗口后，暂停必须还在（否则光文件重新被注入）。全量负反馈查询兜底。
    for (const row of db.listMemoriesWithInjectionFeedback()) {
      const feedback = readInjectionFeedback(row.metadata);
      if (!feedback?.kind) continue;
      const entryId = storedMemoryToEntry(row).id;
      if (!pauses.has(entryId)) {
        pauses.set(entryId, {
          reason: feedback.kind === 'wrong' ? 'user_wrong' : 'user_outdated',
          since: feedback.at ?? row.updatedAt,
        });
      }
    }
  } catch (error) {
    logger.warn('[MemoryUsageEviction] usage scan failed, injecting without eviction', {
      error: String(error),
    });
    pauses.clear();
  }
  return pauses;
}

/** 面板「恢复自动注入」：给对应行记一次使用，回到注入集合（之后照常按宽限期老化）。 */
export function resumeMemoryInjection(
  db: MemoryEntryDatabase & { recordMemoryAccess(id: string): void },
  entryId: string,
): boolean {
  const row = scanRows(db).find((candidate) => storedMemoryToEntry(candidate).id === entryId);
  if (!row) return false;
  db.recordMemoryAccess(row.id);
  return true;
}
