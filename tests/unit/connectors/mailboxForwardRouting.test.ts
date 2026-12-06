import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  listPersistentRoles: async () => ['writer', '持衡'],
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ connectors: { enabledNative: [] } }) }),
}));

import { listForwardRoles, routeForwardedMail } from '../../../src/host/connectors/mailbox/forwardRouting';
import { parseMailboxForwardInput, readMailboxForward, senderAddressOf } from '../../../src/host/connectors/mailbox/forwardSettings';

describe('mail-forward routing by @name in the subject', () => {
  it('names an expert by id, display name or English name, any case, with trailing punctuation', async () => {
    const roles = await listForwardRoles();
    expect(roles.map((role) => role.roleId)).toEqual(['writer', '持衡']);
    expect(routeForwardedMail('Fwd: contract @持衡 summarize', roles, null))
      .toEqual({ roleId: '持衡', reason: 'mention', title: 'Fwd: contract summarize' });
    expect(routeForwardedMail('@chiheng\uFF0C please check', roles, null))
      .toEqual({ roleId: '持衡', reason: 'mention', title: 'please check' });
    expect(routeForwardedMail('notes for @WRITER.', roles, null))
      .toEqual({ roleId: 'writer', reason: 'mention', title: 'notes for' });
  });

  it('no @name goes to the default expert, or to no expert when none is set', async () => {
    const roles = await listForwardRoles();
    expect(routeForwardedMail('quarterly numbers', roles, 'writer')).toEqual({ roleId: 'writer', reason: 'default', title: 'quarterly numbers' });
    expect(routeForwardedMail('quarterly numbers', roles, null)).toEqual({ reason: 'default', title: 'quarterly numbers' });
    // An address in the subject is not a mention.
    expect(routeForwardedMail('from boss@example.com', roles, null)).toEqual({ reason: 'default', title: 'from boss@example.com' });
  });

  it('an unknown @name goes to the default expert (or none) and is reported', async () => {
    const roles = await listForwardRoles();
    expect(routeForwardedMail('contract @nobody check', roles, '持衡'))
      .toEqual({ roleId: '持衡', reason: 'unknown-name', unknownName: 'nobody', title: 'contract check' });
    expect(routeForwardedMail('contract @nobody check', roles, null))
      .toEqual({ reason: 'unknown-name', unknownName: 'nobody', title: 'contract check' });
    // A default expert that was deleted is no expert.
    expect(routeForwardedMail('contract', roles, 'deleted-role')).toEqual({ reason: 'default', title: 'contract' });
  });
});

describe('mail-forward settings', () => {
  it('reads the From address and defaults the sender list to the connected mailbox', () => {
    expect(senderAddressOf('Me <Self@Example.com>')).toBe('self@example.com');
    expect(senderAddressOf('plain@example.com')).toBe('plain@example.com');
    expect(senderAddressOf('No Address')).toBe('');
    expect(readMailboxForward('Self@163.com')).toEqual({
      connectedAddress: 'Self@163.com', enabled: false, allowedSenders: ['self@163.com'], defaultRoleId: null, replyWithResult: false,
    });
  });

  it('rejects a card payload with a non-address and always writes the default expert', () => {
    expect(parseMailboxForwardInput({ enabled: true, allowedSenders: ['nope'], replyWithResult: false })).toBeUndefined();
    expect(parseMailboxForwardInput({ enabled: true, allowedSenders: ['A@b.com', 'a@b.com'], replyWithResult: true }))
      .toEqual({ enabled: true, allowedSenders: ['a@b.com'], defaultRoleId: '', replyWithResult: true });
  });
});
