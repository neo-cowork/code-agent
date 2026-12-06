// @vitest-environment jsdom
// 固定目录行的可见文字和 title 都走 formatPathForDisplay，DOM 里不出现账户路径。
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const invokeDomain = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain },
}));
vi.mock('../../../src/renderer/services/workingDirectoryPicker', () => ({
  pickWorkingDirectory: vi.fn(),
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchBrowserSession', () => ({
  useWorkbenchBrowserSession: () => ({
    blocked: false,
    repairActions: [],
    busyActionKind: null,
    runRepairAction: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/utils/platform', () => ({
  getDesktopShellLabel: () => 'Tauri',
  isWebMode: () => false,
}));

import { WorkspaceSettings } from '../../../src/renderer/components/features/settings/tabs/WorkspaceSettings';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const PINNED = '/Users/alice/Documents/Reports';

beforeEach(() => {
  useAppStore.setState({ language: 'zh', workingDirectory: null });
  invokeDomain.mockImplementation(async (domain: string, action: string) => {
    if (domain === IPC_DOMAINS.WORKSPACE) {
      if (action === 'getCurrent') return null;
      if (action === 'listRecent') return [];
      if (action === 'getConfigScope') return null;
    }
    if (domain === IPC_DOMAINS.SETTINGS && action === 'get') {
      return {
        workspace: {
          defaultOpenTarget: 'fixedDirectory',
          pinnedDirectory: PINNED,
          recentDirectories: [],
        },
      };
    }
    return null;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('WorkspaceSettings fixed-directory pinned row', () => {
  it('shows ~/Documents/Reports as text and title, with no account path in the DOM', async () => {
    const { container } = render(<WorkspaceSettings />);
    const label = await screen.findByText('~/Documents/Reports');
    await waitFor(() => expect(label.getAttribute('title')).toBe('~/Documents/Reports'));
    expect(container.innerHTML).not.toContain('/Users/alice');
    expect(container.textContent).not.toContain('/Users/alice');
  });
});
