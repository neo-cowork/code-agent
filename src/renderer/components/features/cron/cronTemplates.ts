import { CRON_AGENT_SNAPSHOT } from '@shared/constants/memory';
import { EXTERNAL_WATCH, type ExternalWatchConfig } from '@shared/constants/feishu';
import { findRecommendedMcpServer } from '@shared/constants/mcpCatalog';
import { CRON_EVENT_TRIGGER } from '@shared/constants';
import type { CronJobDraft } from './types';
import { createDefaultCronJobDraft } from './types';
import { localCronTimezone } from './localTimezone';
import type { TemplateCopy } from '../../../i18n/cronWatchTemplateCopy';
import { cronCenterEn } from '../../../i18n/cronCenter';
import {
  CRON_TEMPLATE_DRAFTS_ZH,
  CRON_TEMPLATE_FIELDS_ZH,
  getCronTemplateCardZh,
  MORNING_TRIAGE_BASE_PROMPT_ZH,
  MORNING_TRIAGE_DRAFTING_BLOCK_ZH,
  MORNING_TRIAGE_RESTATE_SUMMARY,
  MORNING_TRIAGE_URGENCY_CRITERIA_ZH,
} from '../../../i18n/cronTemplateData';
import { presentMorningTriageReadOnly } from '../../../i18n/morningTriageReadOnly';
import { SCHEDULE_MATCH_WORDS } from '../../../i18n/scheduleMatchWords';
import { enAgentPrompt, enTagsText, enUnregisteredCopy, enUrgencyCriteria } from './cronTemplatesEn';
import { parseSchedulePeriodWords } from './schedulePeriodWords';

/** 模板草稿的语言档：zh 为存量行为；en 的 name/description 取 cronCenter.templates 英文词条，agentPrompt 取 cronTemplatesEn。 */
type CronTemplateLanguage = 'zh' | 'en';

// ── Template field definition ───────────────────────────────────────

export interface TemplateField {
  key: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  /** role：填参步骤渲染持久化角色下拉（空选项 = 不绑定）。 */
  type?: 'text' | 'textarea' | 'role';
}

// ── Template definition ─────────────────────────────────────────────

export interface CronTemplate {
  id: string;
  name: string;
  emoji: string;
  description: string;
  scheduleLabel: string;
  featured?: boolean;
  fields: TemplateField[];
  /** 依赖的连接器 id（对齐 mcpCatalog RECOMMENDED_MCP_SERVERS.id，如 'lark'），只给真有依赖的模板填 */
  requiredConnectors?: string[];
  /**
   * event 调度模板（群监听，N-CRON-EVENT-CREATE-CHAT）：填参步骤渲染
   * CronEventScheduleFields（账号/群/预算）替代运行位置选择，创建钉在本机。
   * generate 的 values 里 accountId/chatId/budget 三键由编辑器在提交时注入。
   */
  event?: boolean;
  /** description 里带用户输入（如群监听的任务）的模板：en 档的描述构造，缺省回退词条/中文草稿描述。 */
  enDescription?: (values: Record<string, string>) => string;
  generate: (values: Record<string, string>, language: CronTemplateLanguage) => CronJobDraft;
}

// ── Connector dependency status ─────────────────────────────────────

export interface TemplateConnectorStatus {
  id: string;
  label: string;
  connected: boolean;
}

/**
 * connectedConnectorIds 由调用方从 useMcpServerStates 派生（status === 'connected' 的 config.name 集合），
 * 这里保持纯函数不耦合 React hook，方便单测。
 */
export function getTemplateConnectorStatuses(
  template: Pick<CronTemplate, 'requiredConnectors'>,
  connectedConnectorIds: ReadonlySet<string>,
): TemplateConnectorStatus[] {
  return (template.requiredConnectors || []).map((id) => ({
    id,
    label: findRecommendedMcpServer(id)?.name || id,
    connected: connectedConnectorIds.has(id),
  }));
}

export function getMissingTemplateConnectors(
  statuses: TemplateConnectorStatus[],
): TemplateConnectorStatus[] {
  return statuses.filter((status) => !status.connected);
}

// ── Helper ──────────────────────────────────────────────────────────

function makeDraft(overrides: Partial<CronJobDraft>): CronJobDraft {
  return { ...createDefaultCronJobDraft(), ...overrides };
}

const MORNING_TRIAGE_ROLE_PROMPT_ZH = `${MORNING_TRIAGE_BASE_PROMPT_ZH}\n${MORNING_TRIAGE_DRAFTING_BLOCK_ZH}`;

