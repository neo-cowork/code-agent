import { voiceDomains } from './voiceWebDestination';
import {
  buildVoiceEarlyFirstStepQuestions,
  VOICE_EARLY_FIRST_STEP_TARGET_NONE,
  VOICE_EARLY_FIRST_STEP_THRESHOLDS,
  type JevChoiceAnswer,
  type JevNoulAnswer,
  type JevSystemOneCall,
} from '../../../shared/constants/jevQuestions';
import { resolveJevRoute, systemOne as productionSystemOne } from '../../model/providers/typesafeProvider';
import { guardSensitiveText } from '../../security/sensitiveDataGuard';
import { createLogger } from '../infra/logger';
import {
  canonicalEarlyActionKey,
  type EarlyFirstStepAction,
} from './voiceEarlyFirstStepPolicy';

const logger = createLogger('VoiceEarlyFirstStepJev');

/**
 * Host-only independent on/off control for early first-step open.
 * Unset = on; '0' / 'false' (trimmed, case-insensitive) = off.
 * Independent from CODE_AGENT_JEV_VOICE_INTERRUPT so paired replays can
 * toggle early open off/on while keeping the interruption judge active in both arms.
 */
const VOICE_EARLY_FIRST_STEP_ENV_FLAG = 'CODE_AGENT_VOICE_EARLY_FIRST_STEP';
const ASSISTANT_TAIL_CHARS = 80;

export function isVoiceEarlyFirstStepEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[VOICE_EARLY_FIRST_STEP_ENV_FLAG];
  if (raw === undefined) return true;
  const normalized = raw.trim().toLowerCase();
  return normalized !== '0' && normalized !== 'false';
}

export function voiceEarlyFirstStepJudgeReady(env: NodeJS.ProcessEnv = process.env): boolean {
  return isVoiceEarlyFirstStepEnabled(env) && resolveJevRoute() !== null;
}

interface EarlyFirstStepCandidate {
  key: string;
  action: EarlyFirstStepAction;
  label: string;
}

interface EarlyFirstStepVerdict {
  action: EarlyFirstStepAction;
  kind: 'open_app' | 'navigate_url';
  targetKey: string;
  kindConfidence: number;
  targetConfidence: number;
  readyNoul: number;
}

export type EarlyFirstStepRetractionKind = 'stop' | 'replace';

