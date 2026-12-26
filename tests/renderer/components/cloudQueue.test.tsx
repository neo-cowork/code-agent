// @vitest-environment jsdom
import { createSSEEventDelivery } from '../../../src/renderer/api/sseEventDelivery';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SidebarSessionItem } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { QueuedInputTray } from '../../../src/renderer/components/features/chat/ChatInput/QueuedInputTray';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCloudQueueStore } from '../../../src/renderer/stores/cloudQueueStore';
import ipcService from '../../../src/renderer/services/ipcService';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useCloudQueueStore.getState().replace([]);
});

function renderQueueSurfaces(sessionId = 'weekly') {
  return render(<>
    <QueuedInputTray sessionId={sessionId} revision={0} editingId={null} onEdit={vi.fn()} />
    <SidebarSessionItem
      session={{ id: sessionId, title: 'Weekly', status: 'idle', createdAt: 1, updatedAt: 1, messageCount: 1, turnCount: 1 } as React.ComponentProps<typeof SidebarSessionItem>['session']}
      unreadSessionIds={new Set()}
      automationSummariesBySessionId={{}}
      currentSessionId={null}
      selectedSessionIds={new Set()}
      pinnedSessionIds={new Set()}
      renamingId={null}
      sessionRuntimes={new Map()}
      backgroundSessionMap={new Map()}
      sessionStates={{}}
      hasNeedsInputForSession={() => false}
      searchQuery=""
      messageSearchHitsBySessionId={{}}
      replayEvidenceBySessionId={new Map()}
      reviewItemsBySessionId={{}}
      trajectoryQualityBySessionId={{}}
      multiSelectMode={false}
      hoveredSession={null}
      renameValue=""
      renameInputRef={React.createRef<HTMLInputElement>()}
      setHoveredSession={vi.fn()}
      setRenameValue={vi.fn()}
      handleSelectSession={vi.fn()}
      handleContextMenu={vi.fn()}
      handleRenameSubmit={vi.fn()}
      handleRenameKeyDown={vi.fn()}
      handleDoubleClick={vi.fn()}
      handleOpenReplayEvidence={vi.fn()}
      handleSelectMessageSearchHit={vi.fn()}
      handleArchiveSession={vi.fn()}
    />
  </>);
}

it.each([
  ['zh', '云端排队中（第 3 位），轮到会自动开始', '排队中 · 第 3 位'],
  ['en', 'Queued in the cloud (position 3) — starts automatically when its turn comes', 'Queued · #3'],
] as const)('shows and removes cloud position in tray and sidebar (%s)', async (language, tray, label) => {
  useAppStore.setState({ language });
  vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue([]);
  const { replace } = useCloudQueueStore.getState();
  const row = { sessionId: 'weekly', runId: 'private-run', trigger: 'delegate', queuePosition: 3, ahead: 2 };
  const { container } = renderQueueSurfaces();
  const channel = IPC_CHANNELS.CLOUD_QUEUE_CHANGED;
  const receive = vi.fn(replace);
  const stream = createSSEEventDelivery(new Map([[channel, new Set([(...args: unknown[]) => {
    if (Array.isArray(args[0])) receive(args[0]);
  }])]]));
  await act(async () => stream.dispatch(channel, [row, { ...row, queuePosition: 4, ahead: 3 }]));
  expect(screen.getByTestId('cloud-queue-position').textContent).toBe(tray);
  expect(screen.getByTestId('sidebar-session-cloud-queue').textContent).toBe(label);
  expect(container.textContent).not.toMatch(/private-run|delegate|ledger/);
  act(() => stream.dispatch(channel, []));
  expect(receive).toHaveBeenLastCalledWith([]);
  expect(screen.queryByTestId('cloud-queue-position')).toBeNull();
  expect(screen.queryByTestId('sidebar-session-cloud-queue')).toBeNull();
});

it.each([
  [
    'zh',
    '云端排队中：排第 1 位，预计 14:32 开始',
    '排第 1 位，预计 14:32 开始',
    '云端排队中（第 1 位），轮到会自动开始',
    '排队中 · 第 1 位',
  ],
  [
    'en',
    'Queued in the cloud: #1 in line, expected to start around 14:32',
    '#1 in line · starts ~14:32',
    'Queued in the cloud (position 1) — starts automatically when its turn comes',
    'Queued · #1',
  ],
] as const)('shows expected start HH:MM on both surfaces and falls back automatically when expired (%s)', async (
  language,
  trayWithEta,
  sidebarWithEta,
  trayFallback,
  sidebarFallback,
) => {
  vi.useFakeTimers();
  const now = new Date(2026, 11, 15, 14, 22, 0, 0);
  const eta = new Date(2026, 11, 15, 14, 32, 0, 0).getTime();
  vi.setSystemTime(now);
  useAppStore.setState({ language });
  vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue([]);

  const { container } = renderQueueSurfaces();
  await act(async () => {
    useCloudQueueStore.getState().replace([
      { sessionId: 'weekly', runId: 'r1', queuePosition: 1, ahead: 0, estimatedStartAt: eta },
      { sessionId: 'weekly', runId: 'r2', queuePosition: 2, ahead: 1, estimatedStartAt: eta + 600_000 },
    ]);
  });

  expect(screen.getByTestId('cloud-queue-position').textContent).toBe(trayWithEta);
  expect(screen.getByTestId('sidebar-session-cloud-queue').textContent).toBe(sidebarWithEta);
  expect(container.textContent).not.toMatch(/\{n\}|\{time\}|estimatedStartAt/);

  // Reaching the expected time falls back by itself without another snapshot push
  await act(async () => {
    vi.advanceTimersByTime(10 * 60_000);
  });
  expect(screen.getByTestId('cloud-queue-position').textContent).toBe(trayFallback);
  expect(screen.getByTestId('sidebar-session-cloud-queue').textContent).toBe(sidebarFallback);
});

it.each([
  ['past', new Date(2026, 11, 15, 14, 20, 0, 0).getTime()],
  ['next local day', new Date(2026, 11, 16, 0, 5, 0, 0).getTime()],
] as const)('falls back to position-only copy when estimatedStartAt is %s', async (_label, estimatedStartAt) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 15, 14, 22, 0, 0));
  useAppStore.setState({ language: 'zh' });
  vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue([]);

  renderQueueSurfaces();
  await act(async () => {
    useCloudQueueStore.getState().replace([
      { sessionId: 'weekly', runId: 'r1', queuePosition: 2, ahead: 1, estimatedStartAt },
    ]);
  });

  expect(screen.getByTestId('cloud-queue-position').textContent).toBe('云端排队中（第 2 位），轮到会自动开始');
  expect(screen.getByTestId('sidebar-session-cloud-queue').textContent).toBe('排队中 · 第 2 位');
});
