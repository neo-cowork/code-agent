// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MemoryChangeJournalResult,
  MemoryEntry,
  MemoryEntryListResult,
} from '../../../src/shared/contract/memory';

let currentLanguage: 'zh' | 'en' = 'zh';

const invokeDomainMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invokeDomain: invokeDomainMock },
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(vi.fn(), { getState: () => ({ switchSession: vi.fn(async () => undefined) }) }),
}));

vi.mock('../../../src/renderer/stores/sessionUIStore', () => ({
  useSessionUIStore: Object.assign(vi.fn(), { getState: () => ({ setPendingSearchJump: vi.fn() }) }),
}));

vi.mock('../../../src/renderer/stores/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/stores/appStore')>();
  return {
    ...actual,
    useAppStore: Object.assign(
      vi.fn(() => ({ language: currentLanguage, setLanguage: vi.fn(), cloudUIStrings: {} })),
      { getState: () => ({ setShowSettings: vi.fn(), workingDirectory: '/repo/demo' }) },
    ),
  };
});

import { MemoryEntriesManager } from '../../../src/renderer/components/features/settings/tabs/MemoryEntriesManager';

const now = Date.parse('2026-12-15T08:00:00.000Z');

function makeEntry(overrides: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: 'mem_entry_1',
    schemaVersion: 2,
    status: 'active',
    kind: 'user',
    scope: 'global',
    title: 'Memory title',
    summary: 'Memory summary',
    content: 'Memory body',
    source: { kind: 'light_file', sourceOfTruth: 'light_file', filePath: 'note.md' },
    evidence: [],
    sessionId: null,
    confidence: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function mockEntries(entries: MemoryEntry[]): void {
  invokeDomainMock.mockImplementation(async (_domain: string, action: string) => {
    if (action === 'memoryEntries') {
      return {
        entries,
        sourceCounts: {
          light_file: entries.filter((item) => item.source.sourceOfTruth === 'light_file').length,
          db_memory: entries.filter((item) => item.source.sourceOfTruth === 'db_memory').length,
        },
      } satisfies MemoryEntryListResult;
    }
    if (action === 'memoryEntryJournal') {
      return { rows: [] } satisfies MemoryChangeJournalResult;
    }
    throw new Error(`unexpected action ${action}`);
  });
}

const manualEntry = makeEntry({
  id: 'mem_manual',
  title: 'Short Chinese replies',
  source: { kind: 'manual', sourceOfTruth: 'light_file', filePath: 'manual.md' },
});

const fileEntry = makeEntry({
  id: 'mem_file',
  title: 'Team standup schedule',
  source: { kind: 'light_file', sourceOfTruth: 'light_file', filePath: 'standup.md' },
});

const dbEntry = makeEntry({
  id: 'mem_db',
  title: 'Quarterly budget rules',
  source: { kind: 'db_memory', sourceOfTruth: 'db_memory', memoryId: 'db_1' },
});

beforeEach(() => {
  vi.clearAllMocks();
  currentLanguage = 'zh';
});

afterEach(() => {
  cleanup();
});

describe('MemoryEntriesManager total stats caption', () => {
  it.each([
    {
      language: 'zh' as const,
      totalLabel: '总数',
      allExpected: '1 条手动添加 · 1 条来自记忆文件 · 1 条来自应用内记忆',
      manualOnlyExpected: '1 条手动添加',
    },
    {
      language: 'en' as const,
      totalLabel: 'Total',
      allExpected: '1 added manually · 1 from memory files · 1 from in-app memory',
      manualOnlyExpected: '1 added manually',
    },
  ])('counts manual, memory file, and in-app memory separately in $language', async ({
    language,
    totalLabel,
    allExpected,
    manualOnlyExpected,
  }) => {
    currentLanguage = language;
    mockEntries([manualEntry, fileEntry, dbEntry]);

    render(<MemoryEntriesManager />);
    await screen.findAllByTestId('memory-entry-row');
    const allTotalCard = screen.getByText(totalLabel, { exact: true }).parentElement!;
    expect(allTotalCard.textContent).toContain(allExpected);
    expect(screen.getByText(allExpected, { exact: true })).toBeTruthy();

    cleanup();
    mockEntries([manualEntry]);
    render(<MemoryEntriesManager />);
    await screen.findAllByTestId('memory-entry-row');
    const manualTotalCard = screen.getByText(totalLabel, { exact: true }).parentElement!;
    const captionEl = manualTotalCard.children[2];
    expect(captionEl.textContent).toBe(manualOnlyExpected);
  });
});
