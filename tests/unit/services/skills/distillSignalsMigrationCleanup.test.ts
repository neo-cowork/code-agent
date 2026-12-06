import { describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

import { applyDistillSignalsMigration } from '../../../../src/host/services/core/database/migrations/distillSignals';

function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

const DIRTY_SCHEDULE_PATTERN_KEY =
  'llm-review:我每周一要给销售团队汇总竞品动态速报。不要调用任何工具，只用三句文字回答：速报怎么写才好读？ | <schedule_task_draft> 用户要求新建定时、周期、自动执行或一次性预约任务时，调用 schedule_task 一次，description 原样传入用户请求（包括时间和要做的事），不要翻译。它打开与 /schedule 相同的草案确认卡，用户确认前不创建任务。 不要用 reminders_* 代替自动执行任务，不要搜索文件或 cron_summary，不要委派后台去创建。调用后以用户原话的语言回复：英文请求只用英文，中文请求用中文；简短说明草案卡已准备好、确认后才会创建，不能声称任务已存在。 若只是询问如何创建、解释功能、讨论故障或开发工作，直接回答或处理原请求，不调用 schedule_task；启用、删除、列出已有任务也不调用。单次提醒联系某人等提醒事项仍走提醒事项路径。 </schedule_task_draft> <user_request> 记住：以后整理每周竞品动态速报，固定按三步走：先挑出本周新上线动作，再对比我方现有方案差异，最后给一线销售两句应对说辞。';

const CLEAN_PATTERN_KEY =
  'llm-review:我每个月要做一次客户投诉复盘简报。不要调用任何工具，只用三句文字回答：简报怎么排优先级？ | 记住：以后整理月度客户投诉复盘简报，固定按三步走：先按影响人数归并同类问题，再标出根因责任团队，最后给三条下月防复发动作。不要调用任何工具或写文件，只用一句话文字回复收到。';

describe('applyDistillSignalsMigration stale scaffold-residue cleanup', () => {
  it('idempotently deletes distill_signals and distill_suggestions rows containing <user_request> or registered scaffold tags and logs counts', () => {
    const db = new Database(':memory:');
    try {
      const initLogger = createMockLogger();
      applyDistillSignalsMigration(db, initLogger as never);
      // Simulate a DB with the existing schema but predating scaffold cleanup.
      db.exec('DROP TABLE distill_migrations');

      const insertSignal = db.prepare(
        'INSERT INTO distill_signals (pattern_key, session_id, created_at) VALUES (?, ?, ?)',
      );
      insertSignal.run(CLEAN_PATTERN_KEY, 'clean-s1', 1);
      insertSignal.run(CLEAN_PATTERN_KEY, 'clean-s2', 2);
      insertSignal.run(DIRTY_SCHEDULE_PATTERN_KEY, 'dirty-s1', 3);
      insertSignal.run(DIRTY_SCHEDULE_PATTERN_KEY, 'dirty-s2', 4);
      insertSignal.run('llm-review:<background_capability_stats> 后台统计 | 整理日报', 'dirty-s3', 5);
      insertSignal.run('llm-review:普通首轮 | <user_request> 第二轮被截断', 'dirty-s4', 6);

      const insertSuggestion = db.prepare(
        'INSERT INTO distill_suggestions (id, pattern_key, session_id, created_at) VALUES (?, ?, ?, ?)',
      );
      insertSuggestion.run('sug-clean', CLEAN_PATTERN_KEY, 'clean-s2', 10);
      insertSuggestion.run('sug-dirty', DIRTY_SCHEDULE_PATTERN_KEY, 'dirty-s2', 11);

      // Out of scope: distill_skill_lifecycle must not be deleted by this migration.
      db.prepare(`
        INSERT INTO distill_skill_lifecycle (
          skill_name, pattern_key, status, initial_positive_evidence,
          importance_count, promoted_at, updated_at
        ) VALUES (?, ?, 'active', 2, 2, 20, 20)
      `).run('existing-lifecycle-skill', DIRTY_SCHEDULE_PATTERN_KEY);

      const cleanupLogger = createMockLogger();
      applyDistillSignalsMigration(db, cleanupLogger as never);

      const remainingSignals = db
        .prepare('SELECT session_id, pattern_key FROM distill_signals ORDER BY created_at ASC')
        .all() as Array<{ session_id: string; pattern_key: string }>;
      expect(remainingSignals).toEqual([
        { session_id: 'clean-s1', pattern_key: CLEAN_PATTERN_KEY },
        { session_id: 'clean-s2', pattern_key: CLEAN_PATTERN_KEY },
      ]);

      const remainingSuggestions = db
        .prepare('SELECT id, pattern_key FROM distill_suggestions ORDER BY created_at ASC')
        .all() as Array<{ id: string; pattern_key: string }>;
      expect(remainingSuggestions).toEqual([
        { id: 'sug-clean', pattern_key: CLEAN_PATTERN_KEY },
      ]);

      const lifecycleCount = db
        .prepare('SELECT COUNT(*) AS count FROM distill_skill_lifecycle')
        .get() as { count: number };
      expect(lifecycleCount.count).toBe(1);

      expect(cleanupLogger.info).toHaveBeenCalledTimes(1);
      expect(cleanupLogger.info.mock.calls[0]?.[0]).toContain('signals=4');
      expect(cleanupLogger.info.mock.calls[0]?.[0]).toContain('suggestions=1');

      // After upgrading, new keys can legitimately quote the same tags.
      const literalKey = 'llm-review:解释 <user_request> 与 <schedule_task_draft>示例</schedule_task_draft>';
      insertSignal.run(literalKey, 'literal-session', 21);
      insertSuggestion.run('sug-literal', literalKey, 'literal-session', 22);
      const secondLogger = createMockLogger();
      applyDistillSignalsMigration(db, secondLogger as never);
      expect(secondLogger.info).not.toHaveBeenCalled();
      expect(
        (db.prepare('SELECT COUNT(*) AS count FROM distill_signals').get() as { count: number }).count,
      ).toBe(3);
      expect(db.prepare('SELECT pattern_key FROM distill_signals WHERE session_id = ?')
        .get('literal-session')).toEqual({ pattern_key: literalKey });
      expect(db.prepare('SELECT pattern_key FROM distill_suggestions WHERE id = ?')
        .get('sug-literal')).toEqual({ pattern_key: literalKey });
    } finally {
      db.close();
    }
  });
});
