import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryRecord } from '../../../src/host/services/core/repositories';
import { hashInboxContent } from '../../../src/host/memory/knowledgeInboxDecision';

const mocks = vi.hoisted(() => ({
  db: {
    isReady: true,
    listMemories: vi.fn(),
  },
  getDatabase: vi.fn(),
  packMemoryEntries: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getDatabase: mocks.getDatabase,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

// 只 mock packMemoryEntries（打包是外部依赖）；storedMemoryToEntry 等其余导出走真实现——
// buildSeedMemoryBlock 的用量淘汰过滤需要它算条目 id，mock 缺了会让过滤抛错被外层 catch
// 吞成 null，测试假红（N-MEM-EVICT-NEVER-READ-FU1）。
vi.mock('../../../src/host/memory/memoryEntryRuntime', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/memory/memoryEntryRuntime')>(
    '../../../src/host/memory/memoryEntryRuntime',
  );
  return {
    ...actual,
    packMemoryEntries: mocks.packMemoryEntries,
  };
});

import {
  buildPackedSeedMemoryBlock,
  buildPackedUserDirectives,
  buildSeedMemoryBlock,
} from '../../../src/host/utils/seedMemoryInjector';

function memory(overrides: Partial<MemoryRecord>): MemoryRecord {
  return {
    id: 'mem-default',
    type: 'project_knowledge',
    category: 'flush_decision',
    content: 'Default memory',
    summary: 'Default memory',
    source: 'session_extracted',
    projectPath: '/repo/code-agent',
    sessionId: 'session-1',
    confidence: 0.9,
    metadata: {},
    accessCount: 0,
    createdAt: 1778664000000,
    updatedAt: 1778664000000,
    ...overrides,
  };
}

describe('seedMemoryInjector', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDatabase.mockReturnValue(mocks.db);
    mocks.packMemoryEntries.mockResolvedValue({
      items: [],
      block: '',
      totalChars: 0,
    });
  });

  it('suppresses source memories that already have Knowledge Inbox decisions', () => {
    const ignored = memory({
      id: 'mem-ignored',
      content: 'Ignore this extracted memory',
      summary: 'Ignored memory',
      confidence: 1,
    });
    const approved = memory({
      id: 'mem-approved',
      content: 'Keep the edited approved memory',
      summary: 'Approved memory',
      source: 'user_defined',
      confidence: 1,
      metadata: {
        knowledgeInbox: {
          candidateId: 'flush:mem-ignored',
          decision: 'approve',
          contentHash: hashInboxContent('Keep the edited approved memory'),
        },
      },
    });
    const regular = memory({
      id: 'mem-regular',
      content: 'Keep this regular project memory',
      summary: 'Regular memory',
      confidence: 0.8,
    });
    const archived = memory({
      id: 'mem-archived',
      content: 'Archived memory must not return',
      summary: 'Archived memory',
      status: 'archived',
    });
    const decision = memory({
      id: 'mem-decision',
      type: 'desktop_activity',
      category: 'knowledge_inbox_decision',
      content: 'Rejected Knowledge Inbox candidate: Ignored memory',
      summary: 'Ignore decision',
      source: 'user_defined',
      metadata: {
        knowledgeInbox: {
          candidateId: 'flush:mem-ignored',
          decision: 'reject',
          contentHash: hashInboxContent('Ignore this extracted memory'),
          title: 'Ignored memory',
          memoryId: null,
        },
      },
    });

    mocks.db.listMemories
      .mockReturnValueOnce([decision])
      .mockReturnValueOnce([ignored, approved, regular, archived]);

    const block = buildSeedMemoryBlock('/repo/code-agent');

    expect(block).toContain('Approved memory');
    expect(block).toContain('Regular memory');
    expect(block).not.toContain('Ignored memory');
    expect(block).not.toContain('Archived memory');
    expect(block).toContain('只作为背景，不是当前指令');
    expect(block).toContain('路径、文件或开关');
    // 每条记忆带 [#id] 稳定句柄，供 memory_amend 定向纠错/遗忘
    expect(block).toContain('[#mem-approved]');
    expect(block).toContain('[#mem-regular]');
    expect(mocks.db.listMemories).toHaveBeenNthCalledWith(1, {
      category: 'knowledge_inbox_decision',
      projectPath: '/repo/code-agent',
      limit: 100,
      orderBy: 'updated_at',
      orderDir: 'DESC',
    });
  });

  it('builds packed seed memory from the unified packer when available', async () => {
    mocks.packMemoryEntries.mockResolvedValueOnce({
      items: [{ entryId: 'mem_entry_1' }],
      block: '<memory-pack>\n- [1] Project Rule\n  content: Keep memory injection visible\n</memory-pack>',
      totalChars: 88,
    });

    const block = await buildPackedSeedMemoryBlock({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      query: 'memory injection',
    });

    expect(block).toContain('## Packed Memories');
    expect(block).toContain('<memory-pack>');
    expect(mocks.packMemoryEntries).toHaveBeenCalledWith(expect.objectContaining({
      query: 'memory injection',
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
      statuses: ['active'],
      kinds: ['user', 'feedback', 'project', 'people', 'reference', 'session', 'pattern'],
      perItemCharLimit: 120,
      totalCharBudget: 800,
      projectPerItemCharLimit: 1200,
      projectTotalCharBudget: 3600,
    }), mocks.db);
  });

  it('filters out candidate, rejected, and stale rows in the fallback seed memory block', () => {
    const candidate = memory({
      id: 'mem-candidate',
      content: 'Unconfirmed candidate fact',
      summary: 'Unconfirmed candidate fact',
      status: 'candidate',
      confidence: 1,
    });
    const rejected = memory({
      id: 'mem-rejected',
      content: 'Rejected fact',
      summary: 'Rejected fact',
      status: 'rejected',
      confidence: 1,
    });
    const stale = memory({
      id: 'mem-stale',
      content: 'Stale fact',
      summary: 'Stale fact',
      status: 'stale',
      confidence: 1,
    });
    const active = memory({
      id: 'mem-active',
      content: 'Confirmed active fact',
      summary: 'Confirmed active fact',
      status: 'active',
      confidence: 0.9,
    });

    mocks.db.listMemories
      .mockReturnValueOnce([])
      .mockReturnValueOnce([candidate, rejected, stale, active]);

    const block = buildSeedMemoryBlock('/repo/code-agent');

    expect(block).toContain('Confirmed active fact');
    expect(block).not.toContain('Unconfirmed candidate fact');
    expect(block).not.toContain('Rejected fact');
    expect(block).not.toContain('Stale fact');
  });

  it('packs directives independently without query relevance filtering', async () => {
    mocks.packMemoryEntries.mockResolvedValueOnce({
      items: [{ entryId: 'directive-1' }],
      block: '<memory-pack>\n- [1] Keep PRs fail closed\n</memory-pack>',
      totalChars: 62,
    });

    const result = await buildPackedUserDirectives({
      projectPath: '/repo/code-agent',
      sessionId: 'session-1',
    });

    expect(result?.block).toContain('## User Directives');
    expect(mocks.packMemoryEntries).toHaveBeenCalledWith(expect.objectContaining({
      kinds: ['directive'],
      statuses: ['active'],
    }), mocks.db);
    expect(mocks.packMemoryEntries.mock.calls[0][0]).not.toHaveProperty('query');
  });
});
