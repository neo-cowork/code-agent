import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRuntimeErrorCollector,
  extractApiPathname,
  formatRuntimeErrorSummary,
  matchesRuntimeErrorPattern,
  redactSensitiveRuntimeText,
  redactSensitiveUrl,
  writeRuntimeErrorSensorReport,
  type ExpectedRuntimeErrorScope,
  type RuntimeErrorSensorReport,
} from '../../tests/e2e/fixtures/runtimeErrorSensor';
import { loadSensorContext } from '../../scripts/visual-review/visual-review-core.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('runtimeErrorSensor core collector', () => {
  it('passes cleanly when no runtime errors are recorded', () => {
    const collector = createRuntimeErrorCollector();
    const report = collector.assertClean({ pageUrl: 'http://127.0.0.1:21000/', spec: 'tests/e2e/demo.spec.ts' });
    expect(report.totals).toEqual({
      consoleErrors: 0,
      pageErrors: 0,
      failedApiResponses: 0,
      unexpectedTotal: 0,
      suppressedTotal: 0,
    });
  });

  it('captures and blocks on pageerror, console.error, and /api/** 5xx responses', () => {
    const collector = createRuntimeErrorCollector();
    collector.recordPageError({
      name: 'TypeError',
      message: 'Cannot read properties of undefined',
      stack: 'TypeError: Cannot read properties of undefined\n at app.js:12',
      url: 'http://127.0.0.1:21000/',
    });
    collector.recordConsoleError({
      text: '[ipcService] Failed to refresh agent stream snapshot',
      location: { url: 'http://127.0.0.1:21000/assets/index.js', lineNumber: 42 },
    });
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/domain/cron/list',
      method: 'POST',
      status: 500,
      statusText: 'Internal Server Error',
    });
    // Non-5xx and non-/api/** responses should not trigger failedApiResponses
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/dev/emit-swarm-event',
      method: 'POST',
      status: 400,
      statusText: 'Bad Request',
    });
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/assets/missing.png',
      method: 'GET',
      status: 503,
      statusText: 'Service Unavailable',
    });

    const report = collector.collect({ pageUrl: 'http://127.0.0.1:21000/' });
    expect(report.totals).toEqual({
      consoleErrors: 1,
      pageErrors: 1,
      failedApiResponses: 1,
      unexpectedTotal: 3,
      suppressedTotal: 0,
    });
    expect(() => collector.assertClean({ pageUrl: 'http://127.0.0.1:21000/' })).toThrow(/\[runtime-error\]/);
    const formatted = formatRuntimeErrorSummary(report);
    expect(formatted).toContain('Cannot read properties of undefined');
    expect(formatted).toContain('/api/domain/cron/list');
  });

  it('ignores Chromium/WebKit/Firefox standard cancellation errors while catching real /api/** request failures', () => {
    const collector = createRuntimeErrorCollector();
    for (const errorText of ['net::ERR_ABORTED', 'cancelled', 'canceled', 'NS_BINDING_ABORTED']) {
      collector.recordApiRequestFailure({
        url: 'http://127.0.0.1:21000/api/events',
        method: 'GET',
        errorText,
      });
    }
    expect(collector.collect().totals.unexpectedTotal).toBe(0);

    collector.recordApiRequestFailure({
      url: 'http://127.0.0.1:21000/api/sessions',
      method: 'GET',
      errorText: 'net::ERR_CONNECTION_REFUSED',
    });
    const report = collector.collect();
    expect(report.totals.failedApiResponses).toBe(1);
    expect(report.unexpected.failedApiResponses[0]).toMatchObject({
      pathname: '/api/sessions',
      status: 0,
      statusText: 'net::ERR_CONNECTION_REFUSED',
    });
  });

  it('pairs Chromium 5xx console noise strictly 1:1 with actually suppressed API failures (including method+status matchers)', () => {
    const collector = createRuntimeErrorCollector();
    const scope: ExpectedRuntimeErrorScope = {
      reason: 'negative test triggers GET /api/fault 503',
      failedApiResponses: ['GET /api/fault 503', '/api/view'],
    };
    const dispose = collector.pushExpectedScope(scope);

    // 1. Method+status matcher suppresses the 503 response AND its paired Chromium console error
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/fault',
      method: 'GET',
      status: 503,
      statusText: 'Service Unavailable',
    });
    collector.recordConsoleError({
      text: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
      location: { url: 'http://127.0.0.1:21000/api/fault' },
    });
    expect(collector.collect().totals.unexpectedTotal).toBe(0);
    expect(collector.collect().totals.suppressedTotal).toBe(2);

    // 2. HTTP 200 /api/view did NOT have a suppressed 5xx, so an app console.error mimicking Chromium
    // network wording MUST NOT be swallowed!
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/view',
      method: 'GET',
      status: 200,
      statusText: 'OK',
    });
    collector.recordConsoleError({
      text: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
      location: { url: 'http://127.0.0.1:21000/api/view' },
    });
    dispose();

    const report = collector.collect();
    expect(report.totals.unexpectedTotal).toBe(1);
    expect(report.unexpected.consoleErrors[0]?.location?.url).toBe('http://127.0.0.1:21000/api/view');
  });

  it('scopes paired 5xx console quotas to ActiveScope lifetime and keys by pre-redaction URL', () => {
    const collector = createRuntimeErrorCollector();

    // 1. Overlapping failedApiResponses + consoleErrors must still consume the paired quota
    // AND any unconsumed quota must die immediately when the scope exits.
    const disposeDual = collector.pushExpectedScope({
      reason: 'dual scope for /api/fault',
      failedApiResponses: ['/api/fault'],
      consoleErrors: ['Failed to load resource'],
    });
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/fault',
      method: 'GET',
      status: 500,
      statusText: 'Internal Server Error',
    });
    // Matched by consoleErrors — must also decrement paired quota rather than leaving it behind
    collector.recordConsoleError({
      text: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
      location: { url: 'http://127.0.0.1:21000/api/fault' },
    });
    // Second 500 whose console error never fired before scope exit
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/fault',
      method: 'GET',
      status: 500,
      statusText: 'Internal Server Error',
    });
    disposeDual();

    // After scope exit, a fresh error at the same URL MUST NOT be swallowed by stale quota
    collector.recordConsoleError({
      text: 'Failed to load resource: the server responded with a status of 500 (Internal Server Error)',
      location: { url: 'http://127.0.0.1:21000/api/fault' },
    });
    expect(collector.collect().totals.unexpectedTotal).toBe(1);

    // 2. Pre-redaction canonical URL pairing: two requests differing only by ?token= must NOT collide
    const disposeTokenScope = collector.pushExpectedScope({
      reason: 'token-specific 503',
      failedApiResponses: ['/api/token-fault'],
    });
    collector.recordApiResponse({
      url: 'http://127.0.0.1:21000/api/token-fault?token=secret_alpha',
      method: 'GET',
      status: 503,
      statusText: 'Service Unavailable',
    });
    // Different raw token must NOT consume secret_alpha's paired quota
    collector.recordConsoleError({
      text: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
      location: { url: 'http://127.0.0.1:21000/api/token-fault?token=secret_beta' },
    });
    // Same raw token consumes secret_alpha's paired quota
    collector.recordConsoleError({
      text: 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
      location: { url: 'http://127.0.0.1:21000/api/token-fault?token=secret_alpha' },
    });
    disposeTokenScope();

    const finalReport = collector.collect();
    expect(finalReport.totals.unexpectedTotal).toBe(2);
    expect(JSON.stringify(finalReport)).not.toContain('secret_alpha');
    expect(JSON.stringify(finalReport)).not.toContain('secret_beta');
  });

  it('rejects empty reason, missing matchers, empty strings, and empty-matching RegExps in scoped exemptions', () => {
    const collector = createRuntimeErrorCollector();
    expect(() => collector.pushExpectedScope({ reason: '   ', pageErrors: ['boom'] })).toThrow(/non-empty reason/);
    expect(() => collector.pushExpectedScope({ reason: 'valid' })).toThrow(/at least one matcher/);
    expect(() => collector.pushExpectedScope({ reason: 'valid', consoleErrors: [''] })).toThrow(/empty string matcher/);
    expect(() => collector.pushExpectedScope({ reason: 'valid', pageErrors: [new RegExp('')] })).toThrow(/matches empty string/);
    expect(() => collector.pushExpectedScope({ reason: 'valid', consoleErrors: [/(?:)/] })).toThrow(/matches empty string/);
    expect(() => collector.pushExpectedScope({ reason: 'valid', failedApiResponses: [/.*/] })).toThrow(/matches empty string/);
    expect(matchesRuntimeErrorPattern('abc', 'b')).toBe(true);
    expect(matchesRuntimeErrorPattern('abc', /b/g)).toBe(true);
    expect(extractApiPathname('http://127.0.0.1:21000/api/sessions?limit=5')).toBe('/api/sessions');
    expect(extractApiPathname('http://127.0.0.1:21000/assets/app.js')).toBeNull();
  });

  it('redacts sensitive query tokens, #hash OAuth fragments, reason text, and Bearer headers across all outputs', async () => {
    const secretToken = 'tok_super_secret_987654321';
    const refreshSecret = 'rt_super_secret_refresh_654';
    const idTokenSecret = 'idt_super_secret_oidc_321';
    const bearerSecret = 'eyJhbGciOiJIUzI1NiJ9.secretpayload.sig';
    expect(redactSensitiveUrl(`http://127.0.0.1:21000/api/events?token=${secretToken}&view=1`)).toBe(
      'http://127.0.0.1:21000/api/events?token=[REDACTED]&view=1',
    );
    expect(
      redactSensitiveUrl(
        `http://127.0.0.1:21000/auth/callback#access_token=${secretToken}&refresh_token=${refreshSecret}&id_token=${idTokenSecret}&type=recovery`,
      ),
    ).toBe(
      'http://127.0.0.1:21000/auth/callback#access_token=[REDACTED]&refresh_token=[REDACTED]&id_token=[REDACTED]&type=recovery',
    );
    expect(redactSensitiveRuntimeText(`Authorization: Bearer ${bearerSecret} failed`)).toBe(
      'Authorization: Bearer [REDACTED] failed',
    );
    // Bracket/paren edge cases: values starting with or containing )/[/]/} must be fully redacted,
    // while an outer enclosing ) around a URL is preserved without leaking the secret.
    expect(redactSensitiveRuntimeText('GET /api/x?access_token=)CANARY failed')).toBe(
      'GET /api/x?access_token=[REDACTED] failed',
    );
    expect(redactSensitiveRuntimeText('redirect /auth#access_token=)CANARY failed')).toBe(
      'redirect /auth#access_token=[REDACTED] failed',
    );
    expect(redactSensitiveRuntimeText('POST /api/login?password=[secret] and ?password=[secret]123')).toBe(
      'POST /api/login?password=[REDACTED] and ?password=[REDACTED]',
    );
    expect(redactSensitiveRuntimeText('See (https://example/api?token=abc) and ?token=)')).toBe(
      'See (https://example/api?token=[REDACTED]) and ?token=[REDACTED]',
    );
    expect(redactSensitiveRuntimeText('See (https://example/api?token=[REDACTED])')).toBe(
      'See (https://example/api?token=[REDACTED])',
    );
    expect(redactSensitiveRuntimeText('See (https://example/api?token=abc).')).toBe(
      'See (https://example/api?token=[REDACTED]).',
    );
    expect(redactSensitiveRuntimeText('See (https://example/api?token=abc), then retry')).toBe(
      'See (https://example/api?token=[REDACTED]), then retry',
    );
    expect(redactSensitiveRuntimeText('GET https://example/api?token=))&view=1')).toBe(
      'GET https://example/api?token=[REDACTED]&view=1',
    );
    expect(redactSensitiveRuntimeText('#access_token=))&refresh_token=xyz')).toBe(
      '#access_token=[REDACTED]&refresh_token=[REDACTED]',
    );
    expect(redactSensitiveRuntimeText('GET https://example/api?token=))')).toBe(
      'GET https://example/api?token=[REDACTED]',
    );
    expect(redactSensitiveRuntimeText('See (token=abc).')).toBe(
      'See (token=[REDACTED]).',
    );
    // Nested redirect/query values (both raw and percent-encoded) must also redact embedded secrets
    const nestedRaw = redactSensitiveRuntimeText('GET https://example/api?token=abc&next=/foo?password=CANARY');
    expect(nestedRaw).not.toContain('abc');
    expect(nestedRaw).not.toContain('CANARY');
    expect(nestedRaw).toContain('[REDACTED]');
    const nestedEncoded = redactSensitiveRuntimeText('GET https://example/api?next=%2Ffoo%3Fpassword%3DCANARY');
    expect(nestedEncoded).not.toContain('CANARY');
    expect(nestedEncoded).toContain('[REDACTED]');
    const nestedRedirectUrl = redactSensitiveRuntimeText(
      'GET https://example/api?redirect_uri=https%3A%2F%2Fa.test%2Fcb%3Ftoken%3DCANARY_REDIRECT',
    );
    expect(nestedRedirectUrl).not.toContain('CANARY_REDIRECT');
    expect(nestedRedirectUrl).toContain('[REDACTED]');
    const nestedHash = redactSensitiveRuntimeText('GET https://example/api#next=%2Ffoo%3Fpassword%3DCANARY_HASH');
    expect(nestedHash).not.toContain('CANARY_HASH');
    expect(nestedHash).toContain('[REDACTED]');
    // Encoded spaces (%20) inside nested params and standalone relative/hash URLs
    const nestedSpace = redactSensitiveRuntimeText('https://example/api?next=/foo?password=abc%20CANARY');
    expect(nestedSpace).not.toContain('CANARY');
    expect(nestedSpace).not.toContain('abc');
    expect(nestedSpace).toContain('[REDACTED]');
    const relativeNested = redactSensitiveRuntimeText('GET /api?next=%2Ffoo%3Fpassword%3DCANARY');
    expect(relativeNested).not.toContain('CANARY');
    expect(relativeNested).toContain('[REDACTED]');
    const standaloneHashNested = redactSensitiveRuntimeText('#next=%2Ffoo%3Fpassword%3DCANARY');
    expect(standaloneHashNested).not.toContain('CANARY');
    expect(standaloneHashNested).toContain('[REDACTED]');
    const hashNestedSpace = redactSensitiveRuntimeText('#next=%2Ffoo%3Fpassword%3Dabc%2520CANARY');
    expect(hashNestedSpace).not.toContain('CANARY');
    expect(hashNestedSpace).toContain('[REDACTED]');
    // SPA hash routes with or without leading slash before '?'
    expect(redactSensitiveRuntimeText('https://example/#route?access_token=CANARY&refresh_token=xyz')).toBe(
      'https://example/#route?access_token=[REDACTED]&refresh_token=[REDACTED]',
    );
    expect(redactSensitiveRuntimeText('https://example/#/route?access_token=CANARY&refresh_token=xyz')).toBe(
      'https://example/#/route?access_token=[REDACTED]&refresh_token=[REDACTED]',
    );
    // Matrix params in path-style SPA hash routes
    expect(redactSensitiveRuntimeText('https://example/#/route;id=42?password=abc%20CANARY')).toBe(
      'https://example/#/route;id=42?password=[REDACTED]',
    );
    expect(redactSensitiveRuntimeText('https://example/#/route;token=CANARY?x=1')).toBe(
      'https://example/#/route;token=[REDACTED]?x=1',
    );
    expect(redactSensitiveRuntimeText('https://example/#/route;token=CANARY')).toBe(
      'https://example/#/route;token=[REDACTED]',
    );
    // Non-URL Cookie header with slash value + '&'-separated SPA hash route without '?'
    expect(redactSensitiveRuntimeText('Cookie: lang=en;token=/CANARY')).toBe(
      'Cookie: lang=en;token=[REDACTED]',
    );
    const ampHashRoute = redactSensitiveRuntimeText(
      'https://example/#/route;id=42&next=%2Ffoo%3Fpassword%3DCANARY',
    );
    expect(ampHashRoute).not.toContain('CANARY');
    expect(ampHashRoute).toContain('[REDACTED]');
    // URL as sensitive assignment value, nested inner-# after &-hash route, and slashless matrix hash route
    expect(redactSensitiveRuntimeText('password=https://example/CANARY')).toBe(
      'password=[REDACTED]',
    );
    expect(
      redactSensitiveRuntimeText('password=https://example/#next=%2Ffoo%3Fpassword%3DCANARY'),
    ).toBe('password=[REDACTED]');
    expect(
      redactSensitiveRuntimeText('password=https://example/?x=1&next=%2Ffoo%3Fpassword%3DCANARY'),
    ).toBe('password=[REDACTED]');
    expect(redactSensitiveRuntimeText('See (password=https://example/CANARY).')).toBe(
      'See (password=[REDACTED]).',
    );
    expect(redactSensitiveRuntimeText('https://example/#/route&access_token=CANARY#profile')).toBe(
      'https://example/#/route&access_token=[REDACTED]#profile',
    );
    expect(redactSensitiveRuntimeText('https://example/#route;token=CANARY?x=1')).toBe(
      'https://example/#route;token=[REDACTED]?x=1',
    );
    expect(redactSensitiveRuntimeText('https://example/#route;token=CANARY#sub')).toBe(
      'https://example/#route;token=[REDACTED]#sub',
    );
    expect(redactSensitiveRuntimeText('https://example/#route;token=CANARY')).toBe(
      'https://example/#route;token=[REDACTED]',
    );

    const collector = createRuntimeErrorCollector();
    const disposeReasonScope = collector.pushExpectedScope({
      reason: `expected callback #access_token=${secretToken}&refresh_token=${refreshSecret} Bearer ${bearerSecret}`,
      consoleErrors: ['expected-redacted-reason'],
    });
    collector.recordConsoleError({
      text: 'expected-redacted-reason',
      location: { url: `http://127.0.0.1:21000/#access_token=${secretToken}&refresh_token=${refreshSecret}` },
    });
    disposeReasonScope();

    collector.recordApiResponse({
      url: `http://127.0.0.1:21000/api/events;token=${secretToken}?token=${secretToken}&api_key=ak_12345#refresh_token=${refreshSecret}`,
      method: 'GET',
      status: 500,
      statusText: `Bearer ${bearerSecret}`,
    });
    collector.recordConsoleError({
      text: `SSE failed for http://127.0.0.1:21000/api/events?token=${secretToken}#access_token=${secretToken}&refresh_token=${refreshSecret} with Bearer ${bearerSecret}`,
      location: { url: `http://127.0.0.1:21000/api/events?access_token=${secretToken}#id_token=${idTokenSecret}` },
    });
    collector.recordPageError({
      message: `Unhandled rejection Bearer ${bearerSecret} #refresh_token=${refreshSecret}`,
      stack: `Error at http://127.0.0.1:21000/api/events?secret=${secretToken}:1:1`,
      url: `http://127.0.0.1:21000/#access_token=${secretToken}&refresh_token=${refreshSecret}`,
    });

    const report = collector.collect({
      pageUrl: `http://127.0.0.1:21000/auth#access_token=${secretToken}&refresh_token=${refreshSecret}`,
    });
    expect(report.failedApiResponses[0]?.pathname).toBe('/api/events;token=[REDACTED]');
    const serialized = JSON.stringify(report);
    for (const leaked of [secretToken, refreshSecret, idTokenSecret, bearerSecret, 'ak_12345']) {
      expect(serialized).not.toContain(leaked);
    }
    expect(serialized).toContain('[REDACTED]');

    // Also verify loadSensorContext().summaryText redacts all secrets cleanly
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-sensor-redact-'));
    tempDirs.push(tmpDir);
    const outFile = path.join(tmpDir, 'redacted.json');
    writeRuntimeErrorSensorReport(outFile, report);
    const loaded = await loadSensorContext(outFile, { baseDir: tmpDir });
    for (const leaked of [secretToken, refreshSecret, idTokenSecret, bearerSecret, 'ak_12345']) {
      expect(loaded.summaryText).not.toContain(leaked);
    }

    let thrownMessage = '';
    try {
      collector.assertClean({
        pageUrl: `http://127.0.0.1:21000/#access_token=${secretToken}&refresh_token=${refreshSecret}`,
      });
    } catch (err) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }
    expect(thrownMessage).toContain('[runtime-error]');
    for (const leaked of [secretToken, refreshSecret, idTokenSecret, bearerSecret, 'ak_12345']) {
      expect(thrownMessage).not.toContain(leaked);
    }
  });

  it('redacts URL username:password userinfo as well as auth_token and credential parameters', () => {
    const collector = createRuntimeErrorCollector();
    collector.recordConsoleError({
      text: 'Failed fetch https://alice:superSecretPass@api.example.com/v1/items?auth_token=at_123&credential=cred_456&safe=ok',
    });
    const report = collector.collect({ spec: 'tests/e2e/userinfo.spec.ts' });
    const text = report.unexpected.consoleErrors[0]!.text;
    expect(text).not.toContain('alice');
    expect(text).not.toContain('superSecretPass');
    expect(text).not.toContain('at_123');
    expect(text).not.toContain('cred_456');
    expect(text).toContain('safe=ok');
  });

  it('prevents Chinese-title collisions in directory mode and accumulates multi-test failures in single .json mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-sensor-out-'));
    tempDirs.push(tmpDir);

    // 1. Directory mode: two purely-Chinese titles with distinct testIds must write 2 distinct files
    const dirTarget = path.join(tmpDir, 'sensor-dir');
    const c1 = createRuntimeErrorCollector();
    c1.recordConsoleError({ text: 'first-test-failure' });
    const r1 = c1.collect({
      runId: 'run-42',
      testId: 'test-cn-1',
      retry: 0,
      projectName: 'chromium',
      spec: 'tests/e2e/chat-long-session-entry-wheel.spec.ts',
      testTitle: '长会话落底与滚轮保护',
      pageUrl: 'http://127.0.0.1:21000/',
    });
    const c2 = createRuntimeErrorCollector();
    const r2 = c2.collect({
      runId: 'run-42',
      testId: 'test-cn-2',
      retry: 0,
      projectName: 'chromium',
      spec: 'tests/e2e/chat-long-session-entry-wheel.spec.ts',
      testTitle: '另一条全中文用例标题',
      pageUrl: 'http://127.0.0.1:21000/',
    });

    const f1 = writeRuntimeErrorSensorReport(dirTarget, r1);
    const f2 = writeRuntimeErrorSensorReport(dirTarget, r2);
    expect(f1).not.toBe(f2);
    expect(fs.readdirSync(dirTarget)).toHaveLength(2);

    // 2. Single .json file mode: FAIL test followed by PASS test in same runId must preserve FAIL errors!
    const singleFile = path.join(tmpDir, 'sensor-summary.json');
    writeRuntimeErrorSensorReport(singleFile, r1);
    writeRuntimeErrorSensorReport(singleFile, r2);

    const loaded = await loadSensorContext(singleFile, { baseDir: tmpDir });
    expect(loaded.receipt.basename).toBe('sensor-summary.json');
    expect(loaded.receipt.sha256).toMatch(/^[a-f0-9]{64}$/);
    const parsed = loaded.parsed as RuntimeErrorSensorReport;
    expect(parsed.tests).toHaveLength(2);
    expect(parsed.totals.unexpectedTotal).toBe(1);
    expect(parsed.consoleErrors).toHaveLength(1);
    expect(parsed.unexpected.consoleErrors[0]?.text).toBe('first-test-failure');

    // Retry of test-cn-1 passing replaces only test-cn-1's old retry entry
    const c1RetryPass = createRuntimeErrorCollector();
    const r1RetryPass = c1RetryPass.collect({
      runId: 'run-42',
      testId: 'test-cn-1',
      retry: 1,
      projectName: 'chromium',
      spec: 'tests/e2e/chat-long-session-entry-wheel.spec.ts',
      testTitle: '长会话落底与滚轮保护',
      pageUrl: 'http://127.0.0.1:21000/',
    });
    writeRuntimeErrorSensorReport(singleFile, r1RetryPass);
    const afterRetry = JSON.parse(fs.readFileSync(singleFile, 'utf8')) as RuntimeErrorSensorReport;
    expect(afterRetry.tests).toHaveLength(2);
    expect(afterRetry.totals.unexpectedTotal).toBe(0);
  });

  it('isolates page-bound scopes across multiple tabs sharing one collector', () => {
    const collector = createRuntimeErrorCollector();
    const tabA = { id: 'tab-a' };
    const tabB = { id: 'tab-b' };
    const dispose = collector.pushExpectedScope({
      reason: 'tabA-only expected error',
      page: tabA,
      consoleErrors: [/shared-tab-boom/],
    });
    collector.recordConsoleError({ text: 'shared-tab-boom', page: tabA });
    collector.recordConsoleError({ text: 'shared-tab-boom', page: tabB });
    dispose();

    const report = collector.collect();
    expect(report.totals.suppressedTotal).toBe(1);
    expect(report.totals.unexpectedTotal).toBe(1);
    expect(report.unexpected.consoleErrors).toHaveLength(1);
  });

  it('pairs 1:1 aborted /api/** requestfailed with real zh/en domain reconnect and raw fetch console errors in either CDP order', () => {
    const collector = createRuntimeErrorCollector();
    const tabA = { id: 'tab-a' };
    const tabB = { id: 'tab-b' };

    // 1. Pre-header abort through httpTransport.ts + sessionCommands.ts (zh localized sendRetryHint)
    collector.recordApiRequestFailure({
      url: 'http://127.0.0.1:20445/api/domain/session/list',
      method: 'POST',
      errorText: 'net::ERR_ABORTED',
      timestamp: '2026-12-30T10:53:44.490Z',
      page: tabA,
    });
    collector.recordConsoleError({
      text: '2026-12-30T10:53:44.500Z ERROR [SessionListPagination] Failed to load sessions {errorMessage: 正在重新连接后台服务，请稍后再试, code: NETWORK_ERROR, stack: Error: 正在重新连接后台服务，请稍后再试}',
      timestamp: '2026-12-30T10:53:44.500Z',
      page: tabA,
    });

    // 2. Reverse CDP order + English localized sendRetryHint + immutable intermediate collect() snapshot
    collector.recordConsoleError({
      text: '2026-12-30T10:53:45.100Z ERROR [SessionListPagination] Failed to load sessions {errorMessage: Reconnecting to the background service — please try again in a moment, code: NETWORK_ERROR, stack: Error: Reconnecting to the background service — please try again in a moment}',
      timestamp: '2026-12-30T10:53:45.100Z',
      page: tabA,
    });
    const intermediateSnapshot = collector.collect();
    expect(intermediateSnapshot.totals.unexpectedTotal).toBe(1);
    expect(intermediateSnapshot.consoleErrors[1]?.suppressed).toBeUndefined();

    collector.recordApiRequestFailure({
      url: 'http://127.0.0.1:20445/api/domain/session/list',
      method: 'POST',
      errorText: 'net::ERR_ABORTED',
      timestamp: '2026-12-30T10:53:45.120Z',
      page: tabA,
    });

    // Prior snapshot must remain immutable and self-consistent after reverse pairing settles
    expect(intermediateSnapshot.totals.unexpectedTotal).toBe(1);
    expect(intermediateSnapshot.consoleErrors[1]?.suppressed).toBeUndefined();

    // 3. Mid-body abort (readJsonResponse after response headers -> raw TypeError: Failed to fetch)
    collector.recordApiRequestFailure({
      url: 'http://127.0.0.1:20445/api/sessions',
      method: 'GET',
      errorText: 'net::ERR_ABORTED',
      timestamp: '2026-12-30T10:53:46.100Z',
      page: tabA,
    });
    collector.recordConsoleError({
      text: '2026-12-30T10:53:46.115Z ERROR [SessionListPagination] Failed to load sessions {errorMessage: Failed to fetch, stack: TypeError: Failed to fetch}',
      timestamp: '2026-12-30T10:53:46.115Z',
      page: tabA,
    });

    const cleanReport = collector.assertClean();
    expect(cleanReport.totals.unexpectedTotal).toBe(0);
    expect(cleanReport.totals.suppressedTotal).toBe(3);

    // 4. Negative controls on the SAME page within <=1s of a real /api/domain/session/list abort:
    //    - dynamic ES module import failure ("TypeError: Failed to fetch dynamically imported module")
    //    - unrelated domain failure ("[SkillStore] Failed to fetch available skills")
    //    - cross-tab error on tabB
    //    - expired (>1s) error on tabA
    collector.recordApiRequestFailure({
      url: 'http://127.0.0.1:20445/api/domain/session/list',
      method: 'POST',
      errorText: 'net::ERR_ABORTED',
      timestamp: '2026-12-30T10:53:50.000Z',
      page: tabA,
    });
    collector.recordConsoleError({
      text: 'TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:20445/assets/View-abc.js',
      timestamp: '2026-12-30T10:53:50.010Z',
      page: tabA,
    });
    collector.recordConsoleError({
      text: 'ERROR [SkillStore] Failed to fetch available skills {errorMessage: Reconnecting to the background service — please try again in a moment}',
      timestamp: '2026-12-30T10:53:50.020Z',
      page: tabA,
    });
    collector.recordConsoleError({
      text: 'ERROR [SessionListPagination] Failed to load sessions {errorMessage: 正在重新连接后台服务，请稍后再试}',
      timestamp: '2026-12-30T10:53:50.030Z',
      page: tabB,
    });
    collector.recordConsoleError({
      text: 'ERROR [SessionListPagination] Failed to load sessions {errorMessage: 正在重新连接后台服务，请稍后再试}',
      timestamp: '2026-12-30T10:53:52.500Z',
      page: tabA,
    });

    const after = collector.collect();
    expect(after.totals.unexpectedTotal).toBe(4);
    expect(() => collector.assertClean()).toThrow(/\[runtime-error\]/);
  });
});
