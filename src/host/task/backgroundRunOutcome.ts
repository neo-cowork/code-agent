// ============================================================================
// 后台助手的结构化结局（N-FIX-DELEGATE-FAIL-CARD-RAW-DETAILS-AND-DONE-STATUS）
// 助手最终回复的第一行是一条 JSON 标记：status = done | partial | failed，可带一句 reason。
// host 在读最终回复的地方解析并剥掉它：标记绝不进用户可见文字，也不进给父模型的任务结果。
// 没有标记 = 不下结论，沿用原判决；绝不因为「没写标记」默认成完成，也不从措辞里猜。
// ============================================================================

import { homedir } from 'node:os';
import { basename, resolve, sep } from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import { HostReasonCode } from '../../shared/contract/permission';
import {
  DECLINED_COMMAND_RECEIPT, DECLINED_FILE_REASON, DECLINED_FILE_RECEIPT, OTHER_ACTION_RECEIPT, OTHER_STEP_ORDER, OTHER_STEP_RECEIPT,
  READ_FILE_RECEIPT, SAVED_FILE_RECEIPT, SESSION_TASK_UNVERIFIED_REPORT_LEAD, SKIPPED_FILE_RECEIPT,
} from '../../shared/i18n/sessionTaskClosingCopy';
import type { TaskOutcome } from '../../shared/contract/backgroundTask';
import { stripCardToolCallMarkup } from '../../shared/modelMarkupStrip';
import { matchRawExecutionDetails } from '../../shared/replyEgressLeakDetect';
import {
  formatSessionTaskDeliveryFailure,
  formatSessionTaskOutcomeNotDone,
  formatSessionTaskUserDenied,
  pickSafeOutcomeReason,
  sessionTaskDeliveryFailureCode,
  type SessionTaskDeliveryFailure,
  type SessionTaskResultStatusWordLocale,
} from '../../shared/constants/sessionCommandCenter';
import { isPlanningBookkeepingToolName } from '../../shared/utils/planningToolNames';
import { toolUserLabel } from '../../shared/utils/toolUserLabel';
import { withAutomationPromptTimeoutHint } from '../../shared/i18n/sessionTaskSlot';
import { BROWSER_TAKEOVER_TASK_COPY } from '../../shared/i18n/browserTakeoverTask';
import { resolveBrowserTakeoverTaskHandoff } from '../services/commandCenter/browserTakeoverTaskHandoff';
import { getToolResolver } from '../tools/dispatch/toolResolver';
import { processSchema } from '../tools/modules/shell/process.schema';
import { taskOutputSchema } from '../tools/modules/shell/taskOutput.schema';
import { isBashToolName } from '../tools/toolNames';
import { CUA_HAND_BACK_REMAINING_WORK, formatCuaSensitiveStepReport } from '../../shared/constants/cuaSensitiveStep';
import { parseCuaToolName } from '../permissions/cuaAppTarget';
import { describeFailedCommand, describeMailSendBlocked, getTaskDeliveryFailure } from './taskDeliveryVerdict';
import {
  removeTaskOutcomeMarkerTokens,
  stripTaskOutcomeMarker,
  TASK_OUTCOME_MARKER as OUTCOME_MARKER,
} from './taskOutcomeMarkerStrip';

export function auxiliaryRunSystemContext(locale: SessionTaskResultStatusWordLocale): string {
  return [
    '你已经在一个独立的后台任务里，必须亲自执行这件任务。',
    '禁止调用、搜索或建议 Task、TaskManager、spawn_agent、AgentSpawn、delegate_task、steer_task、cancel_task、task_status 等任务拆分或指挥台工具；上层已经完成任务拆分。',
    'AskUserQuestion 是已经加载的核心工具。用户要求它时，第一步直接调用；不得先用 ToolSearch 查它或任何任务拆分工具，也不要把工具名或 JSON 当文字输出。',
    `收尾要求：你最后一条回复的第一行必须是结局标记 ${OUTCOME_MARKER}{"status":"done|partial|failed","reason":"一句大白话原因"}，下一行起才是写给用户的说明。`,
    'status：done = 交代的事全部做成；partial = 只做成一部分；failed = 没做成（文件不存在、命令失败、缺权限等）。reason 不含命令、路径、错误码。写完回复不等于任务完成，没做成就如实写 failed。',
    '只有出现交回给用户的步骤时才适用：用户已亲手完成的步骤算已完成。你没有派发该动作，不得重做或建议重做。宿主会另写交回回执。把你做成的其他事项与读到的结果写进结局 JSON 的 "otherWork":"给用户看的说明"，不提已交回的动作。若另有未完成工作，写 "remainingWork":true，并在 reason 只说哪项没完成。',
    locale === 'en'
      ? 'Write the reason and the note to the user in English.'
      : '结局标记里的 reason 和写给用户的说明都用中文。',
  ].join('\n');
}

