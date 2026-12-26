import { TODAY_MIDNIGHT_LABEL, TOMORROW_MIDNIGHT_LABEL } from '@shared/i18n/cronTimeAnchorLabels';
import { cronCenterEn, cronCenterZh } from './cronCenter';
import { MORNING_TRIAGE_READ_ONLY_ZH } from './morningTriageReadOnly';
import type { Language } from './index';

// ============================================================================
// Cron template zh data (prompts, tags, draft copy, urgency rule, field fallback copy).
// Every Chinese prompt, tag, name, description and urgency rule stays byte-identical
// to the pre-migration values so saved automations continue to match their templates.
// ============================================================================

export const MORNING_TRIAGE_RESTATE_SUMMARY = {
  zh: '查看昨晚以来的未读邮件、即时消息和日历变动，按轻重缓急整理。',
  en: 'Review unread emails, chat messages, and calendar changes since last night, then group them by urgency.',
} as const;

export const FEISHU_RESTATE_SUMMARY = {
  calendar: {
    zh: '检查今天的飞书日程，只在出现新的时间冲突时提醒我。',
    en: 'Check today’s Feishu calendar and alert me only to new scheduling conflicts.',
  },
  table: {
    zh: '对比上次检查的结果，提醒我飞书多维表格中新增或修改的行。',
    en: 'Alert me to rows added or changed in the Feishu table since the last check.',
  },
} as const;

export const MORNING_TRIAGE_BASE_PROMPT_ZH =
  '请汇总我从昨晚到现在的未读邮件、即时消息和日历变动，给我一份晨间分诊。' +
  '先盘点我当前可用的连接（邮箱、IM、日历），有什么用什么。' +
  '把值得关注的条目按「今天必须处理 / 可等 / 只需知道」三档列出，每档最多 5 条，挑最重要的；每条一句话说明是什么、为什么归到这一档。' + // copy-allow: 「只需知道」是台账原单指定的三档分类标签之一，是分类名而非营销压力词
  '如果今早没有任何需要处理或值得知道的内容，直接明说「今早没有需要处理的」，不要硬凑条目，也不要产出空列表。' +
  '在最终回复和运行摘要中都先保留已读发现。无论部分还是全部来源未连接，或已连接但本次读取失败，都要在两处对每个未读来源单独一行，逐一点名，以「未读取：<来源>」开头（邮件、日历、微信/IM），写明具体原因和下一步。' +
  '邮件或日历未连接时提示去「连接器」连接。个人聊天如有指定说明，原样用作微信/IM 那一行，每处只写一次。读取失败绝不能被当成「今早没有需要处理的」上报。' +
  '如果没有任何可用的邮箱/IM/日历连接，不要报错：在产出里说明缺少哪些连接、各自能补上什么信息，并建议我去设置里连接。';

export const MORNING_TRIAGE_DRAFTING_BLOCK_ZH =
  '只为「今天必须处理」里需要回复的邮件起草，最多 3 封，其余档不起草。' +
  '每封单独成块，块的第一行必须是「草稿 N（未发送）」，N 按 1、2、3 的顺序编号。' +
  '第二行只写收件人的邮箱地址，多个地址用逗号分开，不要写显示名，不要加尖括号，也不要写「收件人」。' +
  '第三行只写主题，不要加「主题」二字。从第四行起是正文，直到下一块之前，不要加「正文」二字；正文用用户来信的语言，口吻跟随已经注入的角色记忆。' +
  '每一条的末尾都标来源：邮件写成「（来源：发件人 · 主题）」，日程写成「（来源：日程标题 · 时间）」。' +
  '把今天的日程两两比较，凡是时间重叠的一对都点名，例如通话落在航班途中时写成「日程冲突：14:00 通话与 13:30 航班重叠（来源：日历）」。' +
  MORNING_TRIAGE_READ_ONLY_ZH +
  '最后单独一行告诉用户：想把某一封存进邮箱，在这个对话里回复「存草稿 N」，N 是草稿序号。';

export const MORNING_TRIAGE_URGENCY_CRITERIA_ZH =
  '今天之内必须由我本人回复、决定或到场的事（例如今天截止的事项）才算今天必须处理；只有这类事才通知我';

type CronTemplateId =
  | 'daily-lookahead'
  | 'daily-review'
  | 'weekly-review'
  | 'morning-triage'
  | 'web-change-watch'
  | 'feishu-calendar-conflict'
  | 'feishu-table-change'
  | 'group-listen';

interface CronTemplateCardMeta {
  name: string;
  description: string;
  scheduleLabel: string;
}

interface CronTemplateFieldMeta {
  label: string;
  placeholder?: string;
}

interface CronTemplateRoleFieldCopy {
  roleId: CronTemplateFieldMeta;
}

const ROLE_FIELD_BY_LANGUAGE: Record<Language, CronTemplateRoleFieldCopy> = {
  zh: { roleId: { label: cronCenterZh.cronCenter.templateRoleLabel } },
  en: { roleId: { label: cronCenterEn.cronCenter.templateRoleLabel } },
};

export function getCronTemplateCardZh(id: CronTemplateId): CronTemplateCardMeta {
  const entry = cronCenterZh.cronCenter.templates[id];
  return {
    name: entry.name,
    description: entry.description,
    scheduleLabel: entry.scheduleLabel,
  };
}

