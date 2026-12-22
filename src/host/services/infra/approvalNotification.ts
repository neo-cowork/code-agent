import type { ApprovalNotificationContext } from '../../../shared/i18n/approvalNotification';
import { permissionNotice } from '../../../shared/utils/toolUserLabel';
import { isPlaceholderSessionTitle } from '../../../shared/sessionTitlePlaceholder';
import { notificationSessionTitle } from '../../../shared/notificationSessionTitle';
import { resolveUnattendedRunIdentity } from '../../../shared/unattendedRunIdentity';
import { getAuthService } from '../auth/authService';
import { getDatabase } from '../core/databaseService';
import { sanitizeNotificationText } from './notificationPolicy';
import { getConfigService } from '../core/configService';

/** Resolve approval-banner language once for every host producer and native fallback. */
export function buildApprovalNotification(
  tool?: string,
  context: ApprovalNotificationContext = 'approval',
  sessionId?: string,
): { title: string; body: string } {
  let locale: 'zh' | 'en' = 'zh';
  try {
    if (getConfigService().getSettings().ui.language === 'en') locale = 'en';
  } catch {
    // A missing settings service must not interrupt the approval request.
  }
  return permissionNotice(tool, locale, context, sessionId ? readApprovalTaskName(sessionId, locale) : undefined);
}

/** Pick the parked-approval banner context for a non-first-wake unattended session. */
export function resolveParkedNoticeContext(sessionId?: string): 'role_wake' | 'parked' {
  if (!sessionId) return 'parked';
  try {
    const session = readLocalSession(sessionId);
    if (session?.origin?.metadata?.trigger !== 'first_wake' && resolveUnattendedRunIdentity(session)?.kind === 'role_wake') {
      return 'role_wake';
    }
  } catch {
    // Fall back to generic parked copy if the local session row cannot be read.
  }
  return 'parked';
}

function readLocalSession(sessionId: string) {
  const userId = getAuthService().getCurrentUser()?.id ?? null;
  // Local row only. Keep the lookup synchronous so a retract cannot overtake notification dedupe.
  return getDatabase().getSession(sessionId, { userId });
}

function readApprovalTaskName(sessionId: string, locale: 'zh' | 'en'): string | undefined {
  try {
    const rawTitle = readLocalSession(sessionId)?.title;
    if (isPlaceholderSessionTitle(rawTitle)) return undefined;
    const title = sanitizeNotificationText(notificationSessionTitle(rawTitle ?? '', locale), 120, { omitIds: true }).trim();
    const characters = Array.from(title);
    return characters.length > 40 ? `${characters.slice(0, 39).join('').trimEnd()}…` : title;
  } catch {
    return undefined;
  }
}
