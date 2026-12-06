// ============================================================================
// A native connector action set to Block (N-CONNECTOR-PRESET-BLOCK-EXPLAIN).
// The model text, the chat result card and the background receipt all take their
// words from here: connector name, action label, the Connectors page location, the
// Block level and the level to switch to. The labels are the words on the switch
// under Capability Hub > Connectors > <connector> ("What it can do").
// ============================================================================

import type { ConnectorPresetLevel } from '../contract/connectorPresets';
import { findConnectorToolMetadata, NATIVE_CONNECTOR_TOOL_NAMES } from '../contract/workbenchTools';
import { CONNECTOR_ENTRY_EN, CONNECTOR_ENTRY_ZH } from './connectorReconnect';

type Locale = 'zh' | 'en';

export const CONNECTOR_PRESET_LEVEL_LABELS: Record<Locale, Record<ConnectorPresetLevel, string>> = {
  zh: { allow: '允许', ask: '每次询问', block: '阻止' },
  en: { allow: 'Allow', ask: 'Ask every time', block: 'Block' },
};

/** Read actions are keyed by their tool name; write action labels come from findConnectorToolMetadata. */
export const CONNECTOR_PRESET_READ_LABELS: Record<Locale, { mail: string; calendar: string; reminders: string }> = {
  zh: { mail: '读取邮件', calendar: '查看日程', reminders: '查看提醒事项' },
  en: { mail: 'Read mail', calendar: 'View events', reminders: 'View reminders' },
};

// Mirrors host isConnectorPresetEligible for native tools: only the reads and the
// local reminder create offer Allow (none of them is a red-line action).
const LOCAL_CREATE_TOOLS: ReadonlySet<string> = new Set(['reminders_create']);

function isReadAction(toolName: string): boolean {
  return Object.hasOwn(CONNECTOR_PRESET_READ_LABELS.zh, toolName);
}

function allowOffered(toolName: string): boolean {
  return isReadAction(toolName) || LOCAL_CREATE_TOOLS.has(toolName);
}

export interface ConnectorPresetBlockParts {
  /** Capability Hub > Connectors > Mail */
  location: string;
  /** The label on the switch, e.g. Send an email / 发送邮件 */
  action: string;
  /** The Block level word */
  block: string;
  /** The level(s) to switch to, already quoted: Ask every time, plus Allow when the action offers it */
  switchTo: string;
}

/** Undefined when the tool is not a native connector preset tool. */
export function getConnectorPresetBlockParts(toolName: string, locale: Locale): ConnectorPresetBlockParts | undefined {
  if (!Object.values(NATIVE_CONNECTOR_TOOL_NAMES).some((tools) => tools.includes(toolName))) return undefined;
  const metadata = findConnectorToolMetadata(toolName);
  const reads = CONNECTOR_PRESET_READ_LABELS[locale];
  const label = isReadAction(toolName) ? reads[toolName as keyof typeof reads] : metadata?.action?.[locale];
  if (!metadata || !label) return undefined;
  const levels = CONNECTOR_PRESET_LEVEL_LABELS[locale];
  const quote = (word: string) => (locale === 'en' ? `"${word}"` : `「${word}」`);
  const switchTo = !allowOffered(toolName) ? quote(levels.ask)
    : locale === 'en' ? `${quote(levels.allow)} or ${quote(levels.ask)}`
      : `${quote(levels.allow)}或${quote(levels.ask)}`;
  return {
    location: locale === 'en'
      ? `${CONNECTOR_ENTRY_EN} > ${metadata.connectorNameEn}`
      : `${CONNECTOR_ENTRY_ZH} > ${metadata.connectorName}`,
    action: label.charAt(0).toUpperCase() + label.slice(1),
    block: levels.block,
    switchTo,
  };
}

/**
 * The one everyday sentence for a blocked native connector action. `chat` asks the user to switch the
 * level and ask again; `unattended` (background receipts) says what the next run will do after the switch.
 */
export function formatConnectorPresetBlockSentence(
  toolName: string,
  locale: Locale,
  context: 'chat' | 'unattended' = 'chat',
): string | undefined {
  const parts = getConnectorPresetBlockParts(toolName, locale);
  if (!parts) return undefined;
  const { location, action, block, switchTo } = parts;
  const levels = CONNECTOR_PRESET_LEVEL_LABELS[locale];
  if (locale === 'en') {
    const fact = `You set "${action}" to "${block}" in ${location}, so this step did not run`;
    if (context === 'chat') return `${fact}; to go ahead, change it to ${switchTo}, then ask me to try again.`;
    return allowOffered(toolName)
      ? `${fact}; change it to "${levels.allow}" to let the next run do it directly, or to "${levels.ask}" to have the next run pause at this step and wait for your approval.`
      : `${fact}; after you change it to "${levels.ask}", the next run will pause at this step and wait for your approval.`;
  }
  const fact = `你在「${location}」里把「${action}」设为了「${block}」，所以这一步没有执行`;
  if (context === 'chat') return `${fact}；要继续的话，请把它改成${switchTo}，再让我重试。`;
  return allowOffered(toolName)
    ? `${fact}；改成「${levels.allow}」后下次会直接执行，改成「${levels.ask}」则下次运行到这一步会停下来等你批准。`
    : `${fact}；改成「${levels.ask}」后，下次运行到这一步会停下来等你批准。`;
}
