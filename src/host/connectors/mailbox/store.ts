import { encodeSecretRef } from '../../mcp/secretRef';
import { getConfigService } from '../../services/core/configService';
import type { MailboxConnectionSettings } from '../../../shared/contract/settings';
import {
  MAILBOX_AUTH_CODE_FIELD,
  MAILBOX_INTEGRATION_ID,
} from '../../../shared/constants';

export interface MailboxStore {
  loadAccount(): MailboxConnectionSettings | null;
  loadAuthCode(): string | null;
  saveConnection(account: MailboxConnectionSettings, authCode: string): Promise<void>;
  markNeedsReconnect(): Promise<void>;
  clear(): Promise<void>;
}

function integrationRecord(): Record<string, string> | null {
  return getConfigService().getIntegration(MAILBOX_INTEGRATION_ID);
}

function accountFromIntegration(record: Record<string, string>): MailboxConnectionSettings | null {
  const address = record.address?.trim();
  const imapHost = record.imapHost?.trim();
  const smtpHost = record.smtpHost?.trim();
  const imapPort = Number(record.imapPort);
  const smtpPort = Number(record.smtpPort);
  if (!address || !imapHost || !smtpHost || !Number.isFinite(imapPort) || !Number.isFinite(smtpPort)) {
    return null;
  }
  const inboxCount = record.inboxCount === undefined ? undefined : Number(record.inboxCount);
  return {
    address,
    imapHost,
    imapPort,
    smtpHost,
    smtpPort,
    authCodeRef: encodeSecretRef(MAILBOX_INTEGRATION_ID, MAILBOX_AUTH_CODE_FIELD),
    ...(Number.isFinite(inboxCount) ? { inboxCount } : {}),
    needsReconnect: record.needsReconnect === '1',
  };
}

function profileFields(account: MailboxConnectionSettings, authCode: string): Record<string, string> {
  return {
    [MAILBOX_AUTH_CODE_FIELD]: authCode,
    address: account.address,
    imapHost: account.imapHost,
    imapPort: String(account.imapPort),
    smtpHost: account.smtpHost,
    smtpPort: String(account.smtpPort),
    ...(account.inboxCount === undefined ? {} : { inboxCount: String(account.inboxCount) }),
    needsReconnect: account.needsReconnect ? '1' : '0',
  };
}

function connectorsPatch(mailbox: MailboxConnectionSettings | null): {
  connectors: { enabledNative: string[]; mailbox: MailboxConnectionSettings | null };
} {
  return {
    connectors: {
      enabledNative: getConfigService().getSettings().connectors?.enabledNative ?? [],
      mailbox,
    },
  };
}

function createConfigMailboxStore(): MailboxStore {
  return {
    loadAccount() {
      const saved = getConfigService().getSettings().connectors?.mailbox;
      if (saved?.address && saved.authCodeRef) return saved;
      const record = integrationRecord();
      if (!record) return null;
      return accountFromIntegration(record);
    },
    loadAuthCode() {
      const record = integrationRecord();
      const code = record?.[MAILBOX_AUTH_CODE_FIELD];
      return typeof code === 'string' && code.length > 0 ? code : null;
    },
    async saveConnection(account, authCode) {
      const service = getConfigService();
      await service.setIntegration(MAILBOX_INTEGRATION_ID, profileFields(account, authCode));
      await service.updateSettings(connectorsPatch(account));
    },
    async markNeedsReconnect() {
      const service = getConfigService();
      const account = this.loadAccount();
      const record = integrationRecord();
      if (account) {
        await service.updateSettings(connectorsPatch({ ...account, needsReconnect: true }));
      }
      if (record?.[MAILBOX_AUTH_CODE_FIELD]) {
        await service.setIntegration(MAILBOX_INTEGRATION_ID, { ...record, needsReconnect: '1' });
      }
    },
    async clear() {
      const service = getConfigService();
      await service.deleteIntegration(MAILBOX_INTEGRATION_ID);
      await service.updateSettings(connectorsPatch(null));
    },
  };
}

let defaultStore: MailboxStore | null = null;

export function getMailboxStore(): MailboxStore {
  if (!defaultStore) defaultStore = createConfigMailboxStore();
  return defaultStore;
}
