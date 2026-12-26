// ============================================================================
// MemoryEntriesManager — 变更历史里「打开这次唤醒的会话」
// （N-MEM-JOURNAL-SOURCEJUMP-FU1-FU1-FIX ① ③）
// ============================================================================
// 手动添加的记忆被角色唤醒改写后，条目本身没有来源会话（source.kind=manual、
// sessionId=null、evidence 不带 sessionId），唤醒会话只在那一行 journal 的
// session_id 上。历史行给按钮，打开的就是那行的 session_id；条目头部来源不变。
// 夹具形状取自真实 Web 唤醒后 memoryEntries / memoryEntryJournal 的 API 原文。
// ============================================================================

// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MemoryChangeJournalRow,
  MemoryEntry,
  MemoryEntryListResult,
} from '../../../src/shared/contract/memory';

const invokeDomainMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invokeDomain: invokeDomainMock },
}));

const target = vi.hoisted(() => ({ currentSessionId: '' }));
const switchSessionMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(vi.fn(), { getState: () => ({ ...target, switchSession: switchSessionMock }) }),
}));

const setPendingSearchJumpMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/stores/sessionUIStore', () => ({
  useSessionUIStore: Object.assign(vi.fn(), { getState: () => ({
    pendingSearchJump: setPendingSearchJumpMock.mock.lastCall?.[0],
    setPendingSearchJump: setPendingSearchJumpMock,
  }) }),
}));

const setShowSettingsMock = vi.hoisted(() => vi.fn());
const languageHolder = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/stores/appStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/stores/appStore')>();
  return {
    ...actual,
    useAppStore: Object.assign(
      vi.fn(() => ({ language: languageHolder.current, setLanguage: vi.fn(), cloudUIStrings: {} })),
      { getState: () => ({ setShowSettings: setShowSettingsMock }) },
    ),
  };
});

import { MemoryEntriesManager } from '../../../src/renderer/components/features/settings/tabs/MemoryEntriesManager';

const WAKE_SESSION = 'session_1796414676286_17571790';
const OLD_TEXT = 'Dispatch deadline: 12 December. Check handover for changes.';
const NEW_TEXT = 'Dispatch deadline: 18 December, 17:00. Keep the blue-label check by the warehouse lead.';

/** 手动添加 → 被唤醒改写后的真实形状：来源手动、无会话、证据行不带 sessionId */
function amendedManualEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: 'mem_entry_eca15c76',
    schemaVersion: 2,
    status: 'active',
    deprecatedBy: null,
    supersedes: null,
    kind: 'project',
    scope: 'project',
    title: NEW_TEXT,
    summary: NEW_TEXT,
    content: NEW_TEXT,
    source: { kind: 'manual', sourceOfTruth: 'light_file', filePath: 'memory-eca15c76.md', importProvenance: null },
    evidence: [{ filePath: 'memory-eca15c76.md', source: 'manual' }],
    projectPath: '/tmp/neo-workspace',
    sessionId: null,
    confidence: 1,
    createdAt: 1796414590553,
    updatedAt: 1796414732652,
    accessCount: 0,
    lastAccessedAt: null,
    lastChange: { actor: 'role_wake', operation: 'update', timestamp: 1796414732652 },
    ...overrides,
  };
}

function snapshot(content: string): string {
  return JSON.stringify({ summary: content, status: 'active', content });
}

function wakeUpdateRow(overrides: Partial<MemoryChangeJournalRow> = {}): MemoryChangeJournalRow {
  return {
    id: 3,
    timestamp: 1796414732652,
    operation: 'update',
    memoryId: 'mem_1796414591499_zfxmzk1nn',
    entryId: 'mem_entry_eca15c76',
    actor: 'role_wake',
    beforeContent: snapshot(OLD_TEXT),
    afterContent: snapshot(NEW_TEXT),
    sessionId: WAKE_SESSION,
    ...overrides,
  };
}

