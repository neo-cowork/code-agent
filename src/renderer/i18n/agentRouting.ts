// ============================================================================
// Direct 路由与运行中引导消息词条（useAgentIPC）—— zh/en 同文件相邻维护。
// ============================================================================

import type { Language } from './index';

interface AgentRoutingCopy {
  followupCancelling: string;
  followupNotReady: string;
  followupFailed: string;
  directAttachmentsUnsupported: string;
  directMissingTarget: string;
  directTargetUnavailable: string;
  directSendFailed: string;
  directUndelivered: string;
  directUnpersisted: string;
  directDetailSeparator: string;
  directPartialDelivery: string;
}

export const agentRoutingCopy: Record<Language, AgentRoutingCopy> = {
  zh: {
    followupCancelling: '上一轮还在暂停或收尾，等它回到运行中再发。草稿还在输入框里。',
    followupNotReady: '当前任务还没准备好接收引导消息，稍后再发一次。',
    followupFailed: '引导消息没发出去：{reason}',
    directAttachmentsUnsupported: 'Direct 路由暂不支持附件，先去掉附件，或切回 Auto / Parallel。',
    directMissingTarget: 'Direct 模式还没选中 agent，先在输入框上方选一个目标 agent。',
    directTargetUnavailable: 'Direct 模式选中的 agent 当前不可用，先检查 swarm 是否仍在运行。',
    directSendFailed: 'Direct 路由发送失败，消息未送达，也没有写入当前 Team 记录。请重试，或切回 Auto / Parallel。',
    directUndelivered: '未送达 {targets}',
    directUnpersisted: '已送达但未写入 Team 记录 {targets}',
    directDetailSeparator: '；',
    directPartialDelivery: '已发送给 {delivered}。{details}。',
  },
  en: {
    followupCancelling: 'The previous turn is still pausing or wrapping up. Wait until it is running again; your draft is still in the input box.',
    followupNotReady: 'The current task is not ready for a follow-up message yet. Try again in a moment.',
    followupFailed: 'Could not send follow-up message: {reason}',
    directAttachmentsUnsupported: 'Direct routing does not support attachments yet. Remove the attachments or switch back to Auto / Parallel.',
    directMissingTarget: 'No assistant is selected for Direct mode. Choose a target above the input box first.',
    directTargetUnavailable: 'The selected Direct-mode assistant is currently unavailable. Check whether the team is still running.',
    directSendFailed: 'Direct routing failed: the message was not delivered and was not recorded in the team log. Try again or switch back to Auto / Parallel.',
    directUndelivered: 'Not delivered to {targets}',
    directUnpersisted: 'Delivered but not saved to the team record: {targets}',
    directDetailSeparator: '; ',
    directPartialDelivery: 'Sent to {delivered}. {details}.',
  },
};
