// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryTab } from '../../../src/renderer/components/features/settings/tabs/MemoryTab';
import { useAuthStore } from '../../../src/renderer/stores/authStore';

const state = vi.hoisted(() => ({ lang: 'zh' as 'zh' | 'en', invokeDomain: vi.fn() }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[state.lang], language: state.lang }) };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn(), invokeDomain: state.invokeDomain },
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ pickNativeFile: vi.fn() }));
vi.mock('../../../src/renderer/utils/platform', () => ({ isTauriMode: () => false, isWebMode: () => true }));

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
  state.invokeDomain.mockReset();
});

it.each(['zh', 'en'] as const)('renders readable memory statistics and import differences in %s', async (lang) => {
  state.lang = lang;
  useAuthStore.setState({ user: { id: 'admin', email: 'admin@example.com', isAdmin: true } });
  const zh = lang === 'zh';
  const title = zh ? '周报偏好' : 'Weekly reports';
  const items = [
    { status: 'add', reason: 'new-entry', incomingTitle: title },
    { status: 'skip', reason: 'invalid-entry' },
    { status: 'skip', reason: 'duplicate-in-bundle' },
    { status: 'skip', reason: 'same-content' },
    { status: 'conflict', reason: 'incoming-would-replace-light-source', incomingTitle: ' ', existingTitle: title },
    { status: 'update', reason: 'same-id-different-content' },
    { status: 'skip', reason: 'unknown-raw-code', incomingTitle: 'mem_entry_6' },
  ].map((item, index) => ({ ...item, entryId: `mem_entry_${index}`, sourceOfTruth: 'light_file' }));
  state.invokeDomain.mockImplementation(async (_domain, action) => {
    if (action === 'lightList') return [];
    if (action === 'memoryAudit') return {
      injectionTraces: [], databaseMemories: [], lightFiles: [], seedCandidates: [], lightStats: { recentConversations: [] },
    };
    if (action === 'memoryImportV2DryRun') {
      return { schemaVersion: 2, incomingCount: 7, existingCount: 3, added: 1, updated: 1, conflicted: 1, skipped: 4, items };
    }
  });
  render(<MemoryTab />);
  const backup = { schemaVersion: 2, exportedAt: 1, entries: [], index: {}, evidenceManifest: [], sourceCounts: {} };
  const file = { name: 'backup.json', text: async () => JSON.stringify(backup) };
  fireEvent.change(await screen.findByTestId('memory-import-file-input'), { target: { files: [file] } });
  const table = (await screen.findAllByText(title))[0].closest('table')!;
  const rows = within(table).getAllByRole<HTMLTableRowElement>('row');
  expect(table.textContent).not.toMatch(/mem_entry_|new-entry|invalid-entry|duplicate-in-bundle|same-content|incoming-would-replace-light-source|same-id-different-content|unknown-raw-code/);
  expect(rows[0].cells[1].textContent).toBe(zh ? '记忆名称' : 'Memory name');
  expect(rows[1].cells[1].textContent).toBe(title);
  expect(rows[5].cells[1].textContent).toBe(title);
  for (const index of [2, 7]) expect(rows[index].cells[1].textContent).toBe(zh ? '未命名记忆' : 'Untitled memory');
  expect(rows.slice(1).map(row => row.cells[3].textContent)).toEqual(zh ? [
    '本地还没有这条记忆', '记忆内容不完整', '备份中有重复的记忆', '与已有记忆相同',
    '会替换已有的记忆文件', '与已有记忆的内容不同', '暂无详细说明',
  ] : [
    'New to this device', 'Incomplete memory', 'Duplicate in the backup', 'Matches an existing memory',
    'Would replace an existing memory file', 'Content differs from the existing memory', 'No details available',
  ]);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: zh ? '包含冲突项' : 'Include conflicts' }).checked).toBe(false);
  expect(document.body.textContent).toContain(zh ? 'Neo 可以在对话中参考' : 'Neo can use these in conversations');
  expect(screen.getByText(zh ? /^Neo 会定期合并/ : /^Neo periodically combines/).textContent)
    .not.toMatch(/健康门|health-gated|\btokens?\b/i);
  expect(screen.getByText(zh ? /^查看对话中使用过的记忆/ : /^See which memories were used/).textContent)
    .not.toMatch(/注入|injection/i);
});
