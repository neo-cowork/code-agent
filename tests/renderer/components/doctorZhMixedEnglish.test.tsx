// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { checkBrowserRelay } from '../../../src/host/diagnostics/checks/browserRelay';
import { checkConfigDir, checkDatabase, checkDiskUsage, checkNodeVersion } from '../../../src/host/diagnostics/checks/environment';
import { checkOsSandbox } from '../../../src/host/diagnostics/checks/sandbox';
import { checkHooksConfig } from '../../../src/host/diagnostics/checks/hooks';
import { checkProviderHealth } from '../../../src/host/diagnostics/checks/providerHealth';
import * as connection from '../../../src/host/model/providerConnectionTest';
import type { ProviderHealth } from '../../../src/host/model/providerHealthMonitor';
import { formatDoctorMessage } from '../../../src/shared/commands/formatDoctorMessage';
import { checkAppVersion } from '../../../src/host/diagnostics/checks/version';
import { checkProviderConnectivity } from '../../../src/host/diagnostics/checks/network';
import { OS_SANDBOX_DOCTOR_ITEM_NAME } from '../../../src/shared/constants/sandbox';
import { PROVIDER_REGISTRY } from '../../../src/shared/constants';
import { checkQuickModelAuth } from '../../../src/host/diagnostics/checks/quickModelAuth';
import type { QuickModelFailureReason } from '../../../src/host/model/quickModel';
import { checkMcpServers } from '../../../src/host/diagnostics/checks/mcp';
import { doctorCopy } from '../../../src/host/diagnostics/i18n/doctorCopy';
import type { DoctorItem } from '../../../src/host/diagnostics/types';
import { SettingsModal } from '../../../src/renderer/components/features/settings/SettingsModal';
import { localizeDoctorItemName } from '../../../src/renderer/i18n/providerDisplay';
import { zh } from '../../../src/renderer/i18n/zh';
import { localizeSettingsTerms } from '../../../src/renderer/i18n/settingsVocabulary';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useDoctorStore } from '../../../src/renderer/stores/doctorStore';

vi.mock('../../../src/host/session/sessionTitleHostPrompt', () => ({ readUiLanguage: () => updates.language() }));
const probe = vi.hoisted(() => ({
  baseUrl: vi.fn(), health: vi.fn(), key: vi.fn(),
}));
vi.mock('../../../src/shared/constants', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/shared/constants')>(),
  getProviderEndpointForProtocol: () => undefined,
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' }, models: { providers: {} } }) }),
}));
vi.mock('../../../src/host/model/providers/providerResolution', () => ({
  resolveProviderApiKey: probe.key, resolveProviderBaseUrl: probe.baseUrl,
  trimTrailingSlash: (url: string) => url.replace(/\/+$/, ''),
}));
vi.mock('../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({ getHealth: probe.health, getHealthMap: system.healthMap }),
}));
const quick = vi.hoisted(() => ({ getQuickModelAuthFailure: vi.fn(), getQuickModelFailure: vi.fn() }));
vi.mock('../../../src/host/model/quickModel', () => quick);
const getServerStates = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/mcp/mcpClient', () => ({ getMCPClient: () => ({ getServerStates }) }));
vi.mock('../../../src/renderer/services/ipcService', () => {
  const invokeDomain = vi.fn(async () => null);
  return { invokeDomain, default: { invokeDomain, invoke: vi.fn(async () => null), on: () => () => {}, isAvailable: () => true } };
});

const BACKUP = '1 (backup-1@2026-01-01T00:00:00.000Z)';
const INTEGRITY_PASSED = 'ok@2026-01-01T00:00:00.000Z';

