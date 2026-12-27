// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const state = vi.hoisted(() => ({ lang: 'zh' as 'zh' | 'en' }));
const invoke = vi.hoisted(() => vi.fn());
const invokeDomain = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: state.lang === 'zh' ? zh : en, language: state.lang }) };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke, invokeDomain },
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ pickNativeFile: vi.fn() }));
vi.mock('../../../src/renderer/utils/platform', () => ({
  isTauriMode: () => false,
  isWebMode: () => false,
}));

import { MemoryTab } from '../../../src/renderer/components/features/settings/tabs/MemoryTab';
import { buildInboxItems, buildModelUsageRows } from '../../../src/renderer/components/features/settings/tabs/memoryAuditClient';
import { useAuthStore } from '../../../src/renderer/stores/authStore';

beforeEach(() => {
  state.lang = 'zh';
  useAuthStore.setState({ user: { id: 'admin', email: 'admin@example.com', isAdmin: true } });
});
afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
  invoke.mockReset();
  invokeDomain.mockReset();
});

const lightStats = {
  totalFiles: 0,
  byType: {},
  recentConversations: [
    '- **2026-12-19** [project:proj_pilot]: "Pilot" — confirm access',
    '- **2026-12-18**: "Weekly report review" — owners confirmed, dates moved',
    '- **Loose note** [project:proj_x] still useful',
  ],
  sessionStats: {
    activeDays: [], totalSessions: 4, recentSessionDepths: [],
    modelUsage: { 'xiaomi/neohorse-1.5-flash-preview': 3, 'zhipu/glm-5.3': 1 },
  },
};

describe.each(['zh', 'en'] as const)('memory diagnostics (%s)', (lang) => {
  const t = lang === 'zh' ? zh : en;
  it('rejects non-JSON imports locally with translated copy', async () => {
    state.lang = lang;
    invokeDomain.mockResolvedValue(undefined);
    const { container } = render(<MemoryTab />);
    await screen.findByText(t.settings.memory.files.diagnosticsTitle);
    const file = Object.assign(new File(['private-content'], 'wrong.json'), {
      text: async () => 'private-content',
    });
    const input = container.querySelector('input[type="file"]');
    if (!input) throw new Error('Missing import input');
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByText(t.settings.memory.import.invalidBundle)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/private-content|Unexpected token|JSON.parse/);
    expect(invokeDomain.mock.calls.map(([, action]) => action)).not.toContain('memoryImportV2DryRun');
    expect(invokeDomain.mock.calls.map(([, action]) => action)).not.toContain('memoryImportV2Apply');
  });

  it('renders readable summaries and model shares in MemoryTab', async () => {
    state.lang = lang;
    invokeDomain.mockImplementation(async (_domain, action) => {
      if (action === 'lightList') return [];
      if (action === 'lightStats') return lightStats;
      return undefined;
    });
    render(<MemoryTab />);
    fireEvent.click(await screen.findByText(t.settings.memory.files.diagnosticsTitle));
    const list = (await screen.findByText(t.settings.memory.files.recentConversations)).parentElement?.nextElementSibling;
    expect(list?.textContent).not.toMatch(/proj_|\*\*|\[project:/);
    expect(list?.textContent).toContain('2026-12-19 · Pilot — confirm access');
    expect(list?.textContent).toContain('2026-12-18 · Weekly report review — owners confirmed, dates moved');
    expect(list?.textContent).toContain('Loose note still useful');
    expect(screen.getByText('NeoHorse 1.5 Flash').textContent).toContain('75%');
    expect(screen.getByText('25%')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/proj_|\*\*|xiaomi\/|zhipu\//);
  });

  it('keeps the same readable summaries and source in Knowledge to review', () => {
    const items = buildInboxItems({
      projectPath: null, sessionId: null, lightFiles: [], lightStats, databaseMemories: [], seedCandidates: [],
    }, t);
    expect(items.map(item => item.summary)).toEqual([
      'confirm access', 'owners confirmed, dates moved', 'Loose note still useful',
    ]);
    expect(items.map(item => item.title)).toEqual(['Pilot', 'Weekly report review', expect.any(String)]);
    for (const item of items) {
      expect(item.source).toBe(t.knowledgeMemory.sourceRecentConversation);
      expect([item.title, item.summary, item.content, item.source].join(' ')).not.toMatch(/proj_|\*\*|xiaomi\//);
    }
  });
});

it('merges labels before ranking and keeps unknown namespaces', () => {
  expect(buildModelUsageRows({
    'zhipu/glm-4-flash': 2, 'glm-4-flash': 2, 'indie/model': 3,
  }, 'zh')).toEqual([{ model: 'GLM-4 Flash (免费)', pct: 57 }, { model: 'Indie/model', pct: 43 }]);
});
