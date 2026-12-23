// ============================================================================
// Goal Evidence Gate（闸0）— attempt_completion 的公开证据自证核验
//
// maka-agent self-check gate 借鉴：正式验证（闸1 verifyCommand / 闸2 review）之前，
// 先程序化核验模型自报的公开证据——产物文件真实存在、关键命令真的在本会话执行过。
// 零 LLM 成本。证据不足按闸1 同款有界语义打回（最多 EVIDENCE_GATE_MAX_BOUNCES 次），
// 打回预算用尽后放行进闸1/闸2（闸0 是前置增强，不设新的死锁面）。
// ============================================================================

import { isAbsolute, resolve } from 'path';
import { readbackFileEvidence } from './fileEvidenceReadback';
import { execFileSync } from 'child_process';
import type { ToolCall } from '../../../shared/contract';
import { GOAL_MODE } from '../../../shared/constants/agent';
import { makeEvidenceRef, type EvidenceRef } from '../../../shared/contract/evidence';
import {
  GOAL_EVIDENCE_DEFERRED_REASON,
  GOAL_EVIDENCE_INSUFFICIENT_FALLBACK_REASON,
  GOAL_EVIDENCE_MISSING_ACTION_PROBLEM,
  GOAL_EVIDENCE_NOTHING_CLAIMED_PROBLEM,
  GOAL_EVIDENCE_VISIBLE_REPLY_REASON,
  formatExhaustedEvidenceReason,
  formatMissingFileProblem,
  formatVerifiedEvidenceReason,
} from '../../../shared/i18n/goalEvidenceGate';
import { evaluateWorkspaceHygiene } from './workspaceHygiene';
import type { RuntimeContext } from './runtimeContext';
import { analyzeRequestedOutputs, extractRawExternalPathTokens } from './requestedOutputParser';
import { canonicalizeWorkspacePath } from '../../runtime/workspaceScope';

/** 2d: goal evidence gate 打回计数（ADR-038 批2d，owner=goalEvidenceGate） */
export interface GoalEvidenceGateState { bounces: number; }

export interface GoalEvidenceGateResult {
  verdict: 'pass' | 'bounce' | 'exhausted_release';
  reason: string;
  feedback?: string;
  visibleReply?: readonly string[];
  /** Quoted texts the goal wants repeated, for the reviewer's verbatim check. */
  quotedReplies?: readonly string[];
  evidenceRefs: EvidenceRef[];
}

interface ClaimedEvidence {
  deliverables: string[];
  commands: string[];
}

function parseClaimedEvidence(completionCall: ToolCall): ClaimedEvidence {
  const raw = completionCall.arguments?.evidence;
  const deliverables: string[] = [];
  const commands: string[] = [];
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    for (const item of Array.isArray(record.deliverables) ? record.deliverables : []) {
      if (typeof item === 'string' && item.trim()) deliverables.push(item.trim());
    }
    for (const item of Array.isArray(record.commands) ? record.commands : []) {
      if (typeof item === 'string' && item.trim()) commands.push(item.trim());
    }
  }
  return { deliverables, commands };
}

function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, ' ').trim();
}

/**
 * 有对应成功结果的 toolCallId 集合。结果由 messageProcessor 以 role:'tool' 消息的
 * toolResults 落进 ctx.messages（按 toolCallId 与 assistant 消息的 toolCalls 配对）；
 * 审批拒绝 / 权限 BLOCK / 非零退出 / 超时 / 取消闭合一律 success:false，进行中或
 * 结果丢失则无配对结果——两者都不算「执行过」（证据闸宁严勿松）。
 */
function successfulToolCallIds(ctx: RuntimeContext): Set<string> {
  const succeeded = new Set<string>();
  for (const message of ctx.messages || []) {
    for (const result of message.toolResults || []) {
      if (result.toolCallId && result.success === true) succeeded.add(result.toolCallId);
    }
  }
  return succeeded;
}

/** 收集本会话内实际写过的文件路径（Write/Edit/Append 的 file_path 参数，只认成功结果） */
function collectWrittenFiles(ctx: RuntimeContext): string[] {
  const succeeded = successfulToolCallIds(ctx);
  const written: string[] = [];
  for (const message of ctx.messages || []) {
    for (const toolCall of message.toolCalls || []) {
      if (!/^(write|edit|append)$/i.test(toolCall.name || '')) continue;
      if (!succeeded.has(toolCall.id)) continue;
      const filePath = toolCall.arguments?.file_path;
      if (typeof filePath === 'string' && filePath.trim()) written.push(filePath.trim());
    }
  }
  return written;
}