function morningTriageDraft(values: Record<string, string> | undefined): CronJobDraft {
  const roleId = values?.roleId?.trim() ?? '';
  const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['morning-triage'];
  const draft = makeDraft({
    name: draftCopy.name,
    description: draftCopy.description,
    tagsText: draftCopy.tagsText,
    scheduleType: 'cron',
    cronExpression: '30 8 * * 1-5',
    // 本地时区（台账口径）：取运行机器的系统时区，不钉死 Asia/Shanghai
    cronTimezone: localCronTimezone(),
    actionType: 'agent',
    agentType: 'default',
    agentPrompt: MORNING_TRIAGE_BASE_PROMPT_ZH,
    agentUrgencyCriteria: MORNING_TRIAGE_URGENCY_CRITERIA_ZH,
  });
  if (!roleId) return draft;
  return {
    ...draft,
    agentRoleId: roleId,
    agentPrompt: MORNING_TRIAGE_ROLE_PROMPT_ZH,
  };
}

const morningTriagePrompts = new Set([
  MORNING_TRIAGE_BASE_PROMPT_ZH,
  MORNING_TRIAGE_ROLE_PROMPT_ZH,
  enAgentPrompt('morning-triage', {}),
  enAgentPrompt('morning-triage', { roleId: 'role' }),
]);

/** Match shipped prompts, including previously saved wording, without hiding user edits. */
export function getCronTemplateRestateSummary(prompt: string, language: CronTemplateLanguage): string | undefined {
  return morningTriagePrompts.has(presentMorningTriageReadOnly(prompt))
    ? MORNING_TRIAGE_RESTATE_SUMMARY[language]
    : undefined;
}

// ── Template display copy (i18n) ────────────────────────────────────

/**
 * 模板卡片展示文案：i18n 词条（cronCenter.templates[模板 id]，zh/en 双份）优先，
 * 没登记词条的存量模板回退对象内文案。新增模板的展示文案一律走 i18n。
 */
export function getTemplateDisplayCopy(
  template: Pick<CronTemplate, 'id' | 'name' | 'description' | 'scheduleLabel'>,
  localized: Readonly<Record<string, TemplateCopy>> | undefined,
): TemplateCopy {
  return localized?.[template.id] ?? {
    name: template.name,
    description: template.description,
    scheduleLabel: template.scheduleLabel,
  };
}

// ── Templates ───────────────────────────────────────────────────────

