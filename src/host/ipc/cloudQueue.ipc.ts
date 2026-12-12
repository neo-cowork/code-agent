import { IPC_CHANNELS } from '../../shared/ipc';
import { CloudQueueSchemas } from '../../shared/ipc/schemas/cloudQueue';
import type { IpcMain } from '../platform';
import { defineHandler } from '../platform/ipcRegistry';
import { broadcastToRenderer } from '../platform/windowBridge';
import type { CloudRunLedger } from '../services/cloudRun/cloudRunLedger';
import { getDatabase } from '../services/core/databaseService';

export function subscribeCloudQueue(ledger: CloudRunLedger): () => void {
  return ledger.onQueueChange(() => {
    broadcastToRenderer(IPC_CHANNELS.CLOUD_QUEUE_CHANGED, ledger.queuedSnapshot());
  });
}

export function registerCloudQueueHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  getLedger = () => getDatabase().getCloudRunLedger(),
): void {
  defineHandler(CloudQueueSchemas.REQUEST, async (_event, request) => {
    switch (request.action) {
      case 'snapshot':
        return { success: true as const, data: getLedger().queuedSnapshot() };
    }
  }, ipcMain);
}
