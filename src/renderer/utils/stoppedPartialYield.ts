// ============================================================================
// stoppedPartialYield - 停止留下的半截回答何时让位给重跑的新回答
//
// 用户停止 → 点「继续」：宿主按同一条源消息、同一个 runId 重跑，不新增用户消息
// （continueParkedDurableRun → resumeExistingDurableRun）。停止时落库的半截回答
// （正文尾带 [cancelled]）仍在这一轮里，重跑的新回答接在它后面——不让位就是同一轮
// 两份列表（N-FIX-CONTINUE-AFTER-STOP-DUPLICATE-PARTIAL-LIST）。
//
// 规则只有一条，直播（渲染层草稿）与重载（库里的行）走同一投影、同一判据：
// 重跑吐出第一段可见正文起，半截回答让位；出字前半截照常显示，不留空白；
// 重跑没出字又被停，半截照留。中间隔着用户行（新提问、转向、定时唤醒的隐藏输入……）
// 就不是同一次重跑，半截不动。库里的行原样保留，只是不再上屏。
// ============================================================================
import type { Message } from '@shared/contract';
import { isStreamRecoveryMessage } from './streamRecoveryMessage';
import { isToolResultEcho } from '@shared/toolResultEcho';

/** host 写在中断正文尾部的协议标记；剥掉后剩下的才是用户看得到的正文。 */
export const PROTOCOL_MARKERS = /\[cancelled\]|\[approval-withdrawn\]|\[未完成\s*[—-]\s*切换会话中断\]|\[连接中断\s*[—-]\s*部分回答已保留\]/giu;

/** 正文优先看 content；content 为空（正文只落在 content_parts 里）才看文本分片。 */
function visibleAnswerText(message: Message): string {
  const raw = message.content?.trim()
    ? message.content
    : (message.contentParts ?? []).map((part) => (part.type === 'text' ? part.text : '')).join('\n');
  return raw.replace(PROTOCOL_MARKERS, '').trim();
}

/**
 * 重跑吐出的回答正文：普通助手行且有可见字。宿主通知 / 自动化回执 / 报错卡 / 快照回填
 * 都不算——快照回填由 bareInterruptionNode 的 recovery 判据单独接管。
 */
function isRerunAnswerText(message: Message): boolean {
  if (message.role !== 'assistant' || message.isMeta || message.source) return false;
  if (isStreamRecoveryMessage(message)) return false;
  const metadata = message.metadata;
  if (metadata?.agentError || metadata?.envAssist || metadata?.automation || metadata?.memberInput) return false;
  const text = visibleAnswerText(message);
  return Boolean(text) && !isToolResultEcho(text);
}

/**
 * 这条停止行的半截正文是否已被同一条源消息的重跑回答取代：往后扫到第一段重跑正文即取代；
 * 先碰到用户行（运行中补充除外，它属于在跑的这次重跑）就不是同一次重跑。
 *
 * 判据是结构性的，不核对 runId / 源消息 id（库里的消息行没有这两个键）。前提：续跑不写用户行，
 * 停止行之后、下一条用户行之前的普通助手正文只会来自重跑。宿主以后若新增「不经用户输入、
 * 直接落一条带正文的助手行」的通知，必须带 metadata 标记（见 isRerunAnswerText；source 不落库，
 * 只在直播里有效），否则会被当成重跑回答、把半截顶掉。
 */
export function isStoppedPartialSuperseded(msg: Message, all: Message[]): boolean {
  const start = all.indexOf(msg);
  if (start < 0) return false;
  for (let index = start + 1; index < all.length; index += 1) {
    const next = all[index];
    if (next.role === 'user') {
      if (next.metadata?.workbench?.runtimeInputMode === 'supplement') continue;
      return false;
    }
    if (isRerunAnswerText(next)) return true;
  }
  return false;
}