const BASE_CRON_TEMPLATES: CronTemplate[] = [
  {
    id: 'daily-lookahead',
    ...getCronTemplateCardZh('daily-lookahead'),
    emoji: '🗓️',
    featured: true,
    fields: [],
    generate: () => {
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['daily-lookahead'];
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description,
        tagsText: draftCopy.tagsText,
        scheduleType: 'cron',
        cronExpression: '0 15 * * 1-5',
        cronTimezone: localCronTimezone(),
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: draftCopy.agentPrompt,
      });
    },
  },
  {
    id: 'daily-review',
    ...getCronTemplateCardZh('daily-review'),
    emoji: '✅',
    featured: true,
    fields: [],
    generate: () => {
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['daily-review'];
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description,
        tagsText: draftCopy.tagsText,
        scheduleType: 'cron',
        cronExpression: '30 17 * * 1-5',
        cronTimezone: localCronTimezone(),
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: draftCopy.agentPrompt,
      });
    },
  },
  {
    id: 'weekly-review',
    ...getCronTemplateCardZh('weekly-review'),
    emoji: '📋',
    featured: true,
    fields: [],
    generate: () => {
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['weekly-review'];
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description,
        tagsText: draftCopy.tagsText,
        scheduleType: 'cron',
        cronExpression: '30 17 * * 4',
        cronTimezone: localCronTimezone(),
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: draftCopy.agentPrompt,
      });
    },
  },
  {
    id: 'morning-triage',
    ...getCronTemplateCardZh('morning-triage'),
    emoji: '🌅',
    featured: true,
    fields: [
      { key: 'roleId', label: CRON_TEMPLATE_FIELDS_ZH.morningTriageRole.label, type: 'role' },
    ],
    generate: (values) => morningTriageDraft(values),
  },
  {
    id: 'web-change-watch',
    ...getCronTemplateCardZh('web-change-watch'),
    emoji: '👀',
    fields: [
      { key: 'url', ...CRON_TEMPLATE_FIELDS_ZH.webWatchUrl, required: true },
      { key: 'schedule', ...CRON_TEMPLATE_FIELDS_ZH.webWatchSchedule },
    ],
    generate: (v) => {
      const cron = parseFriendlySchedule(v.schedule);
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['web-change-watch'];
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description(v.url),
        tagsText: draftCopy.tagsText,
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: draftCopy.agentPrompt(v.url),
        // 开变化追踪：不开的话它每次只能把当前全量内容报一遍，说不出「变了什么」
        agentContextText: JSON.stringify({ [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true }, null, 2),
        ...cron,
      });
    },
  },
  {
    id: 'feishu-calendar-conflict',
    ...getCronTemplateCardZh('feishu-calendar-conflict'),
    emoji: '📅',
    requiredConnectors: ['lark'],
    fields: [
      { key: 'calendarId', ...CRON_TEMPLATE_FIELDS_ZH.feishuCalendarId, required: true },
      { key: 'schedule', ...CRON_TEMPLATE_FIELDS_ZH.feishuCalendarSchedule },
    ],
    generate: (v) => {
      const cron = parseFriendlySchedule(v.schedule);
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['feishu-calendar-conflict'];
      const externalWatch: ExternalWatchConfig = { source: EXTERNAL_WATCH.SOURCE_CALENDAR, calendarId: v.calendarId };
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description(v.calendarId),
        tagsText: draftCopy.tagsText,
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: draftCopy.agentPrompt(v.calendarId),
        agentContextText: JSON.stringify({
          [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
          [EXTERNAL_WATCH.CONTEXT_KEY]: externalWatch,
        }, null, 2),
        ...cron,
      });
    },
  },
  {
    id: 'feishu-table-change',
    ...getCronTemplateCardZh('feishu-table-change'),
    emoji: '📊',
    requiredConnectors: ['lark'],
    fields: [
      { key: 'baseAppToken', ...CRON_TEMPLATE_FIELDS_ZH.feishuTableAppToken, required: true },
      { key: 'tableId', ...CRON_TEMPLATE_FIELDS_ZH.feishuTableId, required: true },
      { key: 'schedule', ...CRON_TEMPLATE_FIELDS_ZH.feishuTableSchedule },
    ],
    generate: (v) => {
      const cron = parseFriendlySchedule(v.schedule);
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['feishu-table-change'];
      const externalWatch: ExternalWatchConfig = { source: EXTERNAL_WATCH.SOURCE_TABLE, baseAppToken: v.baseAppToken, tableId: v.tableId };
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description(v.tableId),
        tagsText: draftCopy.tagsText,
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: draftCopy.agentPrompt(v.baseAppToken, v.tableId),
        agentContextText: JSON.stringify({
          [CRON_AGENT_SNAPSHOT.ENABLED_KEY]: true,
          [EXTERNAL_WATCH.CONTEXT_KEY]: externalWatch,
        }, null, 2),
        ...cron,
      });
    },
  },
  {
    id: 'group-listen',
    ...getCronTemplateCardZh('group-listen'),
    emoji: '👂',
    event: true,
    enDescription: (v) => `Listen to group messages: ${v.task}`,
    fields: [
      { key: 'task', ...CRON_TEMPLATE_FIELDS_ZH.groupListenTask, required: true, type: 'textarea' },
    ],
    // accountId/chatId/budget 由编辑器提交时从填参步骤的 live 草稿注入（模板字段里不出现，
    // 用户永远看不到 Agent 类型或 JSON 档）；预算没填就用缺省（owner 裁定：预填 0.5 可改）。
    generate: (v) => {
      const draftCopy = CRON_TEMPLATE_DRAFTS_ZH['group-listen'];
      return makeDraft({
        name: draftCopy.name,
        description: draftCopy.description(v.task),
        tagsText: draftCopy.tagsText,
        scheduleType: 'event',
        runsOn: 'local',
        eventAccountId: v.accountId ?? '',
        eventChatId: v.chatId ?? '',
        maxRunBudget: v.budget?.trim() ? v.budget : String(CRON_EVENT_TRIGGER.DEFAULT_RUN_BUDGET_USD),
        eventPrefilter: v.prefilter ?? '',
        eventMaxRunsPerHour: v.maxRunsPerHour ?? '',
        actionType: 'agent',
        agentType: 'default',
        agentPrompt: v.task,
      });
    },
  },
];

