import { CHANNEL_CREDENTIAL_PLACEHOLDER } from '../../shared/constants/channelCredentials';
import type { ChannelAccount, ChannelAccountConfig, ChannelType } from '../../shared/contract/channel';

const CREDENTIAL_FIELDS = {
  'http-api': ['apiKey'],
  feishu: ['appSecret', 'encryptKey', 'verificationToken'],
  lark: ['appSecret', 'encryptKey', 'verificationToken'],
  telegram: ['botToken'],
  slack: [],
  discord: [],
  wechat: [],
} satisfies { [Type in ChannelType]: readonly (keyof Extract<ChannelAccountConfig, { type: Type }>)[] };

const ALL_CREDENTIAL_FIELDS = new Set(Object.values(CREDENTIAL_FIELDS).flat());

export function redactChannelAccount(account: ChannelAccount): ChannelAccount {
  const config = { ...account.config };
  const fields: Record<string, unknown> = config;
  // A shallow config update can leave keys from an older config shape.
  for (const field of ALL_CREDENTIAL_FIELDS) {
    const value = fields[field];
    if (typeof value === 'string' && value !== '') {
      fields[field] = value.trim() ? CHANNEL_CREDENTIAL_PLACEHOLDER : '';
    }
  }
  return { ...account, config };
}

export function redactChannelAccounts(accounts: ChannelAccount[]): ChannelAccount[] {
  return accounts.map(redactChannelAccount);
}

export function preserveChannelCredentials(type: ChannelType, config: Partial<ChannelAccountConfig>): Partial<ChannelAccountConfig> {
  const updates = { ...config };
  const fields: Record<string, unknown> = updates;
  for (const field of CREDENTIAL_FIELDS[type]) {
    const value = fields[field];
    if (value === '' || value === undefined || value === CHANNEL_CREDENTIAL_PLACEHOLDER) {
      delete fields[field];
    }
  }
  return updates;
}
