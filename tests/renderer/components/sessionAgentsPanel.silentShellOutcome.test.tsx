// @vitest-environment jsdom
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskNotification } from '../../../src/shared/contract/backgroundTask';
import type { ToolContext } from '../../../src/host/protocol/tools';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';

type DomainHandler = (_event: unknown, request: IPCRequest) => Promise<IPCResponse>;

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: zh, language: 'zh' }),
}));

const appState = {
  language: 'zh' as const,
  setWorkbenchCollapsed: vi.fn(),
  activeAgentId: null as string | null,
  pendingPermissionRequest: null as { resolved?: boolean; agentId?: string; runId?: string } | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, Array<{ resolved?: boolean; agentId?: string; runId?: string }>>,
};

vi.mock('../../../src/renderer/stores/appStore', () => {
  const useAppStore = (selector: (state: typeof appState) => unknown) => selector(appState);
  useAppStore.getState = () => appState;
  return { useAppStore };
});

import { zh } from '../../../src/renderer/i18n/zh';
import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useVoiceCallStore } from '../../../src/renderer/stores/voiceCallStore';
import { useBackgroundTaskSync } from '../../../src/renderer/hooks/useBackgroundTaskSync';
import { useToastStore, type Toast } from '../../../src/renderer/hooks/useToast';
import { getConfigService } from '../../../src/host/services/core/configService';
import { registerBackgroundTaskLedgerHandlers } from '../../../src/host/ipc/backgroundTaskLedger.ipc';
import { bashModule } from '../../../src/host/tools/modules/shell/bash';
import {
  cleanupCompletedTasks,
  getBackgroundTask,
  killBackgroundTask,
} from '../../../src/host/tools/shell/backgroundTasks';
import {
  resetBackgroundTaskEventAdaptersForTest,
} from '../../../src/host/task/backgroundTaskSnapshotAdapters';
import {
  getBackgroundTaskLedger,
  resetBackgroundTaskLedgerForTest,
} from '../../../src/host/task/backgroundTaskLedger';

