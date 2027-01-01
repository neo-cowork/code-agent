// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { registerNotificationHandlers } from '../../../src/host/ipc/notification.ipc';
import { handlers, ipcHost, onRendererPush } from '../../../src/host/platform';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { cronCenterEn } from '../../../src/renderer/i18n/cronCenter';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { DEFAULT_MODELS, DEFAULT_PROVIDER, NEEDS_INPUT_NATIVE_FALLBACK } from '../../../src/shared/constants';
import { IPC_CHANNELS, IPC_DOMAINS, type NotificationShowEvent } from '../../../src/shared/ipc';

vi.unmock('better-sqlite3');
vi.unmock('electron'); // Undo setup.ts's platform alias mock. Use the host bus and handler registry.

const notificationInfo = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: (name: string) => ({
      info: name === 'NotificationIPC' ? notificationInfo : vi.fn(),
      debug: vi.fn(), warn: vi.fn(), error: vi.fn(),
    }),
  };
});

const session = {
  id: 'exhibition', title: 'Exhibition', workingDirectory: '/workspace',
  createdAt: 1, updatedAt: 1, messageCount: 1, turnCount: 1,
  modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODELS.chat },
};
let repo: PendingApprovalRepository;
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getPendingApprovalRepo: () => repo,
    getSession: (id: string) => id === session.id ? session : null,
    getRecentMessages: () => [],
  }),
}));

function connectRenderer() {
  registerNotificationHandlers();
  const events: NotificationShowEvent[] = [];
  vi.stubGlobal('codeAgentAPI', {
    on: (channel: string, callback: (data: unknown) => void) => onRendererPush((name, data) => {
      if (name !== channel) return;
      if (name === IPC_CHANNELS.NOTIFICATION_SHOW) events.push(data as NotificationShowEvent);
      callback(data);
    }),
  });
  vi.stubGlobal('domainAPI', {
    invoke: async (domain: string, action: string, payload: unknown) =>
      handlers.get(domain)!(null, { action, payload }),
  });

  const callbacks = new Map<number, (event: unknown) => void>();
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'post_system_notification' || command === 'retract_system_notification') {
      return { backend: 'unc', ok: true };
    }
    if (command === 'plugin:event|listen') return 1;
    if (command === 'plugin:event|unlisten' || command === 'plugin:notification|register_listener'
      || command === 'plugin:notification|remove_listener') return;
    throw new Error(`Unexpected native command ${command}: ${JSON.stringify(args)}`);
  });
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke,
    transformCallback(callback: (event: unknown) => void) {
      const id = callbacks.size + 1;
      callbacks.set(id, callback);
      return id;
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: vi.fn() });
  const calls = (name: string) => invoke.mock.calls.filter(([command]) => command === name);
  const clickListener = () => calls('plugin:event|listen').find(([, args]) => args?.event === 'notification-clicked');
  return {
    events, calls, clickListener,
    click(id: string) {
      const handler = clickListener()![1]!.handler as number;
      callbacks.get(handler)!({ payload: { id } });
    },
  };
}

