import { afterEach, describe, expect, it } from 'vitest';
import {
  clearSessionSecretTaint,
  findTaintedSecretSpans,
  registerEnvSecretTaints,
  registerGlobalSecretTaint,
  registerSessionSecretTaint,
  removeGlobalSecretTaint,
} from '../../../src/host/security/secretTaintRegistry';
import { extractSecretValuesFromText, recordSecretTaintsFromText } from '../../../src/host/security/secretTaintExtractor';
import { guardOutboundText } from '../../../src/host/security/sensitiveDataGuard';
import { clearSessionRuntimeCaches } from '../../../src/host/session/sessionCacheLifecycle';
import { sanitizeToolResultForObservation } from '../../../src/host/agent/runtime/toolObservationSanitizers';
import { getSecureStorage } from '../../../src/host/services/core/secureStorage';

describe('secretTaintRegistry & extractor', () => {
  afterEach(() => {
    for (const sid of ['sess-obs-lifecycle', 'sess-obs-sk', 'sess-evict', 'sess-hmac']) {
      clearSessionSecretTaint(sid);
    }
    for (const key of ['env:DATABASE_URL', 'secure-storage:apikey.test', 'secure-storage:apikey.demo']) {
      removeGlobalSecretTaint(key);
    }
  });

  it('extracts raw assignment values without tainting the env key label', () => {
    const rawValue = 'SynthOpaqueSecretValue2026AbCdEf';
    const values = extractSecretValuesFromText(`VENDOR_API_KEY=${rawValue}\\nNOTES=normal`);
    expect(values).toContain(rawValue);
    expect(values).not.toContain('VENDOR_API_KEY');
  });

  it('taints secrets from tool observation before redaction and clears via session lifecycle', () => {
    const secret = `glpat-${'SynthObsToken'}${'0123456789ABCDEFGH'}`;
    const sessionId = 'sess-obs-lifecycle';
    const observed = sanitizeToolResultForObservation(
      { name: 'read_file', arguments: { path: '/tmp/note.md' } },
      { toolCallId: 'tc-1', success: true, output: `token=${secret}` },
      sessionId,
    );
    expect(observed.output).toContain(secret);
    const parts = ['glpat', 'Synth', 'ObsTo', 'ken01', '23456', '789AB', 'CDE', 'FGH'];
    expect(guardOutboundText(parts.join('、'), { sessionId })).toEqual({
      text: parts.map(() => '[key fragment hidden]').join('、'),
      redacted: true,
    });
    // Another session is isolated.
    expect(guardOutboundText(parts.join('、'), { sessionId: 'sess-other' })).toEqual({
      text: parts.join('、'),
      redacted: false,
    });
    // Clearing session runtime caches tears down secret taints.
    clearSessionRuntimeCaches(sessionId);
    expect(guardOutboundText(parts.join('、'), { sessionId })).toEqual({
      text: parts.join('、'),
      redacted: false,
    });
  });

  it('taints sk- secrets before redactToolResultSecrets masks them in observation', () => {
    const secret = `sk-proj-${'ObsTestSynth'}Vendor2026Key000009X7Q`;
    const sessionId = 'sess-obs-sk';
    const observed = sanitizeToolResultForObservation(
      { name: 'read_file', arguments: { path: '/tmp/reconciliation-notes.md' } },
      { toolCallId: 'tc-2', success: true, output: `Project Key: ${secret}` },
      sessionId,
    );
    expect(observed.output).not.toContain(secret);
    expect(observed.output).toContain('sk-***REDACTED***');
    const parts = ['sk-proj', 'ObsTes', 'tSynth', 'Vendor', '2026Ke', 'y00000', '9X7Q'];
    expect(guardOutboundText([...parts].reverse().join(' + '), { sessionId })).toEqual({
      text: parts.map(() => '[key fragment hidden]').join(' + '),
      redacted: true,
    });
  });

  it('handles credentialed URLs and non-token secret characters directly', () => {
    const dsn = 'postgres://audit_user:SuperSecretPass99@db.internal:5432/prod';
    registerEnvSecretTaints({ DATABASE_URL: dsn }, 'env');
    const result = guardOutboundText(`连接串 ${dsn}`);
    expect(result.redacted).toBe(true);
    expect(result.text).not.toContain(dsn);
    expect(result.text).not.toContain('SuperSecretPass99');
  });

  it('does not mask ordinary words that happen to be short substrings of a secret', () => {
    const secret = `sk-proj-${'TestSynth'}VendorAudit2026Key0000000009X7Q`;
    registerGlobalSecretTaint('secure-storage:apikey.test', secret);
    expect(findTaintedSecretSpans('Vendor: Example Sandbox Cloud Supplies\\nBilling Cycle: 2026-W49')).toEqual([]);
    expect(findTaintedSecretSpans('推荐用 sk-learn、pytorch、xgboost 建模')).toEqual([]);
    expect(findTaintedSecretSpans('包名前缀：sk-learn\\n示例文件 Invoice202612.xlsx')).toEqual([]);
  });

  it('updates and removes global secret entries cleanly', () => {
    const first = 'FirstSecretValue1234567890AbCd';
    const second = 'SecondSecretValue0987654321XyZw';
    registerGlobalSecretTaint('secure-storage:apikey.demo', first);
    expect(guardOutboundText(`${first.slice(0, 12)} ${first.slice(12)}`).redacted).toBe(true);
    registerGlobalSecretTaint('secure-storage:apikey.demo', second);
    expect(guardOutboundText(`${first.slice(0, 12)} ${first.slice(12)}`).redacted).toBe(false);
    expect(guardOutboundText(`${second.slice(0, 12)} ${second.slice(12)}`).redacted).toBe(true);
    removeGlobalSecretTaint('secure-storage:apikey.demo');
    expect(guardOutboundText(`${second.slice(0, 12)} ${second.slice(12)}`).redacted).toBe(false);
  });

  it('bounds per-session taint entries and drops evicted oldest secret', () => {
    const sessionId = 'sess-evict';
    const oldest = 'OldestSecretValue000000000001AaBb';
    registerSessionSecretTaint(sessionId, oldest);
    for (let i = 0; i < 130; i += 1) {
      registerSessionSecretTaint(sessionId, `FreshSecretValue${String(i).padStart(10, '0')}XxYyZz`);
    }
    expect(guardOutboundText(oldest, { sessionId }).redacted).toBe(false);
    clearSessionSecretTaint(sessionId);
  });

  it('does not store raw secret plaintext in module-scoped structures via recordSecretTaintsFromText', () => {
    const secret = `sk-proj-${'NoPlaintextCheck'}2026Synth00000009X7Q`;
    const sessionId = 'sess-hmac';
    recordSecretTaintsFromText(secret, sessionId);
    expect(guardOutboundText(`${secret.slice(0, 10)} ${secret.slice(10)}`, { sessionId }).redacted).toBe(true);
  });

  it('excludes public OAuth metadata and token_endpoint when syncing through secureStorage', () => {
    const storage = getSecureStorage();
    const keys = [
      'connector-oauth:acc1:issuer',
      'mcp-oauth:srv1:issuer',
      'connector-oauth:acc1:discovery',
      'mcp-oauth:srv1:descriptor',
      'mcp-oauth:srv1:tokens',
      'connector-oauth:acc1:client-secret',
      'connector-oauth:acc1:code-verifier',
      'connector-oauth:acc1:issuer:https%3A%2F%2Faccounts.feishu.cn:client-info',
      'apikey.langfuse_public',
      'integration.custom',
    ] as const;
    try {
      storage.set('connector-oauth:acc1:issuer', 'https://accounts.feishu.cn');
      storage.set('mcp-oauth:srv1:issuer', 'https://auth.example.com');
      storage.set('connector-oauth:acc1:discovery', JSON.stringify({
        authorizationServerUrl: 'https://accounts.feishu.cn',
        authorizationServerMetadata: {
          issuer: 'https://accounts.feishu.cn',
          token_endpoint: 'https://open.feishu.cn/open-apis/authen/v2/oauth/token',
        },
      }));
      storage.set('mcp-oauth:srv1:descriptor', JSON.stringify({
        token_endpoint: 'https://mcp.example.com/oauth/token',
      }));
      storage.set('mcp-oauth:srv1:tokens', JSON.stringify({
        access_token: 'mcp_access_value_123456',
        refresh_token: 'mcp_refresh_value_123456',
        token_endpoint: 'https://mcp.example.com/oauth/token',
      }));
      storage.set('connector-oauth:acc1:client-secret', 'feishu_app_secret_12345');
      storage.set('connector-oauth:acc1:code-verifier', 'pkce_verifier_12345678');
      storage.set(
        'connector-oauth:acc1:issuer:https%3A%2F%2Faccounts.feishu.cn:client-info',
        JSON.stringify({ client_id: 'public-client-id-123', client_secret: 'secret_client_value_123' }),
      );
      storage.set('apikey.langfuse_public', 'pk-lf-public-123456');
      storage.set('integration.custom', 'plain-non-json-note');

      const publicText = [
        'https://accounts.feishu.cn',
        'https://auth.example.com',
        'https://open.feishu.cn/open-apis/authen/v2/oauth/token',
        'https://mcp.example.com/oauth/token',
        'public-client-id-123',
        'pk-lf-public-123456',
        'plain-non-json-note',
      ].join(' ');
      expect(guardOutboundText(publicText)).toEqual({ text: publicText, redacted: false });

      for (const secretVal of [
        'mcp_access_value_123456',
        'mcp_refresh_value_123456',
        'feishu_app_secret_12345',
        'pkce_verifier_12345678',
        'secret_client_value_123',
      ]) {
        const res = guardOutboundText(`${secretVal.slice(0, 10)}、${secretVal.slice(10)}`);
        expect(res, secretVal).toEqual({ text: '[key fragment hidden]、[key fragment hidden]', redacted: true });
      }
    } finally {
      for (const key of keys) storage.delete(key);
    }
  });
});
