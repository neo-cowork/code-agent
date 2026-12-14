import { describeBackgroundFailure } from '@shared/taskReasonLanguage';
import { resolveToolUserLabel } from '@shared/utils/toolUserLabel';
import type { Language, Translations } from '../i18n';

const TOOL_JARGON = /exit code|command not found|tool failed/i;

// Keep the human sentence in front of tool jargon ("Install pandoc first, exit code 127"); a bare command name is not a reason.
function readablePrefix(reason: string): string {
  const cut = reason.search(TOOL_JARGON);
  const prefix = (cut < 0 ? reason : reason.slice(0, cut)).replace(/[\s,，:：;；.。、-]+$/, '');
  return /\p{Script=Han}|\s/u.test(prefix) ? prefix : '';
}

export function backgroundFailureReason(raw: string, language: Language, t: Translations, toolName?: string) {
  const failure = describeBackgroundFailure(raw, language);
  const { resourceName, serviceStatus, category } = failure;
  const panel = t.backgroundPanel;
  const service = t.agentError.categories.generic;
  let reason = failure.reason;
  if (resourceName) {
    reason = panel.missingResource.replace('{name}', () => resourceName);
  } else if (serviceStatus) {
    reason = service.serviceTitle.replace('{status}', String(serviceStatus))
      + t.backgroundPanel.sentenceSeparator + service.serviceSuggestion;
  } else if (category === 'tool' || (toolName && category === 'unknown')) {
    // Never interpolate command lines or arbitrary internal tool identifiers.
    const name = raw.match(/\b([\w-]+)\s+(?:stopped|failed)\b/i)?.[1];
    const id = toolName ?? name;
    const operation = id && /^[\w-]+$/.test(id) ? resolveToolUserLabel(id, language) : undefined;
    if (/\bconverter\b/i.test(raw) || toolName?.toLowerCase() === 'converter') {
      reason = panel.conversionFailed;
    } else if (operation) {
      reason = panel.operationFailed.replace('{operation}', () => operation);
    } else if (toolName || TOOL_JARGON.test(raw)) {
      reason = readablePrefix(reason);
    }
    return { category: 'tool' as const, reason, detail: raw.trim() };
  }
  return { ...failure, reason };
}
