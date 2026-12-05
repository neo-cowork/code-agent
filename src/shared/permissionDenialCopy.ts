import { HostReasonCode } from './contract/permission';

export const permissionDenialCopy = {
  [HostReasonCode.PermissionDeniedNoApprovalUi]: {
    zh: '这一步需要你确认。当前运行环境无法显示审批，所以没有执行。你可以在能显示审批的会话中重新发起。',
    en: 'This step needs your approval. It was skipped because this run cannot show an approval request. Try again in a session where you can approve it.',
  },
} satisfies Record<HostReasonCode.PermissionDeniedNoApprovalUi, Record<'zh' | 'en', string>>;
