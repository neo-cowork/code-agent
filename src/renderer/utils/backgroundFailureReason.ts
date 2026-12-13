import { describeBackgroundFailure } from '@shared/taskReasonLanguage';
import { resolveToolUserLabel } from '@shared/utils/toolUserLabel';
import type { Language, Translations } from '../i18n';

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
    } else if (toolName || /exit code|command not found|tool failed/i.test(raw)) {
      reason = '';
    }
    return { category: 'tool' as const, reason, detail: raw.trim() };
  }
  return { ...failure, reason };
}
