// ============================================================================
// 挂断意图匹配（A1，2026-07-30）
//
// 用户说「挂断」，模型答「好的，通话结束」然后**不调 end_call**，电话继续开着——
// 四次真机复现，三轮 prompt 强化全败。所以这条闸是机制的：host 自己看用户的 final
// 字幕，命中就走既有的 end_call 收线链，不再等模型自觉。
//
// 整轮必须能解析成独立收线指令。提问、引述和未消费的上下文都保留通话。
// ============================================================================

import { isAcknowledgement } from './voiceTurnTaking';
import { VOICE_HANGUP_INTENT_PHRASES } from '../../../shared/constants/voice';

/** 句尾标点先剥掉：ASR 会给「挂断。」，也会给「挂断」。 */
const TRAILING_PUNCTUATION = /[\s。．.，,、！!？?~～…·]+$/;

/** 句尾语气词。剥掉再比一次，「先这样吧」「就这样了」才算数。 */
const TRAILING_PARTICLES = /[吧啦呀哦喔嗯呢咯喽了]+$/;

/** 词条前紧邻这些字就不是挂断：「别挂断」「先不要结束通话」「不能挂断」。 */
const NEGATIONS = ['不', '不要', '不用', '不想', '不能', '别', '没', '甭'];

// A closed command grammar. Punctuation carrying question/quotation semantics
// is never discarded. The suffix fuzzy matcher below is telemetry only.
const calls = new Set<string>(VOICE_HANGUP_INTENT_PHRASES);
function closingClause(clause: string): boolean {
  // Consume the action before its particles. The last character of a
  // complete verb may itself be an aspect particle, as in 挂了 + 吧.
  for (const action of calls) {
    if (clause.startsWith(action) && !clause.slice(action.length).replace(TRAILING_PARTICLES, '')) return true;
  }
  return false;
}

// Parse a subject, modal and time modifier in order. No free span may
// intervene between them and the action. Backtrack when the modifier
// belongs to the action itself (先这样).
const slots = [
  ['请', '那', '今天'],
  ['我', '你', '帮我'],
  ['可以', '要'],
  ['先', '就'],
];

function command(text: string, slot = 0): boolean {
  if (closingClause(text)) return true;
  if (slot === slots.length) return false;
  return command(text, slot + 1) || slots[slot].some((prefix) =>
    text.startsWith(prefix) && command(text.slice(prefix.length), slot + 1));
}

function courtesy(text: string): boolean {
  if (isAcknowledgement(text) || text === '好了' || text === '没事了') return true;
  const thanks = text.startsWith('谢谢') ? text.slice(2) : undefined;
  return thanks !== undefined && ['', '你', '您'].includes(thanks.replace(TRAILING_PARTICLES, ''));
}

function editDistanceAtMostOne(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left === right) return true;

  let leftIndex = 0;
  let rightIndex = 0;
  let edits = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  return edits + Number(leftIndex < left.length || rightIndex < right.length) <= 1;
}

function hasNearMissSuffix(tail: string, phrase: string): boolean {
  // 两三个字允许一次编辑会把「再说」≈「再见」这类普通话误报；至少四字才有可用区分度。
  if (phrase.length < 4) return false;
  if (phrase.length > tail.length) return false;
  const candidate = tail.slice(-phrase.length);
  const before = tail.slice(0, -phrase.length);
  return !NEGATIONS.some((word) => before.endsWith(word))
    && editDistanceAtMostOne(candidate, phrase);
}

function closingParts(text: string): string[] {
  return text.trim().normalize('NFKC').split(/[，,。.!、\s]+/u).filter(Boolean);
}

// An independent farewell following unresolved context is only enough to
// offer a voice confirmation when the model also proposes ending the call.
// A suffix in a sentence is not a standalone act.
export function needsHangupConfirmation(text: string): boolean {
  const parts = closingParts(text);
  return parts.length > 1 && detectHangupIntent(parts[parts.length - 1]);
}

/** 这句话是不是在说「挂了吧」。只喂用户说的话，绝不喂 assistant 字幕。 */
export function detectHangupIntent(text: string): boolean {
  const clauses = closingParts(text);
  while (clauses.length && courtesy(clauses[0])) clauses.shift();
  if (!clauses.length) return false;
  return clauses.every((clause) => command(clause) ||
    (clause.endsWith('拜拜') && command(clause.slice(0, -2))));
}

/**
 * 正式词表的低置信盲区探针，只用于日志，不参与挂断。
 *
 * 它从同一份正式词表计算句尾的一次编辑距离近邻，不维护第二张「疑似挂断词」清单。
 * 因而新增正式词条会自动扩大可观测边界；否定前缀、句尾和语气词保护与正式闸一致。
 */
export function detectHangupIntentNearMiss(text: string): boolean {
  if (detectHangupIntent(text)) return false;
  const tail = text.trim().replace(TRAILING_PUNCTUATION, '');
  if (!tail) return false;
  const bare = tail.replace(TRAILING_PARTICLES, '');
  return VOICE_HANGUP_INTENT_PHRASES.some(
    (phrase) => hasNearMissSuffix(tail, phrase) || hasNearMissSuffix(bare, phrase),
  );
}
