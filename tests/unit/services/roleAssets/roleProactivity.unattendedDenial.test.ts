import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const mockOrchestrator = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  setExecutionTopology: vi.fn(),
  cancel: vi.fn(async () => undefined),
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
const mockSessionEvents = vi.hoisted(() => ({
  getEventsByType: vi.fn((_sessionId: string, _eventType: string) => [] as Array<{ eventData?: unknown }>),
}));
const mockSessionAutomation = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async () => undefined),
}));
const mockSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
  getAgentsMdDir: () => ({ user: path.join(mockConfigDir.dir, 'agents') }),
}));

vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => false },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => mockLogger,
  logger: mockLogger,
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => mockSessionManager,
}));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => mockSettings.value,
    getApiKey: () => '',
  }),
}));

vi.mock('../../../../src/host/services/core/sessionDefaults', () => ({
  resolveSessionDefaultModelConfig: () => ({
    provider: 'xiaomi',
    model: 'mimo-v2.5-pro',
    apiKey: 'test',
    temperature: 0.7,
    maxTokens: 4096,
  }),
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => mockOrchestrator,
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: vi.fn(async () => undefined),
    cleanup: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/roleAssets/roleWriteBack', () => ({
  runRoleWriteBack: mockRunRoleWriteBack,
}));

vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => mockSessionAutomation,
}));

vi.mock('@host/session/sessionEventService', () => ({
  getSessionEventService: () => mockSessionEvents,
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

import { wakeRole } from '../../../../src/host/services/roleAssets/roleProactivity';
import {
  ensureRoleAssetDirs,
  appendRoleHistory,
  writeScopedMemory,
} from '../../../../src/host/services/roleAssets/roleAssetService';
import {
  noteUnattendedApprovalDenial,
  takeUnattendedApprovalDenials,
  UNATTENDED_APPROVAL_TIMEOUT,
} from '../../../../src/host/agent/unattendedApprovalTerminal';

const ROLE_ID = 'reading-club-digest';
const TODAY = new Date().toISOString().slice(0, 10);

function primeSession(sessionId: string, assistantContent: string): void {
  mockSessionManager.createSession.mockResolvedValue({ id: sessionId, workingDirectory: undefined });
  mockSessionManager.getSession.mockResolvedValue({
    id: sessionId,
    messages: [
      { id: 'm1', role: 'user', content: 'wake prompt', timestamp: 1 },
      { id: 'm2', role: 'assistant', content: assistantContent, timestamp: 2 },
    ],
  });
}

describe('wakeRole after unattended approval denial (N-FIX-FIX-ROLE-WAKE-MEMORYWRITE-APPROVAL-HANG-FU1)', () => {
  beforeEach(async () => {
    mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'role-wake-denial-'));
    await ensureRoleAssetDirs(ROLE_ID);
    await appendRoleHistory(ROLE_ID, {
      date: TODAY,
      artifactLabel: '读书会纪要',
      artifactRef: '/tmp/notes.md',
      summary: '已完成上次纪要汇总',
    });
    await writeScopedMemory(
      { scope: 'role', roleId: ROLE_ID },
      {
        filename: 'reading-notes-todo-handling.md',
        name: 'Reading notes handling',
        description: 'Handling rules for reading notes',
        content: 'Summarize notes cleanly.',
      },
    );
    mockSettings.value = { roleAssets: { proactivity: { defaultLevel: 'daily' } } };
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
  });

  it('(a) denial recorded + report output with todo memory filename -> no goal run, decision stays report, suppression logged', async () => {
    const sessionId = 'wake-denial-report-1';
    primeSession(sessionId, '审批超时，未能写入外部摘要文件。<decision>report</decision>');
    mockOrchestrator.sendMessage.mockImplementation(async () => {
      noteUnattendedApprovalDenial(sessionId, {
        approvalId: 'req-write-1',
        tool: 'Write',
        argsPreview: '/tmp/outside-workspace/summary.md',
        requestedAt: Date.now() - 1_800_000,
        code: UNATTENDED_APPROVAL_TIMEOUT,
      });
    });

    const result = await wakeRole(ROLE_ID, 'cadence');

    expect(result.status).toBe('completed');
    expect(result.decision).toBe('report');
    expect(result.advanceGoalStatus).toBeUndefined();
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    const infoMessages = mockLogger.info.mock.calls.map((call) => String(call[0]));
    expect(infoMessages).toContain('Wake advance suppressed after unattended approval denial');
    expect(infoMessages).not.toContain('Advance → goal run');
    expect(infoMessages).not.toContain('Wake decision inferred as advance from verifiable next-step signals');
    // Denial map entry was drained cleanly.
    expect(takeUnattendedApprovalDenials(sessionId)).toEqual([]);
  });

  it('(b) denial recorded + explicit <goal> proposal -> no goal run launched', async () => {
    const sessionId = 'wake-denial-explicit-goal-2';
    primeSession(
      sessionId,
      '需要继续写入外部摘要。\n<goal>重新尝试写入 summary.md</goal>\n<decision>advance</decision>',
    );
    mockOrchestrator.sendMessage.mockImplementation(async () => {
      noteUnattendedApprovalDenial(sessionId, {
        approvalId: 'req-write-2',
        tool: 'Write',
        argsPreview: '/tmp/outside-workspace/summary.md',
        requestedAt: Date.now() - 1_800_000,
        code: UNATTENDED_APPROVAL_TIMEOUT,
      });
    });

    const result = await wakeRole(ROLE_ID, 'cadence');

    expect(result.status).toBe('completed');
    expect(result.decision).toBe('advance');
    expect(result.advanceGoalStatus).toBeUndefined();
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(1);
    const infoMessages = mockLogger.info.mock.calls.map((call) => String(call[0]));
    expect(infoMessages).toContain('Wake advance suppressed after unattended approval denial');
    expect(infoMessages).not.toContain('Advance → goal run');
  });

  it('(c) no denial + existing advance inputs -> goal run still launched', async () => {
    const sessionId = 'wake-no-denial-advance-3';
    primeSession(
      sessionId,
      '需要补齐摘要文件。\n<goal>补齐并核对摘要文件</goal>\n<decision>advance</decision>',
    );
    mockOrchestrator.sendMessage.mockResolvedValue(undefined);
    mockSessionEvents.getEventsByType.mockImplementation((_sid: string, eventType: string) =>
      eventType === 'goal_complete' ? [{ eventData: { status: 'met' } }] : [],
    );

    const result = await wakeRole(ROLE_ID, 'cadence');

    expect(result.status).toBe('completed');
    expect(result.decision).toBe('advance');
    expect(result.advanceGoalStatus).toBe('met');
    expect(mockOrchestrator.sendMessage).toHaveBeenCalledTimes(2);
    const secondCallOptions = mockOrchestrator.sendMessage.mock.calls[1]?.[2] as { goal?: { goal?: string } } | undefined;
    expect(secondCallOptions?.goal?.goal).toBe('补齐并核对摘要文件');
    const infoMessages = mockLogger.info.mock.calls.map((call) => String(call[0]));
    expect(infoMessages).toContain('Advance → goal run');
    expect(infoMessages).not.toContain('Wake advance suppressed after unattended approval denial');
  });
});