function withLanguage(template: CronTemplate): CronTemplate {
  const generate = template.generate;
  return {
    ...template,
    generate: (values, language) => {
      const draft = generate(values, language);
      if (language !== 'en') return draft;
      const localized: Readonly<Record<string, { name: string; description: string }>> = cronCenterEn.cronCenter.templates;
      const copy = localized[template.id];
      // i18n 没登记词条的模板（web-change-watch / feishu-*）的 en 名称/描述取 cronTemplatesEn；
      // 描述里带用户输入的模板不能被卡片固定文案覆盖，否则任务文本丢失（列表/搜索区分不了）
      const unregistered = enUnregisteredCopy(template.id, values);
      const dynamic = template.fields.some((field) => field.required === true);
      const description = template.enDescription?.(values)
        ?? (copy && !dynamic ? copy.description : (unregistered?.description ?? draft.description));
      // en 档的 agent 提示词与标签走手写英文版（cronTemplatesEn）；提示词没有英文版的模板
      // （group-listen：提示词即用户输入）保持草稿原文
      const enPrompt = enAgentPrompt(template.id, values);
      const enTags = enTagsText(template.id);
      // 缺省紧急判据会进保存前复述卡与编辑器，en 档同样换成手写英文版
      const enUrgency = enUrgencyCriteria(template.id);
      return {
        ...draft,
        // 生成的任务名：专用 en 名（无词条模板）优先于卡片展示名，卡片文案可以单独改而不动任务名
        name: unregistered?.name ?? copy?.name ?? draft.name,
        description,
        ...(enTags !== undefined ? { tagsText: enTags } : {}),
        ...(enPrompt !== undefined ? { agentPrompt: enPrompt } : {}),
        ...(enUrgency !== undefined ? { agentUrgencyCriteria: enUrgency } : {}),
      };
    },
  };
}

export const CRON_TEMPLATES: CronTemplate[] = BASE_CRON_TEMPLATES.map(withLanguage);

export const FEATURED_CRON_TEMPLATES = CRON_TEMPLATES.filter((template) => template.featured);

// ── Schedule parser ─────────────────────────────────────────────────

function parseFriendlySchedule(input?: string): Partial<CronJobDraft> {
  if (!input?.trim()) {
    return { scheduleType: 'cron', cronExpression: '0 9 * * *', cronTimezone: localCronTimezone() };
  }
  const s = input.trim().toLowerCase();

  // Direct cron expression (5-6 fields starting with number or *)
  if (/^[\d*]/.test(s) && s.split(/\s+/).length >= 5) {
    return { scheduleType: 'cron', cronExpression: input.trim(), cronTimezone: localCronTimezone() };
  }

  const englishInterval = s.match(/^every\s+(\d+)\s+(hours?|minutes?)$/);
  if (englishInterval || s === 'every hour') {
    return {
      scheduleType: 'every',
      everyInterval: englishInterval?.[1] ?? '1',
      everyUnit: englishInterval?.[2].startsWith('minute') ? 'minutes' : 'hours',
    };
  }
  const englishDaily = s.match(/^(?:every day|daily)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?$/);
  if (englishDaily && Number(englishDaily[1]) < 24 && Number(englishDaily[2] ?? 0) < 60) {
    return { scheduleType: 'cron', cronExpression: `${Number(englishDaily[2] ?? 0)} ${Number(englishDaily[1])} * * *`, cronTimezone: localCronTimezone() };
  }

  // "每小时" / "每 N 小时"
  const everyHour = s.match(/每\s*(\d+)?\s*小时/);
  if (everyHour) {
    return { scheduleType: 'every', everyInterval: everyHour[1] || '1', everyUnit: 'hours' };
  }

  // "每 N 分钟"
  const everyMin = s.match(/每\s*(\d+)?\s*分钟/);
  if (everyMin) {
    return { scheduleType: 'every', everyInterval: everyMin[1] || '5', everyUnit: 'minutes' };
  }

  // "每天 HH:MM" or "每天"
  const dailyAt = s.match(/每天\s*(\d{1,2})[:\s]?(\d{2})?/);
  if (dailyAt) {
    const h = dailyAt[1] || '9';
    const m = dailyAt[2] || '0';
    return { scheduleType: 'cron', cronExpression: `${m} ${h} * * *`, cronTimezone: localCronTimezone() };
  }
  const periodWords = parseSchedulePeriodWords(s);
  if (periodWords) {
    const [h, m] = (periodWords.time ?? '09:00').split(':').map(Number);
    const dow = periodWords.freq === 'weekly' ? periodWords.weekday : periodWords.freq === 'weekdays' ? '1-5' : '*';
    return { scheduleType: 'cron', cronExpression: `${m} ${h} * * ${dow}`, cronTimezone: localCronTimezone() };
  }
  if (s.includes(SCHEDULE_MATCH_WORDS.zhDaily)) {
    return { scheduleType: 'cron', cronExpression: '0 9 * * *', cronTimezone: localCronTimezone() };
  }

  // Fallback: treat as cron or daily 9am
  return { scheduleType: 'cron', cronExpression: '0 9 * * *', cronTimezone: localCronTimezone() };
}
