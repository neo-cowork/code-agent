// ============================================================================
// offlinePendingSendStore — Surface A 离线待发送记录（sessionStorage）
// ============================================================================
// 按 composerKey 持久化 { composerKey, text, clientMessageId, at }，
// 跨 serverConnectionMonitor 恢复刷新保留，但关闭标签页即自然失效。
// ============================================================================

import type { MessageAttachment } from '@shared/contract';
import { OFFLINE_AUTO_REPLAY_MAX_AGE_MS } from '../../../../utils/offlineSend';
import { captureOfflineSendRecovery } from '../../../../utils/offlineSendOnline';

const STORAGE_KEY_PREFIX = 'neo.offlinePendingSend.v1:';

export interface OfflinePendingSendRecord {
  composerKey: string;
  text: string;
  clientMessageId: string;
  at: number;
  hasAttachments?: boolean;
  attachmentSnapshot?: {
    attachments: MessageAttachment[];
    composerAttachments: MessageAttachment[];
  };
}

// Attachment contents stay in this page's memory, including across composer remounts.
const attachmentRecords = new Map<string, OfflinePendingSendRecord>();

function storageKey(composerKey: string): string {
  return `${STORAGE_KEY_PREFIX}${composerKey}`;
}

function getSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function readOfflinePendingSend(composerKey: string | null): OfflinePendingSendRecord | null {
  if (!composerKey) return null;
  const attached = attachmentRecords.get(composerKey);
  if (attached && Date.now() - attached.at <= OFFLINE_AUTO_REPLAY_MAX_AGE_MS) return attached;
  attachmentRecords.delete(composerKey);
  const store = getSessionStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(storageKey(composerKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflinePendingSendRecord>;
    if (
      parsed.composerKey !== composerKey
      || typeof parsed.text !== 'string'
      || (!parsed.text.trim() && parsed.hasAttachments !== true)
      || typeof parsed.clientMessageId !== 'string'
      || !parsed.clientMessageId.trim()
      || typeof parsed.at !== 'number'
      || Date.now() - parsed.at > OFFLINE_AUTO_REPLAY_MAX_AGE_MS
    ) {
      store.removeItem(storageKey(composerKey));
      return null;
    }
    return {
      composerKey: parsed.composerKey,
      text: parsed.text,
      clientMessageId: parsed.clientMessageId,
      at: parsed.at,
      hasAttachments: parsed.hasAttachments === true,
    };
  } catch {
    return null;
  }
}

export function writeOfflinePendingSend(record: OfflinePendingSendRecord): void {
  const { attachmentSnapshot, ...persisted } = record;
  if (attachmentSnapshot) attachmentRecords.set(record.composerKey, record);
  else attachmentRecords.delete(record.composerKey);
  const store = getSessionStorage();
  if (!store) return;
  try {
    store.setItem(storageKey(record.composerKey), JSON.stringify(persisted));
  } catch {
    // Private mode / quota exceeded: degrade silently, text stays in box.
  }
}

export function clearOfflinePendingSend(composerKey: string | null): void {
  if (!composerKey) return;
  attachmentRecords.delete(composerKey);
  const store = getSessionStorage();
  if (!store) return;
  try {
    store.removeItem(storageKey(composerKey));
  } catch {
    // Ignore storage errors on clear.
  }
}

// Same-page recovery signals captured at failure. A reload starts with an empty map.
const composerFailureRevisions = new Map<string, ReturnType<typeof captureOfflineSendRecovery>>();

export function noteComposerOfflineFailureRevision(composerKey: string, revision: number): void {
  composerFailureRevisions.set(composerKey, captureOfflineSendRecovery(revision));
}

export function getComposerOfflineFailureRevision(composerKey: string) {
  return composerFailureRevisions.get(composerKey);
}

export function clearComposerOfflineFailureRevision(composerKey: string): void {
  composerFailureRevisions.delete(composerKey);
}
