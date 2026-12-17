import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TelemetryDiagnosticBundleRecord,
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

async function makeService() {
  const { TelemetryUploaderService } = await import('../../../src/host/telemetry/telemetryUploaderService');
  return new TelemetryUploaderService();
}

describe('diagnostic bundle NUL stripping before JSONB upsert', () => {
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

  it('strips \\u0000 from every string and object key in row.bundle while keeping all other fields unchanged', async () => {
    const rawBundleWithNul = [
      '{',
      '"summary":"head\\u0000tail",',
      '"cleanString":"untouched text",',
      '"count":42,',
      '"ok":true,',
      '"empty":null,',
      '"key\\u0000name":"val\\u00001\\u00002",',
      '"events":[{"msg":"line1\\u0000line2","nested\\u0000Key":["a\\u0000b","plain",7,false,null]}]',
      '}',
    ].join('');
    expect(rawBundleWithNul).toContain('\\u0000');

    const record: TelemetryDiagnosticBundleRecord = {
      id: 'bundle-nul-1',
      sessionId: 'session-nul-1',
      agentVersion: 'agent-1.2.3',
      promptVersion: 'prompt-v4',
      toolSchemaVersion: 'tools-v2',
      triggerReason: 'session_error',
      bundleVersion: 1,
      builtAt: 1700000000123,
      bundle: rawBundleWithNul,
      createdAt: 1700000000456,
    };
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([record]);

    const service = await makeService();
    await expect(service.upload()).resolves.toBe(0);

    const bundleUpserts = capturedUpserts.filter((call) => call.table === 'telemetry_diagnostic_bundles');
    expect(bundleUpserts).toHaveLength(1);
    expect(bundleUpserts[0]?.rows).toHaveLength(1);

    const sentRow = bundleUpserts[0]!.rows[0]!;
    const serializedBundle = JSON.stringify(sentRow.bundle);
    expect(serializedBundle).not.toContain('\\u0000');
    expect(serializedBundle).not.toContain('\u0000');

    expect(sentRow).toEqual({
      id: 'bundle-nul-1',
      user_id: USER_ID,
      device_id: 'device-test',
      app_version: '0.0.0-test',
      session_id: 'session-nul-1',
      agent_version: 'agent-1.2.3',
      prompt_version: 'prompt-v4',
      tool_schema_version: 'tools-v2',
      trigger_reason: 'session_error',
      bundle_version: 1,
      built_at: 1700000000123,
      bundle: {
        summary: 'headtail',
        cleanString: 'untouched text',
        count: 42,
        ok: true,
        empty: null,
        keyname: 'val12',
        events: [
          {
            msg: 'line1line2',
            nestedKey: ['ab', 'plain', 7, false, null],
          },
        ],
      },
    });
    expect(mocks.storage.markDiagnosticBundlesSynced).toHaveBeenCalledWith(
      ['bundle-nul-1'],
      expect.any(Number),
    );
  });

  it('strips literal NUL characters from the _parseError fallback raw slice', async () => {
    const malformedRecord: TelemetryDiagnosticBundleRecord = {
      id: 'bundle-malformed-nul',
      sessionId: 'session-nul-2',
      triggerReason: 'manual',
      bundleVersion: 1,
      builtAt: 1700000000999,
      bundle: `{"truncated":"before\u0000after`,
      createdAt: 1700000001000,
    };
    mocks.storage.getUnsyncedDiagnosticBundles.mockReturnValue([malformedRecord]);

    const service = await makeService();
    await expect(service.upload()).resolves.toBe(0);

    const bundleUpserts = capturedUpserts.filter((call) => call.table === 'telemetry_diagnostic_bundles');
    expect(bundleUpserts).toHaveLength(1);
    const sentRow = bundleUpserts[0]!.rows[0]!;
    expect(JSON.stringify(sentRow.bundle)).not.toContain('\\u0000');
    expect(sentRow.bundle).toEqual({
      _parseError: true,
      raw: '{"truncated":"beforeafter',
    });
  });
});
