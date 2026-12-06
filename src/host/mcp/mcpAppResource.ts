// ============================================================================
// MCP Apps · 读界面资源（mcp 域 readAppResource，N-CONNECTOR-APP-CARDS-VIEW）
// ============================================================================
// renderer 拿工具结果 metadata.mcpApp 的 { serverName, resourceUri } 来要界面：
// 这里走 resources/read（规范 apps.mdx:404「Host MUST use resources/read」），
// 只认 mimeType=text/html;profile=mcp-app；服务器离线/读失败/类型不对一律抛稳定错误码，
// renderer 据此留在文字结果。HTML 只在这次 IPC 往返里过一遍，不落库。
// 沙箱页地址由独立源监听器（src/web/mcpAppSandboxOrigin.ts）登记进来：host 不依赖 web 层。
// ============================================================================

import { MCP_APP_MIME_TYPE, MCP_TIMEOUTS } from '../../shared/constants';
import type {
  McpAppResourceCsp,
  McpAppResourceErrorCode,
  McpAppResourceView,
} from '../../shared/contract/mcpApp';
import { createLogger } from '../services/infra/logger';
import { getMCPClient } from './mcpClient';

const logger = createLogger('MCPAppResource', { lane: 'mcp' });

/** 独立源沙箱监听器的登记口：按服务器声明的 CSP 发一个沙箱页地址 */
export interface McpAppSandboxOrigin {
  urlFor(csp: McpAppResourceCsp | undefined): string;
}

let sandboxOrigin: McpAppSandboxOrigin | null = null;

export function setMcpAppSandboxOrigin(origin: McpAppSandboxOrigin): void {
  sandboxOrigin = origin;
}

export class McpAppResourceError extends Error {
  constructor(readonly code: McpAppResourceErrorCode) {
    super(code);
    this.name = 'McpAppResourceError';
  }
}

const CSP_DOMAIN_KEYS = ['connectDomains', 'resourceDomains', 'frameDomains', 'baseUriDomains'] as const;

/**
 * 一个 CSP 条目必须是显式源：scheme://host[:port][/path]，host 只允许开头一个 `*.` 通配。
 * 挡住 `;` 引号 空白 逗号（能注入新指令或 'unsafe-eval' 之类关键字），也挡住 `*`、`https:`
 * 这类整片放开的写法——规范允许宿主比声明更严（apps.mdx:285 只禁止放宽）。
 */
const CSP_SOURCE_PATTERN = /^(https?|wss?):\/\/(\*\.)?[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*(:(\d{1,5}|\*))?(\/[^\s;,'"]*)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDeclaredCsp(value: unknown): McpAppResourceCsp | undefined {
  if (!isRecord(value)) return undefined;
  const csp: McpAppResourceCsp = {};
  for (const key of CSP_DOMAIN_KEYS) {
    const declared = value[key];
    if (!Array.isArray(declared)) continue;
    const domains = declared.filter((entry): entry is string => typeof entry === 'string' && CSP_SOURCE_PATTERN.test(entry));
    if (domains.length !== declared.length) {
      logger.warn('MCP app CSP entries dropped', { key, declared: declared.length, kept: domains.length });
    }
    if (domains.length > 0) csp[key] = domains;
  }
  return Object.keys(csp).length > 0 ? csp : undefined;
}

function parseRequest(payload: unknown): { serverName: string; resourceUri: string } {
  if (!isRecord(payload)) throw new McpAppResourceError('MCP_APP_INVALID_REQUEST');
  const { serverName, resourceUri } = payload;
  if (typeof serverName !== 'string' || serverName === '' || typeof resourceUri !== 'string' || !resourceUri.startsWith('ui://')) {
    throw new McpAppResourceError('MCP_APP_INVALID_REQUEST');
  }
  return { serverName, resourceUri };
}

type ResourceContent = { uri?: string; mimeType?: string; text?: unknown; blob?: unknown; _meta?: unknown };

function contentHtml(item: ResourceContent): string | undefined {
  if (typeof item.text === 'string') return item.text;
  if (typeof item.blob === 'string') return Buffer.from(item.blob, 'base64').toString('utf8');
  return undefined;
}

export async function readMcpAppResource(payload: unknown): Promise<McpAppResourceView> {
  const { serverName, resourceUri } = parseRequest(payload);
  const origin = sandboxOrigin;
  if (!origin) throw new McpAppResourceError('MCP_APP_SANDBOX_UNAVAILABLE');
  const client = getMCPClient();
  if (!client.getServerState(serverName)) {
    logger.info('MCP app resource skipped: server not configured', { serverName, resourceUri });
    throw new McpAppResourceError('MCP_APP_SERVER_UNAVAILABLE');
  }

  // renderer 到点就退回文字结果；host 侧同一上限，别让一次离线读挂着连接等满 SDK 默认超时
  const signal = AbortSignal.timeout(MCP_TIMEOUTS.APP_HANDSHAKE);
  let reachedServer = false;
  let contents: ResourceContent[];
  try {
    const result = await client.withExternalClient(serverName, (connected) => {
      reachedServer = true;
      return connected.readResource({ uri: resourceUri }, { signal, timeout: MCP_TIMEOUTS.APP_HANDSHAKE });
    }, signal);
    contents = Array.isArray(result.contents) ? result.contents as ResourceContent[] : [];
  } catch (error) {
    const code: McpAppResourceErrorCode = reachedServer ? 'MCP_APP_READ_FAILED' : 'MCP_APP_SERVER_UNAVAILABLE';
    logger.warn('MCP app resource read failed', {
      serverName,
      resourceUri,
      code,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new McpAppResourceError(code);
  }

  const item = contents.find((entry) => entry.uri === resourceUri) ?? contents[0];
  const html = item?.mimeType === MCP_APP_MIME_TYPE ? contentHtml(item) : undefined;
  if (!item || html === undefined) {
    logger.info('MCP app resource is not an MCP app page', { serverName, resourceUri, mimeType: item?.mimeType ?? null });
    throw new McpAppResourceError('MCP_APP_UNSUPPORTED_CONTENT');
  }

  const meta = isRecord(item._meta) ? item._meta : undefined;
  const csp = parseDeclaredCsp(isRecord(meta?.ui) ? meta.ui.csp : undefined);
  const sandboxUrl = origin.urlFor(csp);
  // 规范 :287「Host SHOULD log CSP configurations for security review」
  logger.info('MCP app resource read (readAppResource)', {
    serverName,
    resourceUri,
    htmlBytes: Buffer.byteLength(html, 'utf8'),
    csp: csp ?? 'spec-default',
    sandboxUrl,
  });
  return { html, ...(csp ? { csp } : {}), sandboxUrl };
}
