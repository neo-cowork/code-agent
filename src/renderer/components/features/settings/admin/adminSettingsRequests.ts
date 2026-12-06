import { AdminTelemetrySchemas } from '@shared/ipc/schemas/adminTelemetry';

import { AdminSettingsSchemas, type AdminSettingsUpdate } from '@shared/ipc/schemas/adminSettings';
import { typedInvokeDomain } from '../../../../services/typedInvoke';

function dataOrThrow<T>(response: { success: true; data: T } | { success: false }): T {
  if (!response.success) throw new Error('ADMIN_SETTINGS_REQUEST_FAILED');
  return response.data;
}

export async function loadAdminUsers() {
  return dataOrThrow(await typedInvokeDomain(AdminSettingsSchemas.USERS, { action: 'listSettingsUsers' }));
}

export async function loadAdminEntitlements() {
  return dataOrThrow(await typedInvokeDomain(AdminSettingsSchemas.ENTITLEMENTS, { action: 'listSettingsEntitlements' }));
}

export async function loadAdminRelays() {
  return dataOrThrow(await typedInvokeDomain(AdminSettingsSchemas.RELAYS, { action: 'listSettingsRelays' }));
}

export async function saveAdminSettings(payload: AdminSettingsUpdate) {
  return dataOrThrow(await typedInvokeDomain(AdminSettingsSchemas.UPDATE, { action: 'updateAdminSettings', payload }));
}

export async function loadAdminSessions(page: number) {
  return dataOrThrow(await typedInvokeDomain(AdminTelemetrySchemas.SESSIONS, { action: 'listSettingsSessions', payload: { page } }));
}

export async function loadAdminErrors(page: number) {
  return dataOrThrow(await typedInvokeDomain(AdminTelemetrySchemas.ERRORS, { action: 'listSettingsErrors', payload: { page } }));
}

export async function loadAdminFeedback(page: number) {
  return dataOrThrow(await typedInvokeDomain(AdminTelemetrySchemas.FEEDBACK, { action: 'listSettingsFeedback', payload: { page } }));
}

export async function loadAdminPostLaunchQuality() {
  return dataOrThrow(await typedInvokeDomain(AdminTelemetrySchemas.QUALITY, { action: 'getSettingsPostLaunchQuality' }));
}

export async function loadAdminSessionDetail(id: string) {
  return dataOrThrow(await typedInvokeDomain(AdminTelemetrySchemas.DETAIL, { action: 'getSettingsSessionDetail', payload: { id } }));
}
