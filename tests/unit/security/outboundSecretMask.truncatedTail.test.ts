import { describe, expect, it, vi } from 'vitest';
import { applyOutboundSecretMask } from '../../../src/host/security/outboundSecretMask';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ privacy: { outboundSecretMask: true } }) }),
}));

const cases = [
  { type: 'BEARER_TOKEN', prefix: 'Bearer ', fragment: 'eyJ' },
  { type: 'CARD_NUMBER', prefix: 'Card: ', fragment: '4111-1111 1111' },
  { type: 'EMAIL', prefix: 'To: ', fragment: 'alice.chen@corp-mail.c' },
];

describe.each(cases)('$type remnant', ({ type, prefix, fragment }) => {
  it.each([
    ['', 'end of text'],
    ['...', 'three dots'],
    ['…', 'ellipsis'],
    ['…[truncated]', 'cron marker'],
    ['\nNext line', 'LF'],
    ['\r\nNext line', 'CRLF'],
  ])('masks before %s (%s)', (suffix) => {
    const text = prefix + fragment + suffix;
    const mask = applyOutboundSecretMask([{ role: 'user', content: text }])!;
    const masked = mask.messages[0].content as string;
    expect(masked.slice(prefix.length, masked.length - suffix.length))
      .toMatch(new RegExp(`^\\{\\{SECRET_${type}_[0-9a-f]{8}\\}\\}$`));
    expect(masked.startsWith(prefix)).toBe(true);
    expect(masked.endsWith(suffix)).toBe(true);
    expect(mask.restore({ type: 'text', content: masked }).content).toBe(text);
  });
});

it.each([
  'Bearer authentication scheme',
  'Bearer token\n',
  'Bearer scheme',
  'bearer eyJ',
  'Use Bearer eyJ when testing',
  'pkg@1.2.3',
  'name@2x.png',
  'See docs@AGENTS.md.',
  'Contact user@example.com.',
  'UUID: ffffffff-ffff-ffff-ffff-411111111111',
  'Order 4111111111111112 is in progress',
  'Order: 9111111111111112',
  'Phone: 41111111111',
  '@decorator',
  'git@github',
  'git@',
  'a@host',
  'Use alice.chen@corp-mail when testing',
])('preserves %s', (text) => {
  expect(applyOutboundSecretMask([{ role: 'user', content: text }])!.messages[0].content).toBe(text);
});