import { extractTaskOutcome } from './taskOutcomeMarkerStrip';
import { claimsDoneWithoutAction } from './noActionClaim';
import { resolveRunTerminalConclusion } from './runTerminalConclusion';

export { stripTaskOutcomeMarker };

const SENSITIVE_REPORT_TOPICS = {
  payment: /付款|支付|扣款|付了|下单|订单已提交|\b(?:pay(?:ment|ing)?|paid|charged|(?:place[ds]?|submit(?:ted)?|confirm(?:ed)?)\s+(?:the\s+|your\s+|\d+\s+)?(?:test\s+)?orders?)\b/iu,
  password: /密码|口令|\b(?:password|passphrase|passcode)\b/iu,
  verification_code: /验证码|动态码|\b(?:verification code|security code|otp|2fa)\b/iu,
  generic: /敏感步骤|\bsensitive step\b/iu,
};
const UNSAFE_HAND_BACK_REPORT = /再(?:点|试|做|执行)|重试|重复|确认点中|\b(?:retry|repeat|try again|(?:click|press|tap|submit) (?:it|again)|(?:clicked|pressed|tapped) (?:it|once|there)|click landed)\b/iu;
const INTERNAL_CUA_REPORT = /元素编号|界面快照|坐标定位|控件树|终端命令|\b(?:AXPress|AXButton|element_index|element (?:index|number)|cua-driver|desktop accessibility|coordinates?|terminal commands?)\b/iu;

function cleanIndependentReport(text: string | undefined, isSensitive: (text: string) => boolean): string {
  return stripCardToolCallMarkup(removeTaskOutcomeMarkerTokens(text ?? ''))
    .split(/\n+|(?<=[。！？])|(?<=[.!?])\s+/u)
    .map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line) && !isSensitive(line)
      && !UNSAFE_HAND_BACK_REPORT.test(line) && !INTERNAL_CUA_REPORT.test(line)
      && !matchRawExecutionDetails(line).length)
    .join('\n');
}

function resolveSensitiveStepReport(messages: readonly Message[], locale: SessionTaskResultStatusWordLocale) {
  const seen = new Set<string>();
  const lines: string[] = [];
  const clickCalls = new Set<string>();
  const clickedLabels = new Set<string>();
  const sensitiveLabels = new Set<string>();
  const sensitiveTopics = new Set<RegExp>();
  let onlyCompletedHandbacks = true;
  let hasIndependentWork = false;
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      const name = parseCuaToolName(call.name);
      if (name === 'click') clickCalls.add(call.id);
      if (!name && call.name !== 'ToolSearch') hasIndependentWork = true;
    }
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      if (!result.success) hasIndependentWork = true;
      const { code, outcome, executionStarted, sensitiveStepKind } = result.metadata ?? {};
      if (clickCalls.has(result.toolCallId) && result.success && code !== 'SENSITIVE_STEP_HANDBACK') {
        const button = result.output?.match(/^✅ Performed AXPress on \[\d+\] AXButton "([^"\r\n]{1,100})"\.$/u)?.[1];
        if (button) clickedLabels.add(button);
      }
      if (!result.success || code !== 'SENSITIVE_STEP_HANDBACK' || executionStarted !== false
        || (outcome !== 'done_by_user' && outcome !== 'skipped') || seen.has(result.toolCallId)) continue;
      seen.add(result.toolCallId);
      onlyCompletedHandbacks &&= outcome === 'done_by_user';
      const label = result.output?.match(/^SENSITIVE_STEP_[A-Z_]+ — I did NOT perform this step\. The user (?:completed|chose to skip) "([^"\r\n]+)" \(/u)?.[1];
      if (label) sensitiveLabels.add(label.toLowerCase());
      const topic = sensitiveStepKind === 'payment' || sensitiveStepKind === 'password' || sensitiveStepKind === 'verification_code'
        ? sensitiveStepKind : 'generic';
      sensitiveTopics.add(SENSITIVE_REPORT_TOPICS[topic]);
      lines.push(formatCuaSensitiveStepReport(locale, sensitiveStepKind, outcome));
    }
  }
  if (!lines.length) return undefined;
  const isSensitive = (text: string) => [...sensitiveTopics].some((topic) => topic.test(text))
    || [...sensitiveLabels].some((label) => text.toLowerCase().includes(label));
  return {
    receipt: lines.join('\n\n'),
    clickedLabels: [...clickedLabels].filter((label) => cleanIndependentReport(label, isSensitive) === label),
    isSensitive,
    onlyCompletedHandbacks,
    canSettleAsCompleted: onlyCompletedHandbacks && !hasIndependentWork,
  };
}

