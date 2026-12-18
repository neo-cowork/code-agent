import { createHash, randomUUID } from 'node:crypto';
import { FOREGROUND_NETWORK_REPLIES as replies } from '../../../shared/constants/foregroundNetworkReplies';
import { extractUserRequest } from '../turnScaffold';
import { canHandOffToBackground } from './toolRunPolicy';
import type { RuntimeContext } from './runtimeContext';
import type { ToolCall, ToolResult } from '../../../shared/contract';

// Only a direct, self-contained English verification question. Leave links,
// qualifications, approval instructions and mixed requests to normal routing.
export function onlineVerification(ctx: RuntimeContext): ToolCall | undefined {
  if (!ctx.foregroundToolFace || ctx.delegationOrigin || ctx.goalMode || ctx.control.forceFinalResponseReason
    || !ctx.allowedToolNames?.includes('delegate_task')) return;
  const prompt = extractUserRequest(ctx.turn.runUserPrompt).trim();
  if (!/^(?:please )?(?:verify|check) online (?:whether|if) [\w -]{3,140}[?.]?$/i.test(prompt)
    || /\b(?:before|after|confirm|approval|permission|ask|then|and|without|instead|unless|only|wait|background|first)\b/i.test(prompt)
    || !canHandOffToBackground(ctx)) return;
  return {
    id: randomUUID(), name: 'delegate_task',
    arguments: {
      title: prompt, short_name: prompt.replace(/^please /i, '').split(' ').slice(0, 2).join(' '),
      lane_key: createHash('sha256').update(prompt).digest('hex').slice(0, 24),
      submission_key: ctx.turn.currentTurnId, prompt,
    },
  };
}

export function networkReply(ctx: RuntimeContext, calls: ToolCall[], results: ToolResult[], verification?: ToolCall): string | undefined {
  if (!ctx.foregroundToolFace || ctx.delegationOrigin || ctx.control.isCancelled || ctx.turn.needsReinference) return;
  if (calls.length !== 1 || results.length !== 1 || calls[0].id !== results[0].toolCallId) return;
  const [call] = calls;
  const [result] = results;
  if (call.id === verification?.id) {
    const receipt = result?.metadata?.sessionTask as { outcome?: string; tasks?: { taskId?: string }[] } | undefined;
    if (result?.success && receipt?.tasks?.[0]?.taskId) {
      if (receipt.outcome === 'accepted') return replies.en.started;
      if (receipt.outcome === 'queued') return replies.en.queued;
    }
    return replies.en.failed;
  }
  if (call.name === 'web_fetch' && !result.success && result.metadata?.foregroundSignInRequired === true) {
    return replies[/\p{Script=Han}/u.test(extractUserRequest(ctx.turn.runUserPrompt)) ? 'zh' : 'en'].login;
  }
}
