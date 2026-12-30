import type { AgentEvent, Message } from '../../../shared/contract';
import { CUA_HAND_BACK_REPLY_ID_PREFIX } from '../../../shared/constants/cuaSensitiveStep';
import { missingScreenMarkText } from '../../../shared/i18n/missingScreenMark';
import { getDatabase } from '../../services/core/databaseService';
import type { RuntimeContext } from './runtimeContext';

// Only the continuation immediately following one accepted delegation. Do not infer
// ownership from a task name, the user's language, or the latest report in a session.
export function pointingContinuation(ctx: RuntimeContext) {
  if (ctx.auxiliaryRun || ctx.historyVisibility === 'meta') return;
  const messages = ctx.messages;
  const receipt = messages?.findLast(m => m.role !== 'system');
  if (receipt?.role !== 'tool' || receipt.toolResults?.length !== 1) return;
  const [result] = receipt.toolResults;
  const meta = result.metadata?.sessionTask as { outcome?: unknown; tasks?: { taskId?: unknown }[] } | undefined;
  if (!result.success || (meta?.outcome !== 'accepted' && meta?.outcome !== 'queued')) return;
  const taskId = meta.tasks?.length === 1 && meta.tasks[0]?.taskId;
  if (typeof taskId !== 'string' || !taskId) return;
  const owner = messages.findLast(m => m.role === 'assistant' || m.role === 'user');
  const call = owner?.toolCalls?.length === 1 ? owner.toolCalls[0] : undefined;
  if (owner?.role !== 'assistant' || call?.name !== 'delegate_task' || call.id !== result.toolCallId) return;
  const prompt = call.arguments?.prompt;
  if (typeof prompt !== 'string' || !/point_on_screen|屏幕|on[ -]screen|on (?:my|the|your) screen/i.test(prompt)) return;
  return { taskId, turnId: owner.metadata?.correlation?.turnId };
}

function isProgress(sentence: string) {
  // A separate answer, question or file reference is not a handoff.
  if (/[?？]|https?:|\]\(|[\w-]+\.\w{2,}/iu.test(sentence)) return false;
  const status = /^(?:后台(?:任务|助手)?|标注任务|「[^」]+」|我(?:已|正在|还在|会)|正在|稍后|结果|完成后|找到后|标好后)/u;
  const update = /(?:正在|仍在|还在|已开始|已交给|已派给|已经交给|稍后|结果一|完成后|找到后|标好后|出来后|等结果)/u;
  const pointing = /后台|屏幕|登录|窗口|控件|按钮|标注|指给|位置|标出|结果.*告诉你/u;
  if (status.test(sentence) && update.test(sentence) && pointing.test(sentence)) return true;
  // A progress update may omit the subject ("Still waiting ..."). Require
  // a pointing or delegation reference for these fragments.
  const subject = /\b(?:background|helper|screen|window|sign[ -]in|button|pointer|pointing)\b/iu;
  const ongoing = /^(?:i(?:['’]m| am) )?(?:still |currently |now )?(?:waiting|working)\b/iu;
  if (ongoing.test(sentence) && subject.test(sentence)) return true;

  const delegated = /^(?:i(?:['’]ve| have)? (?:handed|delegated|sent|started|asked)|(?:handed|delegated|sent|started|asked)(?= .*\b(?:background|helper)\b))\b/iu;
  const active = /^(?:the |a )?(?:(?:background|pointer|on[ -]screen|screen|sign[ -]in|window|button|pointing) )?(?:task|check|helper|agent) is (?:still )?(?:looking|working|running|checking)\b/iu;
  const promise = /^i(?:['’]ll| will) (?:report|let you know|tell you|show you|update you|work on|point out)\b/iu;
  const handoff = delegated.test(sentence) || active.test(sentence) || promise.test(sentence)
    || /^(?:still working|i(?:['’]m| am) (?:waiting|looking|checking|locating))\b/iu;
  return handoff && (subject.test(sentence) || /\b(?:report back|result|finishes)\b/iu.test(sentence));
}

// The same object is passed to persistence and then to onEvent. Keep the decision
// atomic even if a report arrives between those two calls. No message/schema flag.
const superseded = new WeakSet<Message>();

export function dropSupersededProgress(ctx: RuntimeContext, message: Message): boolean {
  if (message.role !== 'assistant' || message.toolCalls?.length || message.isMeta || !message.content) return false;
  const pending = pointingContinuation(ctx);
  if (!pending) return false;
  const sentences = message.content.trim().split(/(?<=[。！？])\s*|(?<=[.!?])\s+|\n+/u);
  if (!sentences.every(isProgress)) return false;
  try {
    const report = getDatabase().getMessageById(ctx.sessionId, CUA_HAND_BACK_REPLY_ID_PREFIX + pending.taskId);
    if (report?.role !== 'assistant' || report.isMeta || !report.content) return false;
    const parent = report.metadata?.correlation?.turnId;
    if (parent && pending.turnId && parent !== pending.turnId) return false;
    if (!report.content.startsWith(missingScreenMarkText('zh', false))
      && !report.content.startsWith(missingScreenMarkText('en', false))) return false;
    superseded.add(message);
    ctx.turn.resetStreamedContent();
    return true;
  } catch {
    // Without a verified reply, keep the foreground update.
    return false;
  }
}

export function publishUnlessSuperseded(publish: (event: AgentEvent) => void) {
  // Intercept calls only. Preserve the event sink's instrumentation and receiver.
  return new Proxy(publish, {
    apply(target, receiver, args: [AgentEvent]) {
      const [event] = args;
      if (event.type === 'message' && superseded.has(event.data)) return;
      Reflect.apply(target, receiver, args);
    },
  });
}
