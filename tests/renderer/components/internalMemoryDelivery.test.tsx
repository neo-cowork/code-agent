// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { ToolHeader } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolHeader';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { deriveToolTargetContext } from '../../../src/renderer/utils/humanizeToolStep';
import { isInternalMemoryPath } from '../../../src/renderer/utils/internalMemoryPath';
import { buildArtifactOwnershipItems } from '../../../src/renderer/utils/artifactOwnership';
import { resolveFollowableArtifactPath } from '../../../src/renderer/utils/artifactFollow';
import { buildTurnExecutionClarityProjection } from '../../../src/renderer/utils/turnTimelineProjection';
import { buildTurnFileChanges, isFileChangeCardOwnedNode } from '../../../src/renderer/utils/turnDiffSummary';
import { buildWorkspacePreviewSections } from '../../../src/renderer/utils/workspacePreview';

const filename = 'weekly-report-format.md';
const memory = '~/.code-agent/memory/' + filename;
const report = '/work/' + filename;
const paths = [
  memory,
  'C:\\data\\.code-agent-dev2\\roles\\editor\\memories\\' + filename,
  '~/.code-agent/roles/editor/candidates/' + filename,
  '~/.code-agent/roles/editor/MEMORY.md',
  '/data/.code-agent-dev/projects/abc/memory/memories/' + filename,
];
const ordinary = ['/work/memory/x.md', '~/.code-agent/work/memory/x.md', '~/.code-agent/roles/editor/history.md', report];

afterEach(cleanup);

it('recognizes memory under an injected data directory', () => {
  const key = '__CODE_AGENT_DATA_DIR__';
  const previous = Object.getOwnPropertyDescriptor(window, key);
  Object.defineProperty(window, key, { value: '/custom/neo', configurable: true });
  try {
    expect(isInternalMemoryPath('/custom/neo/memory/notes.md')).toBe(true);
    expect(isInternalMemoryPath('/custom/neo/work/memory/notes.md')).toBe(false);
    expect(isInternalMemoryPath('/custom/neo-copy/memory/notes.md')).toBe(false);
  } finally {
    if (previous) Object.defineProperty(window, key, previous);
    else Reflect.deleteProperty(window, key);
  }
});

describe.each(['zh', 'en'] as const)('memory steps %s', (language) => {
  const t = languages[language];
  it.each(['Read', 'Write', 'Edit', 'Append', 'MemoryRead', 'MemoryWrite'])('%s hides internal files in headers and details', (name) => {
    useAppStore.setState({ language });
    for (const path of paths) {
      const args = { file_path: path, old_string: 'before', new_string: 'after' };
      for (const state of ['completed', 'running', 'pending-approval', 'failed', 'interrupted'] as const) {
        const status = state === 'completed' ? 'success' : state === 'failed' ? 'error' : state === 'interrupted' ? 'interrupted' : 'pending';
        const call: ToolCall = {
          id: 'op', name, arguments: args, shortDescription: name + ' ' + filename,
          targetContext: { kind: 'file', label: filename },
          result: status === 'pending' ? undefined : {
            toolCallId: 'op', success: status === 'success', output: 'model-only ' + path,
            error: status === 'success' ? undefined : 'Access denied',
          },
        };
        const header = <ToolHeader toolCall={call} status={status} awaitingApproval={state === 'pending-approval'} />;
        const view = render(header);
        for (const expanded of [false, true]) {
          if (expanded) view.rerender(<>{header}<ToolDetails toolCall={call} /></>);
          expect(view.container.innerHTML).not.toMatch(/weekly-report-format|MEMORY\.md|code-agent|model-only/);
          expect(view.queryByTestId('tool-header-open-preview')).toBeNull();
          if (state !== 'interrupted') {
            const copy = state === 'completed' ? t.toolStepHumanize : t.toolStepHumanize.statusForms[state];
            const label = name.endsWith('Read') ? t.memorySource.read[state] : copy.memoryStore;
            expect(view.getByTitle(label).textContent).toBe(label);
          }
          if (expanded && status === 'success') expect(view.getByText(t.memorySource.hint)).toBeTruthy();
          if (expanded && status === 'error') expect(view.getByTestId('tool-raw-error-toggle')).toBeTruthy();
        }
        expect(deriveToolTargetContext(name, args)).toEqual({ kind: 'memory' });
        view.unmount();
      }
    }
  });

  it.each(ordinary)('keeps file preview for %s', (path) => {
    useAppStore.setState({ language });
    expect(isInternalMemoryPath(path)).toBe(false);
    const call = { id: 'read', name: 'Read', arguments: { file_path: path } };
    const view = render(<ToolHeader toolCall={call} status="success" />);
    expect(view.getByTestId('tool-header-open-preview').textContent).toContain(path.split('/').pop());
  });
});

function write(id: string, path: string, name = 'Write'): ToolCall {
  return {
    id, name, arguments: { file_path: path, content: 'report' },
    result: { toolCallId: id, success: true, output: 'Created file: ' + path, outputPath: path },
  };
}

