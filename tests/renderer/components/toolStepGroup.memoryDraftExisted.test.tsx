// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PermissionRequest, ToolCall } from '../../../src/shared/contract';
import type { TraceNode } from '../../../src/shared/contract/trace';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  resolved: [] as PermissionRequest[],
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({ t: state.language === 'en' ? en : zh, language: state.language }),
  };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (value: Record<string, unknown>) => unknown) => selector({
    resolvedPermissionRequests: { 'session-1': state.resolved },
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queuedPermissionRequests: {},
    processingSessionIds: new Set<string>(),
    openPreview: vi.fn(),
    openSettingsTab: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: (selector: (value: { sendPrompt: () => Promise<void> }) => unknown) => selector({
    sendPrompt: async () => undefined,
  }),
}));

import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { ToolHeader } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolHeader';

afterEach(() => {
  cleanup();
  state.language = 'zh';
  state.resolved = [];
});

const args = {
  topic: 'conventions',
  summary: 'Plain sentences',
  content: 'Write amounts in plain sentences.',
  sources: ['notes.md'],
};

// Stored result metadata of a same-key call: the tool's meta (proposeProjectMemory.ts returns
// `{ outcome: 'exists', id, topic, status }` without writing) plus the executor's own fields.
function resultMetadata(outcome: 'exists' | 'written', status: 'active' | 'candidate'): Record<string, unknown> {
  return {
    outcome,
    id: 'initmem_5f0c2b8a91d34e7f6a2b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f',
    topic: 'conventions',
    status,
    writeIsolation: { kind: 'workspace', targetPath: '/tmp/rain-gauge', lockKey: 'workspace:/tmp/rain-gauge', waitMs: 0 },
    executionStarted: true,
    userApproved: true,
    fromCache: false,
  };
}

function draftNode(metadata: Record<string, unknown>): TraceNode {
  return {
    id: 'node-draft',
    type: 'tool_call',
    content: '',
    timestamp: 1,
    toolCall: {
      id: 'call-draft',
      name: 'ProposeProjectMemory',
      args,
      result: '「约定」草稿已存在，未覆盖。\n已生效\nWrite amounts in plain sentences.',
      success: true,
      metadata,
    },
  };
}

const allowedRequest: PermissionRequest = {
  id: 'permission-draft',
  sessionId: 'session-1',
  parentToolUseId: 'call-draft',
  tool: 'ProposeProjectMemory',
  type: 'file_write',
  details: args as PermissionRequest['details'],
  timestamp: 1,
  resolved: true,
  decision: 'once',
};

describe.each([
  { language: 'zh' as const, existed: '项目记忆已存在，未覆盖', saved: '保存了项目记忆草稿', allowed: '你已允许' },
  { language: 'en' as const, existed: 'Project memory already exists; not overwritten', saved: 'Saved a project-memory draft', allowed: 'You allowed' },
])('memory draft that already existed ($language)', ({ language, existed, saved, allowed }) => {
  it('the timeline row and the approval receipt say nothing was saved', () => {
    state.language = language;
    state.resolved = [allowedRequest];
    render(<ToolStepGroup nodes={[draftNode(resultMetadata('exists', 'active'))]} sessionId="session-1" />);

    const header = screen.getAllByRole('button', { expanded: false })[0]?.textContent ?? '';
    expect(header).toContain(existed);
    expect(screen.getByTestId('permission-decision-evidence').textContent).toContain(`${allowed} · ${existed}`);
    expect(document.body.textContent).not.toContain(saved);
  });

  it('a draft the host wrote still reads as saved', () => {
    state.language = language;
    state.resolved = [allowedRequest];
    render(<ToolStepGroup nodes={[draftNode(resultMetadata('written', 'candidate'))]} sessionId="session-1" />);

    expect(screen.getByTestId('permission-decision-evidence').textContent).toContain(`${allowed} · ${saved}`);
    expect(document.body.textContent).not.toContain(existed);
  });

  it('the expanded tool header names the existing memory', () => {
    state.language = language;
    const toolCall: ToolCall = {
      id: 'call-draft',
      name: 'ProposeProjectMemory',
      arguments: args,
      result: { toolCallId: 'call-draft', success: true, output: 'ok', metadata: resultMetadata('exists', 'active') },
    };
    const view = render(<ToolHeader toolCall={toolCall} status="success" />);
    expect(view.container.textContent).toContain(existed);
    expect(view.container.textContent).not.toContain(saved);
  });
});