const initialApp = useAppStore.getState();
const initialSessions = useSessionStore.getState();
afterEach(() => {
  cleanup();
  useAppStore.setState(initialApp, true);
  useSessionStore.setState(initialSessions, true);
  ipcHost.removeHandler(IPC_DOMAINS.NOTIFICATION);
  notificationService.clearRecentNotifications();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('keeps the folded banner clickable through three parked decisions and withdraws it on the fourth', async () => {
  vi.useFakeTimers();
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '');
  notificationService.clearRecentNotifications();
  useAppStore.setState({ language: 'en' });
  useSessionStore.setState({ currentSessionId: null, sessions: [session] });
  const shell = connectRenderer();
  const openSession = vi.fn();
  renderHook(() => useCronOsNotification(cronCenterEn.cronCenter, openSession));
  await vi.waitFor(() => expect(shell.clickListener()).toBeDefined());

  const db = new Database(':memory:');
  applySchema(db, createLogger('schema'));
  repo = new PendingApprovalRepository(db);
  const island = new OrchestratorPermissionIsland({
    getSettings: () => DEFAULT_SETTINGS,
    getExecutionTopology: () => 'main',
    isDevModeAutoApproveEnabled: () => false,
    isDetachedRun: () => true,
    hasApprovalUi: () => false,
    injectedPendingApprovalRepo: repo,
    onEvent: () => {},
  });
  // Run the real Darwin-only Notification.isSupported check on Linux CI too.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    if (process.platform !== 'darwin') Object.defineProperty(process, 'platform', { value: 'darwin' });
    const requests = ['venue', 'posters', 'artists', 'tickets'].map(dir => island.requestPermission({
      sessionId: session.id, tool: 'Write', type: 'file_write', reason: 'Outside workspace',
      details: { path: `/exhibition/${dir}/notes.txt` },
    }));
    const ids = island.listPendingRequests().map(request => request.id);
    expect(new Set(ids).size).toBe(4);
    const rows = () => db.prepare('SELECT id, status FROM pending_approvals ORDER BY rowid').all();
    const expected = ids.map(id => ({ id, status: 'pending' }));
    expect(rows()).toEqual(expected);
    expect(shell.events.map(event => event.dedupeKey)).toEqual(ids);
    const foldId = shell.events[0].id;
    expect(foldId).toBeTruthy();
    expect(shell.calls('post_system_notification')).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS); });
    const posts = () => shell.calls('post_system_notification');
    await vi.waitFor(() => expect(posts()).toEqual([
      ['post_system_notification', {
        id: foldId, sessionId: session.id, title: '4 approvals needed', body: 'Needs your approval: Write file and 3 more',
      }],
    ]));
    console.info('Native post', JSON.stringify(posts()));

    for (const [index, position] of [2, 0, 1, 3].entries()) {
      const step = index + 1;
      const id = ids[position];
      expect(island.handlePermissionResponse(id, 'allow')).toBe('delivered');
      await expect(requests[position]).resolves.toMatchObject({ approved: true });
      await vi.advanceTimersByTimeAsync(0);
      expected[position].status = 'approved';
      const snapshot = rows();
      console.info('pending_approvals', step, JSON.stringify(snapshot));
      expect(snapshot).toEqual(expected);

      const reports = notificationInfo.mock.calls
        .filter(([message, data]) => message === 'Client OS notification delivery' && data.report.reason === 'retract')
        .map(([, data]) => data.report);
      expect(reports, `step ${step} retract reports`).toHaveLength(step);
      const report = reports[index];
      console.info('Client OS notification delivery', step, JSON.stringify(report));
      expect(report.dedupeKey).toBe(id);
      expect(report).not.toHaveProperty('retractIdNotFound');
      const retracts = shell.calls('retract_system_notification');
      if (step < 4) {
        expect(report, `step ${step}`).toMatchObject({ retractFolded: true });
        expect(report).not.toHaveProperty('retractedIds');
        expect(retracts).toHaveLength(0);
        if (step === 3) {
          expect(openSession).not.toHaveBeenCalled();
          await act(async () => { shell.click(foldId); });
          expect(openSession).toHaveBeenCalledExactlyOnceWith(session.id);
          console.info('notification-clicked', foldId, JSON.stringify(openSession.mock.calls));
          expect(shell.calls('retract_system_notification')).toHaveLength(0);
        }
      } else {
        expect(report.retractedIds).toEqual([foldId]);
        expect(report).not.toHaveProperty('retractFolded');
        expect(retracts).toEqual([['retract_system_notification', { id: foldId }]]);
        console.info('Native retract', JSON.stringify(retracts));
      }
    }
    // Policy A: live 4→3→2→1 same-ID banner updates, then retract on 0.
    expect(posts().map(([, args]) => ({ id: args?.id, title: args?.title }))).toEqual([
      { id: foldId, title: '4 approvals needed' },
      { id: foldId, title: '3 approvals needed' },
      { id: foldId, title: '2 approvals needed' },
      { id: foldId, title: expect.any(String) },
    ]);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    island.drainPendingPermissions();
    db.close();
  }
});