const system = vi.hoisted(() => ({
  exists: vi.fn(), stat: vi.fn(), db: vi.fn(), readonly: vi.fn(), integrity: vi.fn(),
  backup: vi.fn(), ledger: vi.fn(),
  sandbox: vi.fn(), healthMap: vi.fn(), paths: vi.fn(), parse: vi.fn(), read: vi.fn(),
}));
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>();
  return { ...fs, existsSync: system.exists, promises: { ...fs.promises, access: vi.fn(), readFile: system.read } };
});
vi.mock('fs/promises', () => ({ stat: system.stat }));
vi.mock('../../../src/host/config/configPaths', () => ({ getUserConfigDir: () => 'diagnostic-data' }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: system.db, isDegradedMode: system.readonly }),
}));
vi.mock('../../../src/host/services/core/database/integrityGate', () => ({ describeIntegrityCheckStatus: system.integrity }));
vi.mock('../../../src/host/services/core/database/ledgerCorruptionMonitor', () => ({ getLedgerCorruptionStreak: system.ledger }));
vi.mock('../../../src/host/services/infra/dbBackup', () => ({ describeBackupStatus: system.backup }));
vi.mock('../../../src/host/sandbox/probe', () => ({ probeOsSandbox: system.sandbox }));
vi.mock('../../../src/host/hooks/configParser', () => ({
  getHooksConfigPaths: system.paths, parseHooksConfig: system.parse,
}));

async function hookChecks() {
  const items = [];
  for (const [scenario, status] of [
    ['missing', 'skip'], ['syntax', 'warn'], ['loaded', 'pass'], ['empty', 'skip'], ['exception', 'warn'],
  ]) {
    const absent = scenario === 'missing';
    const paths = (path: string) => absent ? [] : [{ path, type: 'hooks-json', priority: 1 }];
    system.paths.mockReturnValue({ global: paths('global.json'), project: paths('project.json') });
    system.read.mockResolvedValue(scenario === 'syntax' ? '{' : '{}');
    if (scenario === 'exception') system.parse.mockRejectedValue(new Error('invalid hook'));
    else system.parse.mockResolvedValue(status === 'pass' ? [{}] : []);
    const pair = await checkHooksConfig('.');
    expect(pair.map(item => item.status)).toEqual([status, status]);
    items.push(...pair);
  }
  system.paths.mockReturnValue({ global: [], project: [{ path: '/home/example/.claude/settings.json', type: 'settings-json', priority: 1 }] });
  system.read.mockResolvedValue('{}');
  system.parse.mockResolvedValue([]);
  const [, project] = await checkHooksConfig('.');
  expect(project.details).toBe('/home/example/.claude/settings.json');
  items.push(project);
  return items;
}

async function environmentChecks() {
  const environment = [checkNodeVersion()];
  const version = Object.getOwnPropertyDescriptor(process, 'version')!;
  try {
    Object.defineProperty(process, 'version', { value: 'v16.0.0' });
    environment.push(checkNodeVersion());
  } finally {
    Object.defineProperty(process, 'version', version);
  }
  for (const state of [
    { enabled: true, available: true, technology: 'sandbox', version: '1', rolloutModes: ['strict'] },
    { enabled: false }, { enabled: true, error: 'probe failed' }, { enabled: true },
  ]) {
    system.sandbox.mockReturnValue({ platform: 'linux', installHint: 'Install sandbox', ...state });
    environment.push(checkOsSandbox());
  }
  expect(environment.map(item => item.status)).toEqual(['pass', 'fail', 'pass', 'warn', 'warn', 'warn']);

  system.db.mockReset();
  system.readonly.mockReset();
  system.backup.mockReturnValue(BACKUP);
  system.ledger.mockReturnValue(0);
  system.exists.mockReturnValue(false);
  const config = [checkConfigDir()];
  const disk = [await checkDiskUsage()];
  const database = [await checkDatabase()];
  system.exists.mockReturnValue(true);
  system.stat.mockResolvedValue({ size: 1024 });
  config.push(checkConfigDir());
  disk.push(await checkDiskUsage());
  database.push(await checkDatabase());
  const columns = ['id', 'title', 'is_deleted', 'is_archived'].map(name => ({ name }));
  const all = vi.fn().mockReturnValueOnce([]).mockReturnValue(columns);
  system.db.mockReturnValue({ prepare: () => ({ all }) });
  system.integrity.mockReturnValue(INTEGRITY_PASSED);
  database.push(await checkDatabase(), await checkDatabase());
  system.readonly.mockReturnValueOnce(true);
  database.push(await checkDatabase());
  system.integrity.mockReturnValue('failed');
  database.push(await checkDatabase());
  system.stat.mockRejectedValue(new Error('access denied'));
  disk.push(await checkDiskUsage());
  database.push(await checkDatabase());
  expect(config.map(item => item.status)).toEqual(['warn', 'pass']);
  expect(disk.map(item => item.status)).toEqual(['pass', 'pass', 'warn']);
  expect(database.map(item => item.status)).toEqual(['warn', 'warn', 'fail', 'pass', 'warn', 'warn', 'fail']);
  for (const item of [...config, ...disk, ...database]) {
    expect(item.category === 'config' ? item.details : item.rawDetails).toContain('diagnostic-data');
    expect(formatDoctorMessage(item)).toContain(item.message);
    expect(item.message).not.toMatch(/diagnostic-data|quick_check|ledger_corrupt|backups|mode /);
  }
  expect(formatDoctorMessage(config[1])).toContain('diagnostic-data');
  expect(database[2].rawDetails).toContain('sessions schema missing: id, title, is_deleted, is_archived');
  expect(database[3].rawDetails).toContain('ledger_corrupt 0');
  expect(formatDoctorMessage(database[2])).toContain(doctorCopy().environment.missingColumns);
  expect(formatDoctorMessage(database[6])).toContain('access denied');
  expect(formatDoctorMessage(disk[2])).toContain('access denied');
  const copy = doctorCopy().environment;
  expect(database.slice(3, 6).map(item => item.message)).toEqual(
    [copy.normal, copy.readOnly, copy.needsRepair].map(label => `0.0 MB · ${label}`),
  );
  expect(database[2].details).not.toContain(copy.canSave);
  expect(database[3].details).toContain(copy.canSave);
  expect(database[3].rawDetails).toContain(`backups ${BACKUP} · quick_check ${INTEGRITY_PASSED} · mode normal · ledger_corrupt 0`);
  return { environment, config, disk, database };
}

