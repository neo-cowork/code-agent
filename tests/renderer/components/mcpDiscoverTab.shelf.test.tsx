// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_TEXT_EN } from '../../../src/renderer/i18n/catalogTextEn';
import { localizeMcpCatalog } from '../../../src/renderer/utils/catalogText';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { findRecommendedMcpServer, getBuiltinMcpCatalogPayload } from '../../../src/shared/constants/mcpCatalog';

const environment = vi.hoisted(() => ({
  isWebMode: false,
  language: 'zh' as 'zh' | 'en',
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: environment.language === 'en' ? en : zh, language: environment.language }),
}));

vi.mock('../../../src/renderer/utils/platform', () => ({
  isWebMode: () => environment.isWebMode,
}));

import { McpDiscoverTab, type McpDiscoverTabProps } from '../../../src/renderer/components/features/settings/tabs/McpDiscoverTab';

const discoverText = zh.settings.mcp.discover;

function renderDiscover(overrides: Partial<McpDiscoverTabProps> = {}) {
  const props: McpDiscoverTabProps = {
    catalog: getBuiltinMcpCatalogPayload(),
    existingServerIds: new Set<string>(),
    enabledServerIds: new Set<string>(),
    canManageMcp: true,
    actionLoading: new Set<string>(),
    onAdd: vi.fn(),
    onEnableBuiltin: vi.fn(),
    ...overrides,
  };
  const view = render(React.createElement(McpDiscoverTab, props));
  return { ...props, rerender: () => view.rerender(React.createElement(McpDiscoverTab, props)) };
}