const EXPLICIT_URL_PATTERN = /\b(?:https?|file|javascript|data|about|chrome|chrome-extension):\/\/[^\s<>'"\u3002\uff0c\uff01\uff1f\u3001\uff1b\uff1a\uff09\u3011\u300b]+|\b(?:javascript|data):[^\s<>'"\u3002\uff0c\uff01\uff1f\u3001\uff1b\uff1a]+/gi;
const EN_OPEN_APP_PATTERN =
  /\b(?:open|launch|start|bring up|switch to)\s+(?:the\s+)?([A-Za-z0-9][A-Za-z0-9 .+-]{0,40}?)(?=\s*(?:,|;|\.|!|\?|\band\b|\bin(?:\s+the\b|$)|\bon(?:\s+top\b|$)|\bto\b|\bfor\b|\bso\b|\bbecause\b|\bthen\b|\bor\b|\bplease\b|\bi\s|\bwe\s|\byou\s|\bactually\b|\bwait\b|\bnever\s*mind\b|$))/gi;

const EN_ALT_APP_PATTERN =
  /\b(?:open|launch|start)\s+(?:the\s+)?[A-Za-z0-9][A-Za-z0-9 .+-]{0,30}?\s+\bor\b\s+(?:the\s+)?([A-Za-z0-9][A-Za-z0-9 .+-]{0,30}?)(?=\s*(?:,|;|\.|!|\?|\band\b|\bto\b|\bfor\b|$))/gi;

const ZH_OPEN_APP_PATTERN =
  /(?:\u6253\u5f00|\u542f\u52a8|\u5f00\u542f|\u5207\u5230|\u5207\u6362\u5230)\s*(?:\u4e00\u4e0b|\u4e00\u4e2a|\u4e2a)?\s*([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff .+-]{0,24}?)(?=(?:[\uff0c\u3002\uff01\uff1f\u3001\uff1b\uff1a,.!?]|\u5427|\u554a|\u5462|\u7136\u540e|并|(?:放|移|切)(?:到|$)|\u518d|\u6211|\u5e2e\u6211|\u770b\u4e00\u4e0b|\u67e5\u4e00\u4e0b|\u770b\u770b|\u5199|\u7b97\u4e00\u4e0b|\u8ba1\u7b97\u4e00\u4e0b|\u91cc|\u4e2d|\u4e0a|\u628a|\u6216\u8005|\u8fd8\u662f|$))/g;

const ZH_ALT_APP_PATTERN =
  /(?:\u6253\u5f00|\u542f\u52a8|\u5f00\u542f)\s*[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff .+-]{0,16}?(?:\u6216\u8005|\u8fd8\u662f)\s*([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff .+-]{0,20}?)(?=(?:[\uff0c\u3002\uff01\uff1f\u3001\uff1b\uff1a,.!?]|\u5427|\u554a|\u5462|$))/g;

const VAGUE_CANDIDATE_TOKENS = new Set([
  'it', 'that', 'this', 'something', 'anything', 'app', 'an app', 'the app',
  'application', 'program', 'software', 'browser', 'a browser', 'the browser',
  'page', 'a page', 'the page', 'website', 'site', 'window', 'file', 'document',
  '\u90a3\u4e2a', '\u8fd9\u4e2a', '\u4e1c\u897f', '\u8f6f\u4ef6', '\u5e94\u7528', '\u7f51\u9875', '\u9875\u9762', '\u7f51\u7ad9', '\u6d4f\u89c8\u5668', '\u6587\u4ef6', '\u6587\u6863',
]);

const RETRACTION_STOP_PATTERNS: readonly RegExp[] = [
  /(?:^|[，,。…\s])等等[，,\s]*(?:先别打开了|先不用算了[，,\s]*别的也别做了)[。.!！]?$/,
  /\bwait[\s,]+hold off on opening it[.!]?$/i,
  /(?:还是)?别开(?:这个|那个)?网页了[。！!]?$/,
  /\b(?:actually[\s,]+stop|wait[\s,]+stop|never\s*mind|cancel\s+that|forget\s+it|stop\s+there|hold\s+on[\s,]+stop)\b/i,
  /\b(?:don['’]?t|do\s+not)\s+open\b(?!\s*(?:anything\s+else|something\s+else|others?|the\s+others?))/i,
  /(?:^|[,.;:!?\u2014\u2013\u2026\uff0c\u3002\uff01\uff1f\uff1b\uff1a]\s*)(?:(?:actually|wait|hold\s+on|no|please)[\s,]+)*(?:stop|cancel|abort)(?:\s+(?:it|that|this|now|please))?\s*[.!?\u3002\uff01\uff1f]*\s*$/i,
  /(?:^|[\uff0c,\u3002.!?\uff01\uff1f;\uff1b\uff1a\u2026]\s*)(?:\u5148)?(?:\u505c\u4e0b|\u505c\u6b62|\u505c\u4e00\u4e0b|\u505c|\u53d6\u6d88)(?:\u5427|\u5440|\u4e86)?\s*[.!?\u3002\uff01\uff1f]*\s*$/,
  /(?:^|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b])\u7b97\u4e86(?=$|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b]|\u5427|\u505c|\u522b|\u4e0d|\u6539|\u6362)/,
  /(?:^|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b])(?:\u5148\u505c\u4e0b|\u522b\u5f00\u4e86|\u53d6\u6d88\u6253\u5f00)/,
  /(?:^|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b])(?:\u522b\u6253\u5f00|\u4e0d\u8981\u6253\u5f00|\u4e0d\u7528\u6253\u5f00)(?!\s*(?:\u522b\u7684|\u5176\u4ed6|\u5176\u5b83))/,
];

const REPLACEMENT_PATTERNS: readonly RegExp[] = [
  /\b(?:instead|rather|no[\s,]+(?:open|launch|go\s+to)|actually[\s,]+(?:open|launch|go\s+to)|switch\s+to)\b/i,
  /(?:\u6539\u6253\u5f00|\u6362\u6210\u6253\u5f00|\u6539\u6210\u6253\u5f00|\u4e0d\u662f.*(?:\u6253\u5f00|\u5f00))/,
];