function healthChecks() {
  system.healthMap.mockReturnValueOnce(new Map());
  const items = checkProviderHealth();
  const statuses = ['healthy', 'degraded', 'recovering', 'unavailable', 'unknown' as ProviderHealth['status']] as const;
  system.healthMap.mockReturnValue(new Map(statuses.map((status, index) => {
    const provider = index === 0 ? 'xiaomi' : `service-${index}`;
    return [provider, {
      provider, status, errorRate: 0, consecutiveErrors: 0, latencyP50: 1, latencyP95: 2,
      lastSuccessAt: 1, lastErrorAt: 0,
    } satisfies ProviderHealth];
  })));
  items.push(...checkProviderHealth());
  expect(items.map(item => item.status)).toEqual(['skip', 'pass', 'warn', 'warn', 'fail', 'warn']);
  for (const status of ['connected', 'listening', 'stopped', 'error', 'unsupported'] as const) {
    for (const installed of [true, false]) {
      items.push(...checkBrowserRelay({
        enabled: true, requiresExplicitAuthorization: true, status, extensionPath: 'extension', lastError: 'relay error',
        connectedTabCount: status === 'connected' ? 1 : 0, attachedTabCount: 0,
      }, () => installed));
    }
  }
  expect(items).toHaveLength(16);
  expect(items[0].rawDetails).toBe(`backendPid=${process.pid}`);
  expect(items[1].rawDetails).toBe(`healthy · p50 1ms · err 0.0%\nconsecutiveErrors=0, p95=2ms, backendPid=${process.pid}`);
  expect(items[6].rawDetails).toContain('protocol 2.2 · 1 connection(s), 0 active lease(s)');
  expect(items[6].details).toContain(doctorCopy().browserRelay.connectionCounts(1, 0));
  expect(items[12].details).toBe('relay error');
  expect(items[1].name).toBe('xiaomi');
  return items;
}

const updates = vi.hoisted(() => ({
  initialized: vi.fn(() => true),
  checkForUpdates: vi.fn(),
  language: vi.fn(() => 'zh'),
}));
vi.mock('../../../src/host/services/cloud/updateService', () => ({
  isUpdateServiceInitialized: updates.initialized,
  getUpdateService: () => ({ getCurrentVersion: () => '1.2.3', checkForUpdates: updates.checkForUpdates }),
}));

