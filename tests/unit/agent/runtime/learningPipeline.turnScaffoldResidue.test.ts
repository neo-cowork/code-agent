// ============================================================================
// N-FIX-DISTILL-PATTERN-KEY-SCHEDULE-DRAFT-BLOCK-RESIDUE
// 真实生产链 LearningPipeline.runConversationReviewDistillation + 真 SQLite
// distill_signals / distill_suggestions + 共享入口 stripTelemetryRecoveryNoticeOrResidue：
// 模型面注入的 <schedule_task_draft> 等回合脚手架不得进入 pattern_key、技能复盘草稿或目标检查点。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import os from 'node:os';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

const mockState = vi.hoisted(() => ({
  configDir: '',
  db: null as BetterSqlite3.Database | null,
}));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockState.configDir,
  getSkillsDir: () => ({
    user: {
      new: path.join(mockState.configDir, 'skills'),
      legacy: path.join(mockState.configDir, 'skills-legacy'),
    },
  }),
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => mockState.db }),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../../src/host/telemetry/telemetryStorage', () => ({
  getTelemetryStorage: () => ({ getToolCallsBySession: () => [] }),
}));

const memoryMocks = vi.hoisted(() => ({
  memoryTask: vi.fn(async () => ({
    success: true,
    content: JSON.stringify({
      shouldCreate: true,
      signal: 'remember_request',
      name: 'weekly-competitor-brief-digest',
      description: '整理每周竞品动态速报的三步流程',
      applicability: {
        semantic: '当前任务需要整理每周竞品动态速报给销售团队',
        requires_tools: [],
        platforms: ['darwin'],
        required_env: [],
        requires_paths: [],
      },
      body: '## 步骤\n- 先挑出本周新上线动作\n- 再对比我方现有方案差异\n- 最后给一线销售两句应对说辞',
    }),
  })),
}));

vi.mock('../../../../src/host/model/quickModel', () => ({ memoryTask: memoryMocks.memoryTask }));
vi.mock('../../../../src/host/services/infra/timeoutController', () => ({
  withTimeout: <T>(promise: Promise<T>) => promise,
}));

import { LearningPipeline } from '../../../../src/host/agent/runtime/learningPipeline';
import { GoalTracker } from '../../../../src/host/agent/goalTracker';
import { getSessionCommandCenterTurnRulesForPrompt } from '../../../../src/host/app/sessionCommandCenterBrain';
import { judgeConversation } from '../../../../src/host/lightMemory/conversationJudge';
import { applyDistillSignalsMigration } from '../../../../src/host/services/core/database/migrations/distillSignals';
import { listSkillDrafts } from '../../../../src/host/services/skills/skillDraftQueue';
import type { AgentEvent } from '../../../../src/shared/contract';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../../src/shared/telemetryRecovery';
import { wrapWithTurnSystemContext } from '../../../../src/shared/utils/turnScaffold';

const TURN_1 = '我每周一要给销售团队汇总竞品动态速报。不要调用任何工具，只用三句文字回答：速报怎么写才好读？';
const TURN_2 =
  '记住：以后整理每周竞品动态速报，固定按三步走：先挑出本周新上线动作，再对比我方现有方案差异，最后给一线销售两句应对说辞。不要调用任何工具或写文件，只用一句话文字回复收到。';

const SCAFFOLD_LEAK_RE =
  /<schedule_task_draft>|<\/schedule_task_draft>|schedule_task|reminders_|cron_summary|草案确认卡|<user_request>|<\/user_request>/i;

function makeCtx(sessionId: string, userMessages: string[]) {
  const events: AgentEvent[] = [];
  return {
    events,
    ctx: {
      sessionId,
      onEvent: (event: AgentEvent) => events.push(event),
      messages: [
        { role: 'user', content: userMessages[0] },
        { role: 'assistant', content: '先给结论、控制篇幅、配上销售话术。' },
        ...userMessages.slice(1).flatMap((content) => [
          { role: 'user', content },
          { role: 'assistant', content: '收到。' },
        ]),
      ],
    } as unknown as ConstructorParameters<typeof LearningPipeline>[0],
  };
}

