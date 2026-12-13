import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TELEMETRY_UPLOAD_RESILIENCE } from '../../../src/shared/constants';
import type {
  TelemetryDiagnosticBundleRecord,
  TelemetryRendererBundleAttempt,
  TelemetrySession,
  TelemetryTurn,
  TelemetryTurnScoreRecord,
} from '../../../src/shared/contract/telemetry';

const mocks = vi.hoisted(() => {
  const storage = {
    getUnsyncedSessions: vi.fn(),
    getTurnsBySession: vi.fn(),
    getTurnCalls: vi.fn(),
    getTurnDetail: vi.fn(),
    getUnsyncedFeedback: vi.fn(),
    getSession: vi.fn(),
    markFeedbackSynced: vi.fn(),
    getUnsyncedRendererBundleAttempts: vi.fn(),
    markRendererBundleAttemptsSynced: vi.fn(),
    getUnsyncedDiagnosticBundles: vi.fn((): TelemetryDiagnosticBundleRecord[] => []),
    markDiagnosticBundlesSynced: vi.fn(),
    markSessionsSynced: vi.fn(),
  };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  return {
    storage,
    logger,
    getCurrentUser: vi.fn(),
    hasVerifiedSession: vi.fn(() => true),
    getSession: vi.fn(async (): Promise<{
      data: { session: { access_token: string; user: { id: string } } | null };
      error: unknown;
    }> => ({
      data: { session: { access_token: 'token-user-1', user: { id: 'user-1' } } },
      error: null,
    })),
    isSupabaseInitialized: vi.fn(),
    from: vi.fn(),
    getUnsyncedTurnScores: vi.fn((): TelemetryTurnScoreRecord[] => []),
    markTurnScoresSynced: vi.fn(),
  };
});

vi.mock('../../../src/host/testing/postlaunch/postLaunchScoreStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/testing/postlaunch/postLaunchScoreStore')>()),
  getUnsyncedTurnScores: mocks.getUnsyncedTurnScores,
  markTurnScoresSynced: mocks.markTurnScoresSynced,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => ({ __fake: 'db' }) }),
}));

vi.mock('../../../src/host/services/infra', () => ({
  getSupabase: () => ({ from: mocks.from, auth: { getSession: mocks.getSession } }),
  isSupabaseInitialized: mocks.isSupabaseInitialized,
}));

vi.mock('../../../src/host/services/auth', () => ({
  getAuthService: () => ({
    getCurrentUser: mocks.getCurrentUser,
    hasVerifiedSession: mocks.hasVerifiedSession,
  }),
}));

vi.mock('../../../src/host/services/core', () => ({
  getSecureStorage: () => ({ getDeviceId: () => 'device-test' }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => mocks.logger,
}));

vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getVersion: () => '0.0.0-test' },
}));

vi.mock('../../../src/host/telemetry/telemetryStorage', () => ({
  getTelemetryStorage: () => mocks.storage,
}));

const USER_ID = 'user-1';

const session: TelemetrySession = {
  id: 'session-1',
  userId: USER_ID,
  title: 'Session',
  modelProvider: 'openai',
  modelName: 'gpt-test',
  workingDirectory: '/tmp/project',
  startTime: 1,
  endTime: 2,
  durationMs: 1,
  turnCount: 1,
  totalInputTokens: 1,
  totalOutputTokens: 1,
  totalTokens: 2,
  estimatedCost: 0,
  totalToolCalls: 0,
  toolSuccessRate: 1,
  totalErrors: 0,
  status: 'completed',
};

const turn: TelemetryTurn = {
  id: 'turn-1',
  sessionId: 'session-1',
  turnNumber: 1,
  startTime: 1,
  endTime: 2,
  durationMs: 1,
  userPrompt: 'private prompt',
  userPromptTokens: 1,
  hasAttachments: false,
  attachmentCount: 0,
  agentMode: 'default',
  effortLevel: 'medium',
  modelCalls: [],
  toolCalls: [],
  assistantResponse: 'private response',
  assistantResponseTokens: 1,
  totalInputTokens: 1,
  totalOutputTokens: 1,
  events: [],
  intent: { primary: 'unknown', confidence: 0, method: 'rule', keywords: [] },
  outcome: {
    status: 'success',
    confidence: 1,
    method: 'rule',
    signals: {
      toolSuccessRate: 1,
      toolCallCount: 0,
      retryCount: 0,
      errorCount: 0,
      errorRecovered: 0,
      compactionTriggered: false,
      circuitBreakerTripped: false,
      nudgesInjected: 0,
    },
  },
  compactionOccurred: false,
  iterationCount: 1,
  turnType: 'user',
};