export const CRON_TEMPLATE_FIELDS_ZH = {
  morningTriageRole: ROLE_FIELD_BY_LANGUAGE.zh.roleId,
  webWatchUrl: cronCenterZh.cronCenter.templates['web-change-watch'].fields.url,
  webWatchSchedule: cronCenterZh.cronCenter.templates['web-change-watch'].fields.schedule,
  feishuCalendarId: cronCenterZh.cronCenter.templates['feishu-calendar-conflict'].fields.calendarId,
  feishuCalendarSchedule: cronCenterZh.cronCenter.templates['feishu-calendar-conflict'].fields.schedule,
  feishuTableAppToken: cronCenterZh.cronCenter.templates['feishu-table-change'].fields.baseAppToken,
  feishuTableId: cronCenterZh.cronCenter.templates['feishu-table-change'].fields.tableId,
  feishuTableSchedule: cronCenterZh.cronCenter.templates['feishu-table-change'].fields.schedule,
  groupListenTask: cronCenterZh.cronCenter.templates['group-listen'].fields.task,
} as const;

export const CRON_TEMPLATE_DRAFTS_ZH = {
  'daily-lookahead': {
    name: cronCenterZh.cronCenter.templates['daily-lookahead'].name,
    description: '整理当日剩余安排、次日日程、待办与重点',
    tagsText: '前瞻, 日程, 待办',
    agentPrompt:
      '请整理我今天剩余时间和明天的日程、待办与重点，标出时间冲突、临近截止事项，以及需要我提前准备或跟进的事情。',
  },
  'daily-review': {
    name: cronCenterZh.cronCenter.templates['daily-review'].name,
    description: '回顾当天进展、阻塞与待续事项',
    tagsText: '回顾, 进展, 待办',
    agentPrompt:
      '请回顾我今天的工作进展，整理已完成、未完成和需要继续跟进的事项，指出阻塞、风险和明天最该优先推进的事情。',
  },
  'weekly-review': {
    name: cronCenterZh.cronCenter.templates['weekly-review'].name,
    description: '总结本周进展并整理下周重点',
    tagsText: '周报, 回顾, 计划',
    agentPrompt:
      '请总结我本周的主要进展、重要结果、未完成事项和风险，并结合已有日程与待办，整理下周的重点、准备事项和优先顺序。',
  },
  'morning-triage': {
    name: cronCenterZh.cronCenter.templates['morning-triage'].name,
    description: '汇总昨晚到现在的未读邮件、即时消息和日历变动，按轻重缓急分档',
    tagsText: '晨间分诊, 邮件, 消息, 日程',
  },
  'web-change-watch': {
    name: cronCenterZh.cronCenter.templates['web-change-watch'].name,
    description: (url: string) => `关注 ${url} 的内容变化，有更新时整理重点`,
    tagsText: '网页关注, 信息更新',
    agentPrompt: (url: string) =>
      `请查看 ${url} 的内容有没有更新，重点留意新增内容、重要改动和需要我关注的信息。` +
      '如果有变化，请简要说明变了什么、为什么值得关注；如果没有变化，也请直接告诉我。',
  },
  'feishu-calendar-conflict': {
    name: cronCenterZh.cronCenter.templates['feishu-calendar-conflict'].name,
    description: (calendarId: string) => `盯住飞书日历 ${calendarId}，出现时间冲突就提醒`,
    tagsText: '飞书, 日程, 冲突',
    agentPrompt: (calendarId: string) =>
      `请用飞书日历工具查看日历 ${calendarId} 今天的日程。start_time 用上文给出的「${TODAY_MIDNIGHT_LABEL}」的 Unix 秒、end_time 用「${TOMORROW_MIDNIGHT_LABEL}」的 Unix 秒，直接照抄别自己换算；分页条数不少于 50（飞书日历接口下限就是 50，取少了会报错）。` +
      '两两比对是否有时间重叠的冲突。' +
      '把当前所有冲突对的简短签名（两个日程的标题加时间）用 <cron_snapshot>…</cron_snapshot> 包住，供下次对比。' +
      '只有当出现【上次没有、这次新增】的冲突时，才用 <cron_alert>…</cron_alert> 包住这条新冲突的说明（谁和谁、什么时间撞了）；' +
      '如果没有新增冲突，就不要输出 <cron_alert>，直接说一句本次无新增冲突即可。',
  },
  'feishu-table-change': {
    name: cronCenterZh.cronCenter.templates['feishu-table-change'].name,
    description: (tableId: string) => `盯住多维表格 ${tableId} 的行变更`,
    tagsText: '飞书, 多维表格, 变更',
    agentPrompt: (baseAppToken: string, tableId: string) =>
      `请用飞书多维表格的记录搜索工具（appTableRecord.search，app_token=${baseAppToken}、table_id=${tableId}）取回当前记录，` +
      '对每条记录用它的 record_id 和字段内容做一个简短指纹（record_id 对应字段内容摘要）。' +
      '把所有记录的指纹用 <cron_snapshot>…</cron_snapshot> 包住，供下次对比。' +
      '与上次快照对比，找出【新增的行】和【字段变了的行】。' +
      '只有当确有新增或改动时，才用 <cron_alert>…</cron_alert> 包住变更说明（哪几行、变了什么）；没有就不要输出 <cron_alert>，直接说一句本次无变更即可。',
  },
  'group-listen': {
    name: cronCenterZh.cronCenter.templates['group-listen'].name,
    description: (task: string) => `监听群消息：${task}`,
    tagsText: '群监听, 事件触发',
  },
} as const;
