import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildInboxItems,
  buildMemoryInboxResolvePayload,
  hashInboxContent,
} from '../../../src/renderer/components/features/settings/tabs/memoryAuditClient';
import { en, zh } from '../../../src/renderer/i18n';
import { KnowledgeInboxList } from '../../../src/renderer/components/features/settings/tabs/KnowledgeInboxSection';
import {
  LightMemoryHealthPanel,
  MemoryInjectionTraceList,
} from '../../../src/renderer/components/features/settings/tabs/MemoryDiagnosticsSections';

describe('设置 → 记忆：Knowledge Inbox 与诊断分区（自 KnowledgeMemoryPanel 搬入）', () => {
  it('builds inbox candidates from extracted session memories and recent conversations', () => {
    const inboxItems = buildInboxItems({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: [
          '- **2026-05-13**: "Memory audit" — Light Memory, seed-memory',
        ],
      },
      databaseMemories: [
        {
          id: 'mem-2',
          type: 'project_knowledge',
          category: 'flush_decision',
          content: 'Knowledge 面板只读，不做 CRUD',
          summary: 'Knowledge 面板只读',
          source: 'session_extracted',
          projectPath: '/repo/code-agent',
          sessionId: 'session-1',
          confidence: 0.9,
          accessCount: 0,
          createdAt: 1778664100000,
          updatedAt: 1778664100000,
          lastAccessedAt: null,
          metadata: {},
        },
      ],
      seedCandidates: [],
    });

    expect(inboxItems.map((item) => item.kind)).toContain('候选项目知识');
    expect(inboxItems.map((item) => item.kind)).toContain('会话结论');
    expect(inboxItems[0].source).toContain('压缩前提取');
    expect(inboxItems[0].reason).toContain('稳定项目知识');
    expect(inboxItems[0].content).toBe('Knowledge 面板只读，不做 CRUD');
  });

  it('hides inbox candidates that already have a user decision', () => {
    const inboxItems = buildInboxItems({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: [],
      },
      databaseMemories: [
        {
          id: 'mem-2',
          type: 'project_knowledge',
          category: 'flush_decision',
          content: 'Knowledge Inbox 需要支持采纳和忽略',
          summary: 'Inbox 处理动作',
          source: 'session_extracted',
          projectPath: '/repo/code-agent',
          sessionId: 'session-1',
          confidence: 0.9,
          accessCount: 0,
          createdAt: 1778664100000,
          updatedAt: 1778664100000,
          lastAccessedAt: null,
          metadata: {},
        },
        {
          id: 'mem-approved',
          type: 'project_knowledge',
          category: 'pattern',
          content: 'Approved pattern memory',
          summary: 'Approved pattern',
          source: 'user_defined',
          projectPath: '/repo/code-agent',
          sessionId: 'session-1',
          confidence: 1,
          accessCount: 0,
          createdAt: 1778664200000,
          updatedAt: 1778664200000,
          lastAccessedAt: null,
          metadata: {
            knowledgeInbox: {
              candidateId: 'pattern:mem-approved',
              decision: 'approve',
            },
          },
        },
      ],
      seedCandidates: [],
      inboxDecisions: [
        {
          candidateId: 'flush:mem-2',
          decision: 'reject',
          contentHash: hashInboxContent('Knowledge Inbox 需要支持采纳和忽略'),
          title: 'Inbox 处理动作',
          kind: '候选项目知识',
          source: '压缩前提取',
          reason: '用户已忽略',
          decidedAt: 1778664300000,
          memoryId: null,
          decisionMemoryId: 'mem-decision',
        },
      ],
    });

    expect(inboxItems).toEqual([]);
  });

  it('hides recent conversation candidates by stable content hash', () => {
    const recentLine = '- **2026-05-13**: "Memory audit" — Light Memory, seed-memory';
    const inboxItems = buildInboxItems({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: [recentLine],
      },
      databaseMemories: [],
      seedCandidates: [],
      inboxDecisions: [
        {
          candidateId: 'conversation:99',
          decision: 'reject',
          contentHash: hashInboxContent(recentLine.replace(/^- /, '').trim()),
          title: 'Memory audit',
          kind: '会话结论',
          source: '~/.code-agent/memory/recent-conversations.md',
          reason: '用户已忽略',
          decidedAt: 1778664300000,
          memoryId: null,
          decisionMemoryId: 'mem-decision',
        },
      ],
    });

    expect(inboxItems).toEqual([]);
  });

  it('builds resolve payloads with source, reason, and edited content', () => {
    const [item] = buildInboxItems({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: [],
      },
      databaseMemories: [
        {
          id: 'mem-2',
          type: 'project_knowledge',
          category: 'flush_decision',
          content: 'Knowledge Inbox 需要支持采纳和忽略',
          summary: 'Inbox 处理动作',
          source: 'session_extracted',
          projectPath: '/repo/code-agent',
          sessionId: 'session-1',
          confidence: 0.9,
          accessCount: 0,
          createdAt: 1778664100000,
          updatedAt: 1778664100000,
          lastAccessedAt: null,
          metadata: {},
        },
      ],
      seedCandidates: [],
    });

    expect(buildMemoryInboxResolvePayload(item, 'approve', {
      content: '编辑后的知识',
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
    })).toMatchObject({
      candidateId: 'flush:mem-2',
      decision: 'approve',
      content: '编辑后的知识',
      title: 'Inbox 处理动作',
      source: expect.stringContaining('压缩前提取'),
      reason: expect.stringContaining('稳定项目知识'),
      kind: '候选项目知识',
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
    });
  });

  it('renders inbox action buttons, edit form, and item status', () => {
    const item = {
      id: 'flush:mem-2',
      contentHash: hashInboxContent('Knowledge Inbox 需要支持采纳和忽略'),
      kind: '候选项目知识' as const,
      title: 'Inbox 处理动作',
      summary: 'Knowledge Inbox 需要支持采纳和忽略',
      content: 'Knowledge Inbox 需要支持采纳和忽略',
      source: '压缩前提取 · /repo/code-agent · session session-1',
      reason: '压缩前识别为关键决策，需要用户后续确认是否沉淀成稳定项目知识。',
      updatedAt: 1778664100000,
    };

    const html = renderToStaticMarkup(
      React.createElement(KnowledgeInboxList, {
        items: [item],
        editingId: 'flush:mem-2',
        draftById: { 'flush:mem-2': '编辑后的知识' },
        statusById: { 'flush:mem-2': 'approving' },
        errorById: { 'flush:mem-2': 'Unknown action: memoryInboxResolve' },
        onApprove: () => {},
        onReject: () => {},
        onEdit: () => {},
        onDraftChange: () => {},
        onCancelEdit: () => {},
        onApproveEdit: () => {},
      }),
    );

    expect(html).toContain('采纳中');
    expect(html).toContain('保存采纳');
    expect(html).toContain('编辑后的知识');
    expect(html).toContain('Unknown action: memoryInboxResolve');

    const idleHtml = renderToStaticMarkup(
      React.createElement(KnowledgeInboxList, {
        items: [item],
        editingId: null,
        draftById: {},
        statusById: {},
        errorById: {},
        onApprove: () => {},
        onReject: () => {},
        onEdit: () => {},
        onDraftChange: () => {},
        onCancelEdit: () => {},
        onApproveEdit: () => {},
      }),
    );

    expect(idleHtml).toContain('采纳');
    expect(idleHtml).toContain('编辑采纳');
    expect(idleHtml).toContain('忽略');
  });

  it('renders Light Memory health issues and rebuild result', () => {
    const html = renderToStaticMarkup(
      React.createElement(LightMemoryHealthPanel, {
        health: {
          totalFiles: 3,
          indexExists: true,
          indexLineCount: 12,
          indexTooLong: false,
          missingInIndex: ['project_rules.md'],
          orphanInIndex: ['deleted.md'],
          invalidFrontmatter: [{ filename: 'broken.md', reason: 'missing description' }],
          unreadableFiles: [],
          duplicateNames: [],
          duplicateDescriptions: [],
        },
        rebuildResult: {
          indexPath: '/tmp/memory/INDEX.md',
          totalFiles: 3,
          indexedFiles: 2,
          skippedFiles: [{ filename: 'broken.md', reason: 'missing description' }],
        },
        isLoading: false,
        isRebuilding: false,
        onRebuild: () => {},
      }),
    );

    expect(html).toContain('记忆文件');
    expect(html).not.toContain('Light Memory');
    expect(html).toContain('3 项');
    expect(html).toContain('1 条记忆还没进目录');
    expect(html).not.toContain('project_rules.md');
    expect(html).toContain('已索引 2/3');
  });

  it('renders injection traces without memory body content', () => {
    const html = renderToStaticMarkup(
      React.createElement(MemoryInjectionTraceList, {
        traces: [
          {
            id: 'session-1:memory_index:1778665200000:0',
            blockType: 'memory_index',
            trigger: 'memory_intent',
            chars: 120,
            injected: true,
            source: 'light-memory-index',
            count: 3,
            timestamp: 1778665200000,
            sessionId: 'session-1',
          },
          {
            id: 'session-1:seed-memory:1778665300000:1',
            blockType: 'seed-memory',
            trigger: 'session_start_error',
            chars: 0,
            injected: false,
            source: 'database-seed',
            count: 0,
            timestamp: 1778665300000,
            sessionId: 'session-1',
          },
        ],
      }),
    );

    expect(html).toContain('对话中用到的记忆');
    expect(html).not.toContain('Injection Trace');
    expect(html).toContain('记忆目录');
    expect(html).not.toContain('memory_index');
    expect(html).not.toContain('seed-memory');
    expect(html).toContain('对话提到相关内容');
    expect(html).not.toContain('memory_intent');
    expect(html).not.toContain('session_start_error');
    expect(html).toContain('120 字符');
    expect(html).not.toContain('chars');
    expect(html).toContain('已带上');
    expect(html).toContain('未带上');
    expect(html.replace(/<[^>]+>/g, ' ')).not.toMatch(/injection|注入/i);
    expect(html).not.toContain('Stored Memories');
  });

  it('parses recent conversation lines with and without project tags into plain cards without internal leaks', () => {
    const forbidden = ['recent-conversations', '.code-agent', '[project:', 'proj_', '**'];
    const cases = [
      '- **2026-12-15** [project:proj_3cc92377d064]: "Bill review" — flag items over 1000, user declined saving',
      '- **2026-12-15**: "Bill review" — flag items over 1000, user declined saving',
    ];

    for (const line of cases) {
      const [item] = buildInboxItems({
        projectPath: '/repo/code-agent',
        sessionId: 'session-1',
        lightFiles: [],
        lightStats: {
          totalFiles: 0,
          byType: {},
          sessionStats: null,
          recentConversations: [line],
        },
        databaseMemories: [],
        seedCandidates: [],
      }, en);

      expect(item.title).toBe('Bill review');
      expect(item.summary).toBe('flag items over 1000, user declined saving');
      expect(item.content).toBe('Bill review — flag items over 1000, user declined saving');
      expect(item.source).toBe('Recent conversation');
      expect(item.reason).toBe('Helps Neo remember a takeaway from a recent conversation.');
      expect(item.updatedAt).not.toBeNull();
      const parsedDate = new Date(item.updatedAt!);
      expect(parsedDate.getFullYear()).toBe(2026);
      expect(parsedDate.getMonth()).toBe(11);
      expect(parsedDate.getDate()).toBe(15);

      for (const [field, value] of Object.entries(item)) {
        if (field === 'id' || field === 'contentHash') continue;
        const text = String(value ?? '');
        for (const token of forbidden) {
          expect(text, `field ${field} should not contain ${token}`).not.toContain(token);
        }
      }
    }

    const [fallbackItem] = buildInboxItems({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: ['- Unstructured summary note'],
      },
      databaseMemories: [],
      seedCandidates: [],
    }, zh);
    expect(fallbackItem.title).toBe('最近会话 1');
    expect(fallbackItem.source).toBe('最近的对话');
    expect(fallbackItem.source).not.toContain('recent-conversations');
    expect(fallbackItem.source).not.toContain('.code-agent');
  });

  it('omits projectPath and sessionId from session_extracted candidate sources', () => {
    const payload = {
      projectPath: '/Users/demo/secret-workspace',
      sessionId: 'sess_99887766',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: [],
      },
      databaseMemories: [
        {
          id: 'mem-session-1',
          type: 'project_knowledge' as const,
          category: 'flush_decision',
          content: 'Always use concise weekly report headings',
          summary: 'Weekly report headings',
          source: 'session_extracted' as const,
          projectPath: '/Users/demo/secret-workspace',
          sessionId: 'sess_99887766',
          confidence: 0.9,
          accessCount: 0,
          createdAt: 1778664100000,
          updatedAt: 1778664100000,
          lastAccessedAt: null,
          metadata: {},
        },
      ],
      seedCandidates: [],
    };

    const [zhItem] = buildInboxItems(payload, zh);
    const [enItem] = buildInboxItems(payload, en);
    expect(zhItem.source).toBe('压缩前提取');
    expect(enItem.source).toBe('Extracted before compaction');
    for (const source of [zhItem.source, enItem.source]) {
      expect(source).not.toContain('/Users/demo/secret-workspace');
      expect(source).not.toContain('sess_99887766');
    }
  });

  it('hides recent conversation candidates when a decision matches the hash of the resolved payload content', () => {
    const recentLine = '- **2026-12-15** [project:proj_3cc92377d064]: "Bill review" — flag items over 1000, user declined saving';
    const baseData = {
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      lightFiles: [],
      lightStats: {
        totalFiles: 0,
        byType: {},
        sessionStats: null,
        recentConversations: [recentLine],
      },
      databaseMemories: [],
      seedCandidates: [],
    };

    const [item] = buildInboxItems(baseData, en);
    const resolvePayload = buildMemoryInboxResolvePayload(item, 'reject');
    expect(resolvePayload.content).toBe('Bill review — flag items over 1000, user declined saving');

    const hiddenItems = buildInboxItems({
      ...baseData,
      inboxDecisions: [
        {
          candidateId: 'conversation:99',
          decision: 'reject',
          contentHash: hashInboxContent(resolvePayload.content),
          title: resolvePayload.title,
          kind: resolvePayload.kind,
          source: resolvePayload.source,
          reason: resolvePayload.reason,
          decidedAt: 1778664300000,
          memoryId: null,
          decisionMemoryId: 'mem-decision-new',
        },
      ],
    }, en);

    expect(hiddenItems).toEqual([]);
  });
});
