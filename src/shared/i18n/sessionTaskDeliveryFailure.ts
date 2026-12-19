import { BROWSER_CAPACITY_WAIT_REPLY } from '../constants/circuitBreaker';
import { formatConnectorPresetBlockSentence } from './connectorPresetBlock';

export const INCOMPLETE_DELIVERY_HEADING = {
  zh: '交付尚未完成。',
  en: 'Delivery is incomplete.',
} as const;

/**
 * Who stopped an unsent mail (verdict mail_send_blocked). `chat` / `unattended` follow the gate's marker for the
 * Connectors page's own Block row (a chat, or a scheduled run that runs again); `rule` is any other user rule.
 */
export type MailSendBlockedBy = 'chat' | 'unattended' | 'rule';

const MAIL_SEND_BLOCKED_BY_RULE = {
  zh: '邮件没有发出：你设置的一条权限规则禁止发送邮件。要发送的话，请先到「设置 → 权限与安全」里修改或删除这条规则。',
  en: 'The email was not sent: one of your permission rules blocks sending mail. To send it, first edit or remove that rule under Settings → Permissions & security.',
} as const;

/** One receipt per MailSendBlockedBy; fails loudly if mail_send stops being a preset tool. */
function mailSendBlockedReceipts(locale: 'zh' | 'en'): Record<MailSendBlockedBy, string> {
  const connectorBlock = (context: 'chat' | 'unattended') => {
    const sentence = formatConnectorPresetBlockSentence('mail_send', locale, context);
    if (!sentence) throw new Error('mail_send is not a native connector preset tool');
    return sentence;
  };
  return { chat: connectorBlock('chat'), unattended: connectorBlock('unattended'), rule: MAIL_SEND_BLOCKED_BY_RULE[locale] };
}

export const MAIL_SEND_BLOCKED_RECEIPTS = { zh: mailSendBlockedReceipts('zh'), en: mailSendBlockedReceipts('en') };

export const SESSION_TASK_DELIVERY_FAILURE_MESSAGES = {
  zh: {
    browser_capacity: BROWSER_CAPACITY_WAIT_REPLY.zh,
    approval_timeout: '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。',
    repair_exhausted: '后台任务没能完成：它调用的工具连续出错，已停止。',
    // Background tasks run in a chat unless a scheduled run started them; the host picks the variant per send.
    mail_send_blocked: MAIL_SEND_BLOCKED_RECEIPTS.zh.chat,
    directory_no_project: '无法添加所请求的文件夹，因为当前对话没有项目文件夹。',
    deliverable_incomplete: '交付文件未通过成品核对（文件缺失、为空或仍有未替换的占位内容）。',
  },
  en: {
    browser_capacity: BROWSER_CAPACITY_WAIT_REPLY.en,
    approval_timeout: 'The background task could not finish: an action that needed your approval was never approved, so it stopped.',
    repair_exhausted: 'The background task could not finish: a tool it used kept failing, so it stopped.',
    mail_send_blocked: MAIL_SEND_BLOCKED_RECEIPTS.en.chat,
    directory_no_project: 'The requested folder could not be added because this conversation has no project folder.',
    deliverable_incomplete: 'The deliverable file did not pass the final check (missing, empty, or still contains placeholder text).',
  },
} as const;

export const browserFormReply = {
  en: {
    verified: 'The form was submitted and the page confirmed the requested result. No further submission is needed. A later step failed.',
    sent: 'Form data was sent, but I couldn’t verify the final result. Check the current page and don’t submit again.',
  },
  zh: {
    verified: '表单已提交，页面已确认所请求的结果。无需重复提交。后续步骤未能完成。',
    sent: '已发送表单数据，但未能核实最终结果。请查看当前页面，不要重复提交。',
  },
} as const;
