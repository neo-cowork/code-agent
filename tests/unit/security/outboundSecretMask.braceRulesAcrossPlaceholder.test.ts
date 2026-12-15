import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ privacy: { outboundSecretMask: true } }) }),
}));

import { applyOutboundSecretMask } from '../../../src/host/security/outboundSecretMask';

const PLACEHOLDER_GLOBAL_RE = /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/g;
const PLACEHOLDER_SINGLE_RE = /\{\{SECRET_[A-Z0-9_]+_[0-9a-f]{8}\}\}/;

function maskSingle(content: string): {
  masked: string;
  placeholder: string;
  restoreText: (text: string) => string;
} {
  const session = applyOutboundSecretMask([{ role: 'user', content }]);
  if (!session) throw new Error('expected active outbound secret mask session');
  const masked = session.messages[0]?.content;
  if (typeof masked !== 'string') throw new Error('expected string content');
  const match = masked.match(PLACEHOLDER_SINGLE_RE);
  if (!match) throw new Error(`expected placeholder in: ${masked}`);
  return {
    masked,
    placeholder: match[0],
    restoreText: (text: string) => {
      const restored = session.restore({ type: 'text', content: text }).content;
      if (typeof restored !== 'string') throw new Error('expected restored string');
      return restored;
    },
  };
}

