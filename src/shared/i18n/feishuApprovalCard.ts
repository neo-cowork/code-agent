// ============================================================================
// 飞书审批镜像卡片文案（host 侧 approvalFeishuRelay 用，按 getHostUiLocale() 取语言）
//
// 动作名 {label} 一律由 toolUserLabel 给出——与网页审批卡同一份用户语义名（写入文件 / Write file），
// 卡片上不再出现 Write、mail_send 之类的内部工具名（N-FIX-PARKED-APPROVAL-CHANNEL-WRITE-VOIDED-ON-RESTART-FU1 r2）。
// ============================================================================
import { PARKED_APPROVAL_ENTRY_PATH } from '../parkedApprovalLocation';

interface FeishuApprovalCardCopy {
  heading: string;
  action: string;
  external: string;
  entry: string;
  approve: string;
  reject: string;
  approved: string;
  rejected: string;
  unauthorized: string;
}

export const FEISHU_APPROVAL_CARD_TEXT: Record<'zh' | 'en', FeishuApprovalCardCopy> = {
  zh: {
    heading: '**有操作等你确认**',
    action: '无人值守任务想执行「{label}」。',
    external: '⚠️ 离开本机：该操作会发送到外部，发出后收不回。',
    entry: `在${PARKED_APPROVAL_ENTRY_PATH}也能处理；点下方按钮可直接批准或拒绝。`,
    approve: '✅ 批准',
    reject: '⛔ 拒绝',
    approved: '✅ 已批准：{label}',
    rejected: '⛔ 已拒绝：{label}',
    unauthorized: '无权批准',
  },
  en: {
    heading: '**An action needs your approval**',
    action: 'An unattended task wants to: {label}.',
    external: '⚠️ Leaves this computer: the action sends data outside and cannot be taken back once sent.',
    entry: 'You can also handle it in Agent Neo under Automations → Run history, or use the buttons below to approve or reject.',
    approve: '✅ Approve',
    reject: '⛔ Reject',
    approved: '✅ Approved: {label}',
    rejected: '⛔ Rejected: {label}',
    unauthorized: 'You are not allowed to approve this.',
  },
};
