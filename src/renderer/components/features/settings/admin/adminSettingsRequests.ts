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
