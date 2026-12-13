import { HostReasonCode, isHostReasonPayload, type HostReasonPayload, type HostReasonValue } from '@shared/contract';
import { formatConnectorPresetBlockSentence, getConnectorPresetBlockParts } from '@shared/i18n/connectorPresetBlock';
import type { Translations } from '../i18n';
import { humanizeApprovedToolAction, humanizeToolStep } from './humanizeToolStep';

export function isUserDeniedStep(metadata: Record<string, unknown> | null | undefined): boolean {
  if (metadata?.denialSource === 'user') return true;
  const reason = readHostReasonFromMetadata(metadata);
  return typeof reason !== 'string' && (reason?.code === HostReasonCode.PermissionDeniedByUser
    || reason?.code === HostReasonCode.PermissionSkippedAfterUserDenial);
}

export interface HostReasonCopy {
  summary: string;
  detail?: string;
  structured: boolean;
}

function basename(value: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.slice(normalized.lastIndexOf('/') + 1) || normalized;
}

function sanitizeMetadataValue(key: string, value: unknown, t: Translations, reasonCode: HostReasonCode): string | null {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return null;
  // eslint-disable-next-line no-control-regex -- Host metadata must not inject control characters into UI copy.
  const cleaned = String(value).split('\n')[0].replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) return null;
  if (key === 'toolName') {
    if (reasonCode === HostReasonCode.PermissionDeniedByUser || reasonCode === HostReasonCode.PermissionSkippedAfterUserDenial) {
      const action = humanizeApprovedToolAction(cleaned, undefined, t);
      const prefix = t.agentError.deniedActionPrefix;
      return prefix ? `${prefix}${action.charAt(0).toLowerCase()}${action.slice(1)}` : action;
    }
    const denied = reasonCode === HostReasonCode.PermissionDeniedUserRule
      || reasonCode === HostReasonCode.PermissionDeniedSafetyRule;
    return humanizeToolStep(cleaned, undefined, t, undefined, denied ? 'pending-approval' : 'completed');
  }
  if (key.toLowerCase().includes('path')) return basename(cleaned);
  return cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned;
}

function interpolate(template: string, payload: HostReasonPayload, t: Translations): string {
  return template.replace(/\{([a-zA-Z]+)\}/g, (placeholder, key: string) => {
    const value = payload.metadata?.[key];
    return sanitizeMetadataValue(key, value, t, payload.code) ?? placeholder;
  });
}

/** A native connector action set to Block points back to its switch on the Connectors page. */
function connectorPresetBlockedCopy(reason: HostReasonPayload, t: Translations): HostReasonCopy | null {
  const toolName = reason.metadata?.toolName;
  const context = reason.metadata?.connectorPresetBlock;
  // The host marks only denials by the Connectors page's own Block row (in a chat or a scheduled run); other user rules keep the generic copy.
  if (reason.code !== HostReasonCode.PermissionDeniedUserRule || typeof toolName !== 'string' || (context !== 'chat' && context !== 'unattended')) return null;
  const copy = t.agentError.connectorPresetBlocked;
  const parts = getConnectorPresetBlockParts(toolName, copy.locale);
  if (!parts) return null;
  const fill = (template: string) => template.replace(/\{(location|action|block|switchTo)\}/g, (_match, key: keyof typeof parts) => parts[key]);
  // A scheduled run comes back by itself: say what its next run does after the switch, the sentence its reply and receipt use.
  const detail = context === 'unattended' ? formatConnectorPresetBlockSentence(toolName, copy.locale, 'unattended') : undefined;
  return { summary: fill(copy.summary), detail: detail ?? fill(copy.detail), structured: true };
}

/**
 * 新载荷只查 renderer 登记表，绝不读取 modelText。string 是兼容一版的旧载荷，
 * 仍按旧路径原样返回，保证升级过程中不崩、不空白。
 */
export function resolveHostReasonCopy(
  reason: HostReasonValue | null | undefined,
  t: Translations,
): HostReasonCopy | null {
  if (typeof reason === 'string') {
    const legacy = reason.trim();
    return legacy ? { summary: legacy, structured: false } : null;
  }
  if (!isHostReasonPayload(reason)) return null;
  const connectorPreset = connectorPresetBlockedCopy(reason, t);
  if (connectorPreset) return connectorPreset;
  const copy: { summary: string; detail?: string } = t.agentError.hostReasons[reason.code];
  return {
    summary: interpolate(copy.summary, reason, t),
    detail: copy.detail ? interpolate(copy.detail, reason, t) : undefined,
    structured: true,
  };
}

export function readHostReasonFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): HostReasonValue | null {
  if (!metadata || typeof metadata !== 'object' || !('hostReason' in metadata)) return null;
  const value = metadata.hostReason;
  return typeof value === 'string' || isHostReasonPayload(value) ? value : null;
}
