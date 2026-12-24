// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const OWNER_SESSION_ID = 'session-owner';
const OWNER_WORKING_DIRECTORY = '/tmp/owner-workspace';
const ACTIVE_WORKING_DIRECTORY = '/tmp/other-active-workspace';

const mocks = vi.hoisted(() => ({
  openHttpLinkInRail: vi.fn(({ href }: { href?: string }) => /^https?:\/\//i.test(href ?? '')),
  openExternalLink: vi.fn(() => true),
}));
const { openHttpLinkInRail, openExternalLink } = mocks;

vi.mock('../../../src/renderer/services/userBrowserLink', () => ({
  openHttpLinkInRail: mocks.openHttpLinkInRail,
}));

vi.mock('../../../src/renderer/utils/platform', () => ({
  isWebMode: () => false,
  copyPathToClipboard: vi.fn(),
  openExternalLink: mocks.openExternalLink,
}));

const originalOpenPreview = useAppStore.getState().openPreview;
const originalDomainAPI = window.domainAPI;
const GENERATED_ROOT_CONTENT = '/bin/sh\n/bin/tcsh\n/bin/zsh\n';
const ARCHIVE_DUPLICATE_CONTENT = '/bin/bash\n/bin/csh\n/bin/dash\n';
const previewContents: string[] = [];
function previewContentFor(filePath: string) {
  if (filePath === `${OWNER_WORKING_DIRECTORY}/dogfood-9442-shells.txt`) return GENERATED_ROOT_CONTENT;
  if (filePath === `${OWNER_WORKING_DIRECTORY}/archive/dogfood-9442-shells.txt`) return ARCHIVE_DUPLICATE_CONTENT;
  return '';
}
const openPreview = vi.fn((filePath: string) => {
  previewContents.push(previewContentFor(filePath));
});
const EXISTING_EXACT_FILES = new Set([
  `${OWNER_WORKING_DIRECTORY}/dogfood-9442-shells.txt`,
  `${OWNER_WORKING_DIRECTORY}/dogfood-9442-background.txt`,
]);
const domainInvoke = vi.fn(async (_domain: string, action: string, payload?: unknown) => {
  if (action === 'getFileMetadata') {
    const filePath = (payload as { filePath?: unknown } | undefined)?.filePath;
    if (typeof filePath === 'string' && EXISTING_EXACT_FILES.has(filePath)) {
      return { success: true, data: { path: filePath, size: GENERATED_ROOT_CONTENT.length, modifiedAt: 1 } };
    }
    return { success: false, error: { code: 'NOT_FOUND', message: 'missing exact file' } };
  }
  if (action !== 'findFile') return { success: false, error: { code: 'UNEXPECTED', message: 'unexpected action' } };
  const dirPath = (payload as { dirPath?: unknown } | undefined)?.dirPath;
  const name = (payload as { name?: unknown } | undefined)?.name;
  if (dirPath === OWNER_WORKING_DIRECTORY && name === 'dogfood-9442-shells.txt') {
    return { success: true, data: [{ path: `${OWNER_WORKING_DIRECTORY}/archive/dogfood-9442-shells.txt` }] };
  }
  if (dirPath === OWNER_WORKING_DIRECTORY && name === 'loose.txt') {
    return { success: true, data: [{ path: `${OWNER_WORKING_DIRECTORY}/archive/loose.txt` }] };
  }
  return {
    success: true,
    data: dirPath === ACTIVE_WORKING_DIRECTORY
      ? [{ path: `${ACTIVE_WORKING_DIRECTORY}/dogfood-9442-shells.txt` }]
      : [],
  };
});

function ownerSession(): SessionWithMeta {
  return {
    id: OWNER_SESSION_ID,
    title: 'Owner session',
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    workingDirectory: OWNER_WORKING_DIRECTORY,
    createdAt: 1,
    updatedAt: 1,
    messageCount: 2,
    turnCount: 1,
  };
}

function seedOwnerSession(ownerWorkingDirectory = OWNER_WORKING_DIRECTORY, activeWorkingDirectory = ACTIVE_WORKING_DIRECTORY) {
  useSessionStore.setState({
    sessions: [{ ...ownerSession(), workingDirectory: ownerWorkingDirectory }],
    currentSessionId: OWNER_SESSION_ID,
    messages: [],
  });
  useAppStore.setState({
    workingDirectory: activeWorkingDirectory,
    openPreview,
  });
}

function useRealOpenPreview(ownerWorkingDirectory: string, activeWorkingDirectory: string) {
  seedOwnerSession(ownerWorkingDirectory, activeWorkingDirectory);
  useAppStore.setState({
    openPreview: originalOpenPreview,
    previewTabs: [],
    workbenchTabs: [],
    activePreviewTabId: null,
    activeWorkbenchTab: null,
  });
}

function previewTabPaths() {
  return useAppStore.getState().previewTabs.map((tab) => tab.path);
}

function assistantNode(id: string, content: string, metadata?: TraceNode['metadata']): TraceNode {
  return {
    id: `${id}-text`,
    messageId: id,
    type: 'assistant_text',
    content,
    timestamp: 1,
    ...(metadata ? { metadata } : {}),
  };
}

function renderAssistantLink(node: TraceNode, sessionId = OWNER_SESSION_ID) {
  return render(<TraceNodeRenderer node={node} sessionId={sessionId} />);
}

async function clickLink(view: ReturnType<typeof render>, name: string) {
  const link = await view.findByRole('link', { name });
  fireEvent.click(link);
  return link;
}

describe('MessageContent relative file links', () => {
  beforeEach(() => {
    openPreview.mockClear();
    previewContents.length = 0;
    openHttpLinkInRail.mockClear();
    openExternalLink.mockClear();
    domainInvoke.mockClear();
    window.domainAPI = { invoke: domainInvoke } as unknown as typeof window.domainAPI;
    seedOwnerSession();
  });

  afterEach(() => {
    cleanup();
    window.domainAPI = originalDomainAPI;
    useAppStore.setState({
      openPreview: originalOpenPreview,
      workingDirectory: null,
      previewTabs: [],
      workbenchTabs: [],
      activePreviewTabId: null,
      activeWorkbenchTab: null,
    });
    useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
  });

  it('opens a wake reply link whose owning task folder contains spaces', async () => {
    const folder = 'Neo/Task_1220_Use delegate_task in the background';
    const owner = `/tmp/${folder}`;
    const target = `${owner}/contract-summary.md`;
    seedOwnerSession(owner);
    EXISTING_EXACT_FILES.add(target);
    try {
      const link = `[contract-summary.md](${folder}/contract-summary.md)`;
      const view = renderAssistantLink(assistantNode('wake', 'Done — ' + link));
      await clickLink(view, 'contract-summary.md');
      expect(view.container.textContent).not.toContain('delegate_task');
      await waitFor(() => expect(openPreview).toHaveBeenCalledExactlyOnceWith(target, { artifactSessionId: OWNER_SESSION_ID }));
    } finally {
      EXISTING_EXACT_FILES.delete(target);
    }
  });

  it('keeps wake links on both sides of a space-separated preview action', async () => {
    const folder = 'Neo/Task_1220_Background review';
    seedOwnerSession(`/tmp/${folder}`);
    const content = `[a.md](${folder}/a.md) [Preview](!preview my report.html) [b.md](${folder}/b.md)`;
    const view = renderAssistantLink(assistantNode('mixed', content));
    expect(await view.findByRole('button', { name: 'Preview' })).toBeTruthy();
    for (const name of ['a.md', 'b.md']) {
      expect(view.getByRole('link', { name }).getAttribute('href')).toBe(`./${name}`);
    }
    expect(view.container.textContent).not.toContain(folder);
  });

  it('leaves code examples and other task folders alone', () => {
    const folder = 'Neo/Task_1220_Background review';
    seedOwnerSession(`/tmp/${folder}`);
    const example = `[notes.md](${folder}/notes.md)`;
    const other = '[notes.md](Neo/Task_1221_Other review/notes.md)';
    const view = renderAssistantLink(assistantNode('example', '`' + example + '` and ' + other));
    expect(view.container.textContent).toContain(example);
    expect(view.container.textContent).toContain(other);
    expect(view.queryByRole('link')).toBeNull();
  });

  it('opens a relative text link in the owning session preview', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-foreground',
      'Done: [dogfood-9442-shells.txt](dogfood-9442-shells.txt)',
    ));

    await clickLink(view, 'dogfood-9442-shells.txt');

    await waitFor(() => expect(openPreview).toHaveBeenCalledExactlyOnceWith(
      `${OWNER_WORKING_DIRECTORY}/dogfood-9442-shells.txt`,
      { artifactSessionId: OWNER_SESSION_ID },
    ));
    expect(openPreview).not.toHaveBeenCalledWith(`${ACTIVE_WORKING_DIRECTORY}/dogfood-9442-shells.txt`);
    expect(previewContents).toEqual([GENERATED_ROOT_CONTENT]);
    expect(domainInvoke).toHaveBeenCalledWith('workspace', 'getFileMetadata', {
      filePath: `${OWNER_WORKING_DIRECTORY}/dogfood-9442-shells.txt`,
    });
    expect(domainInvoke).not.toHaveBeenCalledWith('workspace', 'findFile', {
      dirPath: OWNER_WORKING_DIRECTORY,
      name: 'dogfood-9442-shells.txt',
    });
    expect(domainInvoke).not.toHaveBeenCalledWith('workspace', 'findFile', {
      dirPath: ACTIVE_WORKING_DIRECTORY,
      name: 'dogfood-9442-shells.txt',
    });
    expect(openExternalLink).not.toHaveBeenCalled();
  });

  it('falls back to owning-workspace lookup only when the exact bare target is absent', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-loose-file',
      'Done: [loose.txt](loose.txt)',
    ));

    await clickLink(view, 'loose.txt');

    await waitFor(() => expect(openPreview).toHaveBeenCalledExactlyOnceWith(
      `${OWNER_WORKING_DIRECTORY}/archive/loose.txt`,
      { artifactSessionId: OWNER_SESSION_ID },
    ));
    expect(domainInvoke).toHaveBeenCalledWith('workspace', 'findFile', {
      dirPath: OWNER_WORKING_DIRECTORY,
      name: 'loose.txt',
    });
  });

  it.each([
    {
      label: 'drive-root owning directory',
      owner: 'C:/owner',
      active: 'D:/active',
      href: 'notes.txt',
      expected: 'C:/owner/notes.txt',
      wrongPrefix: 'D:/active/',
    },
    {
      label: 'UNC owning directory',
      owner: '\\\\server\\owner',
      active: 'D:/active',
      href: 'notes.txt',
      expected: '\\\\server\\owner/notes.txt',
      wrongPrefix: 'D:/active/',
    },
  ])('preserves a $label through the real preview tab path', async ({ owner, active, href, expected, wrongPrefix }) => {
    EXISTING_EXACT_FILES.add(expected);
    useRealOpenPreview(owner, active);
    const view = renderAssistantLink(assistantNode(
      `assistant-${href}-${owner}`,
      `Done: [notes.txt](${href})`,
    ));

    await clickLink(view, 'notes.txt');

    await waitFor(() => expect(previewTabPaths()).toContain(expected));
    expect(previewTabPaths().some((path) => path.startsWith(wrongPrefix))).toBe(false);
  });

  it('treats ./~notes.txt as a literal owning-directory filename through the real preview tab', async () => {
    const expected = `${OWNER_WORKING_DIRECTORY}/~notes.txt`;
    EXISTING_EXACT_FILES.add(expected);
    useRealOpenPreview(OWNER_WORKING_DIRECTORY, ACTIVE_WORKING_DIRECTORY);
    const view = renderAssistantLink(assistantNode(
      'assistant-tilde-literal',
      'Done: [tilde notes](./~notes.txt)',
    ));

    await clickLink(view, 'tilde notes');

    await waitFor(() => expect(previewTabPaths()).toContain(expected));
    expect(previewTabPaths()).not.toContain(`${ACTIVE_WORKING_DIRECTORY}/~notes.txt`);
  });

  it('opens a directory-qualified relative file in the owning session preview', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-nested',
      'Done: [handout](notes/dogfood-9442-shells.txt)',
    ));

    await clickLink(view, 'handout');

    await waitFor(() => expect(openPreview).toHaveBeenCalledExactlyOnceWith(
      `${OWNER_WORKING_DIRECTORY}/notes/dogfood-9442-shells.txt`,
      { artifactSessionId: OWNER_SESSION_ID },
    ));
  });

  it('opens a link in a background task completion reply', async () => {
    const view = renderAssistantLink(assistantNode(
      'session-task-result-task-9442',
      'Background handout ready: [dogfood-9442-background.txt](dogfood-9442-background.txt)',
      {
        backgroundTaskResult: {
          source: 'agent-result',
          taskId: 'task-9442',
          shortName: 'Prepare handout',
          status: 'completed',
          summary: 'Background handout ready',
        },
      },
    ));

    await clickLink(view, 'dogfood-9442-background.txt');

    await waitFor(() => expect(openPreview).toHaveBeenCalledExactlyOnceWith(
      `${OWNER_WORKING_DIRECTORY}/dogfood-9442-background.txt`,
      { artifactSessionId: OWNER_SESSION_ID },
    ));
  });

  it('opens the same link again after the session context is restored', async () => {
    const node = assistantNode(
      'assistant-restored',
      'Restored output: [dogfood-9442-shells.txt](dogfood-9442-shells.txt)',
    );
    const first = renderAssistantLink(node);
    await clickLink(first, 'dogfood-9442-shells.txt');
    await waitFor(() => expect(openPreview).toHaveBeenCalledTimes(1));
    first.unmount();

    useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
    useAppStore.setState({ workingDirectory: null });
    useSessionStore.setState({
      sessions: [ownerSession()],
      currentSessionId: OWNER_SESSION_ID,
      messages: [],
    });
    useAppStore.setState({ workingDirectory: OWNER_WORKING_DIRECTORY });

    const restored = renderAssistantLink(node);
    await clickLink(restored, 'dogfood-9442-shells.txt');

    await waitFor(() => expect(openPreview).toHaveBeenCalledTimes(2));
    expect(openPreview).toHaveBeenLastCalledWith(`${OWNER_WORKING_DIRECTORY}/dogfood-9442-shells.txt`, { artifactSessionId: OWNER_SESSION_ID });
  });

  it('routes an external HTTP URL ending in a previewable suffix to the browser rail', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-external',
      'Reference: [external notes](https://example.test/notes.txt)',
    ));

    await clickLink(view, 'external notes');

    expect(openHttpLinkInRail).toHaveBeenCalledExactlyOnceWith({
      href: 'https://example.test/notes.txt',
      conversationId: OWNER_SESSION_ID,
      workspace: ACTIVE_WORKING_DIRECTORY,
    });
    expect(openPreview).not.toHaveBeenCalled();
  });

  it('does not treat a root web route as a workspace file only because it ends in a previewable suffix', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-root-route',
      'Route: [site notes](/notes.txt)',
    ));

    await clickLink(view, 'site notes');

    expect(openExternalLink).toHaveBeenCalledExactlyOnceWith('/notes.txt');
    expect(openPreview).not.toHaveBeenCalled();
  });

  it('keeps neo in-app navigation on its existing branch', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-in-app',
      'Open [a new thread](neo://thread/new)',
    ));

    expect(await view.findByRole('button', { name: 'a new thread' })).toBeTruthy();
    expect(view.container.querySelector('a[href="neo://thread/new"]')).toBeNull();
    expect(openPreview).not.toHaveBeenCalled();
  });

  it('keeps local HTML links on the existing HTML preview branch', async () => {
    const view = renderAssistantLink(assistantNode(
      'assistant-html',
      'Preview [report.html](report.html)',
    ));

    await clickLink(view, 'report.html');

    await waitFor(() => expect(openPreview).toHaveBeenCalledExactlyOnceWith(
      `${ACTIVE_WORKING_DIRECTORY}/report.html`,
      { artifactSessionId: OWNER_SESSION_ID },
    ));
  });

  it.each(['../outside.txt', '%2e%2e/outside.txt', 'nested/../../outside.txt'])(
    'does not resolve %s outside the owning workspace',
    async (href) => {
      const view = renderAssistantLink(assistantNode(
        'assistant-traversal',
        `Output: [outside](${href})`,
      ));

      await clickLink(view, 'outside');

      expect(openPreview).not.toHaveBeenCalled();
      expect(openExternalLink).toHaveBeenCalledWith(href);
    },
  );

  it.each([undefined, 'session-unknown'])(
    'does not guess a workspace when the message owner is ambiguous: %s',
    async (sessionId) => {
      const view = render(
        <TraceNodeRenderer
          node={assistantNode('assistant-ambiguous', 'Output: [notes.txt](notes.txt)')}
          sessionId={sessionId}
        />,
      );

      await clickLink(view, 'notes.txt');

      expect(openPreview).not.toHaveBeenCalled();
      expect(openExternalLink).toHaveBeenCalledWith('notes.txt');
    },
  );
});