describe('McpDiscoverTab unified grid cards', () => {
  afterEach(() => {
    cleanup();
    environment.isWebMode = false;
    environment.language = 'zh';
  });

  it('keeps capability copy on the card and moves runtime details into the modal', () => {
    renderDiscover();

    const fetchCard = screen.getByTestId('mcp-discover-card-fetch');
    expect(fetchCard.textContent).toContain(findRecommendedMcpServer('fetch')!.description);
    expect(fetchCard.textContent).not.toContain('APP_SECRET');

    fireEvent.click(fetchCard);
    expect(screen.getByTestId('mcp-discover-runtime-fetch').textContent).toBe('UVX');
    expect(screen.getByTestId('mcp-discover-tools-fetch').textContent).toContain('fetch');
    expect(screen.getByText(discoverText.grid.tryIt)).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)('renders the Fetch card in %s without MCP jargon', (language) => {
    environment.language = language;
    const { catalog } = renderDiscover({ catalog: localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language) });
    const card = screen.getByTestId('mcp-discover-card-fetch');
    expect(card.textContent).toContain(language === 'zh' ? '读取网页并提取内容' : 'Read web pages and extract their content');
    expect(card.textContent).not.toMatch(/\bMCP\b/i);
    expect(catalog.servers.find(({ id }) => id === 'fetch')?.badge)
      .toBe(language === 'zh' ? 'Alma 官方精选·免配置' : 'Alma official pick · no setup');
    if (language === 'en') expect(card.textContent).not.toMatch(/\p{Script=Han}/u);
  });

  it.each([
    ['zh', '金山文档', '用 WPS 个人账号读取和编辑金山在线文档与表格'],
    ['en', 'Kingsoft Docs', 'Read and edit online documents and sheets in Kingsoft Docs with a personal WPS account'],
  ] as const)('renders the Kingsoft Docs card in %s', (language, name, description) => {
    environment.language = language;
    renderDiscover({ catalog: localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language) });
    const card = screen.getByTestId('mcp-discover-card-kdocs');
    expect(within(card).getByText(name)).toBeTruthy();
    expect(within(card).getByText(description)).toBeTruthy();
    if (language === 'en') expect(card.textContent).not.toMatch(/\p{Script=Han}/u);
  });

  it.each([['zh', zh, false], ['en', en, false], ['zh', zh, true], ['en', en, true]] as const)(
    'explains the browser sign-in of Kingsoft Docs in %s and never asks for a key',
    (language, copy, isWebMode) => {
      environment.language = language;
      environment.isWebMode = isWebMode;
      renderDiscover({ catalog: localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language) });
      fireEvent.click(screen.getByTestId('mcp-discover-card-kdocs'));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(copy.settings.mcpPersonalAccount.setup)).toBeTruthy();
      expect(dialog.textContent).not.toMatch(/OAuth/);
      expect(within(dialog).queryByText(copy.settings.mcp.discover.grid.secretInNextStep)).toBeNull();
    },
  );

  it('has an English translation for every Chinese catalog description and badge', () => {
    const { categories, servers } = getBuiltinMcpCatalogPayload();
    for (const entry of [...categories, ...servers]) {
      const badge = 'badge' in entry ? entry.badge : undefined;
      for (const text of [entry.description, badge]) {
        if (text && /\p{Script=Han}/u.test(text)) {
          expect(CATALOG_TEXT_EN.get(text), `${entry.id}: ${text}`).toEqual(expect.any(String));
          expect(CATALOG_TEXT_EN.get(text)).not.toMatch(/\p{Script=Han}/u);
        }
      }
    }
  });

  it('renders declared brand logos and keeps the Lucide fallback for entries without one', () => {
    renderDiscover();

    const exaCard = screen.getByTestId('mcp-discover-card-exa');
    const exaLogo = within(exaCard).getByRole('img', { name: 'Exa AI 搜索' });
    expect(exaLogo.parentElement?.className).toContain('h-7');
    expect(exaLogo.parentElement?.className).toContain('w-7');
    fireEvent.click(exaCard);
    const exaDetailLogo = within(screen.getByTestId('mcp-discover-detail-exa'))
      .getByRole('img', { name: 'Exa AI 搜索' });
    expect(exaDetailLogo.parentElement?.className).toContain('h-8');
    expect(exaDetailLogo.parentElement?.className).toContain('w-8');

    for (const [id, name] of [
      ['notion', 'Notion'],
      ['tencent-survey', '腾讯问卷'],
      ['tencent-weiyun', '腾讯微云'],
      ['puppeteer', 'Puppeteer'],
      ['deepwiki', 'DeepWiki'],
      ['tencent-map', '腾讯地图'],
      ['amap', '高德地图'],
    ]) {
      const card = screen.getByTestId(`mcp-discover-card-${id}`);
      expect(within(card).getByRole('img', { name })).toBeTruthy();
    }

    const fetchCard = screen.getByTestId('mcp-discover-card-fetch');
    expect(within(fetchCard).queryByRole('img')).toBeNull();
    const fallback = fetchCard.querySelector('svg');
    expect(fallback?.classList.contains('h-7')).toBe(true);
    expect(fallback?.classList.contains('w-7')).toBe(true);
  });

  it('shows install-after-connect for entries without a curated tool list', () => {
    renderDiscover();
    fireEvent.click(screen.getByTestId('mcp-discover-card-task_master'));

    expect(screen.getByTestId('mcp-discover-tools-task_master').textContent)
      .toContain(discoverText.toolsVisibleAfterInstall);
  });

  it('removes configured servers from discovery so the grid has one card per connector', () => {
    renderDiscover({ existingServerIds: new Set(['excel']) });

    expect(screen.queryByTestId('mcp-discover-card-excel')).toBeNull();
    expect(screen.getByTestId('mcp-discover-card-playwright')).toBeTruthy();
  });

  it('merges the read-only lark entry into the SaaS Feishu detail instead of rendering a second card', () => {
    renderDiscover();

    expect(screen.queryByTestId('mcp-discover-card-lark')).toBeNull();
  });

  it('does not synthesize a Computer Use card in the discovery shelf', () => {
    renderDiscover();

    expect(screen.queryByTestId('mcp-computer-use-card')).toBeNull();
    expect(screen.queryByText(/Computer Use 本机能力/)).toBeNull();
  });

  it('shows every live-approved remote Tencent connector as not connected', () => {
    renderDiscover();

    for (const id of [
      'tencent-docs',
      'tencent-docs-oa',
      'tencent-survey',
      'tencent-weiyun',
      'tencent-map',
    ]) {
      expect(screen.getByTestId(`mcp-discover-card-${id}`).textContent)
        .toContain(discoverText.grid.notConnected);
    }
  });

  it('opens details first, then routes add through the prefilled editor callback', () => {
    const props = renderDiscover();
    fireEvent.click(screen.getByTestId('mcp-discover-card-excel'));
    fireEvent.click(screen.getByTestId('mcp-discover-add-excel'));

    expect(props.onAdd).toHaveBeenCalledTimes(1);
    expect(props.onAdd).toHaveBeenCalledWith(expect.objectContaining({
      id: 'excel',
      connection: expect.objectContaining({ type: 'stdio', command: 'npx' }),
    }));
    expect(props.onEnableBuiltin).not.toHaveBeenCalled();
  });

  it('routes a disabled built-in server to enable instead of add', () => {
    const props = renderDiscover();
    const exaCard = screen.getByTestId('mcp-discover-card-exa');
    fireEvent.click(exaCard);
    fireEvent.click(within(screen.getByRole('dialog')).getByText(discoverText.enable));

    expect(props.onEnableBuiltin).toHaveBeenCalledWith('exa');
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'web mode', web: true, canManageMcp: true, reason: discoverText.grid.addDesktopOnly },
    { state: 'no admin permission', web: false, canManageMcp: false, reason: discoverText.grid.addRequiresAdmin },
    { state: 'web mode without admin permission', web: true, canManageMcp: false, reason: discoverText.grid.addDesktopOnly },
  ])('explains disabled Add in $state for Notion and Supabase', ({ web, canManageMcp, reason }) => {
    environment.isWebMode = web;
    const catalog = getBuiltinMcpCatalogPayload();
    const fixtureValue = 'fixture-credential-value-must-stay-hidden';
    renderDiscover({
      canManageMcp,
      catalog: {
        ...catalog,
        servers: catalog.servers.map((entry) => {
          if (entry.id !== 'supabase' || entry.connection?.type !== 'stdio') return entry;
          return { ...entry, connection: { ...entry.connection, env: { SUPABASE_ACCESS_TOKEN: fixtureValue } } };
        }),
      },
    });

    for (const [id, credential] of [
      ['notion', discoverText.grid.browserSignIn],
      ['supabase', 'SUPABASE_ACCESS_TOKEN'],
    ]) {
      fireEvent.click(screen.getByTestId(`mcp-discover-card-${id}`));
      const dialog = screen.getByRole('dialog');
      const detail = within(dialog);
      const add = detail.getByRole<HTMLButtonElement>('button', { name: discoverText.add });
      expect(add.disabled).toBe(true);
      const reasonNode = detail.getByTestId(`mcp-discover-add-disabled-reason-${id}`);
      expect(reasonNode.textContent).toBe(reason);
      expect(reasonNode.id).toBe(add.getAttribute('aria-describedby'));
      expect(reasonNode.previousElementSibling).toBe(add);
      expect(detail.getByText(discoverText.requiredCredentialsPrefix + credential)).toBeTruthy();
      expect(detail.queryByText(discoverText.grid.secretInNextStep)).toBeNull();
      expect(dialog.textContent).not.toContain(fixtureValue);
      fireEvent.keyDown(document, { key: 'Escape' });
    }
  });

  it('explains disabled Enable in web mode and retains the no-config line', () => {
    environment.isWebMode = true;
    renderDiscover();
    fireEvent.click(screen.getByTestId('mcp-discover-card-puppeteer'));

    const detail = within(screen.getByRole('dialog'));
    const enable = detail.getByRole<HTMLButtonElement>('button', { name: discoverText.enable });
    expect(enable.disabled).toBe(true);
    const reason = detail.getByTestId('mcp-discover-add-disabled-reason-puppeteer');
    expect(reason.textContent).toBe(discoverText.grid.enableDesktopOnly);
    expect(reason.id).toBe(enable.getAttribute('aria-describedby'));
    expect(detail.getByText(discoverText.noConfig)).toBeTruthy();
  });

  it('keeps the setup panel hint and omits the disabled reason when Add is enabled', () => {
    renderDiscover();
    fireEvent.click(screen.getByTestId('mcp-discover-card-notion'));

    const detail = within(screen.getByRole('dialog'));
    const add = detail.getByRole<HTMLButtonElement>('button', { name: discoverText.add });
    expect(add.disabled).toBe(false);
    expect(add.hasAttribute('aria-describedby')).toBe(false);
    expect(detail.queryByTestId('mcp-discover-add-disabled-reason-notion')).toBeNull();
    expect(detail.getByText(discoverText.grid.secretInNextStep)).toBeTruthy();
  });

  for (const language of ['zh', 'en'] as const) {
    const labels = (language === 'en' ? en : zh).settings.mcp.discover;
    const canonical = language === 'en' ? 'Read and write Notion pages and databases' : '读写 Notion 页面和数据库';

    for (const source of ['raw', 'localized'] as const) {
      it.each([
        { mode: 'web', web: true, manage: true, reason: labels.grid.addDesktopOnly },
        { mode: 'restricted', web: false, manage: false, reason: labels.grid.addRequiresAdmin },
        { mode: 'enabled', web: false, manage: true, reason: undefined },
      ])(`matches Notion descriptions in ${language} ${source} $mode`, ({ web, manage, reason }) => {
        environment.language = language;
        environment.isWebMode = web;
        const raw = getBuiltinMcpCatalogPayload();
        const base = source === 'raw' ? raw : localizeMcpCatalog(raw, language);
        for (const custom of [undefined, 'Provider workspace · 自定义']) {
          const entry = { ...findRecommendedMcpServer('notion', base.servers)! };
          if (custom) entry.description = custom;
          const original = entry.description;
          const props = renderDiscover({ catalog: { ...base, servers: [entry] }, canManageMcp: manage });
          const card = screen.getByTestId('mcp-discover-card-notion');
          expect(card.querySelector('p')?.textContent).toBe(custom ?? canonical);
          fireEvent.click(within(card).getByRole('button', { name: labels.grid.viewDetails + ' Notion' }));
          const detail = screen.getByTestId('mcp-discover-detail-notion');
          expect(detail.querySelector('p')?.textContent).toBe(custom ?? canonical);
          const add = within(detail).getByRole<HTMLButtonElement>('button', { name: labels.add });
          const reasonId = 'mcp-discover-add-disabled-reason-notion';
          expect(add.disabled).toBe(Boolean(reason));
          expect(add.getAttribute('aria-describedby')).toBe(reason ? reasonId : null);
          if (reason) {
            expect(document.getElementById(reasonId)?.textContent).toBe(reason);
            const credential = source === 'localized' && language === 'en' ? 'OAuth authorization' : labels.grid.browserSignIn;
            expect(within(detail).getByText(labels.requiredCredentialsPrefix + credential)).toBeTruthy();
            fireEvent.click(add);
            expect(props.onAdd).not.toHaveBeenCalled();
          } else {
            expect(document.getElementById(reasonId)).toBeNull();
            expect(within(detail).getByText(labels.grid.secretInNextStep)).toBeTruthy();
            fireEvent.click(add);
            expect(vi.mocked(props.onAdd).mock.calls[0][0]).toBe(entry);
            expect(entry.description).toBe(original);
          }
          cleanup();
        }
      });

      it(`counts one Fetch tool and switches lists in ${language} ${source}`, () => {
        environment.language = language;
        const raw = getBuiltinMcpCatalogPayload();
        const base = source === 'raw' ? raw : localizeMcpCatalog(raw, language);
        const servers = base.servers.map(entry => entry.id === 'task_master' ? { ...entry, tools: [] } : entry);
        renderDiscover({ catalog: { ...base, servers } });
        for (const [id, count, english, chinese] of [
          ['fetch', 1, '1 tool', '1 个工具'],
          ['context7', 2, '2 tools', '2 个工具'],
          ['firecrawl', 26, '26 tools', '26 个工具'],
          ['notion', 0, 'Visible after install', '安装后可见'],
          ['task_master', 0, 'Visible after install', '安装后可见'],
        ] as const) {
          fireEvent.click(screen.getByTestId(`mcp-discover-card-${id}`));
          const tools = screen.getByTestId(`mcp-discover-tools-${id}`);
          expect(within(tools).queryAllByRole('listitem')).toHaveLength(count);
          expect(tools.firstElementChild?.textContent).toBe(language === 'en' ? english : chinese);
          fireEvent.keyDown(document, { key: 'Escape' });
        }
      });
    }
  }

  it('updates an open Fetch dialog when the language changes', () => {
    const { rerender } = renderDiscover();
    fireEvent.click(screen.getByTestId('mcp-discover-card-fetch'));
    const tools = screen.getByTestId('mcp-discover-tools-fetch');
    expect(tools.firstElementChild?.textContent).toBe('1 个工具');
    environment.language = 'en';
    rerender();
    expect(tools.firstElementChild?.textContent).toBe('1 tool');
    for (const view of ['card', 'detail']) {
      expect(screen.getByTestId(`mcp-discover-${view}-fetch`).querySelector('p')?.textContent)
        .toBe('Read web pages and extract their content');
    }
  });

  it('renders the disabled Notion detail entirely in English', () => {
    environment.isWebMode = true;
    environment.language = 'en';
    renderDiscover();
    fireEvent.click(screen.getByTestId('mcp-discover-card-notion'));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Needs: Sign in via browser')).toBeTruthy();
    expect(within(dialog).getByTestId('mcp-discover-add-disabled-reason-notion').textContent)
      .toBe(en.settings.mcp.discover.grid.addDesktopOnly);
    expect(dialog.textContent).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u);
  });

  it('renders Fetch and Firecrawl details and tool descriptions in English with no CJK', () => {
    environment.language = 'en';
    const rawCatalog = getBuiltinMcpCatalogPayload();
    const enCatalog = localizeMcpCatalog(rawCatalog, 'en');
    renderDiscover({ catalog: enCatalog });

    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

    fireEvent.click(screen.getByTestId('mcp-discover-card-fetch'));
    const fetchDetail = screen.getByTestId('mcp-discover-detail-fetch');
    expect(fetchDetail.textContent).not.toMatch(cjk);
    const fetchTools = screen.getByTestId('mcp-discover-tools-fetch');
    expect(fetchTools.textContent).toContain('fetch');
    expect(fetchTools.textContent).toContain('Fetch a web page and convert it to Markdown');
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(screen.getByTestId('mcp-discover-card-firecrawl'));
    const firecrawlDetail = screen.getByTestId('mcp-discover-detail-firecrawl');
    expect(firecrawlDetail.textContent).not.toMatch(cjk);
    const firecrawlTools = screen.getByTestId('mcp-discover-tools-firecrawl');
    const firecrawlItems = within(firecrawlTools).getAllByRole('listitem');
    expect(firecrawlItems).toHaveLength(26);
    const rawFirecrawlNames = rawCatalog.servers.find((s) => s.id === 'firecrawl')?.tools?.map((t) => t.name) ?? [];
    expect(rawFirecrawlNames).toHaveLength(26);
    for (const [index, toolName] of rawFirecrawlNames.entries()) {
      const text = firecrawlItems[index].textContent ?? '';
      const prefix = `${toolName} · `;
      expect(text.startsWith(prefix)).toBe(true);
      expect(text.slice(prefix.length).trim()).not.toBe('');
      expect(text).not.toMatch(cjk);
    }
  });
});
