// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from '../../../src/renderer/stores/appStore';

import { useRightPanelTabsStore } from '../../../src/renderer/stores/rightPanelTabsStore';

describe('appStore workbench per-session', () => {
  beforeEach(() => {
    useAppStore.setState({
      previewTabs: [],
      activePreviewTabId: null,
      workbenchTabs: [],
      activeWorkbenchTab: null,
      workbenchBySession: {},
      workbenchSessionKey: null,
    });
  });

  it.each([false, true])('carries Logs to another chat only when pinned (%s)', (pinned) => {
    useRightPanelTabsStore.getState().setLogsPinned(pinned);
    try {
      const store = useAppStore.getState();
      store.syncWorkbenchForSession('session-a');
      useAppStore.setState({ workbenchTabs: ['logs'], activeWorkbenchTab: 'logs' });

      store.syncWorkbenchForSession('session-b');

      expect(useAppStore.getState()).toMatchObject({
        workbenchTabs: pinned ? ['logs'] : [],
        activeWorkbenchTab: pinned ? 'logs' : null,
      });
    } finally {
      useRightPanelTabsStore.getState().setLogsPinned(false);
    }
  });

  it('snapshots and restores tabs and active view across session switches', () => {
    const store = useAppStore.getState();
    store.syncWorkbenchForSession('session-a');
    store.openWorkbenchTab('overview');
    store.openWorkbenchTab('browser');

    useAppStore.getState().syncWorkbenchForSession('session-b');
    expect(useAppStore.getState()).toMatchObject({
      workbenchTabs: [],
      activeWorkbenchTab: null,
      workbenchSessionKey: 'session-b',
    });

    useAppStore.getState().syncWorkbenchForSession('session-a');
    expect(useAppStore.getState()).toMatchObject({
      workbenchTabs: ['overview', 'browser'],
      activeWorkbenchTab: 'browser',
      workbenchSessionKey: 'session-a',
    });
  });

  it('restores the selected preview ahead of the last tab and clears unrelated selections', () => {
    const store = useAppStore.getState();
    store.syncWorkbenchForSession('A');
    store.openPreview('/tmp/first.md');
    const first = useAppStore.getState().activePreviewTabId;
    expect(first).toBeTruthy();
    store.openPreview('/tmp/last.md');
    const last = useAppStore.getState().activePreviewTabId;
    expect(last).not.toBe(first);
    store.openWorkbenchTab('preview:/tmp/first.md');
    store.syncWorkbenchForSession('B');
    expect(useAppStore.getState().activePreviewTabId).toBeNull();
    store.openPreview('/tmp/other.md');
    store.syncWorkbenchForSession('A');
    expect(useAppStore.getState().activePreviewTabId).toBe(first);
    store.openWorkbenchTab('overview');
    store.syncWorkbenchForSession('B');
    store.syncWorkbenchForSession('A');
    expect(useAppStore.getState()).toMatchObject({
      activeWorkbenchTab: 'overview',
      activePreviewTabId: last,
    });
  });

  it('keeps the artifact source on background refresh and clears it on an unrelated reopen', () => {
    const store = useAppStore.getState();
    const filePath = '/work/weekly-report.md';
    store.openPreview(filePath, { artifactSessionId: 'source-chat' });
    store.openPreview(filePath, { activate: false, artifactSessionId: 'other-chat' });
    expect(useAppStore.getState().previewTabs[0]?.artifactSessionId).toBe('source-chat');
    store.openPreview(filePath);
    expect(useAppStore.getState().previewTabs[0]?.artifactSessionId).toBeUndefined();
  });

  it('filters evicted preview views and falls active back to the first survivor', () => {
    const store = useAppStore.getState();
    store.syncWorkbenchForSession('session-a');
    store.openWorkbenchTab('overview');
    store.openPreview('/tmp/evicted.html');
    store.syncWorkbenchForSession('session-b');

    useAppStore.setState({
      previewTabs: [],
      activePreviewTabId: null,
    });
    useAppStore.getState().syncWorkbenchForSession('session-a');

    expect(useAppStore.getState()).toMatchObject({
      workbenchTabs: ['overview'],
      activeWorkbenchTab: 'overview',
    });
  });
});
