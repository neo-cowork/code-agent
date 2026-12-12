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
  vi.restoreAllMocks();
  useCloudQueueStore.getState().replace([]);
});

it.each([
  ['zh', '云端排队中（第 3 位），轮到会自动开始', '排队中 · 第 3 位'],
  ['en', 'Queued in the cloud (position 3) — starts automatically when its turn comes', 'Queued · #3'],
] as const)('shows and removes cloud position in tray and sidebar (%s)', async (language, tray, label) => {
  useAppStore.setState({ language });
  vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue([]);
  const { replace } = useCloudQueueStore.getState();
  const row = { sessionId: 'weekly', runId: 'private-run', trigger: 'delegate', queuePosition: 3, ahead: 2 };
  const { container } = render(<>
    <QueuedInputTray sessionId="weekly" revision={0} editingId={null} onEdit={vi.fn()} />
    <SidebarSessionItem
      session={{ id: 'weekly', title: 'Weekly', status: 'idle', createdAt: 1, updatedAt: 1, messageCount: 1, turnCount: 1 } as React.ComponentProps<typeof SidebarSessionItem>['session']}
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
