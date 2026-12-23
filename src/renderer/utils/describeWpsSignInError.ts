import { WPS_PERSONAL_SIGN_IN_ERRORS } from '@shared/constants';
import type { Translations } from '../i18n';

/** Words for a Reconnect that ended without a WPS sign-in; any other message is returned unchanged. */
export function describeWpsSignInError(error: string, t: Translations): string {
  if (error === WPS_PERSONAL_SIGN_IN_ERRORS.ENTERPRISE_ACCOUNT) return t.settings.mcpPersonalAccount.reconnectRequired;
  if (error === WPS_PERSONAL_SIGN_IN_ERRORS.NOT_COMPLETED) return t.settings.mcpPersonalAccount.reconnectIncomplete;
  return error;
}
