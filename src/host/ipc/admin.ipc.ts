// ============================================================================
// Admin IPC Handlers - user dashboard + invite code management
// ============================================================================

import type { IpcMain } from '../platform';
import { AdminSchemas, type ResponseOf } from '../../shared/ipc/schemas';
import { defineHandler } from '../platform/ipcRegistry';
import { getAdminService } from '../services/admin';
import { getAdminAccessIpcError } from './adminGuard';
import {
  AdminSettingsDenied,
  listSettingsEntitlements,
  listSettingsRelays,
  listSettingsUsers,
  updateAdminSettings,
  withAdminSettingsSession,
} from '../services/admin/adminSettingsService';

import { getSettingsPostLaunchQuality } from '../services/admin/adminPostLaunchQuality';
import {
  getSettingsSessionDetail,
  listSettingsErrors,
  listSettingsFeedback,
  listSettingsSessions,
} from '../services/admin/adminTelemetryService';

type AdminResponse = ResponseOf<typeof AdminSchemas.REQUEST>;

function toAdminErrorResponse(error: NonNullable<ReturnType<typeof getAdminAccessIpcError>>): AdminResponse {
  return {
    success: false,
    error: error.error || {
      code: 'FORBIDDEN',
      message: 'Admin permission required',
    },
  };
}

export function registerAdminHandlers(ipcMain: IpcMain): void {
  defineHandler(AdminSchemas.REQUEST, async (_, request): Promise<AdminResponse> => {
    try {
      switch (request.action) {
        case 'listSettingsUsers':
          return { success: true, data: await withAdminSettingsSession(listSettingsUsers) };
        case 'listSettingsEntitlements':
          return { success: true, data: await withAdminSettingsSession(listSettingsEntitlements) };
        case 'listSettingsRelays':
          return { success: true, data: await withAdminSettingsSession(listSettingsRelays) };
        case 'listSettingsSessions':
          return { success: true, data: await withAdminSettingsSession((client) => listSettingsSessions(client, request.payload.page)) };
        case 'listSettingsErrors':
          return { success: true, data: await withAdminSettingsSession((client) => listSettingsErrors(client, request.payload.page)) };
        case 'listSettingsFeedback':
          return { success: true, data: await withAdminSettingsSession((client) => listSettingsFeedback(client, request.payload.page)) };
        case 'getSettingsPostLaunchQuality':
          return { success: true, data: await withAdminSettingsSession(getSettingsPostLaunchQuality) };
        case 'getSettingsSessionDetail':
          return { success: true, data: await withAdminSettingsSession((client) => getSettingsSessionDetail(client, request.payload.id)) };
        case 'updateAdminSettings':
          await withAdminSettingsSession((client) => updateAdminSettings(client, request.payload));
          return { success: true, data: { saved: true } };
      }

      const accessError = getAdminAccessIpcError('Admin');
      if (accessError) return toAdminErrorResponse(accessError);

      const adminService = getAdminService();

      switch (request.action) {
        case 'listUsers':
          return { success: true, data: await adminService.listUsers() };
        case 'listInviteCodes':
          return { success: true, data: await adminService.listInviteCodes() };
        case 'createInviteCode':
          return { success: true, data: await adminService.createInviteCode(request.payload) };
        case 'updateInviteCode':
          return { success: true, data: await adminService.updateInviteCode(request.payload) };
        case 'listControlPlaneAuditEvents':
          return {
            success: true,
            data: await adminService.listControlPlaneAuditEvents(request.payload?.limit),
          };
        case 'listControlPlaneRolloutSummary':
          return { success: true, data: await adminService.listControlPlaneRolloutSummary() };
        case 'setSharedRelay':
          return { success: true, data: await adminService.setUserSharedRelay(request.payload) };
        case 'setUserAdmin':
          return { success: true, data: await adminService.setUserAdmin(request.payload) };
      }

      const _exhaustive: never = request;
      return {
        success: false,
        error: {
          code: 'INVALID_ACTION',
          message: `Unknown action: ${String(_exhaustive)}`,
        },
      };
    } catch (error) {
      if (error instanceof AdminSettingsDenied) {
        return { success: false, error: { code: 'FORBIDDEN', message: error.message } };
      }
      return {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }, ipcMain);
}
