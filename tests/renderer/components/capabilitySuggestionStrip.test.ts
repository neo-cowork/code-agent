// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import {
  buildCapabilitySemanticSuggestions,
  CapabilitySuggestionStrip,
} from '../../../src/renderer/components/features/chat/ChatInput/CapabilitySuggestionStrip';
import type { WorkbenchCapabilityRegistryItem } from '../../../src/renderer/utils/workbenchCapabilityRegistry';

const lifecycle = {
  installState: 'not_applicable',
  mountState: 'not_applicable',
  connectionState: 'not_applicable',
} as const;

function skill(id: string, description: string): WorkbenchCapabilityRegistryItem {
  return {
    kind: 'skill',
    id,
    key: `skill:${id}`,
    label: id,
    selected: false,
    available: true,
    turnReadiness: 'ready',
    autoAllowed: true,
    blocked: false,
    visibleInWorkbench: true,
    health: 'healthy',
    lifecycle,
    mounted: false,
    installState: 'available',
    description,
  };
}

function mcp(id: string): WorkbenchCapabilityRegistryItem {
  return {
    kind: 'mcp',
    id,
    key: `mcp:${id}`,
    label: id,
    selected: false,
    available: true,
    turnReadiness: 'ready',
    autoAllowed: true,
    blocked: false,
    visibleInWorkbench: true,
    health: 'healthy',
    lifecycle: {
      installState: 'not_applicable',
      mountState: 'not_applicable',
      connectionState: 'connected',
    },
    status: 'connected',
    enabled: true,
    transport: 'stdio',
    toolCount: 1,
    resourceCount: 0,
  };
}

function connector(id: string, label = id): WorkbenchCapabilityRegistryItem {
  return {
    kind: 'connector',
    id,
    key: `connector:${id}`,
    label,
    selected: false,
    available: true,
    turnReadiness: 'ready',
    autoAllowed: true,
    blocked: false,
    visibleInWorkbench: true,
    health: 'healthy',
    lifecycle,
    connected: true,
    capabilities: [],
  };
}

describe('buildCapabilitySemanticSuggestions', () => {
  it('keeps MCP suggestions tied to text matches', () => {
    const suggestions = buildCapabilitySemanticSuggestions('短信 App push 触达率', [
      mcp('code-index'),
      mcp('firecrawl'),
      skill('growth-copy', '短信和 App push 触达分析'),
    ]);

    expect(suggestions.map((item) => item.id)).toEqual(['growth-copy']);
  });

  it('suggests MCP servers for task intent aliases', () => {
    const suggestions = buildCapabilitySemanticSuggestions('查 GitHub PR', [
      mcp('github'),
      skill('growth-copy', '短信和 App push 触达分析'),
    ]);

    expect(suggestions.map((item) => item.kind)).toEqual(['mcp']);
    expect(suggestions.map((item) => item.id)).toEqual(['github']);
  });

  it('suggests connectors from Chinese intent aliases', () => {
    const suggestions = buildCapabilitySemanticSuggestions('看一下今天日历', [
      connector('calendar', 'Calendar'),
      connector('mail', 'Mail'),
    ]);

    expect(suggestions.map((item) => item.kind)).toEqual(['connector']);
    expect(suggestions.map((item) => item.id)).toEqual(['calendar']);
  });

  it('requires a text match instead of suggesting every available capability', () => {
    const suggestions = buildCapabilitySemanticSuggestions('短信 App push 触达率', [
      skill('deck-maker', '生成演示文稿'),
      skill('growth-copy', '短信触达和 push 运营分析'),
    ]);

    expect(suggestions.map((item) => item.id)).toEqual(['growth-copy']);
  });
});

it('keeps untranslated marketplace suggestions distinguishable in English', () => {
  const { language } = useAppStore.getState();
  useAppStore.setState({ language: 'en' });
  try {
    const view = render(createElement(CapabilitySuggestionStrip, {
      skillRecommendations: [
        { skillName: 'table-specialist', libraryId: 'tables', displayName: '表格专家', reason: '表格', action: 'install' },
        { skillName: 'slide-specialist', libraryId: 'slides', displayName: '幻灯片专家', reason: '幻灯片', action: 'install' },
      ],
      capabilitySuggestions: [],
      onSkillMount: () => {},
      onCapabilitySelect: () => {},
    }));
    expect(screen.getByRole('button', { name: /Install and select\s*table-specialist/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Install and select\s*slide-specialist/ })).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/\p{Script=Han}/u);
  } finally {
    cleanup();
    useAppStore.setState({ language });
  }
});

describe('original Chinese aliases remain matching data', () => {
  it.each([
    ['calendar', '日历'],
    ['calendar', '日程'],
    ['calendar', '会议'],
    ['calendar', '排期'],
    ['mail', '邮件'],
    ['mail', '邮箱'],
    ['mail', '收件箱'],
    ['mail', '发邮件'],
    ['reminders', '提醒'],
    ['reminders', '提醒事项'],
    ['reminders', '待办'],
    ['photos', '照片'],
    ['photos', '相册'],
    ['photos', '图片'],
    ['github', '仓库'],
    ['github', '代码仓库'],
    ['context7', '文档'],
    ['context7', '框架文档'],
    ['context7', '库文档'],
    ['playwright', '浏览器'],
    ['playwright', '网页'],
    ['playwright', '页面'],
    ['playwright', '点击'],
    ['playwright', '表单'],
    ['playwright', '截图'],
    ['playwright', '验收'],
    ['fetch', '抓取'],
    ['fetch', '网页读取'],
    ['fetch', '读取网页'],
    ['firecrawl', '批量抓取'],
    ['firecrawl', '站点抓取'],
    ['brave-search', '搜索'],
    ['brave-search', '网页搜索'],
    ['brave-search', '新闻'],
    ['tavily', '搜索'],
    ['tavily', '网页搜索'],
    ['tavily', '新闻'],
    ['exa', '搜索'],
    ['exa', '语义搜索'],
    ['exa', '代码搜索'],
  ])('%s matches %s', (id, alias) => {
    expect(buildCapabilitySemanticSuggestions(alias, [mcp(id)]).map((item) => item.id)).toEqual([id]);
  });
});
