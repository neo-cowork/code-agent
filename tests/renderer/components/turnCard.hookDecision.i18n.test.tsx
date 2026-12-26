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
    const reason = 'cc-status (Read|Write, Read): Add a meeting date before continuing.';
    const readableReason = '… (…, …): Add a meeting date before continuing.';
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
      { ...allowed, timestamp: 120, event: 'PreToolUse', action: 'block', names: ['cc-status'], reason, toolName: 'Read', matcher: 'Read|Write' },
      { ...allowed, timestamp: 140, event: 'PrivatePhase', modified: true, reason: 'The meeting date was normalized.' },
    ]);

    const collapsed = screen.getByRole('button', { name: /^Automatic rules/, expanded: false });
    expect({ text: collapsed.textContent, tooltip: collapsed.title }).toEqual({
      text: 'Automatic rulesBlocked 1× · 3 stages · 3 checksBlocked 1×',
      tooltip: 'Blocked 1×',
    });
    expect(container.textContent).not.toContain(reason);

    fireEvent.click(collapsed);

    expect(container.innerHTML).not.toMatch(/cc-status|Read\b|Write|PrivatePhase|PreToolUse/);
    expect(screen.getByTitle('Before an action · 1 check · Blocked')).toBeTruthy();
    expect(screen.getByTitle('When the request arrives · 1 check · Passed')).toBeTruthy();
    expect(screen.getByTitle('Other stage · 1 check · Input modified')).toBeTruthy();
    expect(screen.getByText('Reason: ' + readableReason, { exact: true }).title).toBe(readableReason);
    expect(screen.getByTitle('The meeting date was normalized.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Automatic rules/, expanded: true }).title).toBe('Blocked 1×');
  });

  it.each([
    ['cc-status_BLOCKED: Add a meeting date before continuing.', 'Add a meeting date before continuing.'],
    ['Blocked by hook script', 'An automatic rule blocked this action.'],
  ])('shows a readable reason and tooltip for a blocked decision', (rawReason, readableReason) => {
    const { container } = renderTurn([{
      timestamp: 120,
      event: 'PreToolUse',
      action: 'block',
      durationMs: 4,
      hookCount: 1,
      modified: false,
      sources: ['global'],
      hookType: 'decision',
      names: ['cc-status'],
      reason: rawReason,
    }]);

    fireEvent.click(screen.getByRole('button', { name: /^Automatic rules/, expanded: false }));
    expect.soft(container.textContent).toContain('Reason: ' + readableReason);
    expect.soft(screen.queryByTitle(readableReason)).not.toBeNull();
    expect(container.innerHTML).not.toMatch(/cc-status|_BLOCKED|Blocked by hook script/);
  });

  it.each([
    ['PreToolUse', 'Before an action'],
    ['PrivatePhase', 'Other stage'],
  ])('localizes the running event %s', (event, stage) => {
    const { container } = renderTurn([], { timestamp: 120, event, names: ['cc-status'] });
    expect(screen.getByTestId('hook-running-indicator').textContent)
      .toBe(`Automatic rules · ${stage} · Checking…`);
    expect(container.innerHTML).not.toContain(event);
    expect(container.innerHTML).not.toContain('cc-status');
    expect(container.textContent).not.toContain('正在运行');
  });
});

describe('automatic rule failures', () => {
  const event: HookActivityEvent = {
    timestamp: 112, event: 'SessionEnd', action: 'allow', durationMs: 5, hookCount: 1,
    modified: false, sources: ['project'], hookType: 'observer', errorCount: 1,
    names: ['private.sh'], message: 'private output', reason: '/private/check',
  };

  it('does not infer the identity or advice for older events', () => {
    renderTurn([event]);
    fireEvent.click(screen.getByRole('button', { name: /^Automatic rules/ }));
    expect(screen.getByTestId('hook-failure-detail').textContent).toBe('No specific reason was recorded for this check.');
    expect(document.body.innerHTML).not.toContain('private');
  });

  it('distinguishes access checks by source from temporary connection problems', () => {
    renderTurn([{ ...event, hookCount: 4, errorCount: 4, failures: [
      { kind: 'access_denied', source: 'project', name: 'Report delivery check' },
      { kind: 'access_denied', source: 'global' },
      { kind: 'request_rejected', source: 'project' },
      { kind: 'request_failed', source: 'project' },
    ] }]);
    fireEvent.click(screen.getByRole('button', { name: /^Automatic rules/ }));
    const lines = screen.getAllByTestId('hook-failure-detail').map(node => node.textContent);
    expect(lines[0]).toMatch(/Report delivery check.*denied access.*project maintainer.*permission/);
    expect(lines[1]).toMatch(/denied access.*permission.*Settings → Advanced → Hooks/);
    expect(lines[2]).toContain('rejected the request');
    expect(lines.slice(0, 3).join(' ')).not.toMatch(/try again|private|access_denied/i);
    expect(lines[3]).toContain('try again later');
  });

  it('shows only safe labels, reasons and applicable advice in the expanded phase', () => {
    renderTurn([{ ...event, hookCount: 6, errorCount: 6, failures: [
      { kind: 'exit_error', name: 'Weekly report format check', source: 'project' },
      { kind: 'not_found', source: 'global' },
      { kind: 'invalid_config', source: 'project', name: '/private/check' },
      { kind: 'timeout', source: 'global' },
      { kind: 'request_failed', source: 'project' },
      { kind: 'unknown', source: 'project', name: 'private.sh' },
    ] }]);
    expect(screen.queryByTestId('hook-failure-detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Automatic rules/ }));
    const lines = screen.getAllByTestId('hook-failure-detail').map(node => node.textContent);
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('Weekly report format check (from this project)');
    expect(lines[1]).toContain('An unnamed rule (from your global settings)');
    for (const line of [lines[0], lines[2]]) {
      expect(line).toMatch(/Retrying won’t help.*project maintainer.*program/);
      expect(line).not.toContain('Settings');
    }
    expect(lines[1]).toMatch(/Retrying won’t help.*Settings → Advanced → Hooks/);
    for (const line of lines.slice(3, 5)) expect(line).toContain('try again later');
    expect(lines[5]).toBe('An unnamed rule (from this project) — The check failed for an unknown reason.');
    expect(document.body.innerHTML).not.toMatch(/private|exit_error|not_found|SessionEnd|request_failed/);
  });

  it('renders non-blocking global timeout as an amber warning with settings guidance', () => {
    renderTurn([{
      ...event,
      event: 'UserPromptSubmit',
      sources: ['global'],
      hookCount: 1,
      errorCount: 1,
      failures: [{ kind: 'timeout', source: 'global' }],
    }]);

    const collapsed = screen.getByRole('button', { name: /^Automatic rules/, expanded: false });
    expect(collapsed.textContent).toContain('1 timed out');
    expect(collapsed.textContent).not.toContain('1 failed');
    expect(collapsed.innerHTML).toContain('bg-amber-500/10');
    expect(collapsed.innerHTML).not.toContain('bg-red-500/10');

    fireEvent.click(collapsed);
    const detail = screen.getByTestId('hook-failure-detail').textContent ?? '';
    expect(detail).toContain('did not block this action');
    expect(detail).toContain('Settings → Advanced → Hooks');
    expect(screen.getByTestId('hook-failure-open-settings').textContent).toBe('Open Automatic rules settings');
  });
});
