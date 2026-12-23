// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import type { ProjectDetail } from '../../../src/shared/contract/project';
import type { TurnQualitySummary } from '../../../src/shared/contract/turnQuality';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const mocks = vi.hoisted(() => ({
  getProjectDetail: vi.fn(),
  suppressMemoryEntryForSession: vi.fn(),
  language: { value: 'zh' as 'zh' | 'en' },
}));

const sessionState = {
  sessions: [] as Array<{
    id: string;
    memoryMode?: 'auto' | 'off';
    projectId?: string;
    suppressedMemoryEntryIds?: string[];
  }>,
  messages: [] as Message[],
  suppressMemoryEntryForSession: mocks.suppressMemoryEntryForSession,
};

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: typeof sessionState) => unknown) => selector(sessionState),
}));

vi.mock('../../../src/renderer/services/projectClient', () => ({
  getProjectDetail: mocks.getProjectDetail,
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: mocks.language.value === 'zh' ? zh : en, language: mocks.language.value }),
}));

import { ContextProvenanceBar } from '../../../src/renderer/components/features/chat/ContextProvenanceBar';
import { notifyProjectSourcesSaved } from '../../../src/renderer/services/projectSourceEvents';

function makeSummary(overrides: Partial<TurnQualitySummary> = {}): TurnQualitySummary {
  return {
    memory: {
      mode: 'auto',
      blocks: [
        {
          blockType: 'user-memory',
          trigger: 'session_start',
          source: 'memory-packer',
          injected: true,
          chars: 80,
          count: 1,
          items: [
            {
              entryId: 'mem-1',
              title: '偏好中文简短回答',
              kind: 'user',
              scope: 'global',
              status: 'active',
              preview: '优先用简洁中文回复',
            },
          ],
        },
      ],
    },
    strategy: { provider: 'openai', model: 'gpt-5', requestedModel: 'gpt-5' },
    instructionFiles: ['AGENTS.md', 'docs/CLAUDE.md'],
    score: { score: 90, max: 100, grade: 'excellent', breakdown: [] },
    ...overrides,
  };
}

function makeProjectDetail(memoryPolicy: 'default' | 'space_only' | 'isolated'): ProjectDetail {
  return {
    project: {
      id: 'proj_1',
      name: 'Demo',
      status: 'active',
      memoryPolicy,
      createdAt: 1,
      updatedAt: 1,
    },
    sources: [],
    goals: [],
    roles: [],
    sessionIds: ['s1'],
  };
}

describe('ContextProvenanceBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.language.value = 'zh';
    mocks.getProjectDetail.mockResolvedValue(makeProjectDetail('default'));
    mocks.suppressMemoryEntryForSession.mockImplementation(async (sessionId: string, entryId: string) => {
      const target = sessionState.sessions.find((s) => s.id === sessionId);
      if (target) {
        target.suppressedMemoryEntryIds = [...(target.suppressedMemoryEntryIds ?? []), entryId];
      }
    });
    sessionState.sessions = [{ id: 's1', memoryMode: 'auto', projectId: 'proj_1', suppressedMemoryEntryIds: [] }];
    sessionState.messages = [];
  });

  afterEach(cleanup);

  it('renders null when default policy has no rule files and no injected memories', async () => {
    const { container } = render(<ContextProvenanceBar sessionId="s1" />);
    await waitFor(() => expect(mocks.getProjectDetail).toHaveBeenCalledWith('proj_1'));
    expect(container.querySelector('[data-testid="context-provenance-bar"]')).toBeNull();
  });

  it('renders isolated policy badge even when there are no rule files or memories', async () => {
    mocks.getProjectDetail.mockResolvedValue(makeProjectDetail('isolated'));
    render(<ContextProvenanceBar sessionId="s1" />);
    const policy = await screen.findByTestId('context-provenance-policy');
    expect(policy.textContent).toContain('完全隔离（不用记忆）');

    fireEvent.click(screen.getByRole('button', { name: '本会话上下文来源' }));
    expect(screen.getByTestId('context-provenance-details').textContent).toContain('不会读取历史记忆或近期对话');
  });

  it('surfaces space_only badge, loaded instruction rule files, and allows regular users to suppress a single memory entry', async () => {
    mocks.getProjectDetail.mockResolvedValue(makeProjectDetail('space_only'));
    sessionState.messages = [
      { id: 'u1', role: 'user', content: '你好', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: '你好', timestamp: 2, metadata: { turnQuality: makeSummary() } },
    ];

    const { rerender } = render(<ContextProvenanceBar sessionId="s1" />);
    expect((await screen.findByTestId('context-provenance-policy')).textContent).toContain('仅本空间记忆');
    expect(screen.getByTestId('context-provenance-rules-count').textContent).toContain('2 份规则文件');
    expect(screen.getByTestId('context-provenance-memory-count').textContent).toContain('1 条记忆');

    fireEvent.click(screen.getByRole('button', { name: '本会话上下文来源' }));
    const rulesList = screen.getByTestId('context-provenance-rules-list');
    expect(rulesList.textContent).toContain('AGENTS.md');
    expect(rulesList.textContent).toContain('docs/CLAUDE.md');

    const ignoreBtn = screen.getByRole('button', { name: '本会话忽略' });
    fireEvent.click(ignoreBtn);
    await waitFor(() => {
      expect(mocks.suppressMemoryEntryForSession).toHaveBeenCalledWith('s1', 'mem-1');
    });

    rerender(<ContextProvenanceBar sessionId="s1" />);
    expect(screen.getByTestId('provenance-suppressed-mem-1').textContent).toContain('本会话已忽略');
  });

  it('updates live when project settings save a new memory policy', async () => {
    render(<ContextProvenanceBar sessionId="s1" />);
    await waitFor(() => expect(mocks.getProjectDetail).toHaveBeenCalledWith('proj_1'));
    expect(screen.queryByTestId('context-provenance-bar')).toBeNull();

    notifyProjectSourcesSaved(makeProjectDetail('isolated'));
    expect((await screen.findByTestId('context-provenance-policy')).textContent).toContain('完全隔离（不用记忆）');
  });

  it('extracts root-level AGENTS.md and nested CLAUDE.md directly from real <agents-instructions> system message headers', async () => {
    sessionState.messages = [
      {
        id: 'sys1',
        role: 'system',
        content: '<agents-instructions>\n# AGENTS.md\nRoot rules\n\n# docs/CLAUDE.md\nNested rules\n</agents-instructions>',
        timestamp: 1,
      },
    ];

    render(<ContextProvenanceBar sessionId="s1" />);
    expect((await screen.findByTestId('context-provenance-rules-count')).textContent).toContain('2 份规则文件');

    fireEvent.click(screen.getByRole('button', { name: '本会话上下文来源' }));
    const rulesList = screen.getByTestId('context-provenance-rules-list');
    expect(rulesList.textContent).toContain('AGENTS.md');
    expect(rulesList.textContent).toContain('docs/CLAUDE.md');
  });
});