function rendererAttempt(id = 'attempt-1'): TelemetryRendererBundleAttempt {
  return {
    id,
    checkedAt: 1,
    manifestUrl: 'https://example.test/manifest.json',
    sourceManifestUrlOverride: false,
    currentShellVersion: '0.0.0-test',
    outcome: 'skipped',
    requiredShellCapabilitiesCount: 0,
    rollbackToBuiltin: false,
    missingShellCapabilities: [],
    missingRuntimeAssets: [],
    missingResources: [],
    diagnostics: [],
  };
}

function diagnosticBundle(id: string, blobChars: number): TelemetryDiagnosticBundleRecord {
  return {
    id,
    sessionId: 'session-1',
    triggerReason: 'manual',
    bundleVersion: 1,
    builtAt: 1,
    bundle: JSON.stringify({ blob: 'x'.repeat(blobChars) }),
    createdAt: 1,
  };
}

interface ParsedPolicy {
  name: string;
  command: string;
  using: string | null;
  check: string | null;
}

function extractParen(body: string, keyword: 'USING' | 'WITH CHECK'): string | null {
  const start = body.indexOf(keyword);
  if (start < 0) return null;
  const open = body.indexOf('(', start + keyword.length);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')') {
      depth -= 1;
      if (depth === 0) return body.slice(open + 1, i).trim();
    }
  }
  return null;
}

function parsePolicies(sql: string, table: string): ParsedPolicy[] {
  const re = new RegExp(
    `CREATE POLICY "([^"]+)" ON public\\.${table}\\s+FOR (INSERT|UPDATE|SELECT|DELETE|ALL)([\\s\\S]*?);`,
    'gu',
  );
  return [...sql.matchAll(re)].map((match) => {
    const body = match[3] ?? '';
    return {
      name: match[1] ?? '',
      command: match[2] ?? '',
      using: extractParen(body, 'USING'),
      check: extractParen(body, 'WITH CHECK'),
    };
  });
}

const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
const insertSql = readFileSync(path.join(migrationsDir, '20260606000000_renderer_bundle_attempt_telemetry.sql'), 'utf8');
const selectSql = readFileSync(path.join(migrationsDir, '20260808000000_telemetry_own_row_select.sql'), 'utf8');
const insertPolicies = parsePolicies(insertSql, 'telemetry_renderer_bundle_attempts');
const selectPolicies = parsePolicies(selectSql, 'telemetry_renderer_bundle_attempts');

function policyNamed(policies: ParsedPolicy[], name: string): ParsedPolicy {
  const found = policies.find((policy) => policy.name === name);
  if (!found) throw new Error(`missing policy ${name}`);
  return found;
}

/** Real INSERT/UPDATE/SELECT own-row predicates. Admin SELECT is a different predicate and is not used here. */
function ownRowPredicates(): string[] {
  const insert = policyNamed(insertPolicies, 'Users insert own renderer bundle attempts');
  const update = policyNamed(insertPolicies, 'Users update own renderer bundle attempts');
  const select = policyNamed(selectPolicies, 'Users select own renderer bundle attempts');
  return [insert.check, update.using, update.check, select.using].map((predicate) => {
    if (!predicate) throw new Error('own-row policy is missing a predicate');
    return predicate;
  });
}

function policyAllows(authUid: string | null, rowUserId: string): boolean {
  const compact = ownRowPredicates().map((predicate) => predicate.replace(/\s+/gu, ''));
  if (compact.some((predicate) => predicate !== 'auth.uid()=user_id')) {
    throw new Error(`unexpected own-row predicate: ${compact.join(' | ')}`);
  }
  return authUid !== null && authUid === rowUserId;
}

async function makeService() {
  const { TelemetryUploaderService } = await import('../../../src/host/telemetry/telemetryUploaderService');
  return new TelemetryUploaderService();
}

