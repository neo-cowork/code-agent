// ============================================================================
// memory_amend — 定向纠错/遗忘 DB-backed 记忆（MemoryRecord）
//
// 背景：写入 memories 表的自动化路径（flush-before-compaction / OCR 文字识别 /
// 照片归档等）只进不改——模型没法在用户指出"这条记错了"时就地修正或删除。
// 检索侧配对：memory_search（同一张 memories 表）。这里只补纠错/遗忘的工具外壳，
// 复用已有的 MemoryRepository.updateMemory，不另造存储层；forget 只归档，不物理删除。
//
// 注意：目标是 DB 侧 MemoryRecord。若该行只是 light 文件的镜像
// （metadata.memoryEntry.sourceOfTruth = 'light_file'），update / forget 都改走
// updateMemoryEntry：写 light 文件真源 → 重建索引 → 带同一 journal 全量重建镜像。
// 只改镜像行的话，列表/面板照旧读文件，下一次镜像重建（本工具的另一次调用、面板编辑、
// dream 整理）会按文件把它覆盖回去：改过的正文回到旧文，遗忘的条目回到 active 并丢掉
// deprecatedBy（N-MEM-JOURNAL-SOURCEJUMP-FU1-FU1-FIX，含返修 r1 I1）。
// ============================================================================

import { MEMORY_SAVE_CONFIRMATION } from './saveReceipt';
import type {
  CanUseToolFn,
  ToolContext,
  ToolHandler,
  ToolModule,
  ToolResult,
  ToolSchema,
} from '../../../protocol/tools';
import { getDatabase } from '../../../services/core/databaseService';
import { resolveJournalContext } from '../../../memory/memoryJournalActor';
import { memoryEntryMetadata } from '../../../memory/memoryEntryMetadata';
import { updateMemoryEntry } from '../../../memory/memoryEntryRuntime';
import { memoryAmendSchema } from './memoryAmend.schema';

const schema: ToolSchema = memoryAmendSchema;

/** 纠正后重新派生的摘要长度上限，与 seedMemoryInjector 的展示口径一致 */
const SUMMARY_MAX_CHARS = 120;

class MemoryAmendHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;

  async execute(args: Record<string, unknown>, ctx: ToolContext, canUseTool: CanUseToolFn): Promise<ToolResult<string>> {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    const action = args.action;

    if (!id) {
      return { ok: false, error: 'id is required', code: 'INVALID_ARGS' };
    }
    if (action !== 'update' && action !== 'forget') {
      return {
        ok: false,
        error: `Unknown action: "${String(action)}". Use "update" or "forget".`,
        code: 'INVALID_ARGS',
      };
    }

    const permit = await canUseTool(schema.name, args);
    if (!permit.allow) return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
    if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };

    const db = getDatabase();
    const existing = db.getMemory(id);
    if (!existing) {
      return { ok: false, error: `No memory found with id "${id}".`, code: 'NOT_FOUND' };
    }

    // journal 归因：醒来会话里 agent 的纠错/遗忘是角色行为，记 role_wake 而非 unknown
    const journal = resolveJournalContext(ctx.sessionId, 'unknown');
    const entryMeta = memoryEntryMetadata(existing);
    const lightEntryId = entryMeta?.sourceOfTruth === 'light_file' && typeof entryMeta.id === 'string'
      ? entryMeta.id
      : null;

    if (action === 'forget') {
      const deprecatedBy = typeof args.deprecated_by === 'string' && args.deprecated_by.trim()
        ? args.deprecated_by.trim()
        : undefined;
      if (lightEntryId) {
        await updateMemoryEntry(db, { entryId: lightEntryId, status: 'archived', deprecatedBy: deprecatedBy ?? null }, { journal });
        ctx.logger.info('memory_amend forget archived', { id, deprecatedBy, entryId: lightEntryId, sourceOfTruth: 'light_file' });
        return {
          ok: true,
          output: `Memory archived and removed from default recall: ${id}`,
          meta: { action, id, status: 'archived', deprecatedBy: deprecatedBy ?? null },
        };
      }
      const existingEntry = existing.metadata?.memoryEntry;
      const metadata = existingEntry && typeof existingEntry === 'object'
        ? {
            ...existing.metadata,
            memoryEntry: {
              ...existingEntry,
              status: 'archived',
              deprecatedBy: deprecatedBy ?? null,
            },
          }
        : existing.metadata;
      db.updateMemory(id, { status: 'archived', deprecatedBy: deprecatedBy ?? null, metadata }, journal);
      ctx.logger.info('memory_amend forget archived', { id, deprecatedBy });
      return {
        ok: true,
        output: `Memory archived and removed from default recall: ${id}`,
        meta: { action, id, status: 'archived', deprecatedBy: deprecatedBy ?? null },
      };
    }

    const content = typeof args.content === 'string' ? args.content.trim() : '';
    if (!content) {
      return { ok: false, error: 'update action requires: content', code: 'INVALID_ARGS' };
    }

    if (lightEntryId) {
      // 标题/摘要随新正文重派生，与下方 DB 分支（summary 列即镜像标题）口径一致
      const result = await updateMemoryEntry(db, {
        entryId: lightEntryId,
        title: content,
        summary: content,
        content,
      }, { journal });
      ctx.logger.info('memory_amend update done', { id, entryId: lightEntryId, sourceOfTruth: 'light_file' });
      return {
        ok: true,
        output: `Memory updated: ${id}\n${MEMORY_SAVE_CONFIRMATION}`,
        meta: { action, id, content: result.entry.content },
      };
    }

    const summary = content.length > SUMMARY_MAX_CHARS ? `${content.slice(0, SUMMARY_MAX_CHARS)}…` : content;
    const updated = db.updateMemory(id, { content, summary }, journal);
    ctx.logger.info('memory_amend update done', { id });

    return {
      ok: true,
      output: `Memory updated: ${id}\n${MEMORY_SAVE_CONFIRMATION}`,
      meta: { action, id, content: updated?.content },
    };
  }
}

export const memoryAmendModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler: () => new MemoryAmendHandler(),
};