const RETRACTION_CUE_GLOBAL =
  /\b(?:actually[\s,]+stop|wait[\s,]+stop|never\s*mind|cancel\s+that|forget\s+it|stop\s+there|hold\s+on[\s,]+stop|instead|rather|no[\s,]+(?=open|launch|go\s+to)|actually[\s,]+(?=open|launch|go\s+to))\b|\b(?:don['’]?t|do\s+not)\s+open\b(?!\s*(?:anything\s+else|something\s+else|others?|the\s+others?))|(?:^|[,.;:!?\u2014\u2013\u2026\uff0c\u3002\uff01\uff1f\uff1b\uff1a]\s*)(?:(?:actually|wait|hold\s+on|no|please)[\s,]+)*(?:stop|cancel|abort)(?:\s+(?:it|that|this|now|please))?(?=$|[,.;:!?\u2014\u2013\u2026\uff0c\u3002\uff01\uff1f\uff1b\uff1a])|(?:^|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b])\u7b97\u4e86(?=$|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b]|\u5427|\u505c|\u522b|\u4e0d|\u6539|\u6362)|(?:^|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b])(?:\u5148\u505c\u4e0b|\u522b\u5f00\u4e86|\u53d6\u6d88\u6253\u5f00|\u6539\u6253\u5f00|\u6362\u6210\u6253\u5f00|\u6539\u6210\u6253\u5f00)|(?:^|[\s\uff0c,\u3002.!?\uff01\uff1f;\uff1b])(?:\u522b\u6253\u5f00|\u4e0d\u8981\u6253\u5f00|\u4e0d\u7528\u6253\u5f00)(?!\s*(?:\u522b\u7684|\u5176\u4ed6|\u5176\u5b83))/gi;

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[.,!?;:)\]]+$/, '').trim();
}

export function detectEarlyFirstStepRetraction(text: string): EarlyFirstStepRetractionKind | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const cueMatches = [...trimmed.matchAll(RETRACTION_CUE_GLOBAL)];
  if (cueMatches.length > 0) {
    const lastCue = cueMatches[cueMatches.length - 1];
    const cueStart = lastCue.index ?? 0;
    const afterCue = trimmed.slice(cueStart + lastCue[0].length).trim();
    if (afterCue && extractEarlyFirstStepCandidates(afterCue).length > 0) {
      return 'replace';
    }
  }

  if (REPLACEMENT_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    const candidates = extractEarlyFirstStepCandidates(trimmed);
    if (candidates.length > 0) return 'replace';
  }
  if (RETRACTION_STOP_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return 'stop';
  }
  return null;
}

// Match an imperative, not a mention of "front" elsewhere in the turn. Keep
// the remainder so reconciliation never discards an additional instruction.
const FRONT_COMMANDS = [
  /^(?:把|将)\s*([\p{L}\d .+-]{1,40}?)\s*(?:(?:放|移|切换?|调|带|提)(?:到|至)|置于)(?:最?前面|前台|最前端|顶层)/u,
  /^(?:打开|启动|开启)\s*(?:一下)?\s*([\p{L}\d .+-]{1,40}?)\s*[，,]?\s*(?:并且?|然后|再)?(?:请|帮我|给我)?(?:把它|将它)?(?:(?:放|移|切换?|调|带|提)(?:到|至)(?:最?前面|前台|最前端|顶层)|置顶)/u,
  /^切换?到\s*([\p{L}\d .+-]{1,40}?)(?=[，,。.!！?？]|然后|吧|$)/u,
  /^(?:bring|put|move|switch)\s+(?:the\s+)?([a-z0-9][a-z0-9 .+-]{0,40}?)\s+(?:(?:to|in|into)\s+(?:the\s+)?(?:front|foreground)|on top)\b/i,
  /^(?:open|launch|start)\s+(?:the\s+)?([a-z0-9][a-z0-9 .+-]{0,40}?)(?:\s+(?:for me|please))?(?:,\s*|\s+)(?:(?:and\s+)?(?:bring|put|move|switch)\s+it\s+)?(?:(?:to|in|into)\s+(?:the\s+)?(?:front|foreground)|on top)\b/i,
];