/** A partial report whose reason only names a step the user has already completed leaves nothing unfinished. */
export function leavesOnlyHandedBackSteps(
  messages: readonly Message[],
  outcome: TaskOutcome | undefined,
  handback = resolveSensitiveStepReport(messages, 'en'),
): boolean {
  return Boolean(handback?.canSettleAsCompleted && outcome?.status === 'partial' && outcome.reason && handback.isSensitive(outcome.reason));
}

type BackgroundRunTerminal = (
  | { type: 'task_cancelled'; data: { detail: string; conclusion?: string } }
  | { type: 'task_waiting_for_user'; data: { detail: string; serviceKey: string } }
  | { type: 'task_error'; data: { error: string; rawDetail?: string; outcome?: TaskOutcome; verdict?: SessionTaskDeliveryFailure } }
  | { type: 'task_completed'; data: { conclusion?: string; outcome?: TaskOutcome } }
) & { data: { sensitiveStepReport?: string; desktopVerification?: 'unverified' } };

function hasActiveAutomationPromptFailure(messages: readonly Message[]): boolean {
  const callsById = new Map<string, string>();
  const children = new Map<string, { launchOrder: number; promptFailure?: boolean }>();
  const resolver = getToolResolver();
  let order = 0;
  let latestForegroundWork = 0;
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) callsById.set(call.id, call.name);
    for (const result of message.toolResults ?? []) {
      order += 1;
      const toolName = callsById.get(result.toolCallId);
      if (!toolName) continue;
      const { taskId, status, background, automationPromptLikely, code } = result.metadata ?? {};

      if (toolName === processSchema.name || toolName === taskOutputSchema.name) {
        const child = typeof taskId === 'string' ? children.get(taskId) : undefined;
        if (result.success && child) {
          if (status === 'failed') child.promptFailure = automationPromptLikely === true;
          if (status === 'completed' || status === 'cancelled') child.promptFailure = undefined;
        }
        continue;
      }

      if (isBashToolName(toolName)) {
        if (result.success && background === true && typeof taskId === 'string') {
          children.set(taskId, { launchOrder: order });
          continue;
        }
        if (code === 'COMMAND_FAILED') latestForegroundWork = order;
      }
      const permissionLevel = resolver.getDefinition(toolName)?.permissionLevel;
      if (result.success && (permissionLevel === 'write' || permissionLevel === 'execute')) latestForegroundWork = order;
    }
  }

  // An observation updates only its own child. Choose the newest failed launch
  // after foreground work, even when the worker rereads an older child's output.
  let promptFailure = false;
  for (const { launchOrder, promptFailure: failedWithPrompt } of children.values()) {
    if (failedWithPrompt !== undefined && launchOrder > latestForegroundWork) promptFailure = failedWithPrompt;
  }
  return promptFailure;
}

const hostReasonCode = (result: ToolResult) => (result.metadata?.hostReason as { code?: unknown } | undefined)?.code;

/** The user turned this exact call down on its approval card, so it never started. */
function declinedBeforeExecution(result: ToolResult): boolean {
  return !result.success && result.metadata?.executionStarted === false
    && result.metadata.denialSource === 'user' && hostReasonCode(result) === HostReasonCode.PermissionDeniedByUser;
}

/** The file a call would change, from the tool's own declaration. Reads, commands, searches and other actions have none. */
function changedFile(call: ToolCall): { path: string; kind: 'write' | 'edit' } | undefined {
  const definition = getToolResolver().getDefinition(call.name);
  if (definition?.permissionLevel !== 'write') return undefined;
  const file = (parameter: string, kind: 'write' | 'edit') => {
    const path = call.arguments?.[parameter];
    return typeof path === 'string' && path.trim() ? { path: path.trim(), kind } : undefined;
  };
  if (definition.emission?.kind === 'external_file_write') return file(definition.emission.targetParameter, 'write');
  for (const target of definition.pathAuthority ?? []) {
    if (target.kind !== 'path') continue;
    if (target.whenParameter && !target.whenValues?.includes(String(call.arguments?.[target.whenParameter]))) continue;
    // Edit declares no mutation. Any other tool without one only refers to a file, such as adding it to the library.
    const mutation = target.mutation ?? (call.name === 'Edit' ? 'edit' : undefined);
    if (mutation) return file(target.pathParameter, mutation === 'edit' ? 'edit' : 'write');
  }
  return undefined;
}

/** Shortest names that tell the files apart, starting from the plain file name. The home folder shows as ~. */
function fileNames(targets: readonly string[]): (target: string) => string {
  const home = homedir();
  const parts = (target: string) => (target.startsWith(home + sep) ? `~${target.slice(home.length)}` : target).split(/[\\/]/).filter(Boolean);
  return (target) => {
    const own = parts(target);
    const tail = (from: string[], depth: number) => from.slice(-depth).join('/');
    const others = targets.filter((other) => other !== target).map(parts);
    let depth = 1;
    while (depth < own.length && others.some((other) => tail(other, depth) === tail(own, depth))) depth += 1;
    const shown = tail(own, depth);
    return (depth === 1 || shown.startsWith('~') ? shown : `…/${shown}`).replace(/\s+/g, ' ');
  };
}

