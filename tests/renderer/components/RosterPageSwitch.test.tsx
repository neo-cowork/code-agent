// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { RosterPage } from '../../../src/renderer/components/features/expert/RosterPage';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useRoleLabelsStore } from '../../../src/renderer/stores/roleLabelsStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState(useSessionStore.getInitialState());
  useTaskStore.setState(useTaskStore.getInitialState());
  useRoleLabelsStore.setState(useRoleLabelsStore.getInitialState());
  useAppStore.setState(useAppStore.getInitialState());
});

it.each(['project', null])('routes A → B → A from %s and isolates B failure from the running A', async (start) => {
  const roles = ['alpha', 'beta'].map(roleId => ({
    roleId, source: 'user', description: roleId, memoryCount: 0, lastWork: null,
  }));
  const active = new Set<string>();
  const session = (id: string) => ({
    id, title: id, status: active.has(id) ? 'running' as const : 'idle' as const, modelConfig: useAppStore.getState().modelConfig,
    createdAt: 1, updatedAt: 1, messageCount: 0, turnCount: 0,
    projectId: start ?? undefined, workingDirectory: start ? '/workspace/project' : undefined,
  });
  useSessionStore.setState({ currentSessionId: start, sessions: start ? [session(start)] : [] });
  const invoke = vi.fn(async (domain, action, payload) => {
    if (domain === IPC_DOMAINS.ROLES && action === 'list') return { success: true, data: roles };
    if (action === 'resolveExpertHome') {
      return { success: true, data: { kind: 'home', sessionId: 'home-' + payload.roleId } };
    }
    if (action === 'load') return { success: true, data: session(payload.sessionId) };
    return { success: true, data: [] };
  });
  vi.stubGlobal('domainAPI', { invoke });
  vi.stubGlobal('codeAgentDomainAPI', { invoke });
  render(<RosterPage onNewChat={() => {}} />);
  async function open(roleId: string, workspaceSessionId?: string) {
    const row = await screen.findByTestId('roster-page-' + roleId);
    invoke.mockClear();
    await act(async () => { fireEvent.click(row); });
    const requests = invoke.mock.calls.filter(([, action]) => action === 'resolveExpertHome');
    expect(requests).toHaveLength(1);
    expect(requests[0][0]).toBe(IPC_DOMAINS.SESSION);
    expect(requests[0][2].roleId).toBe(roleId);
    expect(requests[0][2].workspaceSessionId).toBe(workspaceSessionId);
    const id = 'home-' + roleId;
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'load', { sessionId: id });
    expect(useSessionStore.getState().currentSessionId).toBe(id);
    return id;
  }

  const a = await open('alpha', start ?? undefined);
  active.add(a);
  const running = { status: 'running' as const };
  act(() => {
    useSessionStore.getState().updateSessionRuntime({
      sessionId: a, status: 'running', activeAgentCount: 1, contextHealth: null,
    });
    useTaskStore.getState().updateSessionState(a, running);
  });
  const runtime = useSessionStore.getState().sessionRuntimes.get(a);
  function assertRunning() {
    expect(useSessionStore.getState().runningSessionIds.has(a)).toBe(true);
    expect(useSessionStore.getState().sessionRuntimes.get(a)).toEqual(runtime);
    expect(useTaskStore.getState().sessionStates[a]).toEqual(running);
  }
  const b = await open('beta', a);
  assertRunning();
  act(() => useTaskStore.getState().updateSessionState(b, { status: 'error', error: 'missing file' }));
  expect(useTaskStore.getState().sessionStates[b].status).toBe('error');
  assertRunning();
  expect(await open('alpha', b)).toBe(a);
  assertRunning();
});
