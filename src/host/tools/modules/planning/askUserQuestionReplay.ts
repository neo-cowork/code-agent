// ============================================================================
// AskUserQuestion 同轮重复问句回放（N-ASKUSER-REPEAT-REPLAY）
//
// 同一 run 里模型字面重复问同一组问题时，不再弹卡/不再走审批，直接回放上次答案。
// 「同问」= 归一化字面相同：选项顺序、空白、标点、大小写、全半角不算差异；
// 选项集合不同（含新增选项）属于语义不同，必须照弹——宁可多弹。
// 缓存键 = (sessionId, runId, 归一化问句)：turnId 每次模型迭代由
// streamHandler.setupIteration 重新生成，不能作作用域；「同轮」= 同一 run。
// 生命周期绑 run：RunFinalizer.finalizeRun 调 clearAskUserQuestionReplay 精确清。
// 模块级 Map 封顶 REPLAY_CACHE_MAX 条，满即淘汰最旧（Map 迭代序=插入序），
// 防止 run 异常未走 finalize 时条目常驻。
// ============================================================================

import type { ToolContext } from '../../../protocol/tools';
import type { UserQuestion } from '../../../../shared/contract';
import { ASK_USER_QUESTION_REPLAY_SUFFIX } from '../../../../shared/contract/askUserQuestion';

const REPLAY_CACHE_MAX = 200;

const replayCache = new Map<string, string>();

function normalizeQuestionText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, '');
}

function buildAskUserQuestionReplayKey(questions: UserQuestion[]): string {
  return questions
    .map((q) => {
      const options = q.options
        // label/description 归一化后必须带边界编码：裸拼接会让「AB 无 desc」与
        // 「A + desc B」撞键，不同选项集合命中旧缓存回放错答案（ai-review I1）。
        .map((o) => JSON.stringify([
          normalizeQuestionText(o.label ?? ''),
          normalizeQuestionText(o.description ?? ''),
        ]))
        .sort()
        .join('\u0002');
      return [
        normalizeQuestionText(q.header),
        normalizeQuestionText(q.question),
        q.multiSelect ? 'multi' : 'single',
        options,
      ].join('\u0001');
    })
    .join('\u0003');
}

function cacheKey(ctx: ToolContext, questions: UserQuestion[]): string | undefined {
  const scope = ctx.runId ?? ctx.turnId;
  if (!scope) return undefined;
  return `${ctx.sessionId}\u0004${scope}\u0004${buildAskUserQuestionReplayKey(questions)}`;
}

export function lookupAskUserQuestionReplay(
  ctx: ToolContext,
  questions: UserQuestion[],
): string | undefined {
  const key = cacheKey(ctx, questions);
  if (!key) return undefined;
  const cached = replayCache.get(key);
  return cached === undefined ? undefined : cached + ASK_USER_QUESTION_REPLAY_SUFFIX;
}

// 已作答（每题都有非空答案）的问句流水：给需要「用户真的点了选项」证据的调用方用
// （delegate_session 澄清守卫）。跳过/无界面/残缺答案走不到 recordAskUserQuestionAnswer，
// 所以不会出现在这里。seq 单调递增，调用方用 mark 比较先后，不依赖墙钟或账本状态。
// replayKey = 这次作答写入的回放键，forgetAskUserQuestionReplay 靠它只撤那一条回放。
const answerLog = new Map<string, Array<{ seq: number; answers: string[]; replayKey?: string }>>();
let answerSeq = 0;

function answerScope(sessionId: string, scope: string): string {
  return `${sessionId}\u0004${scope}`;
}

export function askUserQuestionAnswerMark(): number {
  return answerSeq;
}

/** mark 之后的每次完整作答，旧在前；seq 用来指定 forgetAskUserQuestionReplay 撤哪一次。没有 → 空数组。 */
export function askUserQuestionAnswerEntriesSince(
  sessionId: string,
  scope: string,
  mark: number,
): Array<{ seq: number; answers: string[] }> {
  return (answerLog.get(answerScope(sessionId, scope)) ?? [])
    .filter((entry) => entry.seq > mark)
    .map(({ seq, answers }) => ({ seq, answers }));
}

/**
 * 撤掉 seq 那次作答写入的回放，作答流水不动。调用方已判定这个答案不能用、要模型重问时用
 * （delegate_session 澄清守卫：答案没单选出一个会话），同问才会照弹真卡。
 */
export function forgetAskUserQuestionReplay(sessionId: string, scope: string, seq: number): void {
  const entry = answerLog.get(answerScope(sessionId, scope))?.find((item) => item.seq === seq);
  if (entry?.replayKey) replayCache.delete(entry.replayKey);
}

export function recordAskUserQuestionAnswer(
  ctx: ToolContext,
  questions: UserQuestion[],
  output: string,
  answers: string[] = [],
): void {
  const key = cacheKey(ctx, questions);
  const scope = ctx.runId ?? ctx.turnId;
  if (scope) {
    const logKey = answerScope(ctx.sessionId, scope);
    const entries = answerLog.get(logKey) ?? [];
    answerSeq += 1;
    entries.push({ seq: answerSeq, answers, replayKey: key });
    answerLog.set(logKey, entries);
    if (answerLog.size > REPLAY_CACHE_MAX) {
      const oldestLog = answerLog.keys().next();
      if (!oldestLog.done) answerLog.delete(oldestLog.value);
    }
  }
  if (!key) return;
  replayCache.set(key, output);
  if (replayCache.size > REPLAY_CACHE_MAX) {
    const oldest = replayCache.keys().next();
    if (!oldest.done) replayCache.delete(oldest.value);
  }
}

export function clearAskUserQuestionReplay(sessionId: string, runId?: string): void {
  if (runId) {
    const prefix = `${sessionId}\u0004${runId}\u0004`;
    for (const key of replayCache.keys()) {
      if (key.startsWith(prefix)) replayCache.delete(key);
    }
    answerLog.delete(answerScope(sessionId, runId));
    return;
  }
  const prefix = `${sessionId}\u0004`;
  for (const key of replayCache.keys()) {
    if (key.startsWith(prefix)) replayCache.delete(key);
  }
  for (const key of answerLog.keys()) {
    if (key.startsWith(prefix)) answerLog.delete(key);
  }
}