interface ExecutedBrowserStep {
  action: string;
  url?: string;
  selector?: string;
  text?: string;
}

interface ExecutedEvidence {
  recalled: boolean;
  bashCommands: string[];
  browserSteps: ExecutedBrowserStep[];
}

const BROWSER_TOOL_NAME_PATTERN = /^(?:browser|browser_action)$/i;
const BROWSER_CLAIM_PREFIX_PATTERN = /^(?:browser|browser_action)(?:\s|$)/i;
const BROWSER_CLAIM_PARSE_PATTERN = /^(?:browser|browser_action)\s+(\S+)(?:\s+([\s\S]+))?$/i;

function optionalNormalizedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = normalizeCommand(value);
  return normalized || undefined;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/$/, '');
}

/** 收集本会话成功执行的命令、浏览器操作和会话检索 */
function collectExecutedCommands(ctx: RuntimeContext): ExecutedEvidence {
  const succeeded = successfulToolCallIds(ctx);
  let recalled = false;
  const bashCommands: string[] = [];
  const browserSteps: ExecutedBrowserStep[] = [];
  for (const message of ctx.messages || []) {
    for (const toolCall of message.toolCalls || []) {
      const toolName = toolCall.name || '';
      if (!succeeded.has(toolCall.id)) continue;
      if (/^EpisodicRecall$/i.test(toolName)) recalled = true;
      if (/^bash$/i.test(toolName)) {
        const command = toolCall.arguments?.command;
        if (typeof command === 'string' && command.trim()) {
          bashCommands.push(normalizeCommand(command));
        }
        continue;
      }
      if (BROWSER_TOOL_NAME_PATTERN.test(toolName)) {
        const action = optionalNormalizedString(toolCall.arguments?.action);
        if (!action) continue;
        browserSteps.push({
          action,
          url: optionalNormalizedString(toolCall.arguments?.url),
          selector: optionalNormalizedString(toolCall.arguments?.selector),
          text: optionalNormalizedString(toolCall.arguments?.text),
        });
      }
    }
  }
  return { recalled, bashCommands, browserSteps };
}

