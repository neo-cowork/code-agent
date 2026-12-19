// Adapted from MiMoCode (XiaomiMiMo/MiMo-Code, MIT license) — session/prompt/max-steps.txt
// ============================================================================
// Max-Steps 兜底 — 步数耗尽时禁用工具，强制纯文本三段式总结
// ============================================================================
//
// 主循环进入最后一轮时激活 forceFinalResponse 通道（inference 层据此清空工具列表
// 并附加 system 提示），让模型输出"已完成 / 未完成 / 建议下一步"三段式总结，
// 避免步数耗尽时无收尾直接断流。

import { assertsFileState, pendingFileWork } from './limitFileWork';
import path from 'node:path';
import { getBudgetService } from '../../services';
import { goalTokensUsedWithSwarm } from './swarmGoalIntegration';
import { createLogger } from '../../services/infra/logger';
import { createHumanWaitBoundTimeout } from '../../services/infra/timeoutController';
import { HostReasonCode, type Message } from '../../../shared/contract';
import { RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../shared/constants';
import type { RuntimeContext } from './runtimeContext';
import type { ContextAssembly } from './contextAssembly';
import type { ContextInjectionSource } from '../../../shared/contract/contextView';
import { getBackgroundSubagentRegistry } from '../backgroundSubagentRegistry';
import { readPromptLanguage, type PromptLanguage } from '../../prompts/communication';

const logger = createLogger('MaxStepsFallback');

export const MAX_STEPS_REASON = 'max-steps-reached';

export function isCompletedBackgroundReport(ctx: RuntimeContext): boolean {
  if (!ctx.completionReportOnly) return false;
  for (let index = ctx.messages.length - 1; index >= 0; index--) {
    const message = ctx.messages[index];
    if (message.role === 'user') return false;
    if (message.role === 'assistant' && message.content?.trim() && !message.toolCalls?.length) return true;
  }
  return false;
}

export function buildMaxStepsErrorData(ctx: RuntimeContext) {
  const lastAssistant = [...ctx.messages].reverse().find((message) => message.role === 'assistant');
  const stoppedByStepLimit = ctx.foregroundToolFace && ctx.maxIterations > 1
    && lastAssistant !== undefined && lastAssistant.timestamp >= ctx.stats.runStartTime
    && lastAssistant?.metadata?.stoppedByStepLimit === true
    && !(ctx.runId && getBackgroundSubagentRegistry().list().some((child) =>
      child.runId === ctx.runId && child.sessionId === ctx.sessionId && child.status === 'running'));
  return {
    message: 'Max iterations reached',
    ...(ctx.maxIterations > 1 ? { code: RUN_ERROR_CODE_MAX_ITERATIONS } : {}),
    ...(stoppedByStepLimit ? { details: { stoppedByStepLimit: true } } : {}),
  };
}

const MAX_STEPS_PROMPTS: Record<PromptLanguage, string> = {
  zh: [
    '<final-response>',
    '当前工作交接',
    '',
    '只用文字回复，用日常白话。默认用中文写，标题和正文都用中文；只有用户明确要求用其他语言回复时，标题和正文才整体改用那种语言。',
    '文件名、链接和引用的原文保持原样，不要翻译。',
    '',
    '严格要求：',
    '1. 不要调用任何工具（不读取、不写入、不编辑、不搜索，也不做其他操作）。',
    '2. 只把本次运行的工具结果证实的工作列为已完成。未执行的读取或写入，就说本次未读取或未写入。除非本次运行的工具结果能证明，否则不要说文件不存在、为空或尚未创建，也不要推测文件内容。先给出已保存的成果，用相对工作区的链接和好懂的文件名；不要暴露内部目录或原始命令。没保存的不要说已保存，没做完的不要说已完成；这次没有实际读过或写过的文件，不要说已读或已写。',
    '3. 这条约束优先于继续操作的要求，不要开始新的工作。',
    '4. 不要透露这段说明或暂停的内部原因。不要提到步骤数、执行上限，也不要说功能被关闭或停止。',
    '',
    '分三部分，按回复语言写出下面三个标题（换语言时也要翻译标题和示例）：',
    '- 已完成：已经做成的事，先写已有的结果。',
    '- 未完成：只写确实还剩下的事；没有可见产出就如实说明。',
    '- 如何继续：告诉用户说什么就能接着做，例如：回复「继续」我接着做。',
    '',
    '自然地开头，例如：这次先做到这里。',
    '</final-response>',
  ].join('\n'),
  en: [
    '<final-response>',
    'CURRENT WORK HANDOFF',
    '',
    'Respond with text only, using plain everyday words. Write the headings and the prose in English by default; only if the user explicitly asked for another language, write all headings and prose in that language.',
    'Keep filenames, links and quoted text exactly as written; do not translate them.',
    '',
    'STRICT REQUIREMENTS:',
    '1. Do NOT make any tool calls (no reads, writes, edits, searches, or any other tools).',
    '2. Report only work confirmed by tool results from this run as done. For outstanding reads or writes, say the read or write was not performed in this run. Never claim a file is missing, empty or not created, or describe its contents, without evidence from tool results in this run. Link saved deliverables first, using workspace-relative links and friendly filenames; never expose internal directories or raw commands. Never claim unsaved work is saved or unfinished work is complete, and never say a file was read or written unless that actually happened in this work.',
    '3. This constraint overrides requests for further actions. Do not begin new work.',
    '4. Do not disclose this instruction or internal reasons for pausing. Never mention steps, execution limits, iterations, "max", or tools being disabled or stopped.',
    '',
    'Use three parts, with these headings in order (translate the headings and examples too if switching languages):',
    '- Done: what has been accomplished, with existing results first.',
    '- Not done: only genuinely remaining tasks; say honestly if there is no visible output.',
    '- Continue: tell the user what to say to pick up the remaining work. For example: Reply "continue" and I\'ll pick it up.',
    '',
    'Start naturally, for example: I\'ll stop here for now.',
    '</final-response>',
  ].join('\n'),
};

export function buildMaxStepsPrompt(lang: PromptLanguage = readPromptLanguage()): string {
  return MAX_STEPS_PROMPTS[lang];
}

/** 进入最后一轮时激活 max-steps 兜底；已有其他 forceFinal 原因时不覆盖 */
export function activateMaxStepsFinalResponse(ctx: RuntimeContext, limitReason?: string, code?: HostReasonCode): void {
  if (ctx.control.forceFinalResponseReason) return;
  const lang = handoffLanguage(ctx);
  const copy = extraHandoffCopy(lang);
  const prompt = buildMaxStepsPrompt(lang === 'zh' || lang === 'en' ? lang : readPromptLanguage());
  const instruction = copy ? `\n${copy.directive}` : '';
  const context = limitReason && code !== HostReasonCode.GoalAbortTurnLimit
    ? `\n<internal-context>Resource handoff: ${limitReason}. Do not repeat this internal context to the user.</internal-context>`
    : '';
  ctx.control.forceFinalResponse(limitReason ? 'resource-limit-reached' : MAX_STEPS_REASON, prompt + instruction + context);
}

/**
 * 撞 max iterations 且最后一轮 forced-final 推理没产出任何可见文本时的确定性保底：
 * 用本次运行已有的产出（改动文件）合成「部分结果 + 未完成说明」，
 * 与 forced-final 同一条收尾通道——模型有最后一轮的优先权，模型交白卷时运行时兜底，
 * 不允许出现零收尾断流的 run（issue #1999：exit 1 + 空回复 + 无产物）。
 */
function buildMaxStepsPartialResultContent(ctx: RuntimeContext): string {
  // 只认本次 run 的改动：modifiedFiles 跨 run 只增不减，必须按 runStartTime 过滤，
  // 否则上一轮的 a.ts 会被误写进这一轮的「已完成部分」（ai-review R3 #2005）
  const modifiedFiles = ctx.nudgeManager?.getModifiedFilesSince?.(ctx.stats.runStartTime) ?? [];
  // Resource stops can happen before any tool call. The task description and
  // earlier assistant prose are not receipts for work done.
  const resource = ctx.control.forceFinalResponseReason === 'resource-limit-reached';
  const goalSummary = resource ? undefined : ctx.goalTracker?.getGoalSummary?.();
  const goal = goalSummary?.goal?.trim() ?? '';
  const pendingActions = goalSummary?.pending ?? [];

  const lang = handoffLanguage(ctx);
  const copy = extraHandoffCopy(lang);
  const pending = ctx.stats.totalToolCallCount === 0 && !modifiedFiles.length
    ? pendingFileWork(ctx.turn.runUserPrompt ?? '', lang) : undefined;
  const en = lang === 'en';
  const doneLines: string[] = [];
  if (modifiedFiles.length > 0) {
    const shown = modifiedFiles.slice(0, 10).map((file) => {
      if (!path.isAbsolute(file)) return file;
      const relativePath = path.relative(ctx.workingDirectory, file);
      return relativePath.startsWith('..') ? path.basename(file) : relativePath;
    }).join(lang === 'zh' ? '、' : ', ');
    const more = modifiedFiles.length > 10;
    if (copy) doneLines.push(`- ${copy.files} (${modifiedFiles.length}): ${shown}${more ? '…' : ''}`);
    else doneLines.push(en
      ? `- Files changed (${modifiedFiles.length}): ${shown}${more ? ' and more' : ''}`
      : `- 已改动文件（共 ${modifiedFiles.length} 个）：${shown}${more ? ' 等' : ''}`);
  }
  if (copy) {
    return [
      `**${copy.done}**`, doneLines[0] ?? copy.empty, '',
      `**${copy.pending}**`, pending ?? copy.remaining, '',
      `**${copy.resume}**`, copy.guidance,
    ].join('\n');
  }
  if (doneLines.length === 0) {
    doneLines.push(en
      ? '- (This run left no visible output; the activity record is kept in the conversation.)'
      : '- （本次运行没有留下可见产出，执行记录已保留在会话中）');
  }

  const remainingLines: string[] = pendingActions.slice(0, 5).map((action) => `- ${action}`);
  if (pending) remainingLines.push(pending);
  else remainingLines.push(en
    ? `- The task isn't fully finished; pick up from the current progress.${goal ? ` Original goal: ${goal}` : ''}`
    : `- 任务还没有全部完成，请从当前进度接着做。${goal ? `原始目标：${goal}` : ''}`);

  return [
    en ? "I'll stop here for now." : '这次先做到这里。',
    '',
    en ? '**Done**' : '**已完成**',
    ...doneLines,
    '',
    en ? '**Not done**' : '**未完成**',
    ...remainingLines,
    '',
    en ? '**Continue**' : '**如何继续**',
    en ? 'Reply "continue" and I\'ll pick it up.' : '回复「继续」我接着做。',
  ].join('\n');
}

// Keep the model directive and the tool-free replacement together. A request
// for a reply language does not change the UI or translate file names.
const extraHandoffs = {
  fr: {
    directive: 'Répondez entièrement en français, titres compris. Pour reprendre, proposez de répondre « Continuer ».',
    done: 'Terminé', files: 'Fichiers modifiés', empty: 'Aucun résultat visible pour le moment.',
    pending: 'À faire', remaining: 'La tâche reste à terminer.',
    resume: 'Comment continuer', guidance: 'Répondez « Continuer » pour reprendre.',
  },
  ja: {
    directive: '見出しも本文もすべて日本語で書いてください。再開するには「続けて」と返信するよう案内してください。',
    done: '完了したこと', files: '変更したファイル', empty: 'まだ成果物はありません。',
    pending: '残っていること', remaining: '作業はまだ完了していません。',
    resume: '再開するには', guidance: '「続けて」と返信してください。',
  },
};

type HandoffLanguage = PromptLanguage | keyof typeof extraHandoffs;

function extraHandoffCopy(lang: HandoffLanguage) {
  return lang === 'zh' || lang === 'en' ? undefined : extraHandoffs[lang];
}

const languageNames: Record<string, HandoffLanguage> = {
  英语: 'en', 英文: 'en', english: 'en',
  中文: 'zh', 汉语: 'zh', chinese: 'zh', mandarin: 'zh',
  法语: 'fr', 法文: 'fr', french: 'fr',
  日语: 'ja', 日文: 'ja', japanese: 'ja',
};

// Match both 用…回复 and 回复请使用… without treating the language of
// a document or the task itself as a request to switch reply languages.
const replyVerb = '(?:回复|回答|作答|答复|输出)';
const useLanguage = '(?:使用|采用|改用|换成|改为|用|以)';
const names = Object.keys(languageNames).join('|');
const replyInstruction = new RegExp([
  `${useLanguage}\\s*(${names})\\s*(?:来)?${replyVerb}`,
  // In reply-first order the language must finish the instruction. In
  // 输出用英文命名的项目数量, 英文 modifies the requested data.
  `${replyVerb}\\s*(?:请|时请|时)?(?:全程|统一|全部)?${useLanguage}\\s*(${names})(?=\\s|\\p{P}|$)`,
  `\\b(?:reply|respond|answer)\\s+in\\s+(${names})\\b`,
].join('|'), 'giu');

function handoffLanguage(ctx: RuntimeContext): HandoffLanguage {
  // Only unwrap a language name. Keep quoted instructions and filenames
  // opaque so words on either side cannot form a new instruction.
  const request = (ctx.turn?.runUserPrompt ?? '').replace(
    /`[^`\n]*`|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|‘[^’\n]*’|『[^』\n]*』|(?<![a-zA-Z])'[^'\n]*'(?![a-zA-Z])/g,
    (quoted) => {
      const name = quoted.slice(1, -1).trim().toLowerCase();
      return Object.hasOwn(languageNames, name) ? name : '…';
    },
  );
  let selected: HandoffLanguage = readPromptLanguage();
  for (const match of request.matchAll(replyInstruction)) {
    if (/^\.\w/.test(request.slice(match.index + match[0].length))) continue;
    const prefix = request.slice(0, match.index).trimEnd();
    if (/(?:不|不要|不用|请勿|别|禁止|避免|不得|不能|无需|不可)(?:再)?$|\b(?:not|never|don['’]t|avoid)$/i.test(prefix)) continue;
    selected = languageNames[(match[1] ?? match[2] ?? match[3]).toLowerCase()];
  }
  return selected;
}

export function isLimitHandoff(reason: string | undefined): boolean {
  return reason === MAX_STEPS_REASON || reason === 'resource-limit-reached';
}

// FB-3992: require the entire ordered heading sequence after a Chinese
// opener. A foreign word, a filename or quoted Markdown is not a heading.
function hasLegacyExamples(content: string): boolean {
  const lines = content.trim().split(/\r?\n/);
  if (!/^\p{Script=Han}/u.test(lines[0])) return false;
  const expected = ['done', 'not done', 'continue'];
  let index = 0;
  let fence = '';
  for (const line of lines.slice(1)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker === fence) fence = '';
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) continue;
    const heading = /^\s*(?:#{1,6}\s+|[-*+]\s+)?(?:\*\*|__)?(Done|Not done|Continue)(?:\*\*|__)?\s*(?:[:：]|$)/i.exec(line);
    if (heading?.[1].toLowerCase() === expected[index]) {
      index++;
      if (index === expected.length) return true;
    } else if (index === 0 && line.trim()) {
      return false;
    }
  }
  return false;
}

export function limitHandoffReplacement(ctx: RuntimeContext, content: string): string | undefined {
  if (!isLimitHandoff(ctx.control.forceFinalResponseReason)) return;
  if (content.trim() && !hasLegacyExamples(content)
    && !(ctx.stats.totalToolCallCount === 0 && assertsFileState(content))) return;
  return buildMaxStepsPartialResultContent(ctx);
}

/**
 * Max-iterations 收尾保底（issue #1999）：以 max-iterations 完成、但最后一轮
 * forced-final 推理没交付收尾文本（交白卷/被守卫吞掉）时，用本次运行已有产出
 * 合成「部分结果 + 未完成说明」补一条 final 消息。与 forced-final 同一收尾
 * 通道——模型在最后一轮有优先权，这里只兜它没交付的情况，不许零收尾断流。
 *
 * 「已交付」的判据是 forceFinalResponseReason 已被清除：forced-final 的所有收尾
 * 落盘路径（文本 / forceFinal 工具分支 / unavailable-tools 内联路径）都会在持久化
 * 收尾消息后 clearForceFinalResponse；reason 残留 = 收尾轮白跑，且对预算耗尽、
 * 只读硬阈值等其他 forced-final 触发路径同样成立（两条触发路径行为对齐）。
 *
 * 不看 terminal 终态（ai-review R5 #2005）：撞顶与预算耗尽/goal 闸3 stop/
 * markMetDegraded/noProgressStopped 同时发生时终态是 aborted/goal_met 而非
 * completed，若按终态放行，这些组合在模型交白卷时会零收尾断流——reason 残留
 * 本身就精确表达了「forced-final 没交付」，不需要终态再过滤一道。
 */
export async function ensureMaxStepsWrapUp(
  ctx: RuntimeContext,
  contextAssembly: Pick<ContextAssembly, 'generateId' | 'addAndPersistMessage'>,
  iterations: number,
): Promise<void> {
  if (
    (ctx.control.forceFinalResponseReason !== 'resource-limit-reached' && (ctx.maxIterations <= 1 || iterations < ctx.maxIterations))
    || ctx.control.isCancelled
    || ctx.control.isInterrupted
    || ctx.circuitBreaker.isTripped()
    || !ctx.control.forceFinalResponseReason
  ) {
    return;
  }
  logger.warn('[AgentLoop] Max iterations reached without a final wrap-up; synthesizing partial result', {
    sessionId: ctx.sessionId,
    iterations,
  });
  const content = buildMaxStepsPartialResultContent(ctx);
  const partialMessage: Message = {
    id: contextAssembly.generateId(),
    role: 'assistant',
    content,
    contentParts: [{ type: 'text', text: content }],
    timestamp: Date.now(),
    ...(ctx.foregroundToolFace && ctx.control.forceFinalResponseReason === MAX_STEPS_REASON ? { metadata: { stoppedByStepLimit: true as const } } : {}),
  };
  await contextAssembly.addAndPersistMessage(partialMessage);
  ctx.onEvent({ type: 'message', data: partialMessage });
}


export function bindGoalWallClock(
  budgetMs: number | undefined,
  runStartTime: () => number,
  sessionId?: string,
  elapsedMs = 0,
): {
  getElapsedMs: () => number;
  release: () => void;
} {
  const priorElapsedMs = Math.max(0, elapsedMs);
  if (budgetMs === undefined) {
    return {
      getElapsedMs: () => priorElapsedMs + Date.now() - runStartTime(),
      release: () => {},
    };
  }
  // ponytail: 墙钟从 bind 那一刻起算，不含 initializeRun 到 bind 的差值（通常毫秒级）。
  const remainingMs = Math.max(0, budgetMs - priorElapsedMs);
  const wallClock = createHumanWaitBoundTimeout(remainingMs, 'goal wall-clock budget', sessionId);
  return {
    getElapsedMs: () => priorElapsedMs + wallClock.controller.getElapsedMs(),
    release: () => {
      wallClock.unbind();
      wallClock.controller.clear();
    },
  };
}

export function bindGoalWallClockForContext(ctx: RuntimeContext): ReturnType<typeof bindGoalWallClock> {
  const wallClock = bindGoalWallClock(
    ctx.goalMode?.getWallClockBudgetMs(),
    () => ctx.stats.runStartTime,
    ctx.sessionId,
    ctx.goalRecoverySnapshot?.wallClockElapsedMs,
  );
  ctx.goalWallClockElapsedMs = wallClock.getElapsedMs;
  return wallClock;
}

export function createResourceWarning(
  ctx: RuntimeContext,
  inject: (text: string, source: ContextInjectionSource) => void,
  getElapsedMs: () => number = () => Date.now() - ctx.stats.runStartTime,
): () => void {
  let emitted = false;
  return () => {
    if (emitted || ctx.control.forceFinalResponseReason) return;
    const goal = ctx.goalMode;
    const wallBudget = goal?.getWallClockBudgetMs();
    const nearLimit = getBudgetService(ctx.budgetScope).checkBudget().usagePercentage >= 0.8
      || (goal && goalTokensUsedWithSwarm(ctx) >= goal.getTokenBudget() * 0.8)
      || (wallBudget && getElapsedMs() >= wallBudget * 0.8);
    if (!nearLimit) return;
    inject('Resource budget is at least 80% used. Wrap up current work, preserve partial results, and prepare a summary of completed work, remaining work, and next steps.', 'nudge');
    emitted = true;
  };
}

/** One soft handoff nudge per run, before the tool-free final response. */
export function createStepWarning(
  ctx: RuntimeContext,
  inject: (text: string, source: ContextInjectionSource) => void,
): (iterations: number) => void {
  let emitted = false;
  return (iterations) => {
    if (emitted || ctx.maxIterations <= 3 || ctx.control.forceFinalResponseReason
      || ctx.maxIterations - iterations !== 2) return;
    inject('About 2 steps remain for this run. Save and deliver existing results first. Do not start new branches of work. Prepare a plain-language summary in the user\'s language of what is done, what remains, and how to continue. Keep this reminder internal.', 'nudge');
    emitted = true;
  };
}
