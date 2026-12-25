/** The user-configured MCP service slug accepted at registration. */
export function isMcpServerSlug(name: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(name);
}

// mcp 工具命名：现行 mcp__server__tool（双下划线），历史遗留 mcp_server_tool（单下划线）。
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  if (name.startsWith('mcp__')) {
    const rest = name.slice('mcp__'.length);
    const idx = rest.indexOf('__');
    if (idx > 0) return { server: rest.slice(0, idx), tool: rest.slice(idx + 2) };
    return null;
  }
  const legacy = name.match(/^mcp_([^_]+)_(.+)$/);
  if (legacy) return { server: legacy[1], tool: legacy[2] };
  return null;
}

// 已知 MCP server 的显示名映射。命中走 Title Case 友好名，未命中按 hyphen-case
// 自动转 Title Case 兜底（如 my-server → My Server）。新增 server 不需要改这里
// 也能正常显示，只是命中映射表的会更精致（如 chrome-devtools → Chrome DevTools）。
const MCP_SERVER_DISPLAY_NAMES: Record<string, string> = {
  'better-icons': 'Better Icons',
  'chrome-devtools': 'Chrome DevTools',
  'computer-use': 'Computer Use',
  'deepwiki': 'DeepWiki',
  'exa': 'Exa',
  'firecrawl': 'Firecrawl',
  'github': 'GitHub',
  'memory': 'Memory',
  'obsidian': 'Obsidian',
  'pencil': 'Pencil',
};

export function knownMcpServerName(serverSlug: string): string | undefined {
  return Object.hasOwn(MCP_SERVER_DISPLAY_NAMES, serverSlug) ? MCP_SERVER_DISPLAY_NAMES[serverSlug] : undefined;
}

export function formatMcpServerName(serverSlug: string): string {
  const known = knownMcpServerName(serverSlug);
  if (known) return known;
  // 兜底：hyphen/underscore-case → Title Case
  return serverSlug
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// cua-driver 是内置的 Computer Use 后端：步骤行与标签都复用 computer 域既有
// 人话（「查看了电脑状态」「操作了电脑」），server slug 本身不与用户见面。
// （旧底座 argus 仅 CODE_AGENT_ENABLE_ARGUS_MCP=1 时注册，工具面不同，不在本单范围。）
export function isComputerUseMcpServer(server: string): boolean {
  return server === 'cua-driver';
}