/** 声称命令里出现任一 shell 操作符即失去前缀兼容资格（防 `git status && rm -rf x` 借道短命令的执行记录）。 */
const SHELL_OPERATOR_PATTERN = /&&|\|\||;|\||>|<|`|\$\(/;

function bashCommandWasExecuted(normalized: string, bashCommands: string[]): boolean {
  return bashCommands.some((cmd) => {
    if (cmd === normalized) return true;
    // 兼容「声称 npm test、实际执行 npm test -- foo」：已执行命令以声称命令开头且紧跟空格，
    // 且声称命令本身不含 shell 操作符。其余（双向子串等）一律不算——短命令的执行记录
    // 证明不了更长的声称命令真的跑过。
    return !SHELL_OPERATOR_PATTERN.test(normalized) && cmd.startsWith(`${normalized} `);
  });
}

function browserClaimMatchesStep(target: string | undefined, step: ExecutedBrowserStep): boolean {
  if (target === undefined) return true;
  if (step.url !== undefined && stripTrailingSlash(step.url) === stripTrailingSlash(target)) {
    return true;
  }
  if (step.selector !== undefined && step.selector === target) {
    return true;
  }
  if (step.text !== undefined && step.text === target) {
    return true;
  }
  return false;
}

function browserClaimWasExecuted(normalized: string, browserSteps: ExecutedBrowserStep[]): boolean {
  const match = BROWSER_CLAIM_PARSE_PATTERN.exec(normalized);
  if (!match) return false;
  const [, action, target] = match;
  return browserSteps.some((step) => step.action === action && browserClaimMatchesStep(target, step));
}

function commandWasExecuted(claimed: string, executed: ExecutedEvidence): boolean {
  const normalized = normalizeCommand(claimed);
  if (!normalized) return false;
  if (/^EpisodicRecall(?:\s|$)/i.test(normalized)) {
    return executed.recalled && !SHELL_OPERATOR_PATTERN.test(normalized);
  }
  if (BROWSER_CLAIM_PREFIX_PATTERN.test(normalized)) {
    return browserClaimWasExecuted(normalized, executed.browserSteps);
  }
  return bashCommandWasExecuted(normalized, executed.bashCommands);
}

function collectChangedRepositoryEvidence(ctx: RuntimeContext): EvidenceRef[] {
  if (!ctx.workspaceScope) return [];
  return ctx.workspaceScope.roots.flatMap((root) => {
    try {
      const repositoryRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: root.path,
        encoding: 'utf8',
        timeout: 2_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (canonicalizeWorkspacePath(repositoryRoot) !== canonicalizeWorkspacePath(root.path)) return [];
      const status = execFileSync('git', ['status', '--porcelain'], {
        cwd: root.path,
        encoding: 'utf8',
        timeout: 2_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (!status) return [];
      const head = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: root.path,
        encoding: 'utf8',
        timeout: 2_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return [makeEvidenceRef({
        kind: 'diff',
        ref: `source:${root.sourceId} repo:${repositoryRoot} head:${head}`,
        source: 'goal-evidence-gate',
        digest: head,
        state: 'read',
      })];
    } catch {
      return [];
    }
  });
}

// Keep likely file names and explicit paths even when quoted. Only the loose
// slash heuristic needs to distinguish a requested literal reply from an output.
const FILE_NAME_MENTION = /[\p{L}\p{N}_-]\.[\p{L}][\p{L}\p{N}_-]*|(?:^|[\s`"'「『“‘])\.[a-z_][\w-]*/iu;
// Initials (U.S.A., J.K.) and a few fixed forms contain dots but name no file. A
// lone pair such as `a.c` or `X.R` stays a file name, and so does any of these
// shapes with an extension, a path around it, or a save verb pointing at it.
const DOTTED_ABBREVIATION = /(?<![\w./\\~-])(?:(?:\p{Lu}\.){2,}\p{Lu}?|[ap]\.m\.|(?:e\.g|i\.e|Ph\.D)\.?)(?!\.?[\w/\\-])/gu;
const SAVE_TARGET_INTRO = /(?:(?:保存|另存|导出|存)(?:为|到|成|入|进|至)|写(?:入|到|进)|输出(?:到|至)|\b(?:save|store|export)\b[^.\n]*\b(?:to|as|in|into)|\bwrite (?:(?:it|this|that|them|the \w+) )?(?:to|into))\s*[`"'「『“‘]?$/iu;
const EXPLICIT_LOCAL_PATH = /(?:^|[\s`"'「『“‘])(?:\.\.?[/\\]|\\\\)[\p{L}\p{N}_.-]/iu;
const SLASH_PATH_MENTION = /[\p{L}\p{N}_.~-][/\\][\p{L}\p{N}_.-]/u;
const STANDALONE_SLASH_DATE = /(?<![a-z\d_./\\~-])(?:\d{4}\/)?(?:(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])\/(?:0?[1-9]|1[0-2]))(?:\/\d{4})?(?![a-z\d_/\\~-]|\.[\p{L}\p{N}_])/giu;
const ANSWER_OPTIONS = /(?<![a-z\d_./\\~-])(?:yes\/no|true\/false|是\/否|对\/错)(?![a-z\d_/\\~-]|\.[\p{L}\p{N}_])/giu;
const QUOTED_TEXT = /「[^」\n]+」|『[^』\n]+』|“[^”\n]+”|‘[^’\n]+’|"[^"\n]+"|`[^`\n]+`/gu;
const LITERAL_REPLY_INTRO = /(?:回复|答复|回答)(?:中|里|正文)?\s*(?:(?:应当?|必须)?(?:出现|包含)|为)?\s*(?:短语|原文|内容)?\s*[:：]?\s*$|\b(?:reply|respond|answer)(?: in (?:this |the )?chat)?(?: (?:with|must contain|should contain))?(?: (?:the )?(?:exact )?(?:phrase|text))?\s*:?\s*$/iu;

// `□` stands for the quote under test: “answer with □”, “pick one of □”.
const QUOTE_OFFERS_OPTIONS = /[从用以]\s*□\s*(?:来?(?:回答|作答|回复|答复)|[里中]\s*任?[选挑])|\b(?:choose|pick|select)(?: one)? (?:from|of|between) □/iu;
// A question or a pick-one request turns a quote such as “yes/no” into options.
const ASKS_OR_OFFERS_CHOICE = /[?？]|吗|是不是|是否|判断|[选挑]|回答|□\s*(?:或|还是|、|\/|or\b)\s*□|\b(?:answer|choose|pick|select|whether|which|either|one of)\b/iu;

