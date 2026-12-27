// 停车审批（pending_approvals）呈现常量（N-PARKED-APPROVAL-SURVIVE-RESTART-PERSIST）。
import { OUTBOUND_APPROVAL_DEGRADE_FEEDBACK } from '../i18n/outboundApprovalDegrade';

/**
 * 停车审批参数预览（argsPreview）脱敏后的截断上限。预览只要「一眼可辨这步要干什么」，
 * 完整入参不入库（库文件、收件箱渲染、SSE 事件三处都背着这份字符串，别放大）。
 */
export const PARKED_APPROVAL_PREVIEW_MAX_CHARS = 300;

/** Request details that make up the argument preview, in display order. */
export const PARKED_APPROVAL_PREVIEW_FIELDS = ['command', 'path', 'filePath', 'url', 'changes', 'replyText'] as const;

/** 重启后被自动作废的停车审批，在自动化收件箱里保留这么久的灰色只读留痕（3 天）。 */
export const PARKED_APPROVAL_VOIDED_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

/** Model instructions after an unattended outbound approval expires. */
export const OUTBOUND_APPROVAL_DEGRADE = {
  saved: {
    code: 'OUTBOUND_DRAFT_SAVED',
    feedback: OUTBOUND_APPROVAL_DEGRADE_FEEDBACK.saved,
  },
  denied: {
    feedback: OUTBOUND_APPROVAL_DEGRADE_FEEDBACK.denied,
  },
} as const;

/** The tool call parked behind a team-launch approval (pending_approvals kind='launch'). */
export const LAUNCH_APPROVAL_TOOL = 'spawn_agent';

export const LAUNCH_EXPIRY_FEEDBACK_PREFIX = 'Auto-rejected: nobody approved this team launch within ';
export const LAUNCH_RESTART_FEEDBACK_PREFIX = 'Auto-rejected after restart: run_ended_after_restart';

// LaunchRequestCard recognizes this stored fallback and hides it instead of displaying it.
const storedLaunchSummary = { zh: (memberCount: number) => `准备并行启动 ${memberCount} 个 agent` };

/** Legacy summary written into the launch payload when no specific plan summary is supplied. */
export function defaultLaunchSummary(memberCount: number): string {
  return storedLaunchSummary.zh(memberCount);
}

// Unattended approval feedback instructs the model how to report a skipped step.
const unattendedStepSourceNote = { zh: (stepDescription: string) => `（未执行步骤：${stepDescription}；其中「<来源>」必须填写任务或报告里对应的日常来源名称，不要写脚本文件名、命令行或代码反引号。）` };

/** Appended to unattended degrade feedback when the step carries a description, so <来源> names the report source rather than a script filename. */
export function buildUnattendedStepSourceNote(stepDescription: string): string {
  return unattendedStepSourceNote.zh(stepDescription);
}
