import { afterEach, describe, expect, it, vi } from 'vitest';

const CODE = 'hermetic-auth-code';
const updates: unknown[] = [];
const integrations: Array<{ id: string; record: Record<string, string> }> = [];
let integration: Record<string, string> | null = null;
let mailbox: unknown = undefined;

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ connectors: { enabledNative: [], mailbox } }),
    getIntegration: () => integration,
    async updateSettings(patch: { connectors?: { mailbox?: unknown } }) {
      updates.push(patch);
      if (patch.connectors && 'mailbox' in patch.connectors) mailbox = patch.connectors.mailbox;
    },
    async setIntegration(id: string, record: Record<string, string>) {
      integrations.push({ id, record });
      integration = record;
    },
    async deleteIntegration() {
      integration = null;
    },
  }),
}));

import { connectMailbox } from '../../../src/host/connectors/mailbox/mailboxService';
import { getMailboxStore } from '../../../src/host/connectors/mailbox/store';
import { getConnectorRegistry } from '../../../src/host/connectors';

describe('mailbox connection persistence', () => {
  afterEach(() => {
    getConnectorRegistry().unregister('mailbox');
    updates.length = 0;
    integrations.length = 0;
    integration = null;
    mailbox = undefined;
  });

  it('stores the authorization code only in the integration blob', async () => {
    getConnectorRegistry().register({
      id: 'mailbox',
      label: 'Mailbox',
      capabilities: ['test_connection'],
      async getStatus() {
        return { connected: false, readiness: 'unchecked', capabilities: [] };
      },
      async execute() {
        return { data: { ok: true, messageCount: 4, uidValidity: 3 } };
      },
    });
    const result = await connectMailbox({ address: 'self@163.com', authCode: CODE });
    expect(result).toEqual({ ok: true, messageCount: 4, address: 'self@163.com' });
    expect(integrations).toHaveLength(1);
    expect(integrations[0]?.record.authCode).toBe(CODE);
    expect(integrations[0]?.record.address).toBe('self@163.com');
    const settings = updates[0] as { connectors: { mailbox: Record<string, unknown> } };
    expect(settings.connectors.mailbox.authCodeRef).toBe('secureref:mailbox.authCode');
    expect(settings.connectors.mailbox).not.toHaveProperty('authCode');
    expect(JSON.stringify(settings)).not.toContain(CODE);

    mailbox = undefined;
    const healed = getMailboxStore().loadAccount();
    expect(healed?.address).toBe('self@163.com');
    expect(healed?.authCodeRef).toBe('secureref:mailbox.authCode');
    expect(JSON.stringify(healed)).not.toContain(CODE);
    expect(getMailboxStore().loadAuthCode()).toBe(CODE);
  });
});
