import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { broadcastToRenderer } from '../../../../src/host/platform';
import { desktopPresence } from '../../../../src/host/services/companion/desktopPresence';
import { notificationService } from '../../../../src/host/services/infra/notificationService';
import { appendRoleHistory, ensureRoleAssetDirs } from '../../../../src/host/services/roleAssets/roleAssetService';
import { wakeRole } from '../../../../src/host/services/roleAssets/roleProactivity';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const mockOrchestrator = vi.hoisted(() => {
  const state = { topology: 'main' as string };
  return {
    state,
    sendMessage: vi.fn(),
    cancel: vi.fn(async () => undefined),
    setExecutionTopology: vi.fn((t: string) => { state.topology = t; }),
    getExecutionTopology: vi.fn(() => state.topology),
  };
});
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ appendUsageRecord: vi.fn() }),
}));
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
const mockSessionManager = vi.hoisted(() => ({
  getCurrentSessionId: vi.fn(() => null),
  getSession: vi.fn(),
  createSession: vi.fn(),
  archiveSession: vi.fn(),
  updateMessage: vi.fn(),
}));
const mockRunRoleWriteBack = vi.hoisted(() => vi.fn(async () => ({ written: [], skipped: [], historyAppended: true })));
const mockSessionAutomation = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async () => undefined),
}));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
  getAgentsMdDir: () => ({ user: path.join(mockConfigDir.dir, 'agents') }),
}));

vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => mockLogger,
  logger: mockLogger,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => mockSessionManager,
}));

const mockSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(),
    getSettings: () => mockSettings.value,
    getApiKey: () => '',
  }),
}));

vi.mock('../../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({
    provider: 'test',
    model: 'test',
  }),
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => mockOrchestrator,
    setWorkingDirectory: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: mockRunRoleWriteBack,
}));

vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => mockSessionAutomation,
}));

vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));
vi.mock('../../../../src/host/services/capabilities/capabilityCenterService', () => ({
  getCapabilityCenterService: () => ({ listCapabilities: async () => ({ items: [] }) }),
}));

vi.mock('../../../../src/host/hooks', () => ({
  createHookManager: () => ({
    initialize: vi.fn(),
    hasHooksFor: () => false,
    triggerRoleWake: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/platform/windowBridge', () => ({
  hasInteractiveUi: () => true,
}));

const roleId = '牧之';
const enSummary = 'The weekly product brief now lists Friday as the launch date.';
const zhSummary = '每周产品简报已更新，发布日期改为周五。';

describe('realtime role wake completion notification', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', undefined);
    notificationService.clearRecentNotifications();
    notificationService.setEnabled(true);
    mockOrchestrator.state.topology = 'main';
    mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-wake-notification-'));
    await ensureRoleAssetDirs(roleId);
    await appendRoleHistory(roleId, {
      date: new Date().toISOString().slice(0, 10),
      artifactLabel: 'Weekly product brief',
      artifactRef: 'weekly-product-brief.md',
      summary: 'Published the initial brief for the launch.',
    });
  });

  afterEach(async () => {
    notificationService.clearRecentNotifications();
    vi.unstubAllEnvs();
    await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
  });

  it.each([
    { language: 'en', kind: 'prose', summary: enSummary, title: 'Muzhi · Proactive check', body: enSummary },
    { language: 'en', kind: 'empty', summary: '', title: 'Muzhi · Proactive check', body: 'Muzhi produced new output' },
    { language: 'zh', kind: 'prose', summary: zhSummary, title: '牧之 · 主动巡检', body: zhSummary },
    { language: 'zh', kind: 'empty', summary: '', title: '牧之 · 主动巡检', body: '角色 牧之 醒来产出了新内容' },
  ])('$language $kind reaches the renderer with localized copy', async ({ language, kind, summary, title, body }) => {
    const sessionId = `wake-${language}-${kind}`;
    const assistantOutput = summary ? `${summary}\n<decision>report</decision>` : '<decision>report</decision>';
    mockSettings.value = {
      ui: { language },
      roleAssets: { proactivity: { defaultLevel: 'realtime' } },
    };
    mockSessionManager.createSession.mockResolvedValue({ id: sessionId });
    mockSessionManager.getSession.mockResolvedValue({
      id: sessionId,
      messages: [{ id: 'assistant-report', role: 'assistant', content: assistantOutput, timestamp: 1 }],
    });
    desktopPresence.report({ visible: true, focused: false, lastInputAt: Date.now() });

    const result = await wakeRole(roleId, 'cadence', { workspacePath: mockConfigDir.dir });
    const dispatches = vi.mocked(broadcastToRenderer).mock.calls.filter(([channel]) => channel === IPC_CHANNELS.NOTIFICATION_SHOW);
    const logs = mockLogger.info.mock.calls.filter(([message]) =>
      message === 'Wake completed with output' ||
      message === 'Notification dispatched to renderer' ||
      message === 'Notification focus gate passed');

    if (process.env.ROLE_WAKE_NOTIFICATION_EVIDENCE === '1') {
      process.stdout.write(JSON.stringify({ assistantOutput, result, dispatches, logs }) + '\n');
    }

    expect(result).toMatchObject({ roleId, status: 'completed', decision: 'report', sessionId, summary });
    expect(dispatches).toHaveLength(1);
    const [, payload] = dispatches[0];
    expect(payload).toMatchObject({ id: expect.any(String), sessionId, title, body });
    if (language === 'en') {
      expect(payload).toEqual(expect.objectContaining({
        title: expect.not.stringMatching(/\p{Script=Han}/u),
        body: expect.not.stringMatching(/\p{Script=Han}/u),
      }));
    }
    expect(mockLogger.info).toHaveBeenCalledWith('Notification focus gate passed', {
      reason: 'app-blurred', source: 'desktop-presence',
    });
    expect(mockLogger.info).toHaveBeenCalledWith('Wake completed with output', {
      roleId, trigger: 'cadence', decision: 'report', sessionId,
    });
    expect(mockLogger.info).toHaveBeenCalledWith('Notification dispatched to renderer', {
      notificationId: (payload as { id: string }).id, sessionId, title,
      intent: 'task_complete', type: 'task_complete', via: 'immediate',
    });
  });
});
