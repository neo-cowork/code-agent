import { catalogConnectorToolPhrase } from '@shared/utils/catalogConnectorToolLabel';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { describe, expect, it } from 'vitest';
import {
  buildOverviewContextRows,
  summarizeTodoProgress,
} from '../../../src/renderer/components/TaskPanel/TaskWorkspaceOverview';
import type {
  MemoryActivityEvent,
  TaskRecord,
  ToolCapabilityView,
} from '../../../src/renderer/types/runWorkbench';

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'session:todos',
    scope: 'session',
    title: 'Implement overview',
    status: 'in_progress',
    steps: [
      { title: 'Keep completed work', status: 'completed' },
      { title: 'Render current work', status: 'in_progress' },
      { title: 'Ignore abandoned work', status: 'cancelled' },
    ],
    ...overrides,
  };
}

describe('summarizeTodoProgress', () => {
  it('uses the current-session task and excludes cancelled work from the denominator', () => {
    const background = task({
      id: 'background',
      scope: 'global',
      steps: [{ title: 'Background task', status: 'pending' }],
    });

    expect(summarizeTodoProgress([background, task()])).toEqual({
      completed: 1,
      total: 2,
      label: '1/2',
    });
  });

  it('keeps a completed todo visible as completed instead of regressing it', () => {
    expect(summarizeTodoProgress([
      task({
        status: 'completed',
        steps: [
          { title: 'Created file', status: 'completed' },
          { title: 'Verified result', status: 'completed' },
        ],
      }),
    ])).toEqual({
      completed: 2,
      total: 2,
      label: '2/2',
    });
  });

  it('returns no misleading progress label when there are no real todo steps', () => {
    expect(summarizeTodoProgress([])).toEqual({
      completed: 0,
      total: 0,
      label: undefined,
    });
  });
});