function manualCreateRow(overrides: Partial<MemoryChangeJournalRow> = {}): MemoryChangeJournalRow {
  return {
    id: 1,
    timestamp: 1796414591742,
    operation: 'create',
    memoryId: 'mem_1796414591499_zfxmzk1nn',
    entryId: 'mem_entry_eca15c76',
    actor: 'user_manual',
    beforeContent: null,
    afterContent: snapshot(OLD_TEXT),
    sessionId: null,
    ...overrides,
  };
}

function mockBackend(options: {
  entries: MemoryEntry[];
  journal: MemoryChangeJournalRow[];
  sessionExists?: boolean | 'throw';
}): void {
  invokeDomainMock.mockImplementation(async (domain: string, action: string) => {
    if (domain === 'domain:session' && action === 'sessionExists') {
      if (options.sessionExists === 'throw') throw new Error('probe exploded');
      return options.sessionExists === true;
    }
    if (action === 'memoryEntries') {
      return { entries: options.entries, sourceCounts: { light_file: options.entries.length, db_memory: 0 } } satisfies MemoryEntryListResult;
    }
    if (action === 'memoryEntryJournal') return { rows: options.journal };
    throw new Error(`unexpected invoke ${domain}/${action}`);
  });
}

const sessionCalls = () => invokeDomainMock.mock.calls.filter(([domain]) => domain === 'domain:session');

beforeEach(() => {
  vi.clearAllMocks();
  target.currentSessionId = WAKE_SESSION;
  languageHolder.current = 'zh';
});

afterEach(() => {
  cleanup();
});

describe('MemoryEntriesManager — open the wake session from change history (FIX ①)', () => {
  it('opens exactly the journal row session_id of the role_wake update on a manual entry', async () => {
    mockBackend({ entries: [amendedManualEntry()], journal: [wakeUpdateRow(), manualCreateRow()], sessionExists: true });
    render(<MemoryEntriesManager />);

    const rows = await screen.findAllByTestId('memory-entry-history-row');
    expect(rows).toHaveLength(2);
    const wakeRow = within(rows[0]);
    expect(rows[0].textContent).toContain('更新');
    expect(rows[0].textContent).toContain('角色唤醒');
    // 原始会话 id 不再外露，换成按钮
    expect(rows[0].textContent).not.toContain(WAKE_SESSION.slice(0, 12));
    const openButton = wakeRow.getByTestId('memory-entry-history-open-wake');
    expect(openButton.textContent).toBe('打开这次唤醒的会话');
    // 条目头部来源保持原样：手动条目没有来源会话块
    expect(screen.queryByTestId('memory-entry-source-session')).toBeNull();
    expect(screen.getByTestId('memory-entry-manual-badge').textContent).toBe('手动添加');

    fireEvent.click(openButton);

    await waitFor(() => expect(switchSessionMock).toHaveBeenCalledWith(WAKE_SESSION));
    expect(sessionCalls()).toEqual([['domain:session', 'sessionExists', { sessionId: WAKE_SESSION }]]);
    expect(setShowSettingsMock).toHaveBeenCalledWith(false);
    expect(setPendingSearchJumpMock).toHaveBeenCalledWith(expect.objectContaining({ sessionId: WAKE_SESSION, query: '' }));
    expect(setPendingSearchJumpMock.mock.calls[0][0]).not.toHaveProperty('messageId');
    expect(screen.queryByTestId('memory-entry-history-wake-reason')).toBeNull();
  });

  it.each(['reject', 'wrong session', 'superseded'])('cleans up only its own failed wake jump: %s', async (failure) => {
    mockBackend({ entries: [amendedManualEntry()], journal: [wakeUpdateRow()], sessionExists: true });
    const newer = { sessionId: WAKE_SESSION, query: 'risks', createdAt: Date.now() };
    switchSessionMock.mockImplementationOnce(async () => {
      if (failure === 'reject') throw new Error('switch failed');
      target.currentSessionId = 'other';
      if (failure === 'superseded') setPendingSearchJumpMock(newer);
    });
    render(<MemoryEntriesManager />);
    fireEvent.click(await screen.findByTestId('memory-entry-history-open-wake'));
    await waitFor(() => expect(switchSessionMock).toHaveBeenCalledWith(WAKE_SESSION));
    expect(setPendingSearchJumpMock.mock.calls[0][0]).toMatchObject({ sessionId: WAKE_SESSION, query: '' });
    expect(setPendingSearchJumpMock.mock.lastCall?.[0]).toBe(failure === 'superseded' ? newer : null);
  });

  it('shows "这次会话已删除" instead of jumping when the wake session no longer exists', async () => {
    mockBackend({ entries: [amendedManualEntry()], journal: [wakeUpdateRow(), manualCreateRow()], sessionExists: false });
    render(<MemoryEntriesManager />);

    const openButton = await screen.findByTestId('memory-entry-history-open-wake');
    fireEvent.click(openButton);

    const reason = await screen.findByTestId('memory-entry-history-wake-reason');
    expect(reason.textContent).toBe('这次会话已删除');
    expect(switchSessionMock).not.toHaveBeenCalled();
    expect(setShowSettingsMock).not.toHaveBeenCalled();
    expect((screen.getByTestId('memory-entry-history-open-wake') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the button and gives a reason when existence cannot be confirmed', async () => {
    mockBackend({ entries: [amendedManualEntry()], journal: [wakeUpdateRow()], sessionExists: 'throw' });
    render(<MemoryEntriesManager />);

    fireEvent.click(await screen.findByTestId('memory-entry-history-open-wake'));

    const reason = await screen.findByTestId('memory-entry-history-wake-reason');
    expect(reason.textContent).toBe('暂时无法确认这次会话是否还在');
    expect(switchSessionMock).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByTestId('memory-entry-history-open-wake') as HTMLButtonElement).disabled).toBe(false));
  });

  it('uses the English labels in the English UI', async () => {
    languageHolder.current = 'en';
    mockBackend({ entries: [amendedManualEntry()], journal: [wakeUpdateRow()], sessionExists: false });
    render(<MemoryEntriesManager />);

    const openButton = await screen.findByTestId('memory-entry-history-open-wake');
    expect(openButton.textContent).toBe("Open this wake's conversation");
    fireEvent.click(openButton);
    expect((await screen.findByTestId('memory-entry-history-wake-reason')).textContent).toBe('This conversation was deleted');
  });
});