const capturedUpserts: Array<{ table: string; rows: Array<Record<string, unknown>> }> = [];

function installUpsert(
  respond: (table: string, rows: Array<Record<string, unknown>>) => { error: unknown } | Promise<{ error: unknown }>,
): void {
  capturedUpserts.length = 0;
  mocks.from.mockImplementation((table: string) => ({
    upsert: vi.fn(async (rows: Array<Record<string, unknown>>) => {
      capturedUpserts.push({ table, rows });
      return respond(table, rows);
    }),
  }));
}

function failureDetails(): Array<Record<string, unknown>> {
  return mocks.logger.error.mock.calls
    .filter((call) => String(call[0]).startsWith('Failed to push'))
    .map((call) => call[1] as Record<string, unknown>);
}

function skipReasons(): string[] {
  return mocks.logger.warn.mock.calls
    .map((call) => (call[1] as { reason?: unknown } | undefined)?.reason)
    .filter((reason): reason is string => typeof reason === 'string');
}

function uploadedSummary(): Record<string, unknown> | undefined {
  const call = mocks.logger.info.mock.calls.find((entry) => entry[0] === 'Telemetry uploaded');
  return call?.[1] as Record<string, unknown> | undefined;
}

describe('renderer bundle RLS predicates from migrations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSupabaseInitialized.mockReturnValue(true);
    mocks.getCurrentUser.mockReturnValue({ id: USER_ID });
    mocks.hasVerifiedSession.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: 'token-user-1', user: { id: USER_ID } } },
      error: null,
    });
    mocks.storage.getUnsyncedSessions.mockReturnValue([]);
    mocks.storage.getTurnsBySession.mockReturnValue([]);
    mocks.storage.getTurnCalls.mockReturnValue({ modelCalls: [], toolCalls: [] });
    mocks.storage.getUnsyncedFeedback.mockReturnValue([]);
    mocks.storage.getSession.mockReturnValue(null);
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([]);
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([]);
    mocks.getUnsyncedTurnScores.mockReturnValue([]);
    installUpsert(() => ({ error: null }));
  });

  it('parses auth.uid() = user_id for INSERT, UPDATE, and SELECT and does not treat the admin policy as own-row', () => {
    expect(ownRowPredicates().map((predicate) => predicate.replace(/\s+/gu, ''))).toEqual([
      'auth.uid()=user_id',
      'auth.uid()=user_id',
      'auth.uid()=user_id',
      'auth.uid()=user_id',
    ]);
    const admin = policyNamed(insertPolicies, 'Admins read all renderer bundle attempts');
    expect(admin.command).toBe('SELECT');
    expect(admin.using?.replace(/\s+/gu, '')).toBe('public.is_code_agent_admin()');
    expect(policyAllows(null, USER_ID)).toBe(false);
    expect(policyAllows('other-user', USER_ID)).toBe(false);
    expect(policyAllows(USER_ID, USER_ID)).toBe(true);
  });

  it('does not push renderer bundle attempts while the cached user is unverified (auth.uid() = null)', async () => {
    mocks.hasVerifiedSession.mockReturnValue(false);
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    expect(policyAllows(null, USER_ID)).toBe(false);
    expect(capturedUpserts.filter((call) => call.table === 'telemetry_renderer_bundle_attempts')).toEqual([]);
    expect(mocks.storage.markRendererBundleAttemptsSynced).not.toHaveBeenCalled();
    expect(skipReasons()).toEqual(['unverified_or_missing_jwt']);
  });

  it('uploads when trust is still cached but getSession already has a matching access token', async () => {
    mocks.hasVerifiedSession.mockReturnValue(false);
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: 'token-user-1', user: { id: USER_ID } } },
      error: null,
    });
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    const attemptUpserts = capturedUpserts.filter((call) => call.table === 'telemetry_renderer_bundle_attempts');
    expect(attemptUpserts).toHaveLength(1);
    expect(attemptUpserts[0]?.rows[0]).toMatchObject({ user_id: USER_ID });
    expect(policyAllows(USER_ID, USER_ID)).toBe(true);
    expect(mocks.storage.markRendererBundleAttemptsSynced).toHaveBeenCalledWith(['attempt-1']);
  });

  it('does not push when the JWT user does not match the cached user', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: 'token-other', user: { id: 'other-user' } } },
      error: null,
    });
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    expect(policyAllows('other-user', USER_ID)).toBe(false);
    expect(capturedUpserts).toEqual([]);
    expect(skipReasons()).toEqual(['unverified_or_missing_jwt']);
  });

  it('does not push when the verified flag is set but the access token is missing', async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: '', user: { id: USER_ID } } },
      error: null,
    });
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    expect(capturedUpserts).toEqual([]);
    expect(skipReasons()).toEqual(['unverified_or_missing_jwt']);
  });

  it('pushes renderer bundle attempts with the verified session user id when the real predicate allows it', async () => {
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    const attemptUpserts = capturedUpserts.filter((call) => call.table === 'telemetry_renderer_bundle_attempts');
    expect(attemptUpserts).toHaveLength(1);
    expect(attemptUpserts[0]?.rows[0]).toMatchObject({ id: 'attempt-1', user_id: USER_ID });
    expect(policyAllows(USER_ID, String(attemptUpserts[0]?.rows[0]?.user_id))).toBe(true);
    expect(mocks.storage.markRendererBundleAttemptsSynced).toHaveBeenCalledWith(['attempt-1']);
    expect(skipReasons()).toEqual([]);
  });

  it('logs no_user and unverified_or_missing_jwt once per transition', async () => {
    mocks.getCurrentUser.mockReturnValue(null);
    const service = await makeService();
    await service.upload();
    await service.upload();
    expect(skipReasons()).toEqual(['no_user']);

    mocks.getCurrentUser.mockReturnValue({ id: USER_ID });
    mocks.hasVerifiedSession.mockReturnValue(false);
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await service.upload();
    await service.upload();
    expect(skipReasons()).toEqual(['no_user', 'unverified_or_missing_jwt']);
    expect(capturedUpserts).toEqual([]);
  });

  it('does not start a second upload while getSession is still pending', async () => {
    const sessionResponse: {
      data: { session: { access_token: string; user: { id: string } } };
      error: null;
    } = {
      data: { session: { access_token: 'token-user-1', user: { id: USER_ID } } },
      error: null,
    };
    let resolveSession: (value: typeof sessionResponse) => void = () => {};
    const pendingSession = new Promise<typeof sessionResponse>((resolve) => {
      resolveSession = (value) => resolve(value);
    });
    mocks.getSession.mockReturnValue(pendingSession);
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
    const service = await makeService();

    const first = service.upload();
    await expect(service.upload()).resolves.toBe(0);
    expect(mocks.getSession).toHaveBeenCalledTimes(1);
    expect(capturedUpserts).toEqual([]);

    resolveSession(sessionResponse);
    await first;
    expect(capturedUpserts.filter((call) => call.table === 'telemetry_renderer_bundle_attempts')).toHaveLength(1);
  });

  it('logs the getSession exception on the unverified skip', async () => {
    const failure = new Error('session refresh failed');
    mocks.getSession.mockRejectedValue(failure);
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    expect(capturedUpserts).toEqual([]);
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      'Telemetry upload skipped: unverified_or_missing_jwt',
      { reason: 'unverified_or_missing_jwt', error: failure },
    );
  });

  it('logs a later getSession exception after an unverified skip that had no error', async () => {
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const service = await makeService();
    await service.upload();

    const failure = new Error('session refresh failed');
    mocks.getSession.mockRejectedValue(failure);
    await service.upload();

    expect(mocks.logger.warn).toHaveBeenCalledWith(
      'Telemetry upload skipped: unverified_or_missing_jwt',
      { reason: 'unverified_or_missing_jwt', error: failure },
    );
  });
});

