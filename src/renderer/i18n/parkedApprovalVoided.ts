// Read-only inbox history copy; tool keys match the registered host tool names.
import { toolUserLabel } from '@shared/utils/toolUserLabel';
export const parkedApprovalVoidedZh = {
  restartPrefix: '重启前发起 · ',
  startedAt: '开始于 {time}',
  summary: { one: '{count} 条已作废的审批，没有执行', other: '{count} 条已作废的审批，没有执行' },
  reasons: {
    expiredAfterRestart24h: '等待确认超过 24 小时',
    workingDirectoryUnavailable: '重启后没有可用的工作目录',
    runEndedAfterRestart: '所属运行已结束',
    argsUnavailable: '重启后操作信息不完整',
  },
  shared: '{summary}。原因是{reason}',
  partial: '{summary}。其中 {affected} 条{reason}',
  mixed: '{summary}。已知有 {distinct} 种原因，其中 {affected} 条{reason}',
  unknown: '原因不详',
  expand: '展开',
  collapse: '收起',
  action: '一项操作',
  tools: {
    bash: toolUserLabel('bash', 'zh'), write: toolUserLabel('write', 'zh'), edit: toolUserLabel('edit', 'zh'), read: toolUserLabel('read', 'zh'),
    glob: toolUserLabel('glob', 'zh'), grep: toolUserLabel('grep', 'zh'), listdirectory: '查看目录',
    webfetch: toolUserLabel('webfetch', 'zh'), websearch: toolUserLabel('websearch', 'zh'),
    mail_send: '发送邮件', mail_draft: '起草邮件', mail: '邮件操作',
  },
};

export const parkedApprovalVoidedEn = {
  restartPrefix: 'Started before restart · ',
  startedAt: 'Started {time}',
  summary: { one: '{count} approval was voided and did not run', other: '{count} approvals were voided and did not run' },
  reasons: {
    expiredAfterRestart24h: 'No confirmation within 24 hours',
    workingDirectoryUnavailable: 'No working folder was available after restart',
    runEndedAfterRestart: 'The run had ended',
    argsUnavailable: 'Step details were incomplete after restart',
  },
  shared: '{summary}. {reason}',
  partial: '{summary}. {reason} ({affected} of {total})',
  mixed: '{summary}. {distinct} known reasons. {reason} ({affected} of {total})',
  unknown: 'Reason unavailable',
  expand: 'Expand',
  collapse: 'Collapse',
  action: 'An action',
  tools: {
    bash: toolUserLabel('bash', 'en'), write: toolUserLabel('write', 'en'), edit: toolUserLabel('edit', 'en'), read: toolUserLabel('read', 'en'),
    glob: toolUserLabel('glob', 'en'), grep: toolUserLabel('grep', 'en'), listdirectory: 'View a folder',
    webfetch: toolUserLabel('webfetch', 'en'), websearch: toolUserLabel('websearch', 'en'),
    mail_send: 'Send an email', mail_draft: 'Draft an email', mail: 'Email action',
  },
};
