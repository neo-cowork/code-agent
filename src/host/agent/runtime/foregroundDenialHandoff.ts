// Same-turn handoff when the foreground face refuses an execution tool.
// messageProcessor stays a caller: the denial block lives here so that file does not grow.
import { inabilityGatePrompt } from './backgroundWakeMessage';
import type { ToolCall } from '../../../shared/contract';
import type { ModelResponse } from '../loopTypes';
import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../shared/telemetryRecovery';
import { resolveAgent } from '../agentRegistry';
import { qualificationExecutions } from '../../security/commandParse';
import { resolveToolAlias } from '../../services/toolSearch/deferredTools';
import { FOREGROUND_READ_ONLY_CHECK_GUIDANCE, bouncedExcelCallsNote, buildDelegatedTaskPrompt } from '../../services/commandCenter/delegationGuidance';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import { createLogger } from '../../services/infra/logger';
import { isBashToolName } from '../../tools/toolNames';
import { createToolExecutionLedger } from '../../tools/toolExecutionLedger';
import { isForegroundExcelNonReadParams } from '../../tools/runPolicyBounceText';
import type { CanUseToolFn, ToolContext } from '../../protocol/tools';
import { sealBouncedToolCalls } from './bouncedToolCallSeal';
import type { ContextAssembly } from './contextAssembly';
import { foregroundDraftDeletion } from './foregroundDraftDeletion';
import { isReadOnlyShellCheck } from './foregroundReadOnlyCheck';
import { describeDeniedShellCalls } from './foregroundShellDenial';
import { isWriteBlockedDuringPlanExitFallback } from './planExitFallback';
import type { RuntimeContext } from './runtimeContext';
import { getToolAttemptTrace } from './toolAttemptTrace';
import {
  backgroundHandoffUserSentence,
  backgroundStillRunningUserSentence,
  canHandOffToBackground,
  deniedToolFinalReply,
  deniedToolRetryGuidance,
  isToolDeniedForRun,
} from './toolRunPolicy';
import { resolveTurnToolFace } from './turnToolFace';
import { emitAssistantClose } from './emitAssistantClose';
import { userRequestedExecution } from '../../../shared/inabilityReplyContract';

const logger = createLogger('ForegroundDenialHandoff');

/** Execution tools the foreground face drops. Excel non-read is the extra from the read-only guard. */
const HANDOFF_EXECUTION_TOOLS = new Set(['bash', 'browser', 'computer_use', 'screenshot']);

const attemptedTurns = new WeakMap<RuntimeContext, Set<string>>();

export interface ForegroundDenialInput {
  ctx: RuntimeContext;
  contextAssembly: ContextAssembly;
  guard: { toolCallRetryCount: number };
  response: ModelResponse;
  toolCalls: ToolCall[];
  planModeActive: () => boolean;
}

function turnKey(ctx: RuntimeContext): string {
  return ctx.turn?.currentTurnId || '';
}

function alreadyAttempted(ctx: RuntimeContext): boolean {
  return attemptedTurns.get(ctx)?.has(turnKey(ctx)) === true;
}

function markAttempted(ctx: RuntimeContext): void {
  let turns = attemptedTurns.get(ctx);
  if (!turns) {
    turns = new Set();
    attemptedTurns.set(ctx, turns);
  }
  turns.add(turnKey(ctx));
}

function isRoleBoundaryDenial(ctx: RuntimeContext, toolName: string): boolean {
  const role = ctx.agentId ? resolveAgent(ctx.agentId) : undefined;
  if (!role?.tools?.length) return false;
  const face = resolveTurnToolFace({
    baseToolNames: [toolName],
    declaredToolNames: role.tools,
    turnExtraToolNames: ctx.allowedToolNames,
    roleId: role.id,
  });
  const canonical = resolveToolAlias(toolName).toLowerCase();
  return !face?.some((name) => name.toLowerCase() === canonical);
}

function isExecutionHandoffCall(ctx: RuntimeContext, call: ToolCall): boolean {
  const canonical = resolveToolAlias(call.name).toLowerCase();
  if (HANDOFF_EXECUTION_TOOLS.has(canonical)) return true;
  return isForegroundExcelNonReadParams(ctx.foregroundToolFace, call.name, call.arguments);
}

function isDeniedCall(ctx: RuntimeContext, call: ToolCall, planModeActive: () => boolean): boolean {
  return isToolDeniedForRun(ctx, call.name)
    || isForegroundExcelNonReadParams(ctx.foregroundToolFace, call.name, call.arguments)
    || isWriteBlockedDuringPlanExitFallback(ctx, planModeActive, call);
}

/**
 * Same-turn delegate only for Bash / browser / computer_use and non-read Excel.
 * Plan-exit, role boundary, unattended turns and a non-foreground face stay on the old guidance path.
 */
function isHandoffEligible(ctx: RuntimeContext, call: ToolCall, planModeActive: () => boolean): boolean {
  if (!canHandOffToBackground(ctx)) return false;
  if (isWriteBlockedDuringPlanExitFallback(ctx, planModeActive, call)) return false;
  if (isRoleBoundaryDenial(ctx, call.name)) return false;
  if (!isExecutionHandoffCall(ctx, call)) return false;
  return isDeniedCall(ctx, call, planModeActive);
}