const WITHDRAW_FRONT_ZH =
  /(?:(?<!分)别|不要|不用|不必|不想|取消)\s*(?:再)?(?:(?:把|将)[\p{L}\d .+-]{1,40}?)?(?:前置|置顶|(?:放|移|切换?|调|带|提|置)(?:到|至|在|于)(?:最?前面|前台|最前端|顶层))/u;
const WITHDRAW_FRONT_EN =
  /\b(?:don['’]?t|do not|never|not)\s+(?:activate|foreground|(?:bring|put|move|switch)\s+[\w .+-]{1,40}?\s+(?:(?:to|in|into)\s+(?:the\s+)?(?:front|foreground)|on top))\b/i;

export function parseEarlyFrontRequest(text: string): { targetApp: string; rest: string } | undefined {
  const command = text.trim().replace(/^(?:(?:请|麻烦你?|帮我|给我)\s*|(?:please|can you|could you)\s+)+/i, '');
  for (const pattern of FRONT_COMMANDS) {
    const match = pattern.exec(command);
    if (!match) continue;
    if (/\b(?:don['’]?t|do not|never|not|maybe|or|instead)\b|别|不要|不用|不必|不想|或者|还是/i.test(match[0])) return;
    const targetApp = match[1].trim();
    if (!targetApp || VAGUE_CANDIDATE_TOKENS.has(targetApp.toLowerCase())
      || /\b(?:and|to|then|it)\b|^它$|^最?前面$|^前台$|并|然后|以及|打开|切到/i.test(targetApp)) return;
    // Never absorb a second action or a qualifier that already ended the
    // ordinary open target. Leave that candidate to the normal extractor.
    const openPattern = /^(?:open|launch|start)\b/i.test(command) ? EN_OPEN_APP_PATTERN : ZH_OPEN_APP_PATTERN;
    const open = command.matchAll(openPattern).next().value;
    if (open?.index === 0 && !open[1].trim().startsWith(targetApp)) return;

    const rest = command.slice(match[0].length).trim();
    // A later constraint may negate an unrelated action. Require a focus
    // verb or destination, not just a negated 把 clause.
    if (WITHDRAW_FRONT_ZH.test(rest) || WITHDRAW_FRONT_EN.test(rest)) return;
    return { targetApp, rest };
  }
}

export function extractEarlyFirstStepCandidates(text: string): EarlyFirstStepCandidate[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const results: EarlyFirstStepCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (action: EarlyFirstStepAction, label: string) => {
    const actionKey = canonicalEarlyActionKey(action);
    if (seen.has(actionKey)) return;
    seen.add(actionKey);
    const key = `${action.kind === 'open_application' ? 'app' : 'web'}_${results.length + 1}`;
    results.push({ key, action, label });
  };

  const webSpans: Array<{ start: number; end: number }> = [];
  for (const match of trimmed.matchAll(EXPLICIT_URL_PATTERN)) {
    const raw = stripTrailingPunctuation(match[0]);
    if (!raw) continue;
    webSpans.push({ start: match.index, end: match.index + raw.length });
    const url = raw.replace(/^(https?:\/\/)(.+)$/i, (_, scheme: string, rest: string) => {
      const [domain] = voiceDomains(rest);
      return domain?.raw === rest ? scheme + domain.url.slice('https://'.length) : raw;
    });
    pushCandidate({ kind: 'navigate', url }, raw);
  }

  for (const domain of voiceDomains(trimmed)) {
    if (webSpans.some(span => domain.start >= span.start && domain.start < span.end)) continue;
    webSpans.push(domain);
    pushCandidate({ kind: 'navigate', url: domain.url }, domain.raw);
  }

  const looksLikeUrl = (value: string): boolean =>
    /^(?:https?|file|javascript|data|about|chrome):/i.test(value)
    || /\.[a-z]{2,}(?:\/|$)/i.test(value);

  const pushApp = (rawName: string) => {
    const cleaned = rawName.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
    if (!cleaned || cleaned.length > 50 || /^(?:最?前面|前台|最前端|顶层)$/.test(cleaned)) return;
    if (looksLikeUrl(cleaned)) return;
    if (VAGUE_CANDIDATE_TOKENS.has(cleaned.toLowerCase())) return;
    pushCandidate({ kind: 'open_application', targetApp: cleaned }, cleaned);
  };

  const front = parseEarlyFrontRequest(trimmed);
  const commandEnd = front ? trimmed.length - front.rest.length : 0;
  if (front && !webSpans.some(span => span.start < commandEnd)) pushApp(front.targetApp);

  for (const pattern of [EN_OPEN_APP_PATTERN, EN_ALT_APP_PATTERN, ZH_OPEN_APP_PATTERN, ZH_ALT_APP_PATTERN]) {
    for (const match of trimmed.matchAll(pattern)) {
      if (match.index < commandEnd) continue;
      // A partial "把…切到最" names a destination, never an app called 最.
      if (pattern === ZH_OPEN_APP_PATTERN && /^切换?到/.test(match[0])
        && /[把将][^，,。]*$/.test(trimmed.slice(0, match.index))) continue;
      const end = match.index + match[0].length;
      const start = end - match[1].length;
      if (!webSpans.some(span => start < span.end && end > span.start)) pushApp(match[1]);
    }
  }

  return results;
}

function isValidProbability(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function readChoice(answer: unknown): { choice: string; confidence: number } | null {
  if (!answer || typeof answer !== 'object') return null;
  const record = answer as Partial<JevChoiceAnswer>;
  if (typeof record.choice !== 'string' || !isValidProbability(record.confidence)) return null;
  return { choice: record.choice, confidence: record.confidence };
}

function readNoul(answer: unknown): number | null {
  if (!answer || typeof answer !== 'object') return null;
  const value = (answer as Partial<JevNoulAnswer>).noul;
  return isValidProbability(value) ? value : null;
}

async function defaultProductionJevCall(
  state: Record<string, unknown>,
  questions: Parameters<JevSystemOneCall>[1],
  options?: Parameters<JevSystemOneCall>[2],
) {
  if (resolveJevRoute() === null) {
    const error = new Error('[typesafe] Jev route unavailable for voice early first step') as Error & { code: string };
    error.code = 'TYPESAFE_KEY_MISSING';
    throw error;
  }
  return productionSystemOne(state, questions, options);
}

/**
 * 判官拒掉一次提前打开时留下的结构化定案。分数显式可空：回答残缺时哪一格
 * 没量出来就是 null，不能把「没打分」和「低分」揉在一起。reason 受控词表，
 * 与 voiceInterruptCandidates 的 jev 段原因一一对应，绝不含字幕、目标或 prompt。
 */
interface VoiceEarlyFirstStepJudgeRejection {
  reason: 'judge_unavailable' | 'invalid_response' | 'kind_defer' | 'target_none' | 'low_confidence' | 'unknown_target' | 'kind_mismatch' | 'judge_error';
  kindConfidence: number | null;
  targetConfidence: number | null;
  readyNoul: number | null;
}

/** 调用方传进来的出参：判官返回 null 时填上为什么拒；返回 verdict 时保持 undefined。 */
export type VoiceEarlyFirstStepJudgeDiagnostics = { rejection?: VoiceEarlyFirstStepJudgeRejection };

export async function judgeVoiceEarlyFirstStepWithJev(
  input: {
    text: string;
    stage: 'partial' | 'final';
    assistantSaying?: string;
    candidates?: EarlyFirstStepCandidate[];
  },
  call?: JevSystemOneCall,
  diagnostics?: VoiceEarlyFirstStepJudgeDiagnostics,
): Promise<EarlyFirstStepVerdict | null> {
  if (!isVoiceEarlyFirstStepEnabled()) return null;
  const candidates = input.candidates ?? extractEarlyFirstStepCandidates(input.text);
  if (candidates.length === 0) return null;

  const guard = (value: string) => guardSensitiveText(value, { surface: 'telemetry', mode: 'model-context' });
  const foreground = candidates.length === 1 && candidates[0].action.kind === 'open_application'
    && !!parseEarlyFrontRequest(input.text);
  const candidateState: Record<string, { kind: string; label: string }> = {};
  const candidateCriteria: Record<string, string> = {};
  const candidateByKey = new Map<string, EarlyFirstStepCandidate>();
  for (const candidate of candidates) {
    const safeLabel = guard(candidate.label);
    candidateState[candidate.key] = { kind: candidate.action.kind, label: safeLabel };
    candidateCriteria[candidate.key] =
      candidate.action.kind === 'open_application'
        ? foreground ? `Bring desktop application "${safeLabel}" to the front.` : `Open desktop application "${safeLabel}".`
        : `Navigate to web destination "${safeLabel}".`;
    candidateByKey.set(candidate.key, candidate);
  }

  const state: Record<string, unknown> = {
    utterance_text: guard(input.text.trim()),
    transcript_stage: input.stage,
    candidates: candidateState,
  };
  const saying = input.assistantSaying?.trim().slice(-ASSISTANT_TAIL_CHARS);
  if (saying) state.assistant_currently_saying = guard(saying);

  const questions = buildVoiceEarlyFirstStepQuestions(candidateCriteria, foreground);
  const systemOne = call ?? defaultProductionJevCall;

  try {
    const answers = await systemOne(state, questions, {
      timeoutMs: VOICE_EARLY_FIRST_STEP_THRESHOLDS.timeoutMs,
    });
    const kindAnswer = readChoice(answers.early_first_step_kind);
    const targetAnswer = readChoice(answers.early_first_step_target);
    const readyNoul = readNoul(answers.early_first_step_confident);

    const measured = {
      kindConfidence: kindAnswer?.confidence ?? null,
      targetConfidence: targetAnswer?.confidence ?? null,
      readyNoul,
    };
    const reject = (reason: VoiceEarlyFirstStepJudgeRejection['reason']): null => {
      if (diagnostics) diagnostics.rejection = { reason, ...measured };
      return null;
    };
    if (!kindAnswer || !targetAnswer || readyNoul === null) {
      logger.warn('voice early first-step judge answer malformed; deferring to full turn');
      return reject('invalid_response');
    }
    if (kindAnswer.choice !== 'open_app' && kindAnswer.choice !== 'navigate_url') {
      return reject('kind_defer');
    }
    if (targetAnswer.choice === VOICE_EARLY_FIRST_STEP_TARGET_NONE) {
      return reject('target_none');
    }
    if (
      kindAnswer.confidence < VOICE_EARLY_FIRST_STEP_THRESHOLDS.minChoiceConfidence
      || targetAnswer.confidence < VOICE_EARLY_FIRST_STEP_THRESHOLDS.minTargetConfidence
      || readyNoul < VOICE_EARLY_FIRST_STEP_THRESHOLDS.minReadyNoul
    ) {
      return reject('low_confidence');
    }
    const chosen = candidateByKey.get(targetAnswer.choice);
    if (!chosen) {
      logger.warn('voice early first-step judge picked unknown candidate; deferring to full turn');
      return reject('unknown_target');
    }
    const kindMatches =
      (kindAnswer.choice === 'open_app' && chosen.action.kind === 'open_application')
      || (kindAnswer.choice === 'navigate_url' && chosen.action.kind === 'navigate');
    if (!kindMatches) {
      logger.warn('voice early first-step judge kind/target mismatch; deferring to full turn');
      return reject('kind_mismatch');
    }
    return {
      action: chosen.action,
      kind: kindAnswer.choice,
      targetKey: chosen.key,
      kindConfidence: kindAnswer.confidence,
      targetConfidence: targetAnswer.confidence,
      readyNoul,
    };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code !== 'TYPESAFE_KEY_MISSING') {
      logger.warn('voice early first-step judge failed; deferring to full turn', {
        code: typeof code === 'string' ? code : 'unknown',
      });
    }
    if (diagnostics) {
      diagnostics.rejection = {
        reason: code === 'TYPESAFE_KEY_MISSING' ? 'judge_unavailable' : 'judge_error',
        kindConfidence: null,
        targetConfidence: null,
        readyNoul: null,
      };
    }
    return null;
  }
}
