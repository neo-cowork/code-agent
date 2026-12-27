// ============================================================================
// 打断候选的存储形状与解析
//
// 从 voiceSessionService 抽出来的原因有两条，缺一条都不该动它：
//  1. 它只吃 interruption 这一小块状态，却被写成吃整个 ActiveSession——解析候选
//     根本不需要知道 WS、上游 handle、播报队列长什么样。
//  2. voiceSessionService 的有效行数已经顶在 god-file 门的天花板（main 上正好 1000/1000），
//     任何新功能都进不去。把本来就该独立的一块搬出来，比把新功能压成一行诚实。
// ============================================================================

import type { VoiceInterruptClassification } from '../../../shared/contract/voice';

/**
 * 提前第一步「没接受」的定案阶段。受控词表：加一档就在这里加，调用处不许拼串。
 * 停顿检测（input）/ 候选提取（candidates）/ 声纹闸（speaker）/ Jev 判定（jev）/ 过时失效（stale）。
 */
type VoiceEarlyFirstStepRejectStage = 'input' | 'candidates' | 'speaker' | 'jev' | 'stale';

/** 每个阶段内的细分原因，同样是受控词表。 */
type VoiceEarlyFirstStepRejectReason =
  | 'no_pre_stop_partial'
  | 'late_partial'
  | 'no_candidate'
  | 'ambiguous_candidates'
  | 'speaker_mismatch'
  | 'speaker_unverified'
  | 'judge_unavailable'
  | 'invalid_response'
  | 'kind_defer'
  | 'target_none'
  | 'low_confidence'
  | 'unknown_target'
  | 'kind_mismatch'
  | 'judge_error'
  | 'stale_verdict'
  | 'transcript_revised'
  | 'decision_incomplete';

/**
 * 一次提前第一步拒绝的结构化记录。三个置信度显式可空：
 * null = 该次判定根本没量出这个分数（judge 不可用、回答残缺、输入/候选阶段就走不到打分），
 * 落日志时必须原样写出 null，让回放能区分「低分被拒」和「压根没打分」。
 */
export interface VoiceEarlyFirstStepRejection {
  stage: VoiceEarlyFirstStepRejectStage;
  reason: VoiceEarlyFirstStepRejectReason;
  kindConfidence: number | null;
  targetConfidence: number | null;
  readyNoul: number | null;
}

export interface VoiceInterruptCandidate {
  itemId?: string;
  startedAt: number;
  durationMs?: number;
  assistantPlaying?: boolean;
  /** 打断发生时助手已播了多久（renderer 上报）。证据层的「早重叠」维吃它。 */
  playedMs?: number;
  classification?: VoiceInterruptClassification;
  classificationSource?: 'empty-text-fallback' | 'transcript';
  emptyTextFallbackObserved?: boolean;
  decided: boolean;
  /** final 已到、正在等插话判官（Jev）改判；期间不重复发起。 */
  judging?: boolean;
  cancelledResponseId?: string;
  responseRequested: boolean;
  finalGraceTimer?: NodeJS.Timeout;
  /** 方案 A：true_interrupt 后先 hold，确认才丢、超时则恢复。 */
  falseInterruptionState?: 'held' | 'confirmed' | 'revoked';
  /** 用户还在说时已经拿 partial 问过一次判官（每段只问一次）。 */
  earlyJudged?: boolean;
  /** 已收到这一段的 speech.stopped；反悔窗从这一刻起算。 */
  speechStopped?: boolean;
  /** Final transcript arrived for this utterance. */
  finalReceived?: boolean;
  /** Latest non-empty transcript observed for this utterance. */
  latestTranscriptText?: string;
  /** Early first-step judge is currently in flight for this utterance. */
  earlyOpenJudging?: boolean;
  /** Bounded early first step was dispatched for this utterance. */
  earlyOpenDispatched?: boolean;
  /** Canonical action key of the dispatched early first step (used to detect direct target rewrites). */
  earlyOpenActionKey?: string;
  /** Utterance retracted or replaced its early first step. */
  earlyOpenRetracted?: boolean;
  /** Retraction mode for this utterance: pure stop suppresses follow-on response; replace allows new target. */
  earlyOpenRetractionMode?: 'stop' | 'replace';
  /** Exact trimmed captions actually sent to the judge, excluding speaker-only checks. */
  earlyOpenJudgedTexts?: Set<string>;
  earlyOpenAssistantSaying?: string;
  /** 停说前就到了的非空 partial（提前打开评估只吃得进这种输入）。 */
  earlyOpenPreStopInputSeen?: boolean;
  /** 停说之后才到的非空 partial—— transcription 滞后，提前窗口已经关了。 */
  earlyOpenLatePartialSeen?: boolean;
  /** 最近一次评估留下的拒绝定案；随字幕修订被逐次覆盖，最后一条赢。 */
  earlyOpenRejection?: VoiceEarlyFirstStepRejection;
  /** 拒绝回执每段只出一条；接受或反悔的段不出。 */
  earlyOpenRejectEmitted?: boolean;
  falseInterruptionTimer?: NodeJS.Timeout;
}

/** 一通电话内的打断候选池。currentCandidateId 是「最近一次 speech_started」。 */
export interface VoiceInterruptCandidateStore {
  currentCandidateId: string | null;
  candidates: Map<string, VoiceInterruptCandidate>;
}

export interface ResolvedVoiceInterruptCandidate {
  candidateId: string;
  candidate: VoiceInterruptCandidate;
}

/**
 * **严格**按 itemId 找，找不到就是 undefined——绝不回落到「当前候选」。
 *
 * 与 resolveInterruptCandidate 的区别不是写法而是语义：那个是「尽力找一个能用的候选」，
 * 这个是「就要这一条，没有就是没有」。字幕抑制那类按分类结果做决定的地方必须用这个，
 * 回落过去会拿到别的候选的分类，把不该抑制的片段抑制掉。
 */
export function findVoiceInterruptCandidateByItemId(
  store: VoiceInterruptCandidateStore,
  itemId?: string,
): ResolvedVoiceInterruptCandidate | undefined {
  if (!itemId) return undefined;
  for (const [candidateId, candidate] of store.candidates) {
    if (candidate.itemId === itemId) return { candidateId, candidate };
  }
  return undefined;
}

/**
 * itemId 优先于 candidateId 优先于「当前候选」。
 *
 * 顺序不能反：itemId 是上游给的硬绑定，而「当前候选」只是最近一次 speech_started——
 * 用户连说两句时，晚到的字幕属于前一句，落到「当前」就会把判定记在错误的候选上。
 */
export function resolveInterruptCandidate(
  store: VoiceInterruptCandidateStore,
  identity: { candidateId?: string; itemId?: string } = {},
): ResolvedVoiceInterruptCandidate | undefined {
  const byItemId = findVoiceInterruptCandidateByItemId(store, identity.itemId);
  if (byItemId) return byItemId;
  const candidateId = identity.candidateId ?? store.currentCandidateId;
  if (!candidateId) return undefined;
  const candidate = store.candidates.get(candidateId);
  return candidate ? { candidateId, candidate } : undefined;
}
