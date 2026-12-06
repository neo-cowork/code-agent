// ============================================================================
// MCP Apps 契约（N-CONNECTOR-APP-CARDS-VIEW）：host ↔ renderer 两端共用
// ============================================================================

/** 资源 _meta.ui.csp 里服务器声明的域（host 已滤掉能注入 CSP 指令的条目） */
export interface McpAppResourceCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

/** 工具结果 metadata.mcpApp：只记「去哪读界面」，界面 HTML 不落库 */
export interface McpAppToolResultLink {
  serverName: string;
  resourceUri: string;
}

/** mcp 域 readAppResource 的成功返回：mimeType 必须是 text/html;profile=mcp-app */
export interface McpAppResourceView {
  html: string;
  csp?: McpAppResourceCsp;
  /** 独立源沙箱页地址（127.0.0.1 随机端口），CSP 由该地址对应的服务器声明决定 */
  sandboxUrl: string;
}

/** The MCP result returned only to the calling connector view. */
export interface McpAppToolResult {
  content: unknown[];
  structuredContent?: unknown;
  isError: boolean;
}

/** readAppResource 失败时的稳定错误码（renderer 一律退回文字结果，不展示原文） */
export type McpAppResourceErrorCode =
  | 'MCP_APP_INVALID_REQUEST'
  | 'MCP_APP_SERVER_UNAVAILABLE'
  | 'MCP_APP_READ_FAILED'
  | 'MCP_APP_UNSUPPORTED_CONTENT'
  | 'MCP_APP_SANDBOX_UNAVAILABLE';
