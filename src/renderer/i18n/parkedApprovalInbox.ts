import { CLOUD_CRON_APPROVAL_COPY } from '../../shared/i18n/cloudCronApproval';
import { NL_RULE_K2_TEXT } from '@shared/nlRuleRestate';

// 交回行的徽标与两个按钮：中文沿用 shared/nlRuleRestate 的原文（宿主通知里点名的就是这两个按钮名）。
const parkedHandbackZh: Record<keyof typeof NL_RULE_K2_TEXT.inbox, string> = NL_RULE_K2_TEXT.inbox;

export const parkedApprovalInboxZh = {
  parkedHandback: parkedHandbackZh,
  parkedExpired: CLOUD_CRON_APPROVAL_COPY.zh.expired,
  parkedCloudUnavailable: CLOUD_CRON_APPROVAL_COPY.zh.unavailable,
  parkedPendingAction: '一项待确认的操作',
  parkedWaitingLessThanMinute: '不到 1 分钟',
  parkedWaitingMinutes: '{n} 分钟',
  parkedWaitingHours: '{n} 小时',
  parkedWaitingDays: '{n} 天',
  outboundDraft: {
    title: '邮件草稿待发送',
    to: '收件人',
    cc: '抄送',
    bcc: '密送',
    subject: '主题',
    body: '邮件正文',
    attachments: '附件',
    send: '发送',
    discard: '丢弃',
    reconfirm: '请重新核对收件人、邮件内容和附件，再点发送。',
    actionFailed: '无法处理这封草稿，请稍后再试。',
    outcomes: {
      OUTBOUND_DRAFT_HANDED_OFF: '已交给「邮件」应用，尚未确认发出。请查看发件箱和已发送。',
      OUTBOUND_DRAFT_SENT: '邮件已发送。',
      OUTBOUND_DRAFT_DISCARDED: '邮件草稿已丢弃。',
      OUTBOUND_DRAFT_EXPIRED: '这封邮件草稿已过期。',
      OUTBOUND_DRAFT_CLOSED: '这封邮件草稿已被处理。',
      OUTBOUND_DRAFT_RECONFIRM: '草稿或附件有变化，请核对后再点发送。',
      OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE: '暂时无法读取附件。请检查文件，再试一次。',
      OUTBOUND_DRAFT_SEND_FAILED: '无法确认邮件是否已发送。请查看邮件应用中的已发送邮件。',
    },
  },
};

export const parkedApprovalInboxEn = {
  parkedHandback: {
    badge: 'Yours to do',
    userDidIt: 'I did it',
    letNeoOnce: 'Let Neo do it this once',
  },
  parkedExpired: CLOUD_CRON_APPROVAL_COPY.en.expired,
  parkedCloudUnavailable: CLOUD_CRON_APPROVAL_COPY.en.unavailable,
  parkedPendingAction: 'A pending action',
  parkedWaitingLessThanMinute: '<1 min',
  parkedWaitingMinutes: '{n} min',
  parkedWaitingHours: '{n} h',
  parkedWaitingDays: '{n} d',
  outboundDraft: {
    title: 'Email draft ready for review',
    to: 'To',
    cc: 'Cc',
    bcc: 'Bcc',
    subject: 'Subject',
    body: 'Email body',
    attachments: 'Attachments',
    send: 'Send',
    discard: 'Discard',
    reconfirm: 'Review the recipients, message, and attachments, then select Send again.',
    actionFailed: 'Could not process this draft. Try again shortly.',
    outcomes: {
      OUTBOUND_DRAFT_HANDED_OFF: 'Handed to the Mail app, not yet confirmed as sent. Check Outbox and Sent.',
      OUTBOUND_DRAFT_SENT: 'Email sent.',
      OUTBOUND_DRAFT_DISCARDED: 'Email draft discarded.',
      OUTBOUND_DRAFT_EXPIRED: 'This email draft has expired.',
      OUTBOUND_DRAFT_CLOSED: 'This email draft has already been handled.',
      OUTBOUND_DRAFT_RECONFIRM: 'The draft or an attachment changed. Review it and select Send again.',
      OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE: 'An attachment could not be read. Check the file and try again.',
      OUTBOUND_DRAFT_SEND_FAILED: 'Sending could not be confirmed. Check the Sent folder in your mail app.',
    },
  },
};
