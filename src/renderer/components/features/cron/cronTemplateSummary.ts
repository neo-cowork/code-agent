import type { AgentAction } from '@shared/contract';
import { EXTERNAL_WATCH } from '@shared/constants/feishu';
import type { CronHumanLang } from '@shared/cronHumanize';
import {
  CRON_TEMPLATE_DRAFTS_ZH,
  FEISHU_RESTATE_SUMMARY,
  MORNING_TRIAGE_BASE_PROMPT_ZH,
  MORNING_TRIAGE_DRAFTING_BLOCK_ZH,
  MORNING_TRIAGE_RESTATE_SUMMARY,
} from '../../../i18n/cronTemplateData';
import { presentMorningTriageReadOnly } from '../../../i18n/morningTriageReadOnly';
import { enAgentPrompt } from './cronTemplatesEn';

export const MORNING_TRIAGE_ROLE_PROMPT_ZH = `${MORNING_TRIAGE_BASE_PROMPT_ZH}\n${MORNING_TRIAGE_DRAFTING_BLOCK_ZH}`;

const morningTriagePrompts = new Set([
  MORNING_TRIAGE_BASE_PROMPT_ZH,
  MORNING_TRIAGE_ROLE_PROMPT_ZH,
  enAgentPrompt('morning-triage', {}),
  enAgentPrompt('morning-triage', { roleId: 'role' }),
]);

// Rebuild from the saved watch configuration so edits anywhere in the goal remain visible.
export function getCronTemplateRestateSummary(action: AgentAction, language: CronHumanLang): string | undefined {
  const prompt = action.prompt.trim();
  if (morningTriagePrompts.has(presentMorningTriageReadOnly(prompt))) {
    return MORNING_TRIAGE_RESTATE_SUMMARY[language];
  }

  const watch = action.context?.[EXTERNAL_WATCH.CONTEXT_KEY];
  if (!watch || typeof watch !== 'object' || !('source' in watch)) return;
  if (watch.source === EXTERNAL_WATCH.SOURCE_CALENDAR && 'calendarId' in watch) {
    const { calendarId } = watch;
    if (typeof calendarId !== 'string') return;
    const id = 'feishu-calendar-conflict';
    if (prompt === CRON_TEMPLATE_DRAFTS_ZH[id].agentPrompt(calendarId)
      || prompt === enAgentPrompt(id, { calendarId })) {
      return FEISHU_RESTATE_SUMMARY.calendar[language];
    }
  }
  if (watch.source === EXTERNAL_WATCH.SOURCE_TABLE && 'baseAppToken' in watch && 'tableId' in watch) {
    const { baseAppToken, tableId } = watch;
    if (typeof baseAppToken !== 'string' || typeof tableId !== 'string') return;
    const id = 'feishu-table-change';
    if (prompt === CRON_TEMPLATE_DRAFTS_ZH[id].agentPrompt(baseAppToken, tableId)
      || prompt === enAgentPrompt(id, { baseAppToken, tableId })) {
      return FEISHU_RESTATE_SUMMARY.table[language];
    }
  }
}
