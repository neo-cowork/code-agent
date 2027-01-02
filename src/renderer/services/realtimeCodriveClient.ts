// ============================================================================
// Renderer IPC Client — Real-Time Co-Drive Engine (ADR-092)
// ============================================================================

import {
  isRealtimeCodriveSnapshotResultV1,
  type RealtimeCodriveConfigRequestV1,
  type RealtimeCodriveScopeRequestV1,
  type RealtimeCodriveSessionSnapshot,
  type RealtimeCodriveStartRequestV1,
  type RealtimeCodriveSteerRequestV1,
  type RealtimeCodriveYieldRequestV1,
} from '@shared/contract/realtimeCodrive';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from './ipcService';

async function invokeCodriveAction(
  action:
    | 'codriveGetState'
    | 'codriveStart'
    | 'codriveSteer'
    | 'codriveYieldToHuman'
    | 'codrivePause'
    | 'codriveResume'
    | 'codriveStop'
    | 'codriveUpdateConfig',
  payload: object,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  const result = await ipcService.invokeDomain<unknown>(
    IPC_DOMAINS.SURFACE_EXECUTION,
    action,
    payload,
  );
  if (!isRealtimeCodriveSnapshotResultV1(result)) {
    throw new Error('Invalid real-time co-drive snapshot response');
  }
  return result.snapshot;
}

export async function getRealtimeCodriveState(
  request: RealtimeCodriveScopeRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveGetState', request);
}

export async function startRealtimeCodrive(
  request: RealtimeCodriveStartRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveStart', request);
}

export async function steerRealtimeCodrive(
  request: RealtimeCodriveSteerRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveSteer', request);
}

export async function yieldRealtimeCodriveToHuman(
  request: RealtimeCodriveYieldRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveYieldToHuman', request);
}

export async function pauseRealtimeCodrive(
  request: RealtimeCodriveScopeRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codrivePause', request);
}

export async function resumeRealtimeCodrive(
  request: RealtimeCodriveScopeRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveResume', request);
}

export async function stopRealtimeCodrive(
  request: RealtimeCodriveScopeRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveStop', request);
}

export async function updateRealtimeCodriveConfig(
  request: RealtimeCodriveConfigRequestV1,
): Promise<RealtimeCodriveSessionSnapshot | null> {
  return await invokeCodriveAction('codriveUpdateConfig', request);
}
