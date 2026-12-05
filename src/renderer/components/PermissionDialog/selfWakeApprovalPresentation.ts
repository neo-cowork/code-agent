// ============================================================================
// 自唤醒审批卡（sleep_until / wake_on / wake_on_event）：标题、问句、后果行与详情行。
// 卡面说清什么时候回来（本地时间或「2 小时后」）、等哪个自动化、会不会被用户回来取消；
// 不出工具名、ISO 时间、PT2H 时长，也不出两行都叫「详情」的逐参数预览。
// 「再发消息会取消」只对定时唤醒成立，与 services/wake/userReturn.ts 同口径。
// ============================================================================

import { redactCredentialText } from '@shared/security/secretPatterns';
import type { Translations } from '../../hooks/useI18n';
import { selfWakeWhen } from '../../utils/selfWakeCopy';
import type { PermissionRequest } from './types';

function plainText(value: unknown): string {
  return typeof value === 'string' ? redactCredentialText(value.trim()) : '';
}

/** wake_on 等的自动化名：宿主按 job_id 查到名字才放进 preview.summary（查不到时 summary 就是工具名）。 */
function automationName(request: PermissionRequest): string | undefined {
  const summary = plainText(request.details.preview?.summary);
  return summary && summary !== request.tool ? summary : undefined;
}

export function describeSelfWakeApproval(
  request: PermissionRequest,
  t: Translations,
): { title: string; question: string; consequence: string } {
  const s = t.decisionCard.permission.selfWake;
  if (request.tool === 'sleep_until') {
    const when = selfWakeWhen(request.details.until, t);
    return {
      title: s.titleTime,
      question: when ? (when.kind === 'at' ? s.questionAt : s.questionIn).replace('{when}', () => when.text) : s.questionTime,
      consequence: s.consequenceTime,
    };
  }
  const event = request.tool === 'wake_on_event' ? plainText(request.details.event) : '';
  const name = request.tool === 'wake_on' ? automationName(request) : undefined;
  return {
    title: request.tool === 'wake_on_event' ? s.titleEvent : s.titleJob,
    question: event
      ? s.questionEvent.replace('{event}', () => event)
      : name ? s.questionJob.replace('{automation}', () => name) : s.questionJobUnnamed,
    consequence: s.consequenceAutomation,
  };
}

/** 展开详情：等的自动化（wake_on 查到名字时）+ 回来后要做的事，各一行、带自己的标签。 */
export function selfWakeDetailRows(request: PermissionRequest, t: Translations): Array<{ label: string; value: string }> {
  const s = t.decisionCard.permission.selfWake;
  const name = request.tool === 'wake_on' ? automationName(request) : undefined;
  const reason = plainText(request.details.reason);
  return [
    ...(name ? [{ label: s.automationLabel, value: name }] : []),
    ...(reason ? [{ label: s.reasonLabel, value: reason }] : []),
  ];
}