function recordDenialTraces(ctx: RuntimeContext, toolCalls: ToolCall[], denied: ToolCall[]): void {
  for (const call of toolCalls) {
    const blocked = denied.some((item) => item.id === call.id);
    getToolAttemptTrace(ctx).begin(call);
    getToolAttemptTrace(ctx).finish(call, {
      toolCallId: call.id,
      success: false,
      error: blocked ? 'TOOL_DISABLED_FOR_RUN' : 'TOOL_BATCH_SKIPPED',
      metadata: { skipped: !blocked },
    }, false, 0);
  }
}

function verbatimUserRequest(ctx: RuntimeContext): string {
  const latest = [...(ctx.messages ?? [])].reverse().find((message) => (
    message.role === 'user' && !message.isMeta && message.visibility !== 'rewound'
  ));
  const raw = ctx.turn?.runUserPrompt || latest?.content || '';
  // 交接标题与委派 prompt 是原文出口：还原消息先剥恢复提示/残留，否则后台任务的
  // 名字和 <original_user_request> 会以免责声明当用户请求。
  return stripTelemetryRecoveryNoticeOrResidue(extractUserRequest(raw)).trim();
}

function latestUserMessageId(ctx: RuntimeContext): string | undefined {
  return [...(ctx.messages ?? [])].reverse().find((message) => (
    message.role === 'user' && !message.isMeta && message.visibility !== 'rewound'
  ))?.id;
}

const allowTool: CanUseToolFn = async () => ({ allow: true });

/**
 * The chat runtime often has no Project Source on RuntimeContext. createRunContext
 * still freezes a scope from the run cwd, and the production delegate_task call
 * reads that scope off the run-scoped executor. Use the same one.
 * A stub executor with no run context leaves the workspace empty, so
 * executeDelegateTask returns WORKSPACE_REQUIRED before it spawns.
 */
function delegationWorkspace(ctx: RuntimeContext): Pick<ToolContext, 'workspace' | 'workspaceScope'> {
  const runScope = ctx.toolExecutor.getRunContext?.()?.workspaceScope;
  const workspaceScope = ctx.workspaceScope ?? runScope;
  if (!workspaceScope) return {};
  return { workspace: workspaceScope.primaryRoot, workspaceScope };
}

// Slash skill titles also need to fit the compact task label.
const SKILL_TITLE_MAX_CODE_POINTS = 24;
const HANDOFF_TITLE_MAX_WIDTH = 48;
const HANDOFF_WIDE_SYMBOL = /[\u3099-\u309c\u3000-\u303f\u30a0\u30fb\u30fc\u3100-\u312f\u31a0-\u31bf\u3200-\u33ff\ufe10-\ufe19\ufe30-\ufe6b\uff01-\uff60\uffe0-\uffe6]/u;
const HANDOFF_TRAILING_WORD = /\b(?:the|a|an|to|at|in|on|of|for|from|into|with|and|or)$/iu;
const HANDOFF_TRAILING_PUNCTUATION = /[\s\p{P}~]+$/u;
const HANDOFF_FILLER = /^(?:(?:请先|请|麻烦|帮我|帮忙|先|在前台)\s*|(?:please|can you|could you|help me)\b\s*[,，]?\s*)+/i;
const PATH_PREFIX = String.raw`(?:https?://|[~.]/|[a-z]:\\|/)`;
const HANDOFF_PATH = new RegExp(
  String.raw`(?<![\p{Script=Latin}\d/])(?:(?:at|in|from|to|under) )?` +
  String.raw`(?:(["'\x60])${PATH_PREFIX}[^"'\x60]+\1|${PATH_PREFIX}[^\s"'\x60“”‘’<>()\[\]{}，、；：。！？,;!?]*)`,
  'giu',
);
const CJK_SPACE = /(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]) (?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}])/gu;
const CJK_CHARACTER = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;
const LATIN_CHARACTER = /\p{sc=Latin}/u;
const HANDOFF_WORDS = new Intl.Segmenter('zh', { granularity: 'word' });
const SHORT_NAME_MAX_COMPACT = 4;
const SHORT_NAME_MAX_LATIN = 24;
const ENGLISH_OBJECT_END = /\b(?:to|at|from|in|under|into|on|with|of|for|before|after|then|and|exists?|contains?)\b/i;
const ENGLISH_FILLER_WORD = /^(?:a|an|the|this|that|my|your|it|if|whether)$/i;