/** Texts the goal asks to have repeated as they are; empty when it asks a question. */
function quotedRepliesRequested(goal: string): string[] {
  if (ASKS_OR_OFFERS_CHOICE.test(goal.replace(QUOTED_TEXT, '□'))) return [];
  return [...goal.matchAll(QUOTED_TEXT)]
    .filter(({ index }) => LITERAL_REPLY_INTRO.test(goal.slice(0, index)))
    .map(([quoted]) => quoted.slice(1, -1));
}

function withoutPlainWords(text: string, words: RegExp): string {
  return text.replace(words, (word: string, start: number) =>
    SAVE_TARGET_INTRO.test(text.slice(0, start)) ? word : ' ');
}

function goalMayRequireFile(text: string): boolean {
  const analysis = analyzeRequestedOutputs(text);
  if (analysis.hasNewOutputObligation || analysis.allFiles.length > 0
    || extractRawExternalPathTokens(text).length > 0 || FILE_NAME_MENTION.test(withoutPlainWords(text, DOTTED_ABBREVIATION))
    || EXPLICIT_LOCAL_PATH.test(text)) return true;

  const candidate = withoutPlainWords(text.replace(STANDALONE_SLASH_DATE, ' '), ANSWER_OPTIONS);
  // Opt out of the ambiguous slash check only when a quote is explicitly the
  // requested reply or its options. A path quoted after `save to` is still a path.
  const unquotedRequest = candidate.replace(QUOTED_TEXT, (quoted: string, start: number) => {
    const before = candidate.slice(0, start);
    return LITERAL_REPLY_INTRO.test(before)
      || QUOTE_OFFERS_OPTIONS.test(`${before}□${candidate.slice(start + quoted.length)}`) ? ' ' : quoted;
  });
  return SLASH_PATH_MENTION.test(unquotedRequest);
}

/**
 * 闸0 主入口。核验三类证据（有什么核什么，全部命中才 pass）：
 * 1. 模型自报 deliverables → 逐个 fs 核验文件存在
 * 2. 模型自报 commands → 逐条与会话内成功的命令、浏览器步骤或会话检索匹配
 * 3. declare_deliverables 事先声明的 finalArtifacts（若有）→ 同样核验存在
 * 三类全空且没有可交给后续核验的回复或命令 → 打回。
 */