describe('buildOverviewContextRows', () => {
  it.each([
    ['zh', '腾讯文档', '高德地图', '腾讯问卷'],
    ['en', 'Tencent Docs', 'Amap', 'Tencent Survey'],
  ] as const)('localizes catalog services without inferring connector access (%s)', (language, docs, maps, survey) => {
    const copy = language === 'zh' ? zh : en;
    const tools = ['tencent-survey', 'amap', 'tencent-docs'].map((server): ToolCapabilityView => {
      const label = `mcp__${server}__lookup`;
      expect(catalogConnectorToolPhrase(label, language)).toBeUndefined();
      return { id: `tool:${label}`, label, source: 'mcp', callable: true, activatedForTurn: true };
    });
    const rows = buildOverviewContextRows({
      tools, memoryActivities: [], contextItems: [],
      fallbacks: { denied: 'x', unnamedOutput: 'x', unknownCapability: 'x', humanToolLabels: copy.receiptPresentation.humanToolLabels },
    });
    expect(rows.map(row => row.label)).toEqual([docs, maps, survey]);
  });

  it('keeps invoked Skill, MCP, Memory and deduplicated files in one context projection', () => {
    const tools: ToolCapabilityView[] = [
      {
        id: 'tool:mcp__filesystem__read_file',
        label: 'mcp__filesystem__read_file',
        source: 'mcp',
        callable: true,
        activatedForTurn: true,
      },
      {
        id: 'builtin:bash',
        label: 'Bash',
        source: 'builtin',
        callable: true,
        activatedForTurn: true,
      },
    ];
    const memoryActivities: MemoryActivityEvent[] = [{
      runId: 'run-1',
      action: 'used',
      memoryId: 'memory-1',
      filename: 'MEMORY.md',
      title: 'Project memory',
      reason: 'Read project context',
    }];

    const rows = buildOverviewContextRows({
      tools,
      memoryActivities,
      contextItems: [
        { id: 'tool:Skill:web', label: 'web-development', detail: 'Skill', bucket: 'rules', source: 'tool' },
        { id: 'file-1', bucket: 'files', source: 'tool', label: 'hello.html', path: '/tmp/hello.html', detail: 'Read' },
        { id: 'file-2', bucket: 'files', source: 'tool', label: 'hello.html', path: '/tmp/hello.html', detail: 'Write' },
      ],
      fallbacks: { denied: zh.outcomeWords['failed-approval-denied'].timeline.label, unnamedOutput: '未命名输出', unknownCapability: '未知能力', humanToolLabels: zh.receiptPresentation.humanToolLabels },
    });

    expect(rows.map((row) => row.kind)).toEqual(['file', 'skill', 'mcp', 'memory']);
    expect(rows[0]).toMatchObject({
      label: 'hello.html',
      detail: '读取文件 / 写入文件',
    });
    // MCP 行走 getHumanToolLabel → server 展示名（FB-2291：不再回原文/裸 slug）
    expect(rows.find((row) => row.kind === 'mcp')).toMatchObject({ label: 'Filesystem' });
  });

  it.each([
    ['zh', ['使用外部工具', '外部工具', '添加外部服务']],
    ['en', ['Use an external tool', 'External tool', 'Add an external service']],
  ] as const)('keeps an invoked MCP row without a service name on the shared vocabulary (%s)', (language, expected) => {
    const copy = language === 'zh' ? zh : en;
    const tool = (id: string): ToolCapabilityView => ({ id: `tool:${id}`, label: id, source: 'mcp', callable: true, activatedForTurn: true });
    const rows = buildOverviewContextRows({
      tools: [tool('mcp_add_server'), tool('mcp_client'), tool('MCPUnified')],
      memoryActivities: [],
      contextItems: [],
      fallbacks: { denied: copy.outcomeWords['failed-approval-denied'].timeline.label, unnamedOutput: 'x', unknownCapability: 'x', humanToolLabels: copy.receiptPresentation.humanToolLabels },
    });
    // Rows are projected newest first: MCPUnified, mcp_client, mcp_add_server.
    expect(rows.filter((row) => row.kind === 'mcp').map((row) => row.label)).toEqual(expected);
  });

  it('surfaces blocked context without turning it into an approval card', () => {
    const rows = buildOverviewContextRows({
      tools: [{
        id: 'mcp:offline',
        label: 'offline-server',
        source: 'mcp',
        callable: false,
        blockedReason: 'Not connected',
        activatedForTurn: true,
      }],
      memoryActivities: [],
      contextItems: [],
      fallbacks: { denied: zh.outcomeWords['failed-approval-denied'].timeline.label, unnamedOutput: '未命名输出', unknownCapability: '未知能力', humanToolLabels: zh.receiptPresentation.humanToolLabels },
    });

    expect(rows).toEqual([expect.objectContaining({
      kind: 'mcp',
      blocked: true,
      detail: 'Not connected',
    })]);
  });

  it('keeps attachment category badges instead of mapping them through tool labels', () => {
    const rows = buildOverviewContextRows({
      tools: [],
      memoryActivities: [],
      contextItems: [
        { id: 'att:1', bucket: 'files', source: 'attachment', label: '合同.pdf', path: '/tmp/合同.pdf', detail: 'pdf' },
        { id: 'att:2', bucket: 'files', source: 'attachment', label: '报表.xlsx', path: '/tmp/报表.xlsx', detail: 'excel' },
        { id: 'att:3', bucket: 'files', source: 'attachment', label: 'notes.md', path: '/tmp/notes.md', detail: 'text' },
        { id: 'tool:1', bucket: 'files', source: 'tool', label: 'summary.md', path: '/tmp/summary.md', detail: 'Read' },
      ],
      fallbacks: {
        denied: zh.outcomeWords['failed-approval-denied'].timeline.label,
        unnamedOutput: '未命名输出',
        unknownCapability: '未知能力',
        humanToolLabels: zh.receiptPresentation.humanToolLabels,
      },
    });

    const byLabel = Object.fromEntries(rows.map((row) => [row.label, row.detail]));
    expect(byLabel).toEqual({
      '合同.pdf': 'pdf',
      '报表.xlsx': 'excel',
      'notes.md': 'text',
      'summary.md': '读取文件',
    });
  });
});