function installBridge() {
  const handlers = new Map<string, DomainHandler>();
  registerBackgroundTaskLedgerHandlers({
    handle: (channel: string, handler: DomainHandler) => handlers.set(channel, handler),
  } as never);
  const drains: IPCResponse[] = [];
  const actions: string[] = [];
  const listeners = new Set<(event: unknown) => void>();
  vi.stubGlobal('domainAPI', {
    async invoke(channel: string, action: string, payload: unknown) {
      if (channel !== IPC_DOMAINS.BACKGROUND_TASKS) return { success: true, data: null };
      const handler = handlers.get(channel);
      if (!handler) throw new Error('Missing background task handler');
      actions.push(action);
      const response = await handler({}, { action, payload });
      if (action === 'drainNotifications') drains.push(response);
      return response;
    },
  });
  vi.stubGlobal('codeAgentAPI', {
    invoke: async () => [],
    on(channel: string, listener: (event: unknown) => void) {
      if (channel === 'agent:event') listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return {
    actions, drains,
    invalidate(taskId: string) {
      for (const listener of listeners) listener({ type: 'background_task_ledger_changed', data: { taskId } });
    },
  };
}

describe('SessionAgentsPanel background copy outcomes', () => {
  let workspace: string;
  let startedId: string | undefined;
  const seen = new Map<string, Toast>();
  let unsubscribe: () => void;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'shell-outcome-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(workspace, 'data'));
    const config = getConfigService();
    const settings = config.getSettings();
    vi.spyOn(config, 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language: 'zh' } });
    resetBackgroundTaskEventAdaptersForTest();
    resetBackgroundTaskLedgerForTest();
    useBackgroundTaskStore.setState(useBackgroundTaskStore.getInitialState());
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
    useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
    useComposerStore.setState({ selectedTeamRecipeId: null, standbyExcludedMemberKeys: [] });
    useMemberViewStore.setState({ viewingMemberId: null });
    useVoiceCallStore.getState().reset();
    useSwarmStore.setState(useSwarmStore.getInitialState());
    unsubscribe = useToastStore.subscribe(({ toasts }) => {
      for (const toast of toasts) seen.set(toast.id, toast);
    });
  });

  afterEach(async () => {
    cleanup();
    unsubscribe();
    for (const id of seen.keys()) useToastStore.getState().removeToast(id);
    seen.clear();
    if (startedId && getBackgroundTask(startedId)?.status === 'running') await killBackgroundTask(startedId);
    startedId = undefined;
    cleanupCompletedTasks();
    resetBackgroundTaskEventAdaptersForTest();
    resetBackgroundTaskLedgerForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  it.each([
    { status: 'completed', command: 'mkdir -p archive && cp notes.txt archive/' },
    { status: 'failed', command: 'cp missing-report.txt archive/' },
  ])('$command → $status', async ({ status, command }) => {
    const success = status === 'completed';
    const sessionId = `copy-${status}`;
    useSessionStore.setState({ sessions: [], currentSessionId: sessionId });
    const bridge = installBridge();
    const source = path.join(workspace, 'notes.txt');
    if (success) await writeFile(source, '归档笔记\nLine two – café\n');
    else await mkdir(path.join(workspace, 'archive'));

    const context: ToolContext = {
      sessionId, workingDir: workspace, currentToolCallId: `tool-${sessionId}`,
      abortSignal: new AbortController().signal, policyEnforcer: null, emit: vi.fn(),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    };
    const handler = await bashModule.createHandler();
    const input = { command, run_in_background: true, ...(success ? { description: '归档笔记' } : {}) };
    const result = await handler.execute(input, context, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    const taskId = result.meta?.taskId;
    if (typeof taskId !== 'string' || !taskId) throw new Error('Missing background task id');
    startedId = taskId;
    expect(result.meta?.background).toBe(true);
    const task = getBackgroundTask(taskId);
    if (!task) throw new Error('Missing shell task');
    await vi.waitFor(() => expect(task.status).toBe(status), { timeout: 5000 });
    if (task.outputStream) await finished(task.outputStream);
    const output = task.output.join('');
    const log = await readFile(task.outputFile);
    if (success) {
      expect(await readFile(path.join(workspace, 'archive', 'notes.txt'))).toEqual(await readFile(source));
      expect(output).toBe('');
      expect(log.length).toBe(0);
      expect(task.exitCode).toBe(0);
    } else {
      expect(task.exitCode).toBeGreaterThan(0);
      expect(output).toMatch(/\[stderr\] cp:.*missing-report\.txt/);
    }

    const ledger = getBackgroundTaskLedger();
    const rowId = `shell:${taskId}`;
    const row = ledger.getTask(rowId);
    expect(row?.status).toBe(status);
    expect(row).toMatchObject({ id: rowId, sessionId });
    if (success) expect(row?.failure).toBeUndefined();

    renderHook(() => useBackgroundTaskSync({ pollInterval: 0 }));
    await waitFor(() => expect(bridge.drains).toHaveLength(1));
    const [first] = bridge.drains;
    expect(first).toMatchObject({ success: true, data: [{
      id: `${rowId}:terminal:${status}`, taskId: rowId, sessionId,
      type: success ? 'task_completed' : 'task_failed',
      title: success ? '后台任务完成' : '后台任务失败',
    }] });
    expect(ledger.drainNotifications(sessionId)).toEqual([]);
    const notices = first.data as TaskNotification[];
    const types = () => Array.from(seen.values(), toast => toast.type);
    expect(types()).toEqual([success ? 'success' : 'error']);
    const [toast] = Array.from(seen.values());
    if (success) {
      expect(notices[0].message).not.toContain('退出码 0');
      expect(toast.message).not.toMatch(/退出码|exit code|mkdir|cp notes|\.log/i);
      expect(toast.message).not.toContain(task.outputFile);
    }

    render(<SessionAgentsPanel />);
    const badge = await screen.findByTestId(`agents-panel-status-${rowId}`);
    expect(badge.classList.contains('text-badge-danger')).toBe(!success);
    if (success) {
      expect(badge.textContent).toBe('完成');
      expect(screen.queryAllByText(/失败/)).toHaveLength(0);
    } else {
      expect(badge.textContent).toMatch(/^失败/);
    }

    act(() => bridge.invalidate(rowId));
    await waitFor(() => expect(bridge.drains).toHaveLength(2));
    expect(bridge.actions).toEqual(['listTasks', 'drainNotifications', 'listTasks', 'drainNotifications']);
    expect(bridge.drains[1]).toMatchObject({ success: true, data: [] });
    expect(types()).toEqual([success ? 'success' : 'error']);
    process.stdout.write(JSON.stringify({
      sessionId, input, background: result.meta?.background, taskId, exit: task.exitCode,
      output, logBytes: log.length, row: row?.status, panel: badge.textContent,
      danger: badge.classList.contains('text-badge-danger'), noticeId: notices[0].id,
      title: notices[0].title, drains: bridge.drains.map(d => (d.data as unknown[]).length),
      task_completed: notices.filter(n => n.type === 'task_completed').length,
      task_failed: notices.filter(n => n.type === 'task_failed').length,
      success: types().filter(t => t === 'success').length, error: types().filter(t => t === 'error').length,
      toastId: toast.id, toast: toast.message,
    }) + '\n');
  });
});