export function runGoalEvidenceGate(
  ctx: RuntimeContext,
  completionCall: ToolCall,
  visibleTurnText?: string,
): GoalEvidenceGateResult {
  const claimed = parseClaimedEvidence(completionCall);
  const declaredArtifacts = ctx.artifact.declaredDeliverables?.finalArtifacts ?? [];
  const evidenceRefs: EvidenceRef[] = [];
  const problems: string[] = [];
  const unmatchedCommands: string[] = [];

  const filesToVerify = [...new Set([...claimed.deliverables, ...declaredArtifacts])];
  for (const filePath of filesToVerify) {
    try {
      const { evidence } = readbackFileEvidence(filePath, ctx.workingDirectory || process.cwd(), 'goal-evidence-gate');
      // 记录式：文档断言问题不再当作打回理由（否则模型会被反复打回到预算耗尽），
      // 产物的存在性证据照常收下。留痕由 turnTrace 的 evidence_boundary 事件负责。
      if (!evidenceRefs.some((ref) => ref.ref === evidence.ref)) evidenceRefs.push(evidence);
    } catch {
      // 打回理由要带解析后的绝对路径：模型写错相对路径时，只报它自己写的那串没法自纠。
      const absolutePath = isAbsolute(filePath) ? filePath : resolve(ctx.workingDirectory || process.cwd(), filePath);
      problems.push(formatMissingFileProblem({
        isClaimedDeliverable: claimed.deliverables.includes(filePath),
        filePath,
        absolutePath,
      }));
    }
  }

  if (claimed.commands.length > 0) {
    const executed = collectExecutedCommands(ctx);
    for (const command of claimed.commands) {
      if (commandWasExecuted(command, executed)) {
        evidenceRefs.push(makeEvidenceRef({
          kind: 'tool',
          ref: normalizeCommand(command),
          source: 'goal-evidence-gate',
          state: 'read',
        }));
      } else {
        unmatchedCommands.push(command);
        problems.push(GOAL_EVIDENCE_MISSING_ACTION_PROBLEM);
      }
    }
  }
  evidenceRefs.push(...collectChangedRepositoryEvidence(ctx));

  const nothingClaimed = filesToVerify.length === 0 && claimed.commands.length === 0;
  if (nothingClaimed) {
    // 有确定性 verifyCommand 的 goal：闸1 会真验，不为"没自报"多烧两轮打回。
    // 无验证命令时，只有真实可见的回复可以作为软评审依据。
    if (ctx.goalMode?.getVerifyCommand()) {
      return {
        verdict: 'pass',
        reason: GOAL_EVIDENCE_DEFERRED_REASON,
        evidenceRefs,
      };
    }
    const goal = ctx.goalMode;
    const previousReplies = goal?.getReplyEvidence();
    const condition = goal?.getReviewCondition();
    if (goal && condition && previousReplies && !ctx.artifact.declaredDeliverables
      && (previousReplies.length > 0 || visibleTurnText)
      && !goalMayRequireFile(goal.getGoal()) && !goalMayRequireFile(condition)) {
      return {
        verdict: 'pass',
        reason: GOAL_EVIDENCE_VISIBLE_REPLY_REASON,
        evidenceRefs,
        visibleReply: [...new Set([...previousReplies, ...(visibleTurnText ? [visibleTurnText] : [])])],
        quotedReplies: quotedRepliesRequested(goal.getGoal()),
      };
    }
    problems.push(GOAL_EVIDENCE_NOTHING_CLAIMED_PROBLEM);
  }

  if (problems.length === 0) {
    // 工作区卫生（final artifact contract 附带查验）：声明外的散落写入只记录
    // 不打回——首版警告级，避免误伤合法的辅助文件；污染趋势看 trace 决定是否升级。
    let strayFiles: string[] = [];
    if (ctx.artifact.declaredDeliverables) {
      const hygiene = evaluateWorkspaceHygiene({
        declared: ctx.artifact.declaredDeliverables,
        writtenFiles: collectWrittenFiles(ctx),
        workingDirectory: ctx.workingDirectory || process.cwd(),
      });
      if (!hygiene.clean) {
        strayFiles = hygiene.strayFiles;
      }
    }
    return {
      verdict: 'pass',
      reason: formatVerifiedEvidenceReason(evidenceRefs.length, strayFiles),
      evidenceRefs,
    };
  }

  const bounces = ctx.goalEvidenceState.bounces + 1;
  if (bounces > GOAL_MODE.EVIDENCE_GATE_MAX_BOUNCES) {
    // 打回预算用尽：放行进闸1/闸2（系统侧验证仍在），但把缺口记录在案。
    return {
      verdict: 'exhausted_release',
      reason: formatExhaustedEvidenceReason(GOAL_MODE.EVIDENCE_GATE_MAX_BOUNCES, problems.length),
      evidenceRefs,
    };
  }
  ctx.goalEvidenceState.bounces = bounces;

  const feedback = [
    '<goal-evidence-gate-failed>',
    `完成申请被闸0（公开证据核验）打回（第 ${bounces}/${GOAL_MODE.EVIDENCE_GATE_MAX_BOUNCES} 次机会）：`,
    ...problems.map((problem, index) => `${index + 1}. ${problem}`),
    ...(unmatchedCommands.length > 0
      ? [`未匹配的自报记录：${unmatchedCommands.map((cmd) => `\`${cmd}\``).join('、')}`]
      : []),
    '要通过闸0：重新调用 attempt_completion，按任务实际做过的事如实填写公开证据——若有落盘产物则在 evidence.deliverables 列出真实路径，若执行过命令、浏览器操作或会话检索则在 evidence.commands 列出本会话已成功的步骤；任务本身不需要写文件或跑命令时，不要为了凑证据额外写文件或执行命令。',
    '成功检索过会话原文时，可在 evidence.commands 填写单独一条 `EpisodicRecall`，即使没有匹配结果也无需重查。',
    '成功的浏览器步骤本身即可作为证据填入 evidence.commands：每条只写单次成功调用，例如 `Browser navigate <url>`、`Browser type <text>` 或不含目标参数的 `Browser click`、`Browser get_content`（若带目标参数，须与该次调用实际传入的 url / selector / text 一致，不要把多步拼在一行，也无需重跑浏览器）。',
    '</goal-evidence-gate-failed>',
  ].join('\n');

  return {
    verdict: 'bounce',
    reason: problems[0] ?? GOAL_EVIDENCE_INSUFFICIENT_FALLBACK_REASON,
    feedback,
    evidenceRefs,
  };
}
