// ============================================================================
// MCP Apps · 工具侧（N-CONNECTOR-APP-CARDS-VIEW 第一刀：只看）
// ============================================================================
// - 解析工具 _meta.ui（resourceUri / visibility，规范 apps.mdx:380-400）
// - visibility 不含 'model' 的工具不进模型工具表（:400「Host MUST NOT include …」）
// - 带界面的工具结果在 metadata 里挂 { serverName, resourceUri }，界面 HTML 不落库
// 拆出 mcpToolRegistry.ts（max-lines 债门）；没有 _meta.ui 的工具全程不受影响。
// ============================================================================

import type { Tool } from '@modelcontextprotocol/client';
import { MCP_APP_STRUCTURED_CONTENT_MAX_BYTES } from '../../shared/constants';
import type { McpAppToolResultLink } from '../../shared/contract/mcpApp';
import { sanitizeLogValue } from '../security/secretRedaction';
import { createLogger } from '../services/infra/logger';
import type { MCPTool, MCPToolUi } from './types';

const logger = createLogger('MCPAppTools', { lane: 'mcp' });

/** 规范 :397：visibility 缺省是 ["model","app"] */
const DEFAULT_VISIBILITY: MCPToolUi['visibility'] = ['model', 'app'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读 SDK Tool 的 _meta.ui；没声明返回 undefined（调用方据此保证无界面工具的映射逐字节不变） */
export function parseMcpToolUi(tool: Tool): MCPToolUi | undefined {
  const ui = (tool as { _meta?: Record<string, unknown> })._meta?.ui;
  if (!isRecord(ui)) return undefined;
  const resourceUri = typeof ui.resourceUri === 'string' && ui.resourceUri.startsWith('ui://')
    ? ui.resourceUri
    : undefined;
  const visibility = Array.isArray(ui.visibility)
    ? ui.visibility.filter((entry): entry is 'model' | 'app' => entry === 'model' || entry === 'app')
    : [...DEFAULT_VISIBILITY];
  return { ...(resourceUri ? { resourceUri } : {}), visibility };
}

/** 只给界面用的工具（visibility 不含 'model'）不进模型工具表，也不进工具搜索索引 */
export function isMcpToolVisibleToModel(tool: Pick<MCPTool, 'ui'>): boolean {
  return !tool.ui || tool.ui.visibility.includes('model');
}

function boundedStructuredContent(serverName: string, toolName: string, value: unknown): unknown {
  if (value === undefined) return undefined;
  const bytes = Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  if (bytes > MCP_APP_STRUCTURED_CONTENT_MAX_BYTES) {
    logger.warn('MCP app structuredContent over cap; UI gets text result only', { serverName, toolName, bytes });
    return undefined;
  }
  // 结构化结果会随会话落库：与文字结果同级脱敏
  return sanitizeLogValue(value);
}

/**
 * 带界面的工具：在既有 metadata 上挂 mcpApp 链接（+ 有上限的 structuredContent，界面渲染要用）。
 * 不带界面的工具原样返回传入的 metadata。
 */
export function withMcpAppResultMetadata(
  tool: MCPTool | undefined,
  result: { structuredContent?: unknown },
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const resourceUri = tool?.ui?.resourceUri;
  if (!tool || !resourceUri) return metadata;
  const mcpApp: McpAppToolResultLink = { serverName: tool.serverName, resourceUri };
  logger.info('MCP app tool result linked to UI resource', {
    serverName: tool.serverName,
    toolName: tool.name,
    resourceUri,
  });
  const structured = metadata?.mcpStructuredContent === undefined
    ? boundedStructuredContent(tool.serverName, tool.name, result.structuredContent)
    : undefined;
  return {
    ...metadata,
    mcpApp,
    ...(structured !== undefined ? { mcpStructuredContent: structured } : {}),
  };
}
