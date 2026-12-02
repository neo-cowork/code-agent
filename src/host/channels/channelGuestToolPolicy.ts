import type { ChannelGuestTurn, ToolDefinition } from '../../shared/contract';
import { detectMessageLanguage } from '../../shared/sessionTitlePrompt';

const GUEST_FORBIDDEN_TOOL_NAME = /(?:bash|browser|computer|mcp|cron|schedul|delegate|spawn|agent|workflow|terminal|shell)/i;

function isGuestChannelToolAllowed(tool: ToolDefinition): boolean {
  return tool.permissionLevel === 'read'
    && tool.source !== 'mcp'
    && !GUEST_FORBIDDEN_TOOL_NAME.test(tool.name);
}

/** Selects the strict allowlist consumed by the existing run-policy tool gate. */
export function selectGuestChannelAllowedToolNames(tools: readonly ToolDefinition[]): string[] {
  return tools.filter(isGuestChannelToolAllowed).map((tool) => tool.name);
}

/** Abilities a guest may be told about; each is named only when one of its tools is on this turn's allowlist. */
const GUEST_ABILITIES: ReadonlyArray<{ readonly ability: string; readonly tools: readonly string[] }> = [
  { ability: 'reading files on this computer', tools: ['Read', 'Glob', 'ListDirectory', 'ReadDocument', 'read_pdf', 'read_docx', 'read_xlsx'] },
  { ability: 'reading the calendar and reminders', tools: ['calendar', 'reminders'] },
  { ability: 'reading mail', tools: ['mail'] },
  { ability: 'recalling saved memory and earlier conversations', tools: ['MemoryRead', 'memory_search', 'EpisodicRecall', 'History'] },
];

const GUEST_UNAVAILABLE = 'web search or browsing, running commands, operating the computer, '
  + 'creating, changing or sending anything, background or scheduled tasks';

/**
 * Worded to the guest ("you"): the refusal reply talks to them, not about them.
 * Screen names come in one language only, the one the guest wrote in: given both, the model
 * pasted the Chinese names into an English reply (guest real run v4).
 */
function guestNextStep(guest: ChannelGuestTurn, language: 'zh' | 'en'): string {
  if (guest.trustVia === 'allowlist') {
    const where = language === 'zh'
      ? 'Neo 设置 → 通道 → 编辑通道 → 白名单用户 ID (write these screen names exactly)'
      : 'Neo Settings → Channels → edit this channel → Allowlisted user IDs';
    return `the owner of this computer can add your user ID ${guest.senderId} in ${where}`;
  }
  const where = language === 'zh'
    ? 'Neo 自动化 → 待过目 (write these screen names exactly)'
    : 'Neo Automations → Review inbox';
  return `you can send this bot a direct message to get a pairing code and ask the owner of this computer to approve it in ${where}`;
}

/**
 * Model-facing note for a guest turn, built from the allowlist the turn actually runs with,
 * so the self-description never claims an ability the run policy will refuse. The screen names
 * follow the language of the guest's own message; the owner's UI language decides only when
 * the message has no words to tell by.
 */
export function buildGuestChannelAccessNote(
  allowedToolNames: readonly string[],
  guest: ChannelGuestTurn,
  userText: string,
  uiLocale: 'zh-CN' | 'en-US',
): string {
  const language = detectMessageLanguage(userText) ?? (uiLocale === 'en-US' ? 'en' : 'zh');
  const allowed = new Set(allowedToolNames.map((name) => name.toLowerCase()));
  const abilities = GUEST_ABILITIES
    .filter(({ tools }) => tools.some((tool) => allowed.has(tool.toLowerCase())))
    .map(({ ability }) => ability);
  return [
    '[Guest access]',
    'The sender of this message is a guest: they are not on this channel\'s trusted list.',
    `Available to the guest here: ${abilities.length > 0 ? abilities.join('; ') : 'conversation only'}.`,
    `Not available to guests: ${GUEST_UNAVAILABLE}.`,
    'When asked what you can do, mention only the available abilities.',
    'When asked for something that is not available, do not try any tool. Reply in the user\'s language with '
      + `one sentence as the whole reply, speaking to them as "you": guests cannot use that here, and ${guestNextStep(guest, language)}, `
      + 'then send the request again.',
  ].join('\n');
}
