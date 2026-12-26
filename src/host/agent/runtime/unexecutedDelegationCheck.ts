import type { Message } from '../../../shared/contract';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { currentMessages } from './documentEvidenceBoundary';

const BACKGROUND_DELEGATION_TOOLS = new Set(['delegate_task', 'spawn_agent']);

const FAKE_DELEGATION_CLAIM_PATTERN = /已(?:把|将|经)?[^。！？!?\n]{0,24}(?:交给后台|派给后台|派发到后台|派发给后台|转交后台|交由后台|转入后台|交给子代理)|已(?:在后台|经在后台)(?:开始|启动|处理|制作|生成|执行)|(?:handed off|delegated|dispatched)\s+(?:this|the|it|[^.!?\n]{0,30})\s+to\s+(?:the\s+|a\s+)?background/i;
const FAKE_DELEGATION_NEGATION_OR_QUESTION = /(?:尚未|还没|没有|未曾|未能|无法|并未|没能|不要|不会|无需|是否|吗|？|\?|not\s+(?:yet\s+)?(?:handed|delegated|dispatched|started)|did\s+not\s+(?:delegate|dispatch|start))/i;

function runSucceededWithDelegationTool(messages: readonly Message[]): boolean {
  const active = currentMessages(messages);
  const succeeded = new Set(
    active.flatMap((message) => (message.toolResults ?? []).filter((result) => result.success).map((result) => result.toolCallId)),
  );
  return active.some((message) => (message.toolCalls ?? []).some((call) => (
    succeeded.has(call.id) && BACKGROUND_DELEGATION_TOOLS.has(call.name.toLowerCase())
  )));
}

/**
 * Detects an assistant reply claiming work was handed off to a background task
 * when no delegate_task/spawn_agent call actually succeeded in the current turn.
 */
export function claimsUnexecutedBackgroundDelegation(finalText: string, messages: readonly Message[]): boolean {
  if (!finalText.trim()) return false;
  const active = currentMessages(messages);
  const latestUser = active.find((message) => message.role === 'user');
  if (latestUser && isBackgroundWakeMessage(latestUser)) return false;
  if (runSucceededWithDelegationTool(messages)) return false;
  return finalText
    .split(/[。！？!?\n]+/)
    .some((sentence) => FAKE_DELEGATION_CLAIM_PATTERN.test(sentence) && !FAKE_DELEGATION_NEGATION_OR_QUESTION.test(sentence));
}
