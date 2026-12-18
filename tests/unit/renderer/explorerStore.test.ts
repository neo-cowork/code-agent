import { beforeEach, describe, expect, it } from 'vitest';
import { useExplorerStore } from '../../../src/renderer/stores/explorerStore';

describe('explorerStore.openOrFocusTab', () => {
  beforeEach(() => {
    useExplorerStore.getState().reset();
  });

  it('creates a new tab when rootPath is not open', () => {
    const { openOrFocusTab } = useExplorerStore.getState();
    openOrFocusTab('/tmp/a', 'a');

    const { tabs, activeTabId } = useExplorerStore.getState();
    expect(tabs).toHaveLength(1);
    expect(tabs[0].rootPath).toBe('/tmp/a');
    expect(tabs[0].label).toBe('a');
    expect(activeTabId).toBe(tabs[0].id);
  });

  it('activates existing tab without duplicating when rootPath matches', () => {
    const { openOrFocusTab } = useExplorerStore.getState();
    openOrFocusTab('/tmp/a', 'a');
    openOrFocusTab('/tmp/b', 'b');
    const tabAId = useExplorerStore.getState().tabs[0].id;

    // Switch back to /tmp/a — should focus existing, not add a third tab
    openOrFocusTab('/tmp/a', 'a');

    const { tabs, activeTabId } = useExplorerStore.getState();
    expect(tabs).toHaveLength(2);
    expect(activeTabId).toBe(tabAId);
  });

  it('is a no-op when rootPath already matches the active tab', () => {
    const { openOrFocusTab } = useExplorerStore.getState();
    openOrFocusTab('/tmp/a', 'a');
    const stateBefore = useExplorerStore.getState();

    openOrFocusTab('/tmp/a', 'a');

    const stateAfter = useExplorerStore.getState();
    expect(stateAfter.tabs).toBe(stateBefore.tabs);
    expect(stateAfter.activeTabId).toBe(stateBefore.activeTabId);
  });

  it('keeps previously opened tabs when adding a new one', () => {
    const { openOrFocusTab } = useExplorerStore.getState();
    openOrFocusTab('/tmp/a', 'a');
    openOrFocusTab('/tmp/b', 'b');
    openOrFocusTab('/tmp/c', 'c');

    const { tabs, activeTabId } = useExplorerStore.getState();
    expect(tabs.map((t) => t.rootPath)).toEqual(['/tmp/a', '/tmp/b', '/tmp/c']);
    expect(activeTabId).toBe(tabs[2].id);
  });
});

describe('explorerStore.syncSession', () => {
  beforeEach(() => {
    useExplorerStore.getState().reset();
  });
  const roots = () => useExplorerStore.getState().tabs.map((t) => t.rootPath);
  const active = () => useExplorerStore.getState().tabs.find((t) => t.id === useExplorerStore.getState().activeTabId)?.rootPath;

  it('keeps tabs it finds on first sync and focuses the session folder', () => {
    useExplorerStore.getState().openOrFocusTab('/extra', 'extra');
    useExplorerStore.getState().syncSession('s1', '/repo', 'repo');
    expect(roots()).toEqual(['/extra', '/repo']);
    expect(active()).toBe('/repo');
  });

  it('drops the previous session tabs, including manually opened ones, when the session changes', () => {
    const { syncSession, openOrFocusTab } = useExplorerStore.getState();
    syncSession('s1', '/a', 'a');
    openOrFocusTab('/manual', 'manual');
    useExplorerStore.getState().startCreate('/a', 'file');
    syncSession('s2', null, 'Project');
    expect(roots()).toEqual([]);
    expect(useExplorerStore.getState().activeTabId).toBe('');
    expect(useExplorerStore.getState().pendingCreate).toBeNull();
    syncSession('s3', '/b', 'b');
    expect(roots()).toEqual(['/b']);
  });

  it('swaps only the session folder tab when the same session changes folder', () => {
    const { syncSession, openOrFocusTab } = useExplorerStore.getState();
    syncSession('s1', '/a', 'a');
    openOrFocusTab('/manual', 'manual');
    syncSession('s1', '/b', 'b');
    expect(roots()).toEqual(['/manual', '/b']);
    expect(active()).toBe('/b');
  });

  it('does not open a tab for a draft with no folder', () => {
    useExplorerStore.getState().syncSession(null, null, 'Project');
    expect(roots()).toEqual([]);
  });
});