async function versionChecks() {
  updates.initialized.mockReturnValueOnce(false);
  updates.checkForUpdates
    .mockResolvedValueOnce({ hasUpdate: false })
    .mockResolvedValueOnce({ hasUpdate: true, latestVersion: '1.3.0', releaseNotes: 'Release notes' })
    .mockResolvedValueOnce({ hasUpdate: true })
    .mockRejectedValueOnce(new Error('fetch failed'))
    .mockRejectedValueOnce('connection reset');
  const items = [];
  for (const status of ['skip', 'pass', 'warn', 'warn', 'warn', 'warn']) {
    const item = await checkAppVersion();
    expect(item.status).toBe(status);
    items.push(item);
  }
  return items;
}

it('keeps the English version failure inline without duplicating the cause', async () => {
  updates.language.mockReturnValue('en');
  try {
    updates.checkForUpdates.mockRejectedValueOnce(new Error('fetch failed'));
    const item = await checkAppVersion();
    expect(item.message).toBe('Update check failed: fetch failed');
    expect(item.suggestion).toBe('Probably a network issue; safe to ignore. Current version v1.2.3');
    expect(item.details).toBeUndefined();
    expect(item.includeDetailsInText).toBeUndefined();

    const code = 'NEO_UPDATE_ENDPOINT_BLOCKED';
    updates.checkForUpdates.mockRejectedValueOnce(new Error(code));
    const blocked = await checkAppVersion();
    expect(blocked.message).toBe('Update check failed');
    expect(blocked.details).toBeUndefined();
    expect(blocked.rawDetails).toBe(code);
    expect(formatDoctorMessage(blocked)).not.toContain(code);
  } finally {
    updates.language.mockReturnValue('zh');
  }
});

afterEach(cleanup);

it.each(['en', 'zh'] as const)('keeps support data out of readable checks and text reports (%s)', async (language) => {
  updates.language.mockReturnValue(language);
  try {
    const health = healthChecks();
    const checks = await environmentChecks();
    expect(localizeDoctorItemName(health[1], language)).toBe(language === 'en' ? 'Xiaomi MiMo' : '小米 MiMo');
    const custom = { category: 'provider_health', name: 'custom-kimi' };
    const builtin = { category: 'provider_health', name: 'moonshot' };
    expect(localizeDoctorItemName(custom, language)).not.toBe(localizeDoctorItemName(builtin, language));
    expect(localizeDoctorItemName(custom, language, { 'custom-kimi': 'Kimi Relay' })).toBe(
      language === 'en' ? 'Kimi Relay (custom service)' : 'Kimi Relay（自定义服务）',
    );
    const plain = /healthy ·|p50|p95|err 0|consecutiveErrors|backendPid|quick_check|ledger_corrupt|active lease|protocol 2|rollout|OS_SANDBOX_ENABLED/;
    for (const item of [...health, ...checks.database, ...checks.disk, ...checks.environment.slice(2)]) {
      const visible = [localizeDoctorItemName(item, language), item.message, item.details, item.suggestion, formatDoctorMessage(item)].join('\n');
      expect(visible).not.toMatch(plain);
      if (language === 'en') expect(visible).not.toMatch(/\p{Script=Han}/u);
      expect(item.rawDetails).toBeTruthy();
    }
    expect(checks.environment[2].rawDetails).toContain('rollout: strict');
    expect(checks.environment[3].rawDetails).toContain('disabled by OS_SANDBOX_ENABLED=false');
    expect(checks.environment[4].rawDetails).toContain('probe failed');
    expect(checks.environment[5].rawDetails).toContain('unavailable · linux');
    system.stat.mockResolvedValue({ size: 1024 });
    system.integrity.mockReturnValue('never');
    system.backup.mockReturnValue('none');
    const newDatabase = await checkDatabase();
    expect(newDatabase.status).toBe('pass');
    expect(newDatabase.details).toContain(doctorCopy().environment.backupMissing);
    expect(newDatabase.details).toContain(doctorCopy().environment.integrityNotChecked);
    expect(newDatabase.rawDetails).toContain('backups none · quick_check never');
    system.integrity.mockReturnValueOnce('unrecoverable');
    const damagedDatabase = await checkDatabase();
    expect(damagedDatabase.status).toBe('warn');
    expect(damagedDatabase.details).toContain(doctorCopy().environment.integrityFailed);
    expect(damagedDatabase.details).not.toContain(doctorCopy().environment.canSave);
    expect(damagedDatabase.rawDetails).toContain('quick_check unrecoverable · mode normal · ledger_corrupt 0');
    system.integrity.mockReturnValue(INTEGRITY_PASSED);
    system.ledger.mockReturnValue(4);
    const damagedLedger = await checkDatabase();
    expect(damagedLedger.status).toBe('warn');
    expect(damagedLedger.details).toContain(doctorCopy().environment.damagedRecords(4));
    expect(damagedLedger.details).not.toContain(doctorCopy().environment.canSave);
    expect(damagedLedger.rawDetails).toContain(`quick_check ${INTEGRITY_PASSED} · mode normal · ledger_corrupt 4`);
    const firstFailure = {
      provider: 'xiaomi', status: 'unavailable', errorRate: 1, consecutiveErrors: 1,
      lastSuccessAt: 0, lastErrorAt: 1, latencyP50: 0, latencyP95: 0,
    } satisfies ProviderHealth;
    system.healthMap.mockReturnValueOnce(new Map([[firstFailure.provider, firstFailure]]));
    const [failedProvider] = checkProviderHealth();
    expect(failedProvider.details).toContain(doctorCopy().providerHealth.noSuccessfulReplies);
    expect(failedProvider.details).toContain(doctorCopy().providerHealth.failureCounts('100.0', 1));
    expect(failedProvider.details).not.toContain('95%');
    expect(failedProvider.rawDetails).toContain('p50 0ms · err 100.0%');
  } finally {
    updates.language.mockReturnValue('zh');
  }
});

