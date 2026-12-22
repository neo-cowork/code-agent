// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '@shared/constants';
import { CronRunSessionStatusBar } from '../../../src/renderer/components/features/chat/CronRunSessionStatusBar';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const mocks = vi.hoisted(() => ({
  listJobs: vi.fn(), getRoleWakeRun: vi.fn(), getExecutions: vi.fn(), error: vi.fn(),
}));
vi.mock('../../../src/renderer/services/cronClient', () => ({ cronClient: mocks }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: mocks.error } }));
vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    getRoleWakeRun: mocks.getRoleWakeRun,
    listParkedApprovals: async () => [],
    listResolvedParkedApprovals: async () => [],
  },
}));

const job = { id: 'daily', enabled: true, action: { type: 'role-wake', roleId: 'books' } };
const triggerJob = vi.fn();
const switchSession = vi.fn().mockResolvedValue(undefined);
const history = vi.fn();
function session(id: string, createdAt: number, roleId = 'books', name = 'role-cadence'): SessionWithMeta {
  return {
    id,
    title: id,
    createdAt,
    updatedAt: createdAt,
    messageCount: 0,
    turnCount: 0,
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    origin: { kind: 'cron', id: 'plain', name, metadata: { roleId } },
  };
}

afterEach(cleanup);

describe.each([
  { language: 'zh', retry: '让专家重新做', skipped: '专家这次没有重新开始，可以在运行记录里看原因', link: '运行记录', error: '没能让专家重新开始，请稍后再试' },
  { language: 'en', retry: 'Have the expert redo it', skipped: "The expert didn't restart this time — see Run history for why", link: 'Run history', error: 'Could not restart the expert — try again later' },
] as const)('$language wake retry', ({ language, retry, skipped, link, error }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ language, openCronCenterJobDetail: history });
    useCronStore.setState({ triggerJob });
    useSessionStore.setState({
      sessions: [session('old', 1)], currentSessionId: 'old', switchSession,
      loadSessions: vi.fn().mockResolvedValue(undefined),
    });
    mocks.listJobs.mockResolvedValue([{ ...job, id: 'other', action: { ...job.action, roleId: 'other' } }, job]);
    triggerJob.mockResolvedValue(null);
  });

  function show(trigger = 'cadence') {
    mocks.getRoleWakeRun.mockResolvedValue({
      approvalTimedOut: false,
      run: { status: 'failed', config: { interruptedByRestart: true, roleId: 'books', trigger } },
    });
    render(<CronRunSessionStatusBar sessionId="old" />);
  }

  it('shows the enabled schedule and switches while the new wake is still parked', async () => {
    let finish!: () => void;
    triggerJob.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    show();
    const button = await screen.findByRole('button', { name: retry });
    fireEvent.click(button);
    await waitFor(() => expect(triggerJob).toHaveBeenCalledWith('daily'));
    expect(button.hasAttribute('disabled')).toBe(true);
    const now = Date.now();
    act(() => useSessionStore.setState({ sessions: [
      session('old', 1), session('earlier', 2), session('other', now, 'other'),
      session('wrong-origin', now, 'books', 'plain'), session('new', now),
    ] }));
    expect(switchSession).toHaveBeenCalledExactlyOnceWith('new');
    await act(async () => finish());
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(screen.queryByText(skipped)).toBeNull();
  });

  it('offers Run history after the trigger settles without a session', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: retry }));
    await screen.findByText(skipped);
    fireEvent.click(screen.getByRole('button', { name: link }));
    expect(history).toHaveBeenCalledWith('daily');
    expect(switchSession).not.toHaveBeenCalled();
  });

  it('reports a rejected trigger and allows retry', async () => {
    triggerJob.mockRejectedValueOnce(new Error('offline'));
    show();
    const button = await screen.findByRole('button', { name: retry });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(error));
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it.each(['event', 'disabled', 'missing', 'plain interrupted'])('hides retry for %s', async (kind) => {
    if (kind === 'disabled') mocks.listJobs.mockResolvedValue([{ ...job, enabled: false }]);
    if (kind === 'missing') mocks.listJobs.mockResolvedValue([]);
    if (kind === 'plain interrupted') {
      useSessionStore.setState({ sessions: [session('old', 1, 'books', 'normal')] });
      mocks.getExecutions.mockResolvedValue([{ sessionId: 'old', status: 'interrupted' }]);
    }
    await act(async () => show(kind === 'event' ? 'event' : 'cadence'));
    expect(screen.getByTestId('cron-run-status').dataset.state).toBe('interrupted');
    expect(screen.queryByRole('button', { name: retry })).toBeNull();
  });
});
