import { BROWSER_CAPACITY_WAIT_REPLY } from '../constants/circuitBreaker';

// 后台任务交付失败的双语说明（语言包，放 i18n/ 目录以免被 CJK 棘轮当成硬编码）
export const SESSION_TASK_DELIVERY_FAILURE_MESSAGES = {
  zh: {
    browser_capacity: BROWSER_CAPACITY_WAIT_REPLY.zh,
    approval_timeout: '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。',
    repair_exhausted: '后台任务没能完成：它调用的工具连续出错，已停止。',
    mail_send_blocked: '邮件没有发出，因为 Neo 保存的权限规则禁止发送邮件。若要发送，请将发送邮件设为「询问」，然后确认这次发送。',
    directory_no_project: '无法添加所请求的文件夹，因为当前对话没有项目文件夹。',
  },
  en: {
    browser_capacity: BROWSER_CAPACITY_WAIT_REPLY.en,
    approval_timeout: 'The background task could not finish: an action that needed your approval was never approved, so it stopped.',
    repair_exhausted: 'The background task could not finish: a tool it used kept failing, so it stopped.',
    mail_send_blocked: 'The email was not sent because a saved permission rule in Neo blocks sending mail. To send it, set sending mail to Ask and approve the send.',
    directory_no_project: 'The requested folder could not be added because this conversation has no project folder.',
  },
} as const;