/** What the receipts settled about one file. */
type FileClaim = `${'done' | 'declined' | 'failed'} ${'write' | 'read'}`;

/** A step that failed or was declined, other than the declined file step itself. */
interface OtherStep { tool: string; outcome: 'failed' | 'declined'; kind: (typeof OTHER_STEP_ORDER)[number][1]; target?: string }

// Which step a sentence of the helper speaks of. These words only decide what has to match a receipt; they never set a result.
const CLAIM_WORDS = {
  declined: /declin|den(?:y|ied)|refus|reject|\ballow|permi(?:t|ssion)|approv|authori[sz]|forbid|\bblock|\bcancel|\bskipp|拒|允许|许可|批准|同意|授权|权限|阻止|取消|跳过/iu,
  failed: /\b(?:not?|never|cannot|unable|without|full(?! \w)|down|missing|offline|expired|limit|out of)\b|n[’']t\b|fail|error|unavailable|timed? ?out|dropped|lost|没|未(?!来)|不(?!错)|失败|错误|异常|缺|满(?![足意])|超时|断开|过期/iu,
  read: /\bread(?:s|ing|able)?\b|\bunread|\bopen|\baccess|\bview|\blook|\bload(?:ed|ing)? (?:it|the|this|that)\b|读|打开|查看|访问/iu,
  write: /\bsav(?:e|ing)|\bwr(?:it|ote)|\bcreat|\bedit|\bupdat|\bappend|\bchang|\bmodif|\bstor|\bexport|\bgenerat|写|保存|存好|存到|存入|创建|生成|修改|编辑|更新|导出/iu,
  // Files the sentence does not name, or a claim about the whole task.
  unnamed: /\bfiles?\b|\bdocuments?\b|\breports?\b|\bsummar|\bboth\b|\beverything\b|\bready\b|\bdone\b|\bfinish|\bcomplet|\bsucce|文件|文档|报告|周报|摘要|都|全部|两份|完成|做完|成功|nothing went wrong|\b(?:no|any) (?:error|problem|issue)|没有?(?:出现|发生|遇到)?(?:任何)?(?:错误|问题|异常)|[^\s/]\.(?!(?:com|cn|org|net|io)\b)[a-z]\w{1,4}\b/iu,
  online: /\b(?:web|site|website|page|server|network|internet|connection)\b|网|页面|服务器/iu,
};

// A line of the checklist the run appends to the last message (stoppedFileSummary): a file and its state, no explanation.
const CHECKLIST_LINE = /^- (?:.+ · [^·]+|\[[^\]]+\]\(!open:.+\))$/u;

const sentencesOf = (line: string) => line.split(/(?<=[。！？])|(?<=[.!?]\s)/u).filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));

/**
 * Whether a sentence of the helper agrees with the receipts of every file it names. Undefined when it speaks of no file,
 * no reading or saving and no refusal: no receipt can answer it.
 */
