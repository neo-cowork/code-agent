// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import type { CronJobExecution } from '../../../src/shared/contract/cron';
import { Sidebar } from '../../../src/renderer/components/Sidebar';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { resetSessionListLoadState } from '../../../src/renderer/stores/sessionListPagination';

const events = vi.hoisted(() => new EventTarget());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: vi.fn(),
    invokeDomain: vi.fn(async () => []),
    on(channel: string, callback: (data: unknown) => void) {
      const listener = (event: Event) => callback((event as CustomEvent).detail);
      events.addEventListener(channel, listener);
      return () => events.removeEventListener(channel, listener);
    },
  },
}));

const originalDomain = window.domainAPI;
afterEach(() => {
  cleanup();
  window.domainAPI = originalDomain;
  vi.useRealTimers();
});

it.each([11, 60])('shows the saved completion after %i s of delivery without changing sessions', async (seconds) => {
  vi.useFakeTimers();
  useCronStore.setState(useCronStore.getInitialState());
  useSessionStore.setState(useSessionStore.getInitialState());
  resetSessionListLoadState();
  const session = {
    id: 'morning', title: '[Schedule] Morning notes', type: 'schedule', status: 'completed',
    createdAt: 1, updatedAt: Date.now(), messageCount: 3, turnCount: 1,
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    origin: { kind: 'cron', id: 'job' }, sourceRunId: 'exec', readOnly: true,
  };
  let row: CronJobExecution = {
    id: 'exec', jobId: 'job', sessionId: session.id, scheduledAt: 1, retryAttempt: 0,
    status: seconds === 11 ? 'running' : 'pending',
  };
  const lookup = vi.fn(() => ({ [session.id]: row }));
  const invoke = vi.fn();
  invoke.mockImplementation(async (domain: string, action: string) => {
    if (domain === IPC_DOMAINS.SESSION && action === 'create') {
      return { success: true, data: {
        id: 'blank', type: 'chat', title: 'New chat', modelConfig: session.modelConfig, createdAt: 1, updatedAt: 1,
      } };
    }
    if (domain === IPC_DOMAINS.SESSION && action === 'list') return { success: true, data: [session] };
    if (domain === IPC_DOMAINS.CRON && action === 'getExecutionsForSessions') return { success: true, data: lookup() };
    return { success: true, data: [] };
  });
  window.domainAPI = { ...originalDomain, invoke };
  render(<Sidebar />);
  await act(async () => { await useSessionStore.getState().loadSessions(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
  const badge = () => screen.getByTestId('sidebar-session-morning').querySelector('[data-testid="sidebar-cron-run-completed"]');
  expect(badge()).toBeNull();
  expect(lookup).toHaveBeenCalledTimes(6);
  row = { ...row, status: 'completed', completedAt: Date.now() };
  await act(async () => {
    events.dispatchEvent(new CustomEvent(IPC_CHANNELS.CRON_EXECUTION_SETTLED, {
      detail: { sessionId: session.id, executionId: row.id, status: row.status },
    }));
  });
  expect(useCronStore.getState().executionsBySessionId[session.id]).toEqual(row);
  expect(badge()).toBeTruthy();
  expect(lookup).toHaveBeenCalledTimes(7);
});