describe('MemoryEntriesManager — no wake action without a role wake (FIX ③ negative control)', () => {
  it('a manual entry that no wake changed has no wake-source action', async () => {
    mockBackend({
      entries: [amendedManualEntry({ title: OLD_TEXT, summary: OLD_TEXT, content: OLD_TEXT, lastChange: { actor: 'user_manual', operation: 'create', timestamp: 1796414591742 } })],
      journal: [manualCreateRow()],
      sessionExists: true,
    });
    render(<MemoryEntriesManager />);

    const rows = await screen.findAllByTestId('memory-entry-history-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('手动');
    expect(screen.queryByTestId('memory-entry-history-open-wake')).toBeNull();
    expect(screen.queryByTestId('memory-entry-source-session')).toBeNull();
    expect(sessionCalls()).toEqual([]);
  });

  it('other actors with a session id and a role_wake row without a usable session id get no wake action', async () => {
    mockBackend({
      entries: [amendedManualEntry()],
      journal: [
        wakeUpdateRow({ id: 9, sessionId: null }),
        wakeUpdateRow({ id: 8, sessionId: '***REDACTED***' }),
        wakeUpdateRow({ id: 7, actor: 'dream', sessionId: 'session_dream_1' }),
        manualCreateRow({ id: 6, sessionId: 'session_manual_1' }),
      ],
      sessionExists: true,
    });
    render(<MemoryEntriesManager />);

    const rows = await screen.findAllByTestId('memory-entry-history-row');
    expect(rows).toHaveLength(4);
    expect(screen.queryByTestId('memory-entry-history-open-wake')).toBeNull();
    expect(sessionCalls()).toEqual([]);
  });
});
