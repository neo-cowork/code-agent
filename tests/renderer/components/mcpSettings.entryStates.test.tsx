// @vitest-environment jsdom
// Connectors page, every way in: plain open, each landing banner source (session page for an external
// service or a connector, first-run setup, lost scheduled-task connector), returning from a card detail,
// and the admin view with runtime status and protocol notes expanded. In zh and en, the visible text and the
// user-facing attributes (title / aria-label / placeholder) carry no developer words and no raw service ids.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MCPServerStateSummary } from '../../../src/renderer/hooks/useMcpServerStates';
import { __resetWorkbenchCapabilityQuickActionStateForTests } from '../../../src/renderer/hooks/useWorkbenchCapabilityQuickActionRunner';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { findSettingsJargon } from '../../../scripts/ci/check-settings-jargon.mjs';

const registryState = vi.hoisted(() => ({ servers: [] as unknown[] }));

vi.mock('../../../src/renderer/hooks/useMcpStatus', () => ({
  requestMcpStatusReload: vi.fn(),
  useMcpStatus: () => ({ status: null, serverStates: [], isLoading: false, reload: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', async () => {
  const { buildWorkbenchCapabilityRegistry } = await import('../../../src/renderer/utils/workbenchCapabilityRegistry');
  return {
    useWorkbenchCapabilityRegistry: () => buildWorkbenchCapabilityRegistry({
      mountedSkills: [], availableSkills: [], selectedSkillIds: [],
      connectorStatuses: [], selectedConnectorIds: [],
      mcpServerStates: registryState.servers as MCPServerStateSummary[],
      selectedMcpServerIds: [],
    }),
  };
});
vi.mock('../../../src/renderer/hooks/useWorkbenchInsights', () => ({
  useWorkbenchInsights: () => ({
    capabilities: { skills: [], connectors: [], mcpServers: [] },
    invocationSummary: { skills: {}, connectors: {}, mcpServers: {} },
    references: [], history: [], connectorHistory: [], mcpHistory: [], skillHistory: [],
  }),
}));
vi.mock('../../../src/renderer/hooks/useConnectorInChat', () => ({ useConnectorInChat: () => vi.fn() }));
vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode: () => false }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn(async (_domain: string, action: string) => (action.startsWith('list') ? [] : { codex: {} })) },
}));
vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({ WebModeBanner: () => null }));
vi.mock('../../../src/renderer/components/features/settings/sections/localBridge', () => ({
  LocalBridgeSection: () => null,
}));
vi.mock('../../../src/renderer/components/features/settings/tabs/McpDiscoverTab', () => ({
  McpDiscoverTab: () => null,
}));
vi.mock('../../../src/renderer/components/features/settings/sections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/components/features/settings/sections')>()),
  SaaSConnectorsSection: () => React.createElement('div', { 'data-testid': 'saas-connector-feishu' }),
  NativeConnectorsSection: ({ presentation }: { presentation?: string }) => (
    presentation === 'grid' ? React.createElement('div', { 'data-testid': 'native-connector-card-mail' }) : null
  ),
}));

import { MCPSettings } from '../../../src/renderer/components/features/settings/tabs/MCPSettings';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { SettingsCapabilityFocus } from '../../../src/renderer/stores/appStoreTypes';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
// The brief's ledger beyond the settings term table; the page name "Connectors / 连接器" is the kept product word.
const LEDGER = /\bMCP\b|Model Context Protocol|\bSaaS\b|\bNative\b|\bhost\b|\btokens?\b|http_request|Redirect URI|\bconnector\b/i;

// id, zh name, en name — the ids a clean web build registers (see evidence) plus a user-typed name.
const SERVICES = [
  ['deepwiki', 'DeepWiki', 'DeepWiki'],
  ['memory-kv', '记忆存储', 'Memory store'],
  ['code-index', '代码索引', 'Code index'],
  ['filesystem', '本机文件', 'Local files'],
  ['git', 'Git', 'Git'],
  ['github', 'GitHub', 'GitHub'],
  ['sqlite', 'SQLite', 'SQLite'],
  ['brave-search', 'Brave 搜索', 'Brave Search'],
  ['memory', '知识图谱记忆', 'Knowledge graph memory'],
  ['sequential-thinking', '分步推理', 'Sequential thinking'],
  ['puppeteer', 'Puppeteer', 'Puppeteer'],
  ['cua-driver', '桌面操作', 'Desktop control'],
  ['My weekly reports', 'My weekly reports', 'My weekly reports'],
] as const;

const WORD_IDS = new Set(['memory']);

type Language = 'zh' | 'en';

function seed(language: Language, admin: boolean, focus: Omit<SettingsCapabilityFocus, 'nonce'> | null) {
  registryState.servers = SERVICES.map(([name], index) => ({
    config: { name, type: 'stdio', enabled: index % 3 !== 1 },
    status: name === 'github' ? 'error' : index % 3 === 0 ? 'connected' : index % 3 === 1 ? 'disconnected' : 'lazy',
    error: name === 'github' ? 'Connection closed' : undefined,
    toolCount: 2,
    resourceCount: 0,
  }));
  useAuthStore.setState({ user: admin ? { id: 'u1', email: 'a@example.test', isAdmin: true } : null } as never);
  useAppStore.setState({ language, settingsCapabilityFocus: null });
  if (focus) useAppStore.getState().openCapabilitySettingsTarget(focus);
  useAppStore.getState().openCapabilityHub('connectors');
}