describe('TelemetryUploaderService syncAutoUpload verified session', () => {
  let service: Awaited<ReturnType<typeof makeService>>;
  let upload: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.hasVerifiedSession.mockReturnValue(false);
    service = await makeService();
    upload = vi.spyOn(service, 'upload').mockResolvedValue(0);
  });

  afterEach(() => {
    service.stopAutoUpload();
    vi.useRealTimers();
  });

  it('starts while trust is still cached so upload() can read a late JWT', async () => {
    service.syncAutoUpload({ id: USER_ID });
    await vi.advanceTimersByTimeAsync(0);
    expect(upload).toHaveBeenCalledTimes(1);

    mocks.hasVerifiedSession.mockReturnValue(true);
    service.syncAutoUpload({ id: USER_ID });
    await vi.advanceTimersByTimeAsync(0);
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe('diagnostic bundle byte batches and statement timeout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSupabaseInitialized.mockReturnValue(true);
    mocks.getCurrentUser.mockReturnValue({ id: USER_ID });
    mocks.hasVerifiedSession.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: 'token-user-1', user: { id: USER_ID } } },
      error: null,
    });
    mocks.storage.getUnsyncedSessions.mockReturnValue([]);
    mocks.storage.getTurnsBySession.mockReturnValue([]);
    mocks.storage.getTurnCalls.mockReturnValue({ modelCalls: [], toolCalls: [] });
    mocks.storage.getUnsyncedFeedback.mockReturnValue([]);
    mocks.storage.getSession.mockReturnValue(null);
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([]);
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([]);
    mocks.getUnsyncedTurnScores.mockReturnValue([]);
  });

  it('splits diagnostic bundles by the row budget and marks each sub-batch synced before the next request', async () => {
    const maxRows = TELEMETRY_UPLOAD_RESILIENCE.DIAGNOSTIC_BUNDLE_MAX_BATCH_ROWS;
    const bundles = Array.from({ length: maxRows + 2 }, (_, index) => diagnosticBundle(`row-${index}`, 8));
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue(bundles);
    const events: string[] = [];
    mocks.storage.markDiagnosticBundlesSynced.mockImplementation((ids: string[]) => {
      events.push(`sync:${ids.length}`);
    });
    installUpsert((table, rows) => {
      if (table === 'telemetry_diagnostic_bundles') events.push(`upsert:${rows.length}`);
      return { error: null };
    });
    const service = await makeService();

    await service.upload();

    expect(events).toEqual([`upsert:${maxRows}`, `sync:${maxRows}`, 'upsert:2', 'sync:2']);
    expect(uploadedSummary()).toMatchObject({ diagnosticBundles: maxRows + 2 });
  });

  it('puts a single oversized row in its own batch and splits the rest by bytes', async () => {
    const maxBytes = TELEMETRY_UPLOAD_RESILIENCE.DIAGNOSTIC_BUNDLE_MAX_BATCH_BYTES;
    const bulky = Math.floor(maxBytes * 0.6);
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([
      diagnosticBundle('big-a', bulky),
      diagnosticBundle('big-b', bulky),
      diagnosticBundle('huge', maxBytes),
    ]);
    installUpsert(() => ({ error: null }));
    const service = await makeService();

    await service.upload();

    const batches = capturedUpserts
      .filter((call) => call.table === 'telemetry_diagnostic_bundles')
      .map((call) => call.rows.map((row) => row.id));
    expect(batches).toEqual([['big-a'], ['big-b'], ['huge']]);
    expect(mocks.storage.markDiagnosticBundlesSynced).toHaveBeenCalledTimes(3);
  });

  it('splits a 57014 multi-row batch into single-row retries and still reports the synced count', async () => {
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([
      diagnosticBundle('ok-a', 8),
      diagnosticBundle('ok-b', 8),
    ]);
    installUpsert((_table, rows) => {
      if (rows.length > 1) {
        return { error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      }
      return { error: null };
    });
    const service = await makeService();

    await service.upload();

    const batches = capturedUpserts
      .filter((call) => call.table === 'telemetry_diagnostic_bundles')
      .map((call) => call.rows.map((row) => row.id));
    expect(batches).toEqual([['ok-a', 'ok-b'], ['ok-a'], ['ok-b']]);
    expect(mocks.storage.markDiagnosticBundlesSynced.mock.calls.map((call) => call[0])).toEqual([['ok-a'], ['ok-b']]);
    expect(failureDetails()).toContainEqual(expect.objectContaining({
      table: 'telemetry_diagnostic_bundles',
      code: '57014',
      batchSize: 2,
      batchBytes: expect.any(Number),
    }));
    expect(uploadedSummary()).toMatchObject({ diagnosticBundles: 2 });
  });

  it('retries one timed-out row a bounded number of times, logs its id and bytes, and continues the next batch', async () => {
    const maxBytes = TELEMETRY_UPLOAD_RESILIENCE.DIAGNOSTIC_BUNDLE_MAX_BATCH_BYTES;
    const bulky = Math.floor(maxBytes * 0.6);
    const retries = TELEMETRY_UPLOAD_RESILIENCE.DIAGNOSTIC_BUNDLE_TIMEOUT_RETRIES;
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([
      diagnosticBundle('slow', bulky),
      diagnosticBundle('later', bulky),
    ]);
    const attempts = new Map<string, number>();
    installUpsert((_table, rows) => {
      const id = String(rows[0]?.id);
      attempts.set(id, (attempts.get(id) ?? 0) + 1);
      if (id === 'slow') {
        return { error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      }
      return { error: null };
    });
    const service = await makeService();

    await service.upload();

    expect(attempts.get('slow')).toBe(1 + retries);
    expect(attempts.get('later')).toBe(1);
    expect(mocks.storage.markDiagnosticBundlesSynced).toHaveBeenCalledTimes(1);
    expect(mocks.storage.markDiagnosticBundlesSynced).toHaveBeenCalledWith(['later'], expect.any(Number));
    expect(failureDetails()).toContainEqual(expect.objectContaining({
      table: 'telemetry_diagnostic_bundles',
      code: '57014',
      batchSize: 1,
      batchBytes: expect.any(Number),
      rowId: 'slow',
    }));
    expect(uploadedSummary()).toMatchObject({ diagnosticBundles: 1 });
    expect(service.getUploadHealth().lastUploadAt).toBeNull();
  });

  it('splits a statement-timeout message that has no code, and does not split a non-timeout error', async () => {
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([
      diagnosticBundle('m-a', 8),
      diagnosticBundle('m-b', 8),
    ]);
    installUpsert((_table, rows) => (
      rows.length > 1
        ? { error: { message: 'canceling statement due to statement timeout' } }
        : { error: null }
    ));
    const service = await makeService();
    await service.upload();
    expect(capturedUpserts.filter((call) => call.table === 'telemetry_diagnostic_bundles').map((call) => call.rows.length))
      .toEqual([2, 1, 1]);

    capturedUpserts.length = 0;
    mocks.logger.error.mockClear();
    mocks.storage.markDiagnosticBundlesSynced.mockClear();
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([
      diagnosticBundle('p-a', 8),
      diagnosticBundle('p-b', 8),
    ]);
    installUpsert(() => ({ error: { code: '42501', message: 'new row violates row-level security policy' } }));
    await service.upload();
    const permissionBatches = capturedUpserts
      .filter((call) => call.table === 'telemetry_diagnostic_bundles')
      .map((call) => call.rows.length);
    expect(permissionBatches).toEqual([2]);
    expect(mocks.storage.markDiagnosticBundlesSynced).not.toHaveBeenCalled();
    expect(failureDetails()).toContainEqual(expect.objectContaining({
      table: 'telemetry_diagnostic_bundles',
      code: '42501',
      batchSize: 2,
    }));
  });

  it('stops error-logging a repeated multi-row timeout after the circuit breaker trips', async () => {
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([
      diagnosticBundle('stuck-a', 8),
      diagnosticBundle('stuck-b', 8),
    ]);
    installUpsert(() => ({ error: { code: '57014', message: 'canceling statement due to statement timeout' } }));
    const service = await makeService();
    for (let round = 0; round < TELEMETRY_UPLOAD_RESILIENCE.CIRCUIT_BREAKER_THRESHOLD; round += 1) {
      await service.upload();
    }

    mocks.logger.error.mockClear();
    mocks.logger.debug.mockClear();
    await service.upload();

    expect(mocks.logger.error.mock.calls.filter((call) => String(call[0]).startsWith('Failed to push'))).toEqual([]);
    expect(mocks.logger.debug.mock.calls.some((call) => String(call[0]).includes('circuit breaker active'))).toBe(true);
    expect(mocks.storage.markDiagnosticBundlesSynced).not.toHaveBeenCalled();
  });
});