const sentinel = '987654';
const rawError = 'Connection refused';
const exemptions = [
  /\b(?:MCP|Node\.js|SQLite|Browser Relay|JSON|HTTP|API(?= 请求))\b/g,
  /^小米 MiMo$/g, // registered product name
  /(?<=（)deepseek \/ deepseek-chat(?=）)/g, // configured provider and model identifiers
  /\bv\d+(?:\.\d+)*\b/g, // versions
  /(?<=\d)\s*(?:ms|MB|s|%)(?![a-z])/gi, // measured values
];

function checkField(text: string, source: string, verbatim?: string) {
  expect(text, source).toContain(localizeSettingsTerms(source, 'zh'));
  // Strip only the supplied server name or raw diagnostic payload in its own field.
  let rest = verbatim ? text.replace(verbatim, '') : text;
  for (const pattern of exemptions) rest = rest.replace(pattern, '');
  expect(rest.replaceAll(sentinel, ''), source).not.toMatch(/[a-z]/i);
}

// Run the production connection test and HTTP error mapping, controlling only
// configuration, health and transport. Never consult the machine's credentials.
async function networkChecks() {
  const request = vi.fn();
  const rows: DoctorItem[] = [];
  const collect = async () => {
    const items = await checkProviderConnectivity();
    const item = items.find(entry => entry.name === PROVIDER_REGISTRY.deepseek.displayName)!;
    rows.push(item);
  };
  probe.key.mockImplementation(({ provider }) => provider === 'deepseek' ? sentinel : undefined);
  probe.baseUrl.mockReturnValue('https://example.invalid');
  vi.stubGlobal('fetch', request);
  try {
    for (const status of [500, 401, 403, 429, 200]) {
      request.mockResolvedValueOnce(new Response('Internal Server Error', { status }));
      await collect();
    }
    for (const error of [new DOMException('timeout', 'AbortError'), new Error('fetch failed'), new Error('bad certificate')]) {
      request.mockRejectedValueOnce(error);
      await collect();
    }
    probe.baseUrl.mockReturnValueOnce(undefined);
    await collect(); // no endpoint
    probe.baseUrl.mockImplementationOnce(() => { throw new Error('invalid address'); });
    await collect();
    for (const status of [401, 403]) {
      probe.health.mockReturnValueOnce({ lastSuccessAt: Date.now() });
      request.mockResolvedValueOnce(new Response('', { status }));
      await collect();
    }
    probe.key.mockImplementation(({ provider }) => {
      if (provider === 'deepseek') throw new Error('configuration unavailable');
    });
    await collect();
    probe.key.mockReturnValue(undefined);
    await collect();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(request).toHaveBeenCalledTimes(10);
  expect(rows.map(row => row.status)).toEqual([
    'warn', 'fail', 'fail', 'warn', 'pass', 'warn', 'warn', 'warn', 'warn', 'warn',
    'warn', 'warn', 'warn', 'skip',
  ]);
  const unconfigured = await checkProviderConnectivity();
  expect(unconfigured).toHaveLength(Object.keys(PROVIDER_REGISTRY).length);
  // The result contract also permits failure without an error object.
  probe.key.mockImplementation(({ provider }) => provider === 'deepseek' ? sentinel : undefined);
  const missingError = vi.spyOn(connection, 'handleTestConnection').mockResolvedValue({ success: false, latencyMs: 0 });
  try {
    await collect();
    expect(rows.at(-1)?.message).toBe('连接失败');
  } finally {
    missingError.mockRestore();
  }
  return [...rows, ...unconfigured];
}

it.each(['en', 'zh'] as const)('shows readable network and update errors without machine codes (%s)', async (language) => {
  updates.language.mockReturnValue(language);
  probe.key.mockImplementation(({ provider }) => provider === 'deepseek' ? sentinel : undefined);
  probe.baseUrl.mockReturnValue('https://example.invalid');
  const machineCode = /\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\b/;
  const scenarios = ['AUTH_FAILED', 'FORBIDDEN', 'RATE_LIMITED', 'API_ERROR', 'UNSUPPORTED_PROVIDER', 'TIMEOUT', 'NETWORK_ERROR', 'UNKNOWN_ERROR'];
  const check = vi.spyOn(connection, 'handleTestConnection');
  try {
    for (const code of scenarios) {
      const detail = code === 'API_ERROR' ? `${code}: Internal Server Error` : code;
      check.mockResolvedValueOnce({ success: false, latencyMs: 0, error: { code, message: detail, suggestion: code } });
      const items = await checkProviderConnectivity();
      const item = items.find(row => row.name === PROVIDER_REGISTRY.deepseek.displayName)!;
      const visible = [item.name, item.message, item.details, item.suggestion, formatDoctorMessage(item)].join('\n');
      expect(visible).not.toContain(code);
      expect(visible).not.toMatch(machineCode);
      if (code === 'API_ERROR') expect(visible).toContain('Internal Server Error');
      expect(item.rawDetails).toContain(code);
    }
    const code = 'NEO_UPDATE_ENDPOINT_BLOCKED';
    updates.checkForUpdates.mockRejectedValueOnce(new Error(code));
    const item = await checkAppVersion();
    expect([item.name, item.message, item.details, item.suggestion, formatDoctorMessage(item)].join('\n')).not.toMatch(machineCode);
    expect(item.rawDetails).toBe(code);
  } finally {
    check.mockRestore();
    updates.language.mockReturnValue('zh');
  }
});

const reasons: Record<QuickModelFailureReason, number | undefined> = {
  not_configured: undefined, limiter_unavailable: undefined, rate_limited: 429,
  server_error: 503, http_error: 400, auth_failed: 401, invalid_response: 200,
  empty_response: 200, truncated_response: 200, transport_error: undefined,
};

it('renders plain English fast model failures without internal reason codes', async () => {
  updates.language.mockReturnValue('en');
  try {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    Element.prototype.scrollIntoView = vi.fn();
    const items = Object.entries(reasons).flatMap(([failureReason, status]) => {
      quick.getQuickModelFailure.mockReturnValueOnce({ failureReason, status });
      return checkQuickModelAuth();
    });
    useDoctorStore.setState({
      isRunning: false, runningCategory: null, lastError: null, startupCheckDone: true,
      report: { timestamp: 1_720_000_000_000, durationMs: 1200, items,
        summary: { pass: 0, fail: items.length, skip: 0, warn: 0 } },
    });
    useAppStore.setState({ language: 'en', cloudUIStrings: null, settingsInitialTab: 'doctor' });
    render(<SettingsModal />);
    const header = await screen.findByTestId('doctor-recheck-provider_health', {}, { timeout: 10000 });
    const rows = Array.from(header.parentElement!.nextElementSibling!.children);
    expect(rows).toHaveLength(Object.keys(reasons).length);
    const messages = rows.map(row => {
      const button = row.querySelector('button')!;
      expect(row.textContent).toContain('Suggestion:');
      fireEvent.click(button);
      expect(row.textContent).not.toContain('Suggestion:');
      return button.children[1].children[1].textContent;
    });
    expect(messages).toContainEqual(expect.stringContaining('the server returned an error, HTTP 503'));
    for (const message of messages) {
      expect(message).toMatch(/^Fast model .+/);
      expect(message).not.toMatch(/_|undefined|\p{Script=Han}/u);
    }
  } finally {
    updates.language.mockReturnValue('zh');
  }
}, 20000);

it('renders every Chinese doctor field without ordinary English words', async () => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  Element.prototype.scrollIntoView = vi.fn();
  getServerStates.mockReturnValueOnce([
    { config: { name: 'memory-kv' }, status: 'connected', toolCount: 5, resourceCount: 1 },
    { config: { name: 'git' }, status: 'error', error: rawError },
  ]).mockReturnValueOnce([]);

  const items = [...checkMcpServers(), ...checkMcpServers()];
  getServerStates.mockReturnValueOnce(['lazy', 'connecting', 'disconnected'].map(status => ({
    config: { name: 'git' }, status, toolCount: 0, resourceCount: 0,
  })));
  items.push(...checkMcpServers());
  expect(items.map(item => item.status)).toEqual(['pass', 'fail', 'skip', 'skip', 'warn', 'warn']);
  const copy = doctorCopy();
  for (const group of Object.values(copy)) {
    for (const leaf of Object.values(group)) {
      const text = typeof leaf === 'function' ? leaf(leaf === copy.quickModel.callFailed ? 'not_configured' : sentinel, sentinel, sentinel, sentinel) : leaf;
      items.push({ category: 'mcp', status: 'warn', name: text, message: text, suggestion: text });
    }
  }
  const quickItems = checkQuickModelAuth();
  quick.getQuickModelAuthFailure.mockReturnValueOnce({ provider: sentinel, model: sentinel, status: 401 });
  quickItems.push(...checkQuickModelAuth());
  for (const [failureReason, status] of Object.entries(reasons)) {
    quick.getQuickModelFailure.mockReturnValueOnce({ failureReason, status });
    quickItems.push(...checkQuickModelAuth());
  }
  expect(quickItems).toHaveLength(Object.keys(reasons).length + 2);
  quick.getQuickModelFailure.mockReturnValueOnce({
    provider: 'deepseek', model: 'deepseek-chat', failureReason: 'server_error', status: 503,
  });
  quickItems.push(...checkQuickModelAuth());
  quick.getQuickModelAuthFailure.mockReturnValueOnce({ provider: 'deepseek', model: 'deepseek-chat', status: 403 });
  quickItems.push(...checkQuickModelAuth(), ...healthChecks());
  const networkItems = await networkChecks();
  const versions = await versionChecks();
  const other = { hooks: await hookChecks(), ...await environmentChecks() };
  const reportItems = [...items, ...quickItems, ...networkItems, ...versions, ...Object.values(other).flat()];
  const summary = { pass: 0, fail: 0, skip: 0, warn: 0 };
  for (const item of reportItems) summary[item.status]++;
  useDoctorStore.setState({
    isRunning: false, runningCategory: null, lastError: null, startupCheckDone: true,
    report: { timestamp: 1_720_000_000_000, durationMs: 1200, items: reportItems, summary },
  });
  useAppStore.setState({ language: 'zh', cloudUIStrings: null, settingsInitialTab: 'doctor' });
  render(<SettingsModal />);
  await screen.findByTestId('doctor-recheck-mcp', {}, { timeout: 10000 });
  function checkRows(category: string, entries: DoctorItem[]) {
    const header = screen.getByTestId('doctor-recheck-' + category);
    const rows = Array.from(header.parentElement!.nextElementSibling!.children);
    expect(rows).toHaveLength(entries.length);
    entries.forEach((item: DoctorItem, index) => {
      const row = rows[index];
      const button = row.querySelector('button')!;
      if ((item.suggestion || item.details) && item.status !== 'fail') fireEvent.click(button);
      const [name, message] = Array.from(button.children[1].children, el => el.textContent ?? '');
      if (item.name === OS_SANDBOX_DOCTOR_ITEM_NAME) expect(name).toBe('命令隔离');
      const label = localizeDoctorItemName(item, 'zh');
      const identifier = (category === 'network' && Object.values(PROVIDER_REGISTRY).some(p => p.displayName === item.name))
        || (category === 'mcp' && ['memory-kv', 'git'].includes(item.name))
        || (category === 'provider_health' && system.healthMap().has(item.name));
      checkField(name, label, identifier ? label : undefined);
      const mismatch = item.probeHttpStatus
        ? zh.settings.providerDoctor.probeAuthMismatch.replace('{status}', String(item.probeHttpStatus))
        : undefined;
      checkField(message, mismatch ?? item.message);
      if (item.suggestion) {
        // The UI prefix is separate from the host field, including for English-only suggestions.
        const suggestion = row.children[1].querySelector('div')!.textContent ?? '';
        const prefix = zh.settings.providerDoctor.suggestionPrefix;
        expect(suggestion.startsWith(prefix)).toBe(true);
        checkField(suggestion.slice(prefix.length), item.suggestion);
      }
      if (item.details) {
        const expectedDetails = item === other.hooks.at(-1) ? '~/.claude/settings.json' : item.details;
        expect(row.querySelector('pre')?.textContent).toBe(mismatch ?? expectedDetails);
      }
      if (item.rawDetails && item.rawDetails !== item.details) expect(row.textContent).not.toContain(item.rawDetails);
    });
    return rows;
  }
  for (const [category, entries] of Object.entries(other)) checkRows(category, entries);
  const versionRows = checkRows('version', versions);
  for (const [index, cause] of ['fetch failed', 'connection reset'].entries()) {
    const row = versionRows[index + 4];
    expect(row.querySelector('button')?.textContent).toContain('更新检查失败');
    expect(row.querySelector('pre')?.textContent).toBe(cause);
    const failure = versions[index + 4];
    expect(failure.message).toBe('更新检查失败');
    expect(failure.includeDetailsInText).toBe(true);
    expect(formatDoctorMessage(failure)).toContain(cause);
  }
  const networkRows = checkRows('network', networkItems);
  expect(networkRows[0].querySelector('button')?.textContent).toContain('接口请求失败');
  expect(networkRows[0].textContent).toContain('请检查接口地址和密钥配置');
  expect(networkRows[0].querySelector('pre')?.textContent).toContain('Internal Server Error');
  expect(networkRows[0].textContent).toContain('500');
  expect(networkRows[6].querySelector('pre')?.textContent).toContain('fetch failed');
  expect(networkRows[7].querySelector('pre')?.textContent).toContain('bad certificate');
  expect(networkRows[9].querySelector('pre')?.textContent).toContain('invalid address');
  expect(networkItems.filter(item => item.probeHttpStatus).map(item => item.probeHttpStatus)).toEqual([401, 403]);
  checkRows('provider_health', quickItems);
  const rows = checkRows('mcp', items);
  for (const row of rows) expect(row.textContent).not.toContain('懒加载');
  expect(rows[0].textContent).toContain('memory-kv已连接 · 5 工具 · 1 资源');
  expect(rows[1].querySelector('pre')?.textContent).toBe(rawError);
  expect(formatDoctorMessage(items[1])).toContain(rawError);
  const failed = rows[1].querySelector('button')!;
  fireEvent.click(failed);
  expect(rows[1].querySelector('pre')).toBeNull();
  expect(failed.children[1].textContent).toBe('git连接错误');
  expect(rows[1].textContent).not.toContain(rawError);
  expect(rows[2].textContent).toContain('MCP 服务器尚未配置任何 MCP 服务器');
  expect(rows[3].textContent).toContain('git需要时自动连接');
}, 20000);
