// Read-only inbox history copy; tool keys match the registered host tool names.
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { voidedFileTools } from '@shared/utils/voidedFileTools';

function fileLabels(language: 'zh' | 'en') {
  return Object.fromEntries(voidedFileTools.map(key => [key, toolUserLabel(key, language)])) as Record<typeof voidedFileTools[number], string>;
}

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
  expand: '展开',
  collapse: '收起',
  action: '一项操作',
  workingFolder: '工作文件夹',
  tools: {
    ...fileLabels('zh'),
    bash: toolUserLabel('bash', 'zh'), read: toolUserLabel('read', 'zh'),
    glob: toolUserLabel('glob', 'zh'), grep: toolUserLabel('grep', 'zh'), listdirectory: '查看目录',
    webfetch: toolUserLabel('webfetch', 'zh'),
    mailsend: '发送邮件', maildraft: '起草邮件', mail: '邮件操作',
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
  expand: 'Expand',
  collapse: 'Collapse',
  action: 'An action',
  workingFolder: 'Working folder',
  tools: {
    ...fileLabels('en'),
    bash: toolUserLabel('bash', 'en'), read: toolUserLabel('read', 'en'),
    glob: toolUserLabel('glob', 'en'), grep: toolUserLabel('grep', 'en'), listdirectory: 'View a folder',
    webfetch: toolUserLabel('webfetch', 'en'),
    mailsend: 'Send an email', maildraft: 'Draft an email', mail: 'Email action',
  },
};