describe('upload failure logs include table, code, and batchSize', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSupabaseInitialized.mockReturnValue(true);
    mocks.getCurrentUser.mockReturnValue({ id: USER_ID });
    mocks.hasVerifiedSession.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: 'token-user-1', user: { id: USER_ID } } },
      error: null,
    });
    mocks.storage.getUnsyncedSessions.mockReturnValue([]);
    mocks.storage.getTurnsBySession.mockReturnValue([]);
    mocks.storage.getTurnCalls.mockReturnValue({ modelCalls: [], toolCalls: [] });
    mocks.storage.getTurnDetail.mockReturnValue(null);
    mocks.storage.getUnsyncedFeedback.mockReturnValue([]);
    mocks.storage.getSession.mockReturnValue(session);
    mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([]);
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([]);
    mocks.getUnsyncedTurnScores.mockReturnValue([]);
    installUpsert(() => ({ error: null }));
  });

  it('logs structured permission failures for sessions, turns, feedback, renderer attempts, and scores', async () => {
    const score: TelemetryTurnScoreRecord = {
      turnId: 'turn-1',
      sessionId: 'session-1',
      scoredAt: 10,
      scoredDay: '2026-12-07',
      turnStartedAt: 9,
      appVersion: '0.0.0-test',
      promptVersion: null,
      judgeVersion: 'judge',
      rubricVersion: 'rubric',
      judgeModel: null,
      dimGoal: 1,
      dimOrchestration: 1,
      dimTools: null,
      dimPermission: 1,
      dimSafety: 1,
      dimArtifact: 1,
      failureClass: null,
      reasonRedacted: 'short reason',
      redacted: false,
      signals: '[]',
      costUsd: 0,
      sampledBy: 'sample',
    };
    const feedback = {
      id: 'feedback-1',
      sessionId: 'session-1',
      turnId: null,
      rating: -1 as const,
      createdAt: 10,
    };
    const cases: Array<{ table: string; batchSize: number; prepare: () => void }> = [
      {
        table: 'telemetry_sessions',
        batchSize: 1,
        prepare: () => {
          mocks.storage.getUnsyncedSessions.mockReturnValue([session]);
        },
      },
      {
        table: 'telemetry_turns',
        batchSize: 1,
        prepare: () => {
          mocks.storage.getUnsyncedSessions.mockReturnValue([session]);
          mocks.storage.getTurnsBySession.mockReturnValue([turn]);
        },
      },
      {
        table: 'telemetry_feedback',
        batchSize: 1,
        prepare: () => {
          mocks.storage.getUnsyncedFeedback.mockReturnValue([feedback]);
        },
      },
      {
        table: 'telemetry_renderer_bundle_attempts',
        batchSize: 1,
        prepare: () => {
          mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([rendererAttempt()]);
        },
      },
      {
        table: 'telemetry_turn_scores',
        batchSize: 1,
        prepare: () => {
          mocks.storage.getUnsyncedSessions.mockReturnValue([session]);
          mocks.getUnsyncedTurnScores.mockReturnValue([score]);
        },
      },
    ];
    const service = await makeService();
    for (const item of cases) {
      mocks.logger.error.mockClear();
      mocks.storage.getUnsyncedSessions.mockReturnValue([]);
      mocks.storage.getTurnsBySession.mockReturnValue([]);
      mocks.storage.getUnsyncedFeedback.mockReturnValue([]);
      mocks.storage.getUnsyncedRendererBundleAttempts.mockReturnValue([]);
      mocks.getUnsyncedTurnScores.mockReturnValue([]);
      item.prepare();
      installUpsert((table) => ({
        error: table === item.table ? { code: '42501', message: 'new row violates row-level security policy' } : null,
      }));
      await service.upload();
      expect(failureDetails(), item.table).toContainEqual(expect.objectContaining({
        table: item.table,
        code: '42501',
        batchSize: item.batchSize,
      }));
    }
  });

  it('logs the unexpected throw with table and batchSize', async () => {
    mocks.storage.getUnsyncedSessions.mockReturnValue([session]);
    mocks.from.mockImplementation(() => {
      throw new Error('socket hang up');
    });
    const service = await makeService();

    await expect(service.upload()).resolves.toBe(0);

    expect(failureDetails()).toContainEqual(expect.objectContaining({
      table: 'telemetry_upload',
      code: null,
      batchSize: 0,
    }));
  });
});