const user: Message = { id: 'u', role: 'user', content: 'Save my report', timestamp: 1000 };
it.each(['Write', 'MemoryWrite'])('only delivers the workspace file alongside %s', (name) => {
  useAppStore.setState({ language: 'en' });
  const messages: Message[] = [
    user,
    { id: 'a', role: 'assistant', content: '', timestamp: 1100, toolCalls: [write('m', memory, name), write('w', report)] },
    { id: 'done', role: 'assistant', content: 'Done', timestamp: 1200 },
  ];
  const [turn] = buildTurnExecutionClarityProjection({
    projection: projectTurns(messages, 'session', false),
    capabilities: { skills: [], connectors: [], mcpServers: [] },
    launchRequests: [], swarmEvents: [], routingEvents: [], hookCopy: languages.en.turnHooks,
  }).turns;
  expect(isFileChangeCardOwnedNode(turn.nodes.find(n => n.toolCall?.name === name)!)).toBe(false);
  expect(buildTurnFileChanges(turn).map(f => f.filePath)).toEqual([report]);
  const [file] = buildTurnFileChanges(turn);
  turn.turnDiff = { turnId: 'turn', files: [{ ...file, filePath: memory }, file] };
  expect(buildTurnFileChanges(turn)).toEqual([file]);
  const ownership = buildArtifactOwnershipItems(turn);
  expect(ownership.map(item => item.path)).toEqual([report]);
  expect(resolveFollowableArtifactPath(memory, '/work')).toBeNull();
  expect(resolveFollowableArtifactPath(report, '/work')).toBe(report);
  const panel = buildWorkspacePreviewSections({
    messages,
    currentTurnArtifacts: { turnNumber: 1, artifactOwnership: [{ ...ownership[0], path: memory }, ownership[0]] },
  });
  expect(panel.items.map(item => item.file?.path)).toEqual([report]);
  expect(panel.materialItems).toEqual([]);
  const view = render(<TurnCard turn={turn} defaultExpanded />);
  expect(view.container.textContent).toContain('Saved a memory');
  expect(view.container.innerHTML).not.toContain('.code-agent');
  expect(view.getAllByText(filename)).toHaveLength(1);
  expect(view.getAllByText('Publish this version')).toHaveLength(1);
});

it('filters background memory artifacts before attaching cards', () => {
  const { turns } = projectTurns([user, {
    id: 'a', role: 'assistant', content: '', timestamp: 1100,
    toolCalls: [{ id: 'd', name: 'delegate_task', arguments: {}, result: {
      toolCallId: 'd', success: true, output: 'Started',
      metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'task', shortName: 'Report', status: 'running' }] } },
    } }],
  }, {
    id: 'result', role: 'system', content: 'Report', timestamp: 1200,
    metadata: { backgroundTaskResult: {
      source: 'agent-result', taskId: 'task', shortName: 'Report', status: 'completed', summary: 'Done',
      artifacts: [memory, report].map(path => ({ artifactId: path, kind: 'document' as const, role: 'deliverable' as const, sourceTool: 'Write', label: filename, path })),
    } },
  }], 'session', false);
  const result = turns.flatMap(turn => turn.nodes).find(n => n.id === 'result-artifact-ownership');
  expect(result?.turnTimeline?.artifactOwnership?.map(item => item.path)).toEqual([report]);
});

it('keeps pending permission previews while excluding memory sources', () => {
  const { items, materialItems } = buildWorkspacePreviewSections({
    messages: [],
    pendingPermissionRequest: {
      id: 'permission', type: 'file_edit', tool: 'Edit', timestamp: 300,
      details: { filePath: memory, preview: { type: 'diff', summary: 'Review', diff: '-old\n+new' } },
    },
    currentTurnArtifacts: {
      turnNumber: 1,
      artifactOwnership: [{
        kind: 'file', label: filename, ownerKind: 'tool', ownerLabel: 'Write',
        path: memory, role: 'material', sourceNodeId: 'm',
      }],
    },
  });
  expect(items.map(item => item.source.kind)).toEqual(['permission']);
  expect(items[0].file?.path).toBe(memory);
  expect(materialItems).toEqual([]);
});

describe.each(['zh', 'en'] as const)('native memory outcomes %s', (language) => {
  const t = languages[language];
  it.each(['delete', 'diverted-to-candidate', 'skipped-known', 'skipped-equivalent', 'skipped-closed'])(
    'does not announce a save for %s', (outcome) => {
      useAppStore.setState({ language });
      const call: ToolCall = {
        id: 'native', name: 'MemoryWrite', shortDescription: 'Write ' + filename,
        arguments: { action: outcome === 'delete' ? 'delete' : 'write', filename },
        result: { toolCallId: 'native', success: true, output: memory, metadata: { outcome } },
      };
      const view = render(<><ToolHeader toolCall={call} status="success" /><ToolDetails toolCall={call} /></>);
      const expected = outcome === 'delete' ? t.toolStepHumanize.domainActions.completed.tool.delete
        : outcome === 'diverted-to-candidate' || outcome === 'skipped-known' ? t.memorySource.pendingReview
        : t.memorySource.unchanged;
      expect(view.getByTitle(expected).textContent).toBe(expected);
      expect(view.getByText(t.memorySource.hint)).toBeTruthy();
      expect(view.container.innerHTML).not.toContain(filename);
      if (outcome === 'delete') {
        view.rerender(<ToolHeader toolCall={{ ...call, result: undefined }} status="pending" awaitingApproval />);
        expect(view.getByTitle(t.toolStepHumanize.domainActions['pending-approval'].tool.delete)).toBeTruthy();
      }
    },
  );
});
