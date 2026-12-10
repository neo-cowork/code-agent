// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HookActivityEvent, HookRunningEvent } from '../../../src/renderer/stores/turnExecutionStore';
import { buildTurnExecutionClarityProjection } from '../../../src/renderer/utils/turnTimelineProjection';
import { en } from '../../../src/renderer/i18n/en';

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: en, language: 'en' }),
}));

vi.mock('../../../src/renderer/components/features/chat/TraceNodeRenderer', () => ({
  TraceNodeRenderer: ({ node }: { node: { type: string; content?: string } }) => (
    React.createElement('div', null, node.content || node.type)
  ),
}));

vi.mock('../../../src/renderer/components/features/chat/StreamingIndicator', () => ({
  StreamingIndicator: () => null,
  getRunningToolStartTime: () => null,
  getRunningSubagentCount: () => 0,
  getStreamingWaitingReason: () => undefined,
}));

vi.mock('../../../src/renderer/components/features/chat/MessageBubble/TurnDiffSummary', () => ({
  TurnDiffSummary: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/ToolStepGroup', () => ({
  ToolStepGroup: () => React.createElement('div', null, 'tool group'),
}));

import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';

function renderTurn(hookEvents: HookActivityEvent[], hookRunning?: HookRunningEvent) {
  const { turns: [turn] } = buildTurnExecutionClarityProjection({
    projection: {
      sessionId: 'session-1',
      activeTurnIndex: -1,
      turns: [{
        turnNumber: 1,
        turnId: 'turn-1',
        status: 'completed',
        startTime: 100,
        endTime: 220,
        nodes: [
          { id: 'user-1', type: 'user', content: 'Summarize the sales files.', timestamp: 100 },
          { id: 'assistant-1', type: 'assistant_text', content: 'Done.', timestamp: 220 },
        ],
      }],
    },
    capabilities: { skills: [], connectors: [], mcpServers: [] },
    launchRequests: [],
    swarmEvents: [],
    routingEvents: [],
    hookCopy: en.turnHooks,
    hookEvents,
    hookRunning,
  });
  return render(<TurnCard turn={turn} />);
}

afterEach(cleanup);

describe('TurnCard Hooks banner in English', () => {
  it('keeps a single blocked hook reason out of the collapsed banner and tooltip', () => {
    const reason = 'cc-status: 无法读取状态（Read）';
    const allowed: HookActivityEvent = {
      timestamp: 110,
      event: 'UserPromptSubmit',
      action: 'allow',
      durationMs: 4,
      hookCount: 1,
      modified: false,
      sources: ['project'],
      hookType: 'decision',
    };
    const { container } = renderTurn([
      allowed,
      { ...allowed, timestamp: 120, event: 'PreToolUse', action: 'block', names: ['cc-status'], reason, toolName: 'Read' },
      { ...allowed, timestamp: 140, event: 'Stop' },
    ]);

    const collapsed = screen.getByRole('button', { name: /^Hooks/, expanded: false });
    expect({ text: collapsed.textContent, tooltip: collapsed.title }).toEqual({
      text: 'HooksBlocked 1× · 3 hook events · 3 hooksBlocked 1×',
      tooltip: 'Blocked 1×',
    });
    expect(container.textContent).not.toContain(reason);

    fireEvent.click(collapsed);

    expect(screen.getByText('Before tool use', { exact: true })).toBeTruthy();
    expect(screen.getByText('cc-status', { exact: true })).toBeTruthy();
    expect(screen.getByText('Reason: ' + reason, { exact: true }).title).toBe(reason);
    expect(screen.getByRole('button', { name: /^Hooks/, expanded: true }).title).toBe('Blocked 1×');
  });

  it('localizes the running event', () => {
    const { container } = renderTurn([], { timestamp: 120, event: 'PreToolUse' });
    expect(container.textContent).toContain('Running Before tool use…');
    expect(container.textContent).not.toContain('PreToolUse');
    expect(container.textContent).not.toContain('正在运行');
  });
});