function assertNoNestedPlaceholder(masked: string): void {
  expect(masked).not.toContain('}}}}');
  expect(masked).not.toMatch(/\{\{[^{}]*\{\{SECRET_/);
  expect(masked.replace(PLACEHOLDER_GLOBAL_RE, '')).not.toContain('{{SECRET_');
}

describe('outboundSecretMask brace-capable rules across existing placeholders', () => {
  it('masks url-basic-auth across a known earlier placeholder without nesting and restores original text', () => {
    const seed = maskSingle('https://inneruser:inners3cr3t@seed.host/path');
    expect(seed.placeholder).toMatch(/^\{\{SECRET_BASIC_AUTH_[0-9a-f]{8}\}\}$/);

    const withKnownPlaceholder = `https://user:pw${seed.placeholder}ord@host`;
    const result = maskSingle(withKnownPlaceholder);

    expect(result.masked).toMatch(/^https:\/\/\{\{SECRET_BASIC_AUTH_[0-9a-f]{8}\}\}@host$/);
    expect(result.masked).not.toContain('user:pw');
    expect(result.masked).not.toContain('ord@');
    expect(result.masked).not.toContain('inners3cr3t');
    expect(result.masked).not.toContain(seed.placeholder);
    assertNoNestedPlaceholder(result.masked);
    expect(result.restoreText(result.masked)).toBe('https://user:pwinneruser:inners3cr3tord@host');
  });

  it('masks url-basic-auth across an unknown placeholder without nesting and restores literal input', () => {
    const unknownPlaceholder = '{{SECRET_BASIC_AUTH_deadbeef}}';
    const input = `https://user:pw${unknownPlaceholder}ord@host`;
    const result = maskSingle(input);

    expect(result.masked).toMatch(/^https:\/\/\{\{SECRET_BASIC_AUTH_[0-9a-f]{8}\}\}@host$/);
    expect(result.masked).not.toContain('user:pw');
    expect(result.masked).not.toContain('ord@');
    expect(result.masked).not.toContain('deadbeef');
    assertNoNestedPlaceholder(result.masked);
    expect(result.restoreText(result.masked)).toBe(input);
  });

  it('masks url-query-token (?token=ab{{...}}cd) across known and unknown placeholders', () => {
    const seed = maskSingle('https://seed.host/cb?token=midQuerySecret99');
    const knownInput = `https://api.host/v1?token=ab${seed.placeholder}cd&x=1`;
    const knownResult = maskSingle(knownInput);

    expect(knownResult.masked).toMatch(/^https:\/\/api\.host\/v1\?token=\{\{SECRET_URL_QUERY_TOKEN_[0-9a-f]{8}\}\}&x=1$/);
    expect(knownResult.masked).not.toContain('=ab');
    expect(knownResult.masked).not.toContain('cd&');
    expect(knownResult.masked).not.toContain('midQuerySecret99');
    assertNoNestedPlaceholder(knownResult.masked);
    expect(knownResult.restoreText(knownResult.masked)).toBe('https://api.host/v1?token=abmidQuerySecret99cd&x=1');

    const unknownInput = 'https://api.host/v1?token=ab{{SECRET_URL_QUERY_TOKEN_deadbeef}}cd';
    const unknownResult = maskSingle(unknownInput);

    expect(unknownResult.masked).toMatch(/^https:\/\/api\.host\/v1\?token=\{\{SECRET_URL_QUERY_TOKEN_[0-9a-f]{8}\}\}$/);
    expect(unknownResult.masked).not.toContain('=ab');
    // The random hex digest can itself contain "cd". Check all text outside the placeholder.
    expect(unknownResult.masked.replace(unknownResult.placeholder, '')).toBe('https://api.host/v1?token=');
    expect(unknownResult.masked).not.toContain('deadbeef');
    assertNoNestedPlaceholder(unknownResult.masked);
    expect(unknownResult.restoreText(unknownResult.masked)).toBe(unknownInput);
  });

  it('masks cookie-header (Cookie: a={{...}}; b=plainvalue) across known and unknown placeholders', () => {
    const seed = maskSingle('Cookie: sidSecret77');
    const knownInput = `Cookie: a=${seed.placeholder}; b=plainvalue`;
    const knownResult = maskSingle(knownInput);

    expect(knownResult.masked).toMatch(/^Cookie: \{\{SECRET_COOKIE_[0-9a-f]{8}\}\}$/);
    expect(knownResult.masked).not.toContain('a=');
    expect(knownResult.masked).not.toContain('plainvalue');
    expect(knownResult.masked).not.toContain('sidSecret77');
    assertNoNestedPlaceholder(knownResult.masked);
    expect(knownResult.restoreText(knownResult.masked)).toBe('Cookie: a=sidSecret77; b=plainvalue');

    const unknownInput = 'Cookie: a={{SECRET_COOKIE_deadbeef}}; b=plainvalue';
    const unknownResult = maskSingle(unknownInput);

    expect(unknownResult.masked).toMatch(/^Cookie: \{\{SECRET_COOKIE_[0-9a-f]{8}\}\}$/);
    expect(unknownResult.masked).not.toContain('a=');
    expect(unknownResult.masked).not.toContain('plainvalue');
    expect(unknownResult.masked).not.toContain('deadbeef');
    assertNoNestedPlaceholder(unknownResult.masked);
    expect(unknownResult.restoreText(unknownResult.masked)).toBe(unknownInput);
  });

  it('masks session-cookie-assignment, pem-private-key and cut private key across placeholders while keeping KEY={{SECRET_...}} un-nested', () => {
    const cookieAssign = maskSingle('session_cookie=ab{{SECRET_COOKIE_deadbeef}}cd');
    expect(cookieAssign.masked).toMatch(/^session_cookie=\{\{SECRET_COOKIE_[0-9a-f]{8}\}\}$/);
    expect(cookieAssign.masked).not.toContain('=ab');
    expect(cookieAssign.masked.replace(cookieAssign.placeholder, '')).toBe('session_cookie=');
    assertNoNestedPlaceholder(cookieAssign.masked);
    expect(cookieAssign.restoreText(cookieAssign.masked)).toBe('session_cookie=ab{{SECRET_COOKIE_deadbeef}}cd');

    const pem = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC{{SECRET_PRIVATE_KEY_deadbeef}}TailPemBody99==',
      '-----END PRIVATE KEY-----',
    ].join('\n');
    const pemResult = maskSingle(pem);
    expect(pemResult.masked).toMatch(/^\{\{SECRET_PRIVATE_KEY_[0-9a-f]{8}\}\}$/);
    expect(pemResult.masked).not.toContain('TailPemBody99');
    expect(pemResult.masked).not.toContain('END PRIVATE KEY');
    assertNoNestedPlaceholder(pemResult.masked);
    expect(pemResult.restoreText(pemResult.masked)).toBe(pem);

    const cutPem = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC{{SECRET_PRIVATE_KEY_deadbeef}}CutTailBody88',
    ].join('\n');
    const cutPemResult = maskSingle(cutPem);
    expect(cutPemResult.masked).toMatch(/^\{\{SECRET_PRIVATE_KEY_[0-9a-f]{8}\}\}$/);
    expect(cutPemResult.masked).not.toContain('CutTailBody88');
    assertNoNestedPlaceholder(cutPemResult.masked);
    expect(cutPemResult.restoreText(cutPemResult.masked)).toBe(cutPem);

    const shortCut = '-----BEGIN EC PRIVATE KEY-----\nMHcCAQEEIBER{{SECRET_PRIVATE_KEY_deadbeef}}Tail88';
    const shortResult = maskSingle(shortCut);
    expect(shortResult.masked).toMatch(/^\{\{SECRET_PRIVATE_KEY_[0-9a-f]{8}\}\}$/);
    assertNoNestedPlaceholder(shortResult.masked);
    expect(shortResult.restoreText(shortResult.masked)).toBe(shortCut);

    const envSeed = maskSingle('OPENAI_API_KEY=sk-EnvKeepUnnested123456');
    const combined = maskSingle(`${envSeed.masked} https://user:pw{{SECRET_BASIC_AUTH_deadbeef}}ord@host`);
    expect(combined.masked).toMatch(
      /^OPENAI_API_KEY=\{\{SECRET_ENV_SECRET_[0-9a-f]{8}\}\} https:\/\/\{\{SECRET_BASIC_AUTH_[0-9a-f]{8}\}\}@host$/,
    );
    assertNoNestedPlaceholder(combined.masked);
    expect(combined.restoreText(combined.masked)).toBe(
      'OPENAI_API_KEY=sk-EnvKeepUnnested123456 https://user:pw{{SECRET_BASIC_AUTH_deadbeef}}ord@host',
    );
  });

  it('keeps already-masked single-placeholder query/cookie/session values idempotent on a second pass', () => {
    const queryOnce = maskSingle('https://api.host/v1?token=FirstPassQuerySecret99');
    const cookieOnce = maskSingle('Cookie: FirstPassCookieSecret88');
    const sessionOnce = maskSingle('SESSION_COOKIE=FirstPassSessionSecret77');

    const secondPass = applyOutboundSecretMask([
      { role: 'user', content: queryOnce.masked },
      { role: 'user', content: cookieOnce.masked },
      { role: 'user', content: sessionOnce.masked },
      { role: 'user', content: 'https://api.host/v1?token={{SECRET_URL_QUERY_TOKEN_deadbeef}}' },
      { role: 'user', content: 'Cookie: {{SECRET_COOKIE_deadbeef}}' },
      { role: 'user', content: 'SESSION_COOKIE={{SECRET_COOKIE_deadbeef}}' },
    ]);
    if (!secondPass) throw new Error('expected active session');
    expect(secondPass.messages.map((m) => m.content)).toEqual([
      queryOnce.masked,
      cookieOnce.masked,
      sessionOnce.masked,
      'https://api.host/v1?token={{SECRET_URL_QUERY_TOKEN_deadbeef}}',
      'Cookie: {{SECRET_COOKIE_deadbeef}}',
      'SESSION_COOKIE={{SECRET_COOKIE_deadbeef}}',
    ]);
  });
});