describe('runConversationReviewDistillation 剥除 <schedule_task_draft> 等回合脚手架', () => {
  beforeEach(async () => {
    mockState.configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lp-turn-scaffold-'));
    mockState.db = new Database(':memory:');
    applyDistillSignalsMigration(
      mockState.db,
      { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    );
    memoryMocks.memoryTask.mockClear();
  });

  afterEach(async () => {
    mockState.db?.close();
    mockState.db = null;
    await fs.rm(mockState.configDir, { recursive: true, force: true });
  });

  it('真实 getSessionCommandCenterTurnRulesForPrompt + wrapWithTurnSystemContext 包装下，distill_signals 与复盘输入只含用户原话', async () => {
    const turn2Rules = getSessionCommandCenterTurnRulesForPrompt(TURN_2);
    expect(turn2Rules.join('\n')).toContain('<schedule_task_draft>');
    expect(turn2Rules.join('\n')).toContain('schedule_task');

    const wrappedTurn2 = wrapWithTurnSystemContext(turn2Rules, TURN_2);
    expect(wrappedTurn2).toContain('<schedule_task_draft>');
    expect(wrappedTurn2).toContain('<user_request>');

    const s1 = makeCtx('sess-weekly-1', [TURN_1, wrappedTurn2]);
    await new LearningPipeline(s1.ctx).runConversationReviewDistillation();
    expect(memoryMocks.memoryTask).not.toHaveBeenCalled();

    const s2 = makeCtx('sess-weekly-2', [TURN_1, wrappedTurn2]);
    await new LearningPipeline(s2.ctx).runConversationReviewDistillation();
    expect(memoryMocks.memoryTask).toHaveBeenCalledTimes(1);

    const signalRows = mockState.db!
      .prepare('SELECT session_id, pattern_key FROM distill_signals ORDER BY rowid ASC')
      .all() as Array<{ session_id: string; pattern_key: string }>;
    expect(signalRows).toHaveLength(2);
    expect(signalRows[0].pattern_key).toBe(signalRows[1].pattern_key);
    expect(signalRows[0].pattern_key).not.toMatch(SCAFFOLD_LEAK_RE);
    expect(signalRows[0].pattern_key).toContain('我每周一要给销售团队汇总竞品动态速报');
    expect(signalRows[0].pattern_key).toContain('记住：以后整理每周竞品动态速报，固定按三步走');
    expect(signalRows[0].pattern_key).toContain('最后给一线销售两句应对说辞');
    expect(signalRows[0].pattern_key).toContain('只用一句话文字回复收到');

    const suggestionRows = mockState.db!
      .prepare('SELECT session_id, pattern_key FROM distill_suggestions')
      .all() as Array<{ session_id: string; pattern_key: string }>;
    expect(suggestionRows).toHaveLength(1);
    expect(suggestionRows[0].pattern_key).toBe(signalRows[0].pattern_key);
    expect(suggestionRows[0].pattern_key).not.toMatch(SCAFFOLD_LEAK_RE);

    const reviewPrompt = String((memoryMocks.memoryTask.mock.calls[0] as unknown[])[0]);
    expect(reviewPrompt).not.toMatch(SCAFFOLD_LEAK_RE);
    expect(reviewPrompt).toContain(TURN_1);
    expect(reviewPrompt).toContain(TURN_2);

    const drafts = await listSkillDrafts();
    expect(drafts).toHaveLength(1);
    expect(drafts[0].patternKey).toBe(signalRows[0].pattern_key);
    expect(drafts[0].patternKey).not.toMatch(SCAFFOLD_LEAK_RE);
  });

  it('</user_request> 之后仍跟有文本时，TURN_SCAFFOLD_BLOCK_TAGS 兜底清掉 <schedule_task_draft> 与外层标签', async () => {
    const turn2Rules = getSessionCommandCenterTurnRulesForPrompt(TURN_2);
    const wrappedWithTrailing = `${wrapWithTurnSystemContext(turn2Rules, TURN_2)}\n附注：保持两句以内`;

    await new LearningPipeline(makeCtx('sess-trail-1', [TURN_1, wrappedWithTrailing]).ctx)
      .runConversationReviewDistillation();
    await new LearningPipeline(makeCtx('sess-trail-2', [TURN_1, wrappedWithTrailing]).ctx)
      .runConversationReviewDistillation();

    const row = mockState.db!
      .prepare('SELECT pattern_key FROM distill_signals WHERE session_id = ?')
      .get('sess-trail-1') as { pattern_key: string };
    expect(row.pattern_key).not.toMatch(SCAFFOLD_LEAK_RE);
    expect(row.pattern_key).toContain('记住：以后整理每周竞品动态速报');
    expect(row.pattern_key).toContain('附注：保持两句以内');
  });

  it('无信封普通消息经过 stripTelemetryRecoveryNoticeOrResidue 保持逐字节一致，goalTracker 与 judgeConversation 同样不吃脚手架', async () => {
    const plainSamples = [
      '  前导空白与多空行\n\n\n\n第二段  ',
      '帮我解释 <user_request> 这个标签在文档里的意思',
      '请把 <div>标题</div> 改成居中对齐',
      '请解释 <schedule_task_draft>示例</schedule_task_draft> 的用途',
      TURN_2,
    ];
    for (const sample of plainSamples) {
      expect(stripTelemetryRecoveryNoticeOrResidue(sample)).toBe(sample);
    }

    const wrappedTurn2 = wrapWithTurnSystemContext(
      getSessionCommandCenterTurnRulesForPrompt(TURN_2),
      TURN_2,
    );
    const literalExample = plainSamples[3];
    const wrappedExample = wrapWithTurnSystemContext(
      getSessionCommandCenterTurnRulesForPrompt(TURN_2),
      literalExample,
    );
    expect(stripTelemetryRecoveryNoticeOrResidue(wrappedExample)).toBe(literalExample);
    expect(stripTelemetryRecoveryNoticeOrResidue(
      `${wrappedExample}\n附注\n<design_self_critique>内部规则</design_self_critique>`,
    )).toBe(`${literalExample}\n\n附注`);
    const screenshot = '<appshot app="" name="图片批注" captured="2026-11-23T00:00:00.000Z">\n截图注释\n</appshot>';
    const wrappedScreenshot = wrapWithTurnSystemContext(
      getSessionCommandCenterTurnRulesForPrompt(TURN_2),
      `${literalExample}\n${screenshot}`,
    );
    expect(stripTelemetryRecoveryNoticeOrResidue(
      `${wrappedScreenshot}\n附注\n<design_self_critique>内部规则</design_self_critique>`,
    )).toBe(`${literalExample}\n\n附注`);
    const tracker = new GoalTracker();
    tracker.initialize(wrappedTurn2);
    expect(tracker.getGoalSummary().goal).not.toMatch(SCAFFOLD_LEAK_RE);
    expect(tracker.getGoalSummary().goal).toContain('记住：以后整理每周竞品动态速报');
    expect(tracker.getGoalCheckpoint(3)).not.toMatch(SCAFFOLD_LEAK_RE);

    memoryMocks.memoryTask.mockImplementationOnce(async () => ({ success: false, content: '' }));
    const judged = await judgeConversation({ userMessages: [TURN_1, wrappedTurn2] });
    expect(judged.title).not.toMatch(SCAFFOLD_LEAK_RE);
    expect(judged.worthKnowledge.join(' ')).not.toMatch(SCAFFOLD_LEAK_RE);
  });
});