function agreesWithReceipts(sentence: string, claims: ReadonlyMap<string, ReadonlyArray<ReadonlySet<FileClaim>>>): boolean | undefined {
  const named: Array<ReadonlySet<FileClaim>> = [];
  let rest = sentence;
  // Longest first, so that a name inside a longer name is not taken for a second file.
  for (const [file, settled] of [...claims].sort(([a], [b]) => b.length - a.length)) {
    const without = rest.replace(new RegExp(`(?<![\\w.-])${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'gu'), ' ');
    if (without !== rest) named.push(...settled);
    rest = without;
  }
  if (CLAIM_WORDS.unnamed.test(rest)) return false;
  const outcome = CLAIM_WORDS.declined.test(rest) ? 'declined' : CLAIM_WORDS.failed.test(rest) ? 'failed' : 'done';
  const verbs = (['write', 'read'] as const).filter((verb) => CLAIM_WORDS[verb].test(rest));
  if (!named.length) return outcome === 'declined' || verbs.length ? false : undefined;
  // "c.md does not exist" says enough without a verb. "a.md is ready" does not.
  const meant = verbs.length ? verbs : outcome === 'done' ? [] : (['write', 'read'] as const);
  return verbs.length < 2 && named.every((settled) => meant.some((verb) => settled.has(`${outcome} ${verb}`)));
}

/**
 * What the tool receipts show, matched by call id, once the user declined a file step. The helper's own words may say that
 * everything was saved or that a read was declined, so no sentence of it is passed on against a receipt. It is used only to
 * explain another failure, and what it leaves open is named from the receipts. A file saved after all is not declined,
 * however its path was written.
 */
function declinedFileFacts(
  messages: readonly Message[],
  workingDirectory: string | undefined,
  locale: SessionTaskResultStatusWordLocale,
): {
  declined: string; reason: string; read?: string; done?: string; otherFailure: boolean;
  /** The sentences of the helper's account that no receipt contradicts. With causesOnly, those that say what went wrong. */
  account: (text: string | undefined, causesOnly: boolean) => string;
  /** The other failed or declined steps that the text shown to the user does not cover. */
  unexplained: (shown?: string, alreadyTold?: (tool: string) => boolean) => string;
} | undefined {
  const calls = new Map<string, ToolCall>();
  const declined = new Map<string, 'write' | 'edit'>();
  const saved = new Set<string>();
  const read = new Set<string>();
  const actions = new Set<string>();
  const skipped = new Set<string>();
  let others: OtherStep[] = [];
  const absolute = (path: string) => resolve(workingDirectory ?? '', path.trim().replace(/^~(?=\/|$)/, homedir()));
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) calls.set(call.id, call);
    for (const result of message.toolResults ?? []) {
      const call = calls.get(result.toolCallId);
      if (!call || isPlanningBookkeepingToolName(call.name)) continue;
      const file = changedFile(call);
      const target = file && absolute(file.path);
      const permissionLevel = getToolResolver().getDefinition(call.name)?.permissionLevel;
      const source = permissionLevel === 'read' ? call.arguments?.file_path : undefined;
      const readTarget = typeof source === 'string' && source.trim() ? absolute(source) : undefined;
      if (file && target && declinedBeforeExecution(result)) {
        declined.set(target, file.kind);
        continue;
      }
      if (!result.success) {
        // A step the host skipped never ran. After a decline it is part of that decline, not another failure.
        const hostSkipped = result.metadata?.skipped === true || hostReasonCode(result) === HostReasonCode.PermissionSkippedAfterUserDenial;
        if (!hostSkipped) {
          others.push({
            tool: call.name, outcome: declinedBeforeExecution(result) ? 'declined' : 'failed', target: target ?? readTarget,
            // A file that was saved before is still there: only the later change to it failed.
            kind: file && target ? (saved.has(target) ? 'edit' : file.kind) : readTarget ? 'read' : 'action',
          });
        } else if (target) skipped.add(target);
        continue;
      }
      // A retry puts a failure right: the same file for a write or a declined read, any later success of the same tool for the rest.
      others = others.filter((step) => (target || (step.outcome === 'declined' && step.target)
        ? step.target !== (target ?? readTarget) : step.tool !== call.name));
      if (target) {
        saved.add(target);
        declined.delete(target);
        skipped.delete(target);
      } else if (readTarget) read.add(readTarget);
      // Folder access delivers nothing by itself.
      else if (permissionLevel === 'write' && call.name !== 'request_directory') actions.add(toolUserLabel(call.name, locale));
    }
  }
  if (!declined.size) return undefined;
  // The decline is what counts for that file, not an earlier attempt on it or a look at whether it exists.
  others = others.filter((step) => step.outcome === 'declined' || !step.target || !declined.has(step.target));
  const targets = [...new Set([...saved, ...declined.keys(), ...skipped, ...read, ...others.flatMap((step) => step.target ?? [])])];
  const name = fileNames(targets);
  const claims = new Map<string, Array<ReadonlySet<FileClaim>>>();
  for (const target of targets) {
    const settled = new Set<FileClaim>([
      ...(saved.has(target) ? ['done write'] as const : []), ...(read.has(target) ? ['done read'] as const : []),
      ...(declined.has(target) ? ['declined write'] as const : []),
      ...others.filter((step) => step.target === target).map((step): FileClaim => `${step.outcome} ${step.kind === 'read' ? 'read' : 'write'}`),
    ]);
    claims.set(basename(target), [...(claims.get(basename(target)) ?? []), settled]);
  }
  const gap = locale === 'zh' ? '' : ' ';
  const onlyRead = [...read].filter((target) => !saved.has(target));
  const onlySkipped = [...skipped].filter((target) => !declined.has(target));
  const done = [
    saved.size ? SAVED_FILE_RECEIPT[locale]([...saved].map(name)) : '',
    actions.size ? OTHER_ACTION_RECEIPT[locale]([...actions]) : '',
  ].filter(Boolean).join(gap);
  const sentences = (copy: typeof DECLINED_FILE_RECEIPT | typeof DECLINED_FILE_REASON) => (['write', 'edit'] as const).flatMap((kind) => {
    const files = [...declined].filter(([, declinedKind]) => declinedKind === kind).map(([target]) => name(target));
    return files.length ? [copy[locale](kind, files)] : [];
  });
  const receiptsFor = (steps: readonly OtherStep[]) => OTHER_STEP_ORDER.flatMap(([outcome, kind]) => {
    const names = steps.filter((step) => step.outcome === outcome && step.kind === kind)
      .map((step) => (step.target ? name(step.target) : toolUserLabel(step.tool, locale)));
    return names.length ? [OTHER_STEP_RECEIPT[locale](outcome, kind, [...new Set(names)])] : [];
  });
  return {
    declined: [...sentences(DECLINED_FILE_RECEIPT), ...(onlySkipped.length ? [SKIPPED_FILE_RECEIPT[locale](onlySkipped.map(name))] : [])].join(gap),
    reason: [sentences(DECLINED_FILE_REASON).join(locale === 'zh' ? '，' : ', '), ...receiptsFor(others).map((receipt) => receipt.slice(0, -1))]
      .join(locale === 'zh' ? '，' : '; '),
    ...(onlyRead.length ? { read: READ_FILE_RECEIPT[locale](onlyRead.map(name)) } : {}),
    ...(done ? { done } : {}),
    otherFailure: others.length > 0,
    account: (text, causesOnly) => (text ?? '').split('\n').filter((line) => !CHECKLIST_LINE.test(line)).map((line) => sentencesOf(line).filter((sentence) => (
      agreesWithReceipts(sentence, claims) ?? (!causesOnly || (CLAIM_WORDS.failed.test(sentence)
        // A website cannot be why a file was not saved.
        && (!CLAIM_WORDS.online.test(sentence) || others.some((step) => !step.target))))
    )).join('').trim()).filter(Boolean).join('\n'),
    unexplained: (shown = '', alreadyTold = () => false) => {
      // A cause that names no file can only be matched to a step when a single action failed.
      const matched = others.every((step) => !step.target && step.tool === others[0].tool)
        && sentencesOf(shown).some((sentence) => agreesWithReceipts(sentence, claims) === undefined);
      return receiptsFor(others.filter((step) => !alreadyTold(step.tool)
        && (step.target ? !shown.includes(basename(step.target)) : !matched))).join(gap);
    },
  };
}

function allCommandsDeclinedBeforeExecution(messages: readonly Message[]): boolean {
  const pending = new Set<string>();
  let declined = false;
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) {
        if (isBashToolName(call.name)) pending.add(call.id);
      }
    }
    for (const result of message.toolResults ?? []) {
      if (!pending.delete(result.toolCallId)) continue;
      if (!declinedBeforeExecution(result)) return false;
      declined = true;
    }
  }
  return declined && pending.size === 0;
}

/**
 * 模型轮抛错后没有可接受的最终回复。只保留仍活着的浏览器接管；
 * 没有接管时调用方继续按这次抛错收成失败，不能把空回合当成完成。
 */
export function resolveParkedBrowserTakeoverOnRunError(input: {
  messages: readonly Message[];
  artifactCount: number;
  sessionId?: string;
  workingDirectory: string | undefined;
  locale: SessionTaskResultStatusWordLocale;
}): Extract<BackgroundRunTerminal, { type: 'task_waiting_for_user' }> | undefined {
  const terminal = resolveBackgroundRunTerminal({ ...input, finalText: undefined });
  return terminal.type === 'task_waiting_for_user' ? terminal : undefined;
}

/**
 * 后台助手跑完后的终态事件。error / conclusion 是折叠面的那一句；命令行、报错原文、助手自己的说明
 * 放 rawDetail，只在展开详情里出现。宿主已有更具体的判决（等不到批准 / 工具连续出错）时，那句是折叠句，
 * 判决码随 verdict 一起下发：各界面据它取同一句，不被助手自报的通用句盖掉。
 */
export function resolveBackgroundRunTerminal(input: {
  messages: readonly Message[];
  finalText: string | undefined;
  artifactCount: number;
  sessionId?: string;
  workingDirectory: string | undefined;
  locale: SessionTaskResultStatusWordLocale;
}): BackgroundRunTerminal {
  const { messages, locale } = input;
  const reported = extractTaskOutcome(input.finalText);
  const sharedConclusion = resolveRunTerminalConclusion(messages, {
    finalText: input.finalText,
    artifactCount: input.artifactCount,
    requireOutput: false,
    includeOutcome: false,
  });
  // Unfinished work elsewhere does not confirm the desktop change.
  const desktopField = sharedConclusion.desktopVerification ? { desktopVerification: sharedConclusion.desktopVerification } : {};
  const deliveryFailure = getTaskDeliveryFailure(messages, input.artifactCount);
  const serviceKey = resolveBrowserTakeoverTaskHandoff(input.sessionId, messages, deliveryFailure);
  if (serviceKey) return { type: 'task_waiting_for_user', data: { serviceKey, detail: BROWSER_TAKEOVER_TASK_COPY[locale].reason } };
  const handback = resolveSensitiveStepReport(messages, locale);
  // Once the user declined a file step, every use of the helper's account below goes through its receipts first.
  const fileFacts = declinedFileFacts(messages, input.workingDirectory, locale);
  const account = (text: string | undefined) => (handback || fileFacts?.otherFailure ? fileFacts?.account(text, !handback) ?? '' : '');
  const receiptGap = locale === 'zh' ? '' : ' ';
  // Next to a more specific host verdict the receipts go to the details, otherwise into the sentence itself.
  const receipts = (shown?: string) => [fileFacts?.done, fileFacts?.declined, fileFacts?.unexplained(shown)].filter(Boolean).join(receiptGap);
  const parsed = fileFacts ? {
    ...reported, text: account(reported.text), otherWork: account(reported.otherWork),
    outcome: reported.outcome && { ...reported.outcome, reason: account(reported.outcome.reason) || undefined },
  } : reported;
  const independentDetail = handback && cleanIndependentReport(parsed.otherWork ?? parsed.text, handback.isSensitive);
  const unfinishedDetail = handback && parsed.remainingWork && cleanIndependentReport(parsed.outcome?.reason, handback.isSensitive);
  const clickDetails = handback?.clickedLabels
    .filter((label) => !independentDetail?.toLowerCase().includes(label.toLowerCase()))
    .map((label) => locale === 'zh' ? `Neo 已点选「${label}」。` : `Neo selected “${label}”.`);
  const sensitiveStepReport = handback && [handback.receipt, ...(clickDetails ?? []), independentDetail, unfinishedDetail]
    .filter(Boolean).join('\n\n');
  const reportField = sensitiveStepReport ? { sensitiveStepReport } : {};
  // A hand-back receipt proves the user's part only. Keep host failures and
  // independently unfinished work ahead of any correction to the child verdict.
  const outcome: TaskOutcome | undefined = handback
    ? { status: parsed.remainingWork || !handback.onlyCompletedHandbacks ? 'partial'
      : !deliveryFailure && leavesOnlyHandedBackSteps(messages, parsed.outcome, handback) ? 'done'
        : parsed.outcome?.status ?? (deliveryFailure ? 'failed' : 'done') }
    : parsed.outcome;
  // 助手有时把写给用户的说明全塞进结局标记，正文留空：标记一剥就成了「没有留下最终结果」。
  // 做成了就认标记里的说明，再没有就认那句原因；没做成时说明只进详情，不当失败句（自称做成的话会误导）。
  const markerNote = parsed.text ? '' : removeTaskOutcomeMarkerTokens(parsed.otherWork ?? '');
  const text = sensitiveStepReport ?? parsed.text;
  if (!handback && deliveryFailure === 'mail_send_blocked') {
    return { type: 'task_error', data: { ...desktopField, error: describeMailSendBlocked(messages, locale), verdict: deliveryFailure } };
  }
  if (deliveryFailure === 'user_denied') {
    // The host's line comes first, on its own. Only the first line of a note after it is shown.
    const withFileReceipt = (note?: string, alreadyTold?: (tool: string) => boolean) => [
      [fileFacts?.declined, fileFacts?.unexplained(note?.split('\n', 1)[0], alreadyTold), fileFacts?.read].filter(Boolean).join(receiptGap), note,
    ].filter(Boolean).join('\n');
    // Even a failed command can create a file by redirection without producing an artifact.
    if (!sensitiveStepReport && allCommandsDeclinedBeforeExecution(messages)) {
      return {
        type: 'task_cancelled',
        data: { detail: formatSessionTaskUserDenied(locale), conclusion: withFileReceipt(DECLINED_COMMAND_RECEIPT[locale], isBashToolName) },
      };
    }
    // Only forward the worker's wrap-up when its structured marker agrees the task did not finish;
    // unmarked or self-reported "done" prose must not contradict the cancelled card (#3711).
    const declinedConclusion = withFileReceipt(
      !sensitiveStepReport && outcome && outcome.status !== 'done' && text ? text : undefined,
    );
    return {
      type: 'task_cancelled',
      data: { ...reportField, detail: formatSessionTaskUserDenied(locale), ...(declinedConclusion ? { conclusion: declinedConclusion } : {}) },
    };
  }
  const reportedNotDone = outcome && outcome.status !== 'done' ? outcome.status : undefined;
  if (!deliveryFailure && !reportedNotDone && sharedConclusion.status !== 'error') {
    if (fileFacts) {
      // Something was delivered, so the task still completes with it. The helper reported no open step although the
      // user declined one, so the receipts replace its account.
      return { type: 'task_completed', data: { ...reportField, ...desktopField,
        conclusion: [handback?.receipt, fileFacts.done, [fileFacts.declined, fileFacts.unexplained()].filter(Boolean).join(receiptGap)]
          .filter(Boolean).join('\n\n'),
        ...(outcome ? { outcome: { status: outcome.status } } : {}) } };
    }
    // 真机见过命令没跑、整段输出是编的还自称 done（写在正文里、写在标记里都有）。收尾前已退回重做过一次；
    // 按材料写报告这类任务本来就不用动手，所以内容照给、标明没核实。
    const account = text || markerNote || outcome?.reason;
    const conclusion = !handback && account && input.artifactCount === 0 && claimsDoneWithoutAction(messages, input.finalText)
      ? `${SESSION_TASK_UNVERIFIED_REPORT_LEAD[locale]}\n\n${account}` : account;
    return { type: 'task_completed', data: { ...reportField, ...desktopField,
      conclusion: conclusion || undefined, ...(outcome ? { outcome } : {}) } };
  }
  const verdict = sessionTaskDeliveryFailureCode(deliveryFailure);
  const verdictSentence = verdict === 'mail_send_blocked' ? describeMailSendBlocked(messages, locale)
    : verdict ? formatSessionTaskDeliveryFailure(verdict, locale) : undefined;
  if (verdict === 'directory_no_project' && verdictSentence) {
    // Both the card and its details use the verified reason. The worker's prose can
    // suggest project setup that the current client cannot perform.
    return { type: 'task_error', data: { ...desktopField, error: verdictSentence, verdict } };
  }
  if (deliveryFailure === 'command_failed' || reportedNotDone) {
    // An earlier step was delivered, so the task is not cancelled. The declined file still has to be named, and without
    // a reason that agrees with the receipts, they are the reason.
    const shownOutcome = fileFacts && outcome && !outcome.reason && !verdict && !sensitiveStepReport ? { ...outcome, reason: fileFacts.reason } : outcome;
    const command = describeFailedCommand(messages, input.workingDirectory, locale, reportedNotDone !== undefined);
    const rawDetail = [command, verdict && receipts(), outcome?.reason, sensitiveStepReport ? undefined : text || markerNote].filter(Boolean).join('\n\n');
    // A delegated edit may paraphrase away the app name. Preserve the
    // localized tool receipt only if that failure is still the last action.
    const last = messages.findLast(message => message.toolResults?.length)?.toolResults?.at(-1);
    const openSheet = !last?.success && last?.metadata?.code === 'SPREADSHEET_OPEN_IN_APP'
      ? last.userMessage : undefined;
    const reason = reportedNotDone && !sensitiveStepReport && !openSheet ? pickSafeOutcomeReason(outcome?.reason, locale) : undefined;
    const baseError = verdictSentence ?? (sensitiveStepReport
      ? CUA_HAND_BACK_REMAINING_WORK[locale]
      : openSheet ?? formatSessionTaskOutcomeNotDone(locale, reportedNotDone ?? 'failed', reason));
    return {
      type: 'task_error',
      data: {
        // 宿主有更具体的白话判决时沿用它；助手自报 done 的 reason 绝不放进「没做完」句。
        ...reportField,
        ...desktopField,
        error: [withAutomationPromptTimeoutHint(baseError, locale, hasActiveAutomationPromptFailure(messages)),
          verdict ? '' : receipts(reason)].filter(Boolean).join(receiptGap),
        ...(rawDetail ? { rawDetail } : {}),
        ...(shownOutcome ? { outcome: shownOutcome } : {}),
        ...(verdict ? { verdict } : {}),
      },
    };
  }
  const sharedFailureSentence = sharedConclusion.status === 'error'
    ? formatSessionTaskDeliveryFailure(sharedConclusion.detail, locale)
      ?? formatSessionTaskOutcomeNotDone(locale, 'failed')
    : undefined;
  const error = verdictSentence
    ?? (deliveryFailure
      ? (sensitiveStepReport ? CUA_HAND_BACK_REMAINING_WORK[locale] : text || formatSessionTaskOutcomeNotDone(locale, 'failed'))
      : sharedFailureSentence ?? (sensitiveStepReport ? CUA_HAND_BACK_REMAINING_WORK[locale] : formatSessionTaskOutcomeNotDone(locale, 'failed')));
  const verdictDetail = verdict && [receipts(), verdict === 'deliverable_incomplete' ? text : ''].filter(Boolean).join('\n\n');
  return {
    type: 'task_error',
    data: {
      ...reportField,
      ...desktopField,
      error: [error, verdict ? '' : receipts()].filter(Boolean).join(receiptGap),
      ...(verdictDetail ? { rawDetail: verdictDetail } : {}),
      ...(verdict ? { verdict } : {}),
    },
  };
}