// What a user can see or hear: text outside closed <details> bodies plus title / aria-label / placeholder.
function userFacingText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof HTMLElement) || node.hidden || node.getAttribute('aria-hidden') === 'true') return '';
  const parent = node.parentElement;
  if (parent instanceof HTMLDetailsElement && !parent.open && node.tagName !== 'SUMMARY') return '';
  const attrs = ['title', 'aria-label', 'placeholder'].map((name) => node.getAttribute(name) ?? '');
  return [...attrs, ...Array.from(node.childNodes, userFacingText)].join('\n');
}

function check(state: string, language: Language) {
  const raw = userFacingText(document.body);
  const names = SERVICES.map(([, zhName, enName]) => (language === 'zh' ? zhName : enName));
  let stripped = raw;
  for (const name of [...names].sort((a, b) => b.length - a.length)) stripped = stripped.replaceAll(name, ' ');
  // "memory" is also an everyday English word in catalog descriptions: for it only a line that is exactly the id counts.
  const lines = raw.split('\n').map((line) => line.trim());
  const rawIds = SERVICES.filter(([id, zhName]) => zhName !== id && (
    lines.includes(id) || (!WORD_IDS.has(id) && new RegExp(`(?<![\\w-])${id.replace(/-/g, '\\-')}(?![\\w-])`).test(stripped))
  )).map(([id]) => id);
  const jargon = findSettingsJargon(raw).filter((hit) => hit.mode === 'enforce').map((hit) => hit.term);
  const ledger = raw.match(LEDGER)?.[0] ?? null;
  const cjk = language === 'en' ? stripped.match(CJK)?.[0] ?? null : null;
  const banner = screen.queryByTestId('capability-focus-banner')?.firstElementChild?.textContent ?? null;
  process.stdout.write(`STATE ${language} ${state}: banner=${JSON.stringify(banner)} rawIds=${JSON.stringify(rawIds)} jargon=${JSON.stringify(jargon)} ledger=${JSON.stringify(ledger)} cjk=${JSON.stringify(cjk)}\n`);
  expect({ state, rawIds, jargon, ledger, cjk }).toEqual({ state, rawIds: [], jargon: [], ledger: null, cjk: null });
}

function expand(title: string) {
  const summary = screen.getByText(title).closest('summary')!;
  fireEvent.click(summary);
  summary.closest('details')!.open = true;
}

afterEach(() => {
  cleanup();
  __resetWorkbenchCapabilityQuickActionStateForTests();
  useAppStore.setState({ language: 'zh', settingsCapabilityFocus: null, showCapabilityHub: false, capabilityHubTab: 'experts' });
});

const FOCUS_STATES: [string, Omit<SettingsCapabilityFocus, 'nonce'> | null][] = [
  ['plain open', null],
  ...SERVICES.map(([id]) => [`session page -> external service ${id}`, { kind: 'mcp', id }] as [string, Omit<SettingsCapabilityFocus, 'nonce'>]),
  ['session page -> service not registered yet', { kind: 'mcp', id: 'sequential-thinking' }],
  ['session page -> connector mail', { kind: 'connector', id: 'mail' }],
  ['first-run setup -> connector feishu', { kind: 'connector', id: 'feishu', source: 'onboarding' }],
  ['lost scheduled-task connector feishu', { kind: 'connector', id: 'feishu', source: 'cron-connector-lost' }],
];

describe('Connectors page entry states carry no developer words or raw ids', () => {
  for (const language of ['zh', 'en'] as const) {
    it.each(FOCUS_STATES)(`${language}: %s`, (state, focus) => {
      seed(language, false, focus);
      if (state.endsWith('not registered yet')) registryState.servers = [];
      render(<MCPSettings />);
      if (focus) expect(screen.getByTestId('capability-focus-banner')).toBeTruthy();
      check(state, language);
    });

    it(`${language}: returning from the GitHub card detail`, async () => {
      seed(language, false, null);
      render(<MCPSettings />);
      fireEvent.click(screen.getByTestId('mcp-connector-card-github'));
      const dialog = screen.getByRole('dialog', { name: 'GitHub' });
      check('GitHub card detail open', language);
      const text = language === 'en' ? en : zh;
      fireEvent.click(within(dialog).getByRole('button', { name: text.capabilitySheet.quick.settings }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await screen.findByText(text.settings.mcp.toast.returnToConnector.replace('{name}', 'GitHub'));
      expect(screen.queryByTestId('capability-focus-banner')).toBeNull();
      check('back from GitHub card detail', language);
    });

    it(`${language}: admin view with runtime status and protocol notes expanded, landed from the session page`, async () => {
      seed(language, true, { kind: 'mcp', id: 'code-index' });
      render(<MCPSettings />);
      const text = language === 'en' ? en : zh;
      expand(text.settings.mcp.diagnostics.title);
      expand(text.settings.mcp.protocol.title);
      await screen.findByTestId('mailbox-connector-card');
      check('admin, runtime status + protocol notes expanded', language);
    });
  }
});