const RESUME_TOKEN = /(?:好了|好的|可以了|继续吧?|接着|弄好了|登好了|(?:我已经|我|已经)?登录(?:好了|了)|搞定|完成了|\b(?:ok|okay|(?:i['’]m\s+)?done|(?:please\s+)?continue|go\s+on|carry\s+on|resume|ready|i['’]m\s+in|logged\s+in|signed\s+in)\b)/giu;
const RESUME_PUNCTUATION = /[\s\p{P}]/gu;

function isShortResumeReply(userText: string): boolean {
  const text = userText.trim();
  if (text.search(HANDOFF_PATH) !== -1) return false;

  const compactText = text.replace(RESUME_PUNCTUATION, '');
  // A standalone acknowledgement can answer the parked browser's wait.
  if (compactText === '好' || compactText === '嗯') return true;

  const compactLength = [...compactText].length;
  if (compactLength === 0 || text.replace(RESUME_TOKEN, '').replace(RESUME_PUNCTUATION, '') !== '') return false;
  if (compactLength <= 20) return true;

  const wordCount = text.match(/\p{sc=Latin}+(?:['’]\p{sc=Latin}+)*/gu)?.length ?? 0;
  return !CJK_CHARACTER.test(text) && wordCount <= 8;
}

function fallbackHandoffName(): string {
  return resolveSessionTaskResultLocale() === 'en' ? 'Background task' : '后台任务';
}

const OUTPUT_NOUN_WORD = /^(?:presentations?|powerpoint|storyboards?|handouts?|decks?|slides?|slideshow|pptx?|reports?|summar(?:y|ies)|documents?|spreadsheets?|workbooks?|pdfs?|outlines?|proposals?|briefs?|memos?|charts?|tables?|files?|videos?|posters?|pages?|websites?|dashboards?)$/i;
const NP_DETERMINER_OR_PRONOUN = /^(?:a|an|the|this|that|these|those|my|your|our|their|its|it|them|him|her|us|me)$/i;
const NP_BOUNDARY_WORD = /^(?:of|out|from|to|into|in|on|at|for|with|by|about|as|via|over|under|without|between|through|before|after|against|during|since|until|per|that|which|who|whose|where|when|while|if|unless|because|so|than|or|but|then)$/i;
const DIRECT_CREATE_VERB = /^(create|make|build|draft|generate|prepare|design|produce|write)\s+(.+)$/i;
const CONVERSION_VERB = /^(turn|convert|transform|change|make)\s+(.+)$/i;

interface LeadingOutputTarget {
  phrase: string;
  head: string;
  endIndex: number;
}

// Separate a leading deliverable noun phrase from trailing modifiers and clauses by NP syntax.
function extractLeadingOutputTarget(text: string): LeadingOutputTarget | undefined {
  const tokens = Array.from(text.matchAll(/\S+/g), (match) => {
    const raw = match[0];
    const index = match.index ?? 0;
    const trailingPunct = raw.match(/[,;.!?:]+$/)?.[0] ?? '';
    return {
      start: index,
      end: index + raw.length,
      word: trailingPunct ? raw.slice(0, -trailingPunct.length) : raw,
      trailingPunct,
    };
  });
  if (tokens.length === 0 || /^(?:it|them|him|her|us|me)$/i.test(tokens[0].word)) return undefined;

  const isSlideShowAt = (index: number): boolean => (
    /^slide$/i.test(tokens[index]?.word ?? '')
    && !tokens[index].trailingPunct
    && /^show$/i.test(tokens[index + 1]?.word ?? '')
  );
  const isOutputWord = (index: number): boolean => (
    OUTPUT_NOUN_WORD.test(tokens[index]?.word ?? '') || isSlideShowAt(index)
  );

  let npEnd = -1;
  let seenOutput = false;
  for (let i = 0; i < tokens.length; i++) {
    const { word, trailingPunct } = tokens[i];
    if (!word) break;
    if (i > 0) {
      if (NP_DETERMINER_OR_PRONOUN.test(word) || NP_BOUNDARY_WORD.test(word)) break;
      if (/^and$/i.test(word) && seenOutput) break;
      if (seenOutput && !isOutputWord(i) && /^[a-z]+(?:ing|ed)$/i.test(word)) break;
    }

    if (isSlideShowAt(i)) {
      seenOutput = true;
      i++;
      npEnd = i;
      if (tokens[i].trailingPunct) break;
      continue;
    }
    if (OUTPUT_NOUN_WORD.test(word)) seenOutput = true;
    npEnd = i;
    if (/[;.!?:]/.test(trailingPunct) || (trailingPunct === ',' && seenOutput)) break;
  }

  if (npEnd < 0) return undefined;
  const last = tokens[npEnd];
  const endIndex = last.end - last.trailingPunct.length;
  if (npEnd > 0 && isSlideShowAt(npEnd - 1)) {
    return { phrase: text.slice(0, endIndex), head: 'slide show', endIndex };
  }
  if (OUTPUT_NOUN_WORD.test(last.word)) {
    return { phrase: text.slice(0, endIndex), head: last.word, endIndex };
  }
  return undefined;
}

// Preserve the output noun when the deliverable phrase has more modifiers than fit.
function outputTitle(action: string, targetName: string): string | undefined {
  const words = targetName.split(' ');
  const article = /^(?:a|an|the)$/i.test(words[0]) ? words.shift() : undefined;
  let title = '';
  for (let start = words.length - 1; start >= 0; start--) {
    if (/^(?:and|or|&)$/i.test(words[start])) continue;
    const candidate = [action, article, ...words.slice(start)].filter(Boolean).join(' ');
    if (!words[start] || Array.from(candidate).length > SKILL_TITLE_MAX_CODE_POINTS) break;
    title = candidate;
  }
  return title || undefined;
}

function outputShortName(action: string, head: string): string {
  return handoffShortName([], `${action} ${head.replace(/\bslide show$/i, 'slideshow')}`);
}

function completeSkillAction(phrase: string): string | undefined {
  if (Array.from(phrase).length > SKILL_TITLE_MAX_CODE_POINTS
    || HANDOFF_TRAILING_WORD.test(phrase)
    || /\b(?:about|by|under|over|before|after|this|that|these|those|all|my|your|attached|following|\d+-slide)$/i.test(phrase)) return undefined;
  const short = compactHandoffShortName(phrase);
  if (!short.includes(' ') || /\b(?:it|them|him|her|us|me|one|ones)$/i.test(short)) return undefined;
  return phrase;
}

interface SlashSkillInvocation {
  readonly skillName: string;
  readonly matchedText: string;
}

interface HandoffName {
  readonly title: string;
  readonly shortName?: string;
}

interface ResolvedHandoffName {
  readonly title: string;
  readonly shortName: string;
}

interface ParsedConversion {
  verb: string;
  source: string;
  link: 'into' | 'to';
  target: string;
}

function parseConversionClause(verb: string, rest: string, allowMakeTo: boolean): ParsedConversion | undefined {
  const intoMatch = rest.match(/^(.+?)\s+into\s+(.+)$/i);
  if (intoMatch) {
    return { verb, source: intoMatch[1], link: 'into', target: intoMatch[2] };
  }
  if (/^make$/i.test(verb) && !allowMakeTo) return undefined;

  const toMatches = Array.from(rest.matchAll(/\s+to\s+/gi));
  if (toMatches.length === 0) return undefined;
  let chosen = toMatches[0];
  for (const match of toMatches) {
    const matchIndex = match.index ?? 0;
    const candidate = rest.slice(matchIndex + match[0].length);
    if (extractLeadingOutputTarget(candidate)) {
      chosen = match;
      break;
    }
  }
  const chosenIndex = chosen.index ?? 0;
  const source = rest.slice(0, chosenIndex);
  const target = rest.slice(chosenIndex + chosen[0].length);
  if (!source || !target) return undefined;
  return { verb, source, link: 'to', target };
}

// Decide both names before shortening. Only a positive edit match can omit the value.
function conversionName(body: string, conversion: ParsedConversion): HandoffName | undefined {
  const { verb, source, link, target } = conversion;
  const explicitOutput = link === 'into' && !/^change$/i.test(verb)
    && /^(?:an?|the|\d+)\b/i.test(target);
  const property = /\b(?:headings?|titles?|fonts?|sizes?|colou?rs?|styles?|weights?|spacing|alignment|case)$/i.test(source)
    || /^(?:match|follow|use|mirror|fit|reflect|include|show|say|read)\b/i.test(target);
  if (!explicitOutput && property) {
    const title = `${verb} ${source}`;
    if (Array.from(title).length > SKILL_TITLE_MAX_CODE_POINTS
      || !compactHandoffShortName(title).includes(' ')) return undefined;
    return { title };
  }

  const output = extractLeadingOutputTarget(target);
  // In "make changes to the deck", the deck receives the edit.
  const ambiguousMake = /^make$/i.test(verb) && link === 'to';
  if (!ambiguousMake && output) {
    const title = outputTitle('Create', output.phrase);
    return title ? { title, shortName: outputShortName('Create', output.head) } : undefined;
  }

  // Unknown outputs must fit intact, including the delegate's two-word short name.
  const title = completeSkillAction(explicitOutput ? `Create ${target}` : body);
  const shortName = target.replace(/^(?:an?|the) /i, '');
  if (!title || !/^[\p{Script=Latin}\d]+(?: [\p{Script=Latin}\d]+)?$/u.test(shortName)
    || Array.from(shortName).length > SHORT_NAME_MAX_LATIN) return undefined;
  return { title, shortName };
}

function directCreationName(requestBody: string, action: string, rest: string, target: LeadingOutputTarget): HandoffName | undefined {
  const shortName = outputShortName(action, target.head);
  const remainder = rest.slice(target.endIndex).trimStart();
  const hasCoordinatedClause = /^(?:[,;]|and\b|or\b|but\b|then\b)/i.test(remainder);
  if (!hasCoordinatedClause && Array.from(requestBody).length <= SKILL_TITLE_MAX_CODE_POINTS
    && !HANDOFF_TRAILING_WORD.test(requestBody)) {
    return { title: requestBody, shortName };
  }
  const title = outputTitle(action, target.phrase);
  return title ? { title, shortName } : undefined;
}

function resolveEnglishSkillName(requestBody: string): { matched: true; result: HandoffName | undefined } | { matched: false } {
  const leadingCreate = requestBody.match(DIRECT_CREATE_VERB);
  const leadingTarget = leadingCreate ? extractLeadingOutputTarget(leadingCreate[2]) : undefined;
  const leadingMakeInto = leadingCreate && /^make$/i.test(leadingCreate[1])
    && (!leadingTarget || /^\s+into\b/i.test(leadingCreate[2].slice(leadingTarget.endIndex)));

  if (leadingCreate && leadingTarget && !leadingMakeInto) {
    return { matched: true, result: directCreationName(requestBody, leadingCreate[1], leadingCreate[2], leadingTarget) };
  }

  const leadingConversion = requestBody.match(CONVERSION_VERB);
  if (leadingConversion) {
    const parsed = parseConversionClause(leadingConversion[1], leadingConversion[2], true);
    if (parsed) return { matched: true, result: conversionName(requestBody, parsed) };
  }

  if (!leadingCreate) {
    const chainedConversion = requestBody.match(/\band (turn|convert|transform|change|make)\s+(.+)$/i);
    if (chainedConversion) {
      const parsed = parseConversionClause(chainedConversion[1], chainedConversion[2], false);
      if (parsed) return { matched: true, result: conversionName(requestBody, parsed) };
    }
  }

  return { matched: false };
}

function longSkillTitle(body: string): string | undefined {
  const clause = body.split(/[,;:]|\s+(?:and|with|from|for|about|then|by)\s+/i, 1)[0].trim();
  return /^(?:read|summarize|review|check|edit|update|analy[sz]e) .+/i.test(clause)
    ? completeSkillAction(clause) : undefined;
}

function neutralSkillName(skill?: string): ResolvedHandoffName {
  const english = resolveSessionTaskResultLocale() === 'en';
  const names = new Map([
    ['ppt', english ? 'Presentation' : '演示文稿'],
    ['xlsx', english ? 'Spreadsheet' : '电子表格'],
    ['docx', english ? 'Document' : '文档'],
    ['pdf', 'PDF'],
  ]);
  const name = names.get(skill ?? '');
  if (!name) return Object.freeze({ title: fallbackHandoffName(), shortName: fallbackHandoffName() });
  return Object.freeze({ title: english ? `${name} task` : `${name}任务`, shortName: name });
}

const STANDALONE_FILENAME_TOKEN = /(?<=^|\s)[^\s"'`<>()[\]{}，、；：。！？,;!?]+\.[a-z0-9]{1,8}(?=$|[\s"'`<>()[\]{}，、；：。！？,;!?])/giu;

function isChineseSkillRequest(body: string): boolean {
  if (!CJK_CHARACTER.test(body)) return false;
  if (!/^[a-z]/i.test(body)) return true;
  // Ignore CJK that only appears inside a referenced filename in an English request.
  return CJK_CHARACTER.test(body.replace(STANDALONE_FILENAME_TOKEN, ''));
}

function fitsSkillTitleBudget(text: string): boolean {
  let width = 0;
  let points = 0;
  for (const char of text) {
    points++;
    if (points > SKILL_TITLE_MAX_CODE_POINTS) return false;
    width += CJK_CHARACTER.test(char) || HANDOFF_WIDE_SYMBOL.test(char) ? 2 : 1;
    if (width > HANDOFF_TITLE_MAX_WIDTH) return false;
  }
  return points >= 2;
}

/**
 * Chinese slash-skill handoffs bind output identity to the resolved skill invocation:
 * preserve the complete user phrase when safe and within budget, otherwise fall back
 * to the localized neutral skill pair without slicing literals or recombining tokens.
 */
function resolveChineseSkillName(body: string, invocation: SlashSkillInvocation): ResolvedHandoffName {
  const neutral = neutralSkillName(invocation.skillName);
  const candidate = body.replace(HANDOFF_TRAILING_PUNCTUATION, '');
  if (!candidate || HANDOFF_TRAILING_WORD.test(candidate) || !fitsSkillTitleBudget(candidate)) {
    return neutral;
  }
  return Object.freeze({ title: candidate, shortName: neutral.shortName });
}

function handoffTitle(userText: string, slashInvocation?: SlashSkillInvocation): HandoffName | undefined {
  let request = userText;
  if (slashInvocation) {
    const token = slashInvocation.matchedText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wrapper = new RegExp(
      String.raw`(?:\buse\s+(?:the\s+)?|(?:使用|用)\s*)?(?<![\w./~-])${token}(?![\w/-]|\.\w)(?:\s*技能|\s+skill\b)?`,
      'iu',
    );
    request = request.replace(wrapper, ' ');
  }
  // Skip nested asides, including an unfinished final aside, before measuring the title.
  let depth = 0;
  let main = '';
  for (const char of request) {
    if (char === '(' || char === '（') {
      if (depth++ === 0) main += ' ';
    } else if (char === ')' || char === '）') {
      if (depth) depth--;
    } else if (!depth) {
      main += char;
    }
  }
  const text = main.replace(/\s+/g, ' ').replace(HANDOFF_PATH, ' ').replace(/ +/g, ' ').trim();
  const sentenceEnd = text.search(/[。！？!?]/u);
  const sentence = sentenceEnd > 0 ? text.slice(0, sentenceEnd) : text;
  const phrase = sentence.replace(HANDOFF_FILLER, '').replace(CJK_SPACE, '');
  const body = slashInvocation
    ? phrase.replace(/^[\s:：,，]+/u, '').replace(HANDOFF_FILLER, '').replace(/^[\s:：,，]+/u, '').replace(/^to\s+/i, '')
    : phrase;
  if (slashInvocation) {
    if (/^[a-z]/i.test(body)) {
      const resolved = resolveEnglishSkillName(body.replace(HANDOFF_TRAILING_PUNCTUATION, ''));
      if (resolved.matched) return resolved.result;
    }
    if (isChineseSkillRequest(body)) {
      return resolveChineseSkillName(body, slashInvocation);
    }
  }
  const cleaned = slashInvocation && /^[a-z]/i.test(body) && Array.from(body).length > SKILL_TITLE_MAX_CODE_POINTS
    ? longSkillTitle(body) : body;
  if (!cleaned) return undefined;
  // Keep the offset in UTF-16 units for slice and Intl.Segmenter.
  let end = 0;
  let width = 0;
  let points = 0;
  for (const char of cleaned) {
    points++;
    if (slashInvocation && points > SKILL_TITLE_MAX_CODE_POINTS) break;
    width += CJK_CHARACTER.test(char) || HANDOFF_WIDE_SYMBOL.test(char) ? 2 : 1;
    if (width > HANDOFF_TITLE_MAX_WIDTH) break;
    end += char.length;
  }
  let title = cleaned;
  if (end < cleaned.length) {
    const prefix = cleaned.slice(0, end);
    const clause = prefix.search(/[，、；：,;:][^，、；：,;:]*$/u);
    if (clause > 0) {
      // Omit the sequencing cue when its paired "then" clause is dropped.
      title = prefix.slice(0, clause);
      if (/^[,;]\s*then\b/i.test(cleaned.slice(clause))) title = title.replace(/\s+first$/i, '');
    } else if (!LATIN_CHARACTER.test(prefix)) {
      title = prefix;
    } else if (CJK_CHARACTER.test(prefix)) {
      // Mixed-language requests do not require spaces around Latin words.
      const segment = HANDOFF_WORDS.segment(cleaned).containing(prefix.length);
      title = segment?.isWordLike && segment.index < prefix.length && LATIN_CHARACTER.test(segment.segment)
        ? prefix.slice(0, segment.index)
        : prefix;
    } else {
      const boundary = cleaned[end] === ' ' ? prefix.length : prefix.lastIndexOf(' ');
      title = boundary > 0 ? prefix.slice(0, boundary) : '';
    }
  }
  if (slashInvocation && end < cleaned.length) title = title.split(/\s+and\s+/i, 1)[0];
  title = title.replace(HANDOFF_TRAILING_PUNCTUATION, '');
  if (slashInvocation || end < cleaned.length) {
    while (HANDOFF_TRAILING_WORD.test(title)) {
      title = title.replace(HANDOFF_TRAILING_WORD, '').replace(HANDOFF_TRAILING_PUNCTUATION, '');
    }
  }
  return { title: title || fallbackHandoffName() };
}

/** Feed the delegate normalizer whole action and object words within its word and character limits. */
function compactHandoffShortName(text: string): string {
  const phrase = text.replace(HANDOFF_PATH, ' ').split(/[，、；：。！？,;!?]/u, 1)[0].trim();
  if (/^\p{sc=Han}/u.test(phrase)) {
    const objectFirst = /^[把将]/u.test(phrase);
    const clause = phrase.replace(/^[把将]\s*/u, '').split(/(?:是否|并且?|然后)/u, 1)[0];
    const words = Array.from(HANDOFF_WORDS.segment(clause))
      .filter(({ isWordLike, segment }) => isWordLike && /^\p{sc=Han}+$/u.test(segment) && !/^[的了我你]$/u.test(segment))
      .map(({ segment }) => segment);
    const actionEdge = objectFirst ? words.reverse() : words;
    let action = actionEdge.shift() ?? '';
    if (action.length === 1 && actionEdge.length > 1 && actionEdge[0].length === 1) {
      const adjacent = actionEdge.shift();
      action = objectFirst ? adjacent + action : action + adjacent;
    }
    const object = objectFirst ? actionEdge[0] : actionEdge.at(-1);
    const pair = action + (object ?? '');
    if (Array.from(pair).length <= SHORT_NAME_MAX_COMPACT && pair.length >= 2) return pair;
    return action.length >= 2 && Array.from(action).length <= SHORT_NAME_MAX_COMPACT ? action : '';
  }

  const clause = phrase.split(ENGLISH_OBJECT_END, 1)[0];
  const [action, ...objects] = Array.from(HANDOFF_WORDS.segment(clause))
    .map(({ segment }) => segment.match(/^[\p{sc=Latin}\p{N}]+/u)?.[0])
    .filter((word): word is string => !!word && !ENGLISH_FILLER_WORD.test(word));
  if (!action) return '';
  const object = objects.at(-1) ?? '';
  const pair = `${action} ${object}`.trimEnd();
  if (action.length + object.length > SHORT_NAME_MAX_COMPACT && Array.from(pair).length <= SHORT_NAME_MAX_LATIN) return pair;
  return action.length >= 2 && Array.from(action).length <= SHORT_NAME_MAX_LATIN ? action : '';
}

function handoffShortName(calls: readonly ToolCall[], title: string): string {
  for (const call of calls) {
    const value = call.arguments?.description;
    const description = typeof value === 'string' ? value.trim() : '';
    if (description && description.replace(/\s+/g, '') !== '交接') {
      const name = compactHandoffShortName(description);
      if (name) return name;
    }
  }
  const name = compactHandoffShortName(title);
  return name && name !== '交接' ? name : fallbackHandoffName();
}

interface HandoffTurnResult {
  deletionOnly: boolean;
  toolCallId: string;
  /** The same deliverable was already running, so this turn did not start another copy. */
  stillRunning: boolean;
}

function sessionTaskOutcome(result: { ok: boolean; meta?: Record<string, unknown> }): string | undefined {
  const sessionTask = result.meta?.sessionTask;
  if (!result.ok || !sessionTask || typeof sessionTask !== 'object') return undefined;
  const outcome = (sessionTask as { outcome?: unknown }).outcome;
  return typeof outcome === 'string' ? outcome : undefined;
}

/** An Excel availability check: every other ExcelAutomate operation already checks this itself. */
function isExcelAvailabilityCheck(args: Record<string, unknown>): boolean {
  return args.action === 'automate' && args.operation === 'check';
}

/**
 * The bounced ExcelAutomate calls ride along verbatim so the task does them instead of re-planning;
 * a bounced availability check does not, it would only put a second card in front of the real step.
 */
function bouncedExcelNote(calls: readonly ToolCall[]): string {
  const excel = calls
    .filter((call) => resolveToolAlias(call.name).toLowerCase() === 'excelautomate')
    .map((call) => call.arguments ?? {});
  return excel.length > 0 ? bouncedExcelCallsNote(excel.filter((args) => !isExcelAvailabilityCheck(args))) : '';
}

/** Returns the task's toolCallId (the key its background row carries) when the handoff succeeded. */
async function handOffInThisTurn(ctx: RuntimeContext, handedOffCalls: readonly ToolCall[]): Promise<HandoffTurnResult | undefined> {
  const userText = verbatimUserRequest(ctx);
  const turnId = turnKey(ctx);
  const stableKey = `fg-handoff:${ctx.sessionId}:${turnId}`;
  const delegatedWorkspace = delegationWorkspace(ctx);
  const toolContext: ToolContext = {
    sessionId: ctx.sessionId,
    runId: ctx.runId,
    turnId,
    sourceMessageId: latestUserMessageId(ctx),
    workingDir: ctx.workingDirectory || delegatedWorkspace.workspace || process.cwd(),
    ...delegatedWorkspace,
    abortSignal: ctx.control.runAbortController?.signal ?? new AbortController().signal,
    logger,
    emit: (event) => ctx.onEvent(event),
    currentToolCallId: `host-handoff:${turnId}`,
    foregroundToolFace: ctx.foregroundToolFace,
    foregroundAutoMcpServerIds: ctx.foregroundAutoMcpServerIds,
    allowedToolNames: ctx.allowedToolNames,
    // 与 toolExecutionEngine 的生产调用同形：工作台收窄范围与结构化意图必须随交接下传，
    // 否则后台任务拿到无限制工具面，能调用户没选的连接器 / MCP。
    toolScope: ctx.toolScope,
    executionIntent: ctx.executionIntent,
  };
  try {
    // Only a handoff with a workspace can spawn, and loading the registry initializes the browser pool.
    const parked = delegatedWorkspace.workspaceScope
      ? (await import('../../services/surfaceExecution/keptBrowserRegistry')).getKeptBrowserRegistry().getParkedAlive(ctx.sessionId)
      : null;
    let earlierRequest = '';
    const deletion = foregroundDraftDeletion(userText, handedOffCalls);
    let plan = deletion?.plan ?? userText;
    if (parked && isShortResumeReply(userText)) {
      const earlier = ctx.messages.findLast((message) => (
        message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && message.timestamp < parked.keptAt
      ));
      earlierRequest = stripTelemetryRecoveryNoticeOrResidue(extractUserRequest(earlier?.content ?? '')).trim();
      plan += '\n\nThe user is continuing the earlier browser task. Neo kept its browser window open for them on '
        + `${JSON.stringify(parked.title)} <${parked.url}>. Read that page with browser actions (the window is reused) `
        + 'and finish the earlier request from what it shows now. Do not navigate again and do not fetch the page '
        + 'with shell commands or any other way.';
    } else if (parked) {
      logger.info('Parked browser window not attached: new request', { sessionId: ctx.sessionId });
    }
    plan += bouncedExcelNote(handedOffCalls);
    const invocation = ctx.turn.activeSkillInvocation;
    const slashInvocation: SlashSkillInvocation | undefined =
      invocation && (invocation.matchKind === 'slash' || invocation.matchKind === 'inline-slash')
        ? { skillName: invocation.skillName, matchedText: invocation.matchedText }
        : undefined;
    const requestName = deletion ?? handoffTitle(earlierRequest || userText, slashInvocation);
    const neutral = requestName ? undefined : neutralSkillName(invocation?.skillName);
    const title = requestName?.title ?? neutral?.title ?? fallbackHandoffName();
    // The panel shows only the short name. A blocked skill step can describe unrelated setup work.
    const shortName = requestName?.shortName ?? neutral?.shortName ?? (slashInvocation
      ? handoffShortName([], title.replace(/\bslide show$/i, 'slideshow'))
      : handoffShortName(handedOffCalls, title));
    const args: Record<string, unknown> = {
      title,
      short_name: shortName,
      lane_key: stableKey,
      submission_key: stableKey,
      prompt: buildDelegatedTaskPrompt(plan, earlierRequest ? `${earlierRequest}\n\n${userText}` : userText),
    };
    // Dynamic: TaskManager imports AgentOrchestrator, which must not cycle back while this module loads.
    const { executeDelegateTask } = await import('../../tools/modules/commandCenter/sessionCommandCenter');
    const { getSessionCommandCenter } = await import('../../services/commandCenter/sessionCommandCenter');
    // 槽位已满时排队。主机交接后面没有模型轮次去转述「排队 / 替换 / 暂不创建」，
    // 那条提问没人答时不建任务，却照样以 ok 收尾。这是宿主自己的决定，走内部选项传入：
    // 模型路径拿不到这个选项，调用参数里也不留 queue_when_full。
    const result = await executeDelegateTask(args, toolContext, allowTool, undefined, {
      handoffQueueWhenFull: true,
      pendingDraftPath: deletion?.target,
    });
    // ok 只说明 delegate_task 处理过了：它的「尚未创建」回执也是 ok。只有本会话台账里
    // 真有这次交接的任务、而且还在跑或还在排队，才能对用户说「交给后台任务了」。
    const handedOff = getSessionCommandCenter().list(ctx.sessionId)
      .some((task) => task.submissionKey === stableKey && (task.status === 'running' || task.status === 'queued'));
    const stillRunning = !handedOff && sessionTaskOutcome(result) === 'reused';
    if (!result.ok || (!handedOff && !stillRunning)) {
      logger.warn('Foreground denial handoff failed', {
        sessionId: ctx.sessionId,
        turnId,
        ...(result.ok ? { code: 'TASK_NOT_CREATED' } : { code: result.code, error: result.error }),
      });
      return undefined;
    }
    const ledger = createToolExecutionLedger({
      toolName: 'delegate_task',
      sessionId: ctx.sessionId,
      params: args,
      startedAt: Date.now(),
      origin: 'desktop',
      workingDirectory: toolContext.workingDir,
      workspace: delegatedWorkspace.workspace || toolContext.workingDir,
      toolCallId: `host-handoff:${turnId}`,
      replaySafety: 'unknown',
    });
    ledger.begin();
    ledger.complete('success');
    logger.info('Foreground denial handed off in the same turn', { sessionId: ctx.sessionId, turnId, stillRunning });
    return { deletionOnly: !!deletion, toolCallId: toolContext.currentToolCallId ?? `host-handoff:${turnId}`, stillRunning };
  } catch (error) {
    logger.warn('Foreground denial handoff failed', {
      sessionId: ctx.sessionId,
      turnId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * Returns null when nothing in the batch is denied. Otherwise settles the batch:
 * a successful handoff ends the turn; a failed handoff keeps today's retry guidance.
 */
export async function settleForegroundToolDenial(input: ForegroundDenialInput): Promise<'continue' | 'break' | null> {
  const { ctx, contextAssembly, guard, response, toolCalls, planModeActive } = input;
  const deniedToolCalls = toolCalls.filter((call) => isDeniedCall(ctx, call, planModeActive));
  if (deniedToolCalls.length === 0) return null;

  recordDenialTraces(ctx, toolCalls, deniedToolCalls);
  const deniedIds = new Set(deniedToolCalls.map((call) => call.id));
  const eligible = deniedToolCalls.filter((call) => isHandoffEligible(ctx, call, planModeActive));
  // Preserve explicit delegation refusals, unattended runs and role/plan boundaries.
  const readOnlyCheck = eligible.length === deniedToolCalls.length && await isReadOnlyShellCheck(ctx, deniedToolCalls);
  if (readOnlyCheck) {
    logger.info('Foreground read-only shell check not handed off', {
      sessionId: ctx.sessionId,
      turnId: turnKey(ctx),
      program: qualificationExecutions(String(deniedToolCalls[0].arguments.command))?.[0]?.program,
    });
  } else if (eligible.length > 0 && !alreadyAttempted(ctx)) {
    markAttempted(ctx);
    const handoff = await handOffInThisTurn(ctx, eligible);
    if (handoff) {
      // A scoped draft handoff did not take over skipped siblings such as a notes lookup.
      const handedOffIds = new Set(toolCalls
        .filter((call) => (!handoff.deletionOnly && !deniedIds.has(call.id)) || eligible.includes(call))
        .map((call) => call.id));
      await sealBouncedToolCalls({ ctx, contextAssembly }, response, toolCalls, 'denied', deniedIds, handedOffIds, handoff.toolCallId);
      await emitAssistantClose(
        ctx,
        contextAssembly,
        response,
        handoff.stillRunning ? backgroundStillRunningUserSentence() : backgroundHandoffUserSentence(),
      );
      return 'break';
    }
  }

  guard.toolCallRetryCount++;
  const blockedByPlanOrRole = ctx.foregroundToolFace === true && deniedToolCalls.every((call) => (
    Boolean(ctx.control && isWriteBlockedDuringPlanExitFallback(ctx, planModeActive, call))
    || isRoleBoundaryDenial(ctx, call.name)
  ));
  const nonHandoffCtx: RuntimeContext = blockedByPlanOrRole ? { ...ctx, foregroundToolFace: false } : ctx;
  const requested = !readOnlyCheck && userRequestedExecution(inabilityGatePrompt(ctx) || verbatimUserRequest(ctx));
  const shellDenial = readOnlyCheck ? undefined : describeDeniedShellCalls(ctx, deniedToolCalls);
  contextAssembly.injectSystemMessage(
    [
      '<tool-run-policy>',
      ...(readOnlyCheck ? [FOREGROUND_READ_ONLY_CHECK_GUIDANCE] : [
        ...(ctx.foregroundToolFace ? (requested ? ['The previous call was NOT run.'] : [])
          : [`${requested ? 'The previous call was NOT run. ' : ''}Internal call identifiers, not user-facing wording: ${Array.from(new Set(deniedToolCalls.filter((call) => !isBashToolName(call.name)).map((call) => call.name))).join(', ')}.`]),
        blockedByPlanOrRole ? deniedToolRetryGuidance(nonHandoffCtx) : deniedToolRetryGuidance(ctx),
        ...(shellDenial ? [shellDenial.guidance] : []),
      ]),
      '</tool-run-policy>',
    ].join('\n'),
    'tool-policy-guard',
  );
  await sealBouncedToolCalls({ ctx, contextAssembly, readOnlyCheck }, response, toolCalls, 'denied', deniedIds);
  if (guard.toolCallRetryCount > ctx.maxToolCallRetries) {
    await emitAssistantClose(ctx, contextAssembly, response, blockedByPlanOrRole ? deniedToolFinalReply(nonHandoffCtx) : deniedToolFinalReply(ctx));
    return 'break';
  }
  return 'continue';
}
