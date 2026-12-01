import type { McpAppToolResult } from '@shared/contract/mcpApp';
import { IPC_DOMAINS } from '@shared/ipc';
import { ipcService } from '../../../../../services/ipcService';
import { isWebMode, openExternalLink } from '../../../../../utils/platform';
import type { useMcpAppConversation } from '../../McpAppConversation';

type RpcReply = { result: object } | { error: { code: number; message: string } };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rpcError(message: string, code = -32000): RpcReply {
  return { error: { code, message } };
}

function readMessageText(params: Record<string, unknown>): string | undefined {
  if (params.role !== 'user') return undefined;
  const blocks = Array.isArray(params.content) ? params.content as unknown[] : [params.content];
  if (!blocks.every((block): block is { type: 'text'; text: string } =>
    isRecord(block) && block.type === 'text' && typeof block.text === 'string',
  )) return undefined;
  return blocks.map((block) => block.text).join('\n').trim() || undefined;
}

function parseHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export async function replyToMcpAppRequest(
  method: string,
  params: unknown,
  serverName: string,
  conversation: ReturnType<typeof useMcpAppConversation>,
  initialized: boolean,
): Promise<RpcReply> {
  const input = isRecord(params) ? params : {};
  switch (method) {
    case 'tools/call': {
      if (!initialized || !conversation) return rpcError('Tool call unavailable');
      if (typeof input.name !== 'string' || !input.name || (input.arguments !== undefined && !isRecord(input.arguments))) {
        return rpcError('Invalid tool call', -32602);
      }
      try {
        return { result: await ipcService.invokeDomain<McpAppToolResult>(IPC_DOMAINS.MCP, 'callAppTool', {
          sessionId: conversation.sessionId,
          serverName,
          toolName: input.name,
          arguments: input.arguments ?? {},
        }) };
      } catch {
        return rpcError('Tool call failed');
      }
    }
    case 'ui/message': {
      if (!initialized || !conversation) return rpcError('Message sending unavailable');
      const text = readMessageText(input);
      if (!text) return rpcError('Invalid message format', -32602);
      try {
        if (await conversation.sendText(serverName, text)) return { result: {} };
      } catch {
        return rpcError('Message sending failed');
      }
      return rpcError('Message sending denied');
    }
    case 'ui/open-link': {
      const url = parseHttpUrl(input.url);
      if (!url) return rpcError('Invalid URL');
      if (!initialized) return rpcError('Link opening unavailable');
      if (!openExternalLink(url)) {
        if (!isWebMode()) return rpcError('Link opening failed');
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      return { result: {} };
    }
    default:
      return rpcError('Method not found', -32601);
  }
}
