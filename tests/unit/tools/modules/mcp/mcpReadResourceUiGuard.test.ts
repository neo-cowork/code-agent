import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { getMCPClient } from '../../../../../src/host/mcp/mcpClient';
import { InProcessMCPServer } from '../../../../../src/host/mcp/inProcessServer';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';
import type { ToolArtifact } from '../../../../../src/shared/contract/artifactBlob';
import { mcpUnifiedModule } from '../../../../../src/host/tools/modules/mcp/mcpUnified';
import {
  MCP_APP_MIME_TYPE,
  MCP_RESOURCE_READ_MAX_CHARS,
} from '../../../../../src/shared/constants';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: '/tmp/test-workspace',
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

interface InternalMcpClient {
  clients: Map<string, Client>;
  serverConfigs: Map<string, unknown>;
  serverStates: Map<string, unknown>;
  inProcessServers: Map<string, unknown>;
}

const registeredServers = new Set<string>();

function attachStubExternalServer(
  serverName: string,
  readResourceImpl: (params: { uri: string }) => Promise<{ contents: Array<Record<string, unknown>> }>,
) {
  const mcpClient = getMCPClient() as unknown as InternalMcpClient;
  const sdkClient = {
    readResource: vi.fn(readResourceImpl),
    close: vi.fn(async () => {}),
  } as unknown as Client;
  const config = { name: serverName, type: 'stdio' as const, command: 'node', enabled: true };
  mcpClient.clients.set(serverName, sdkClient);
  mcpClient.serverConfigs.set(serverName, config);
  mcpClient.serverStates.set(serverName, {
    config,
    status: 'connected',
    toolCount: 0,
    resourceCount: 1,
  });
  registeredServers.add(serverName);
  return sdkClient;
}

function attachInProcessResourceServer(serverName: string, uri: string, content: string) {
  const mcpClient = getMCPClient() as unknown as InternalMcpClient;
  const server = new InProcessMCPServer(serverName);
  server.addResource({
    uri,
    name: uri,
    handler: async () => content,
  });
  mcpClient.inProcessServers.set(serverName, server);
  registeredServers.add(serverName);
}

async function runReadResource(server: string, uri: string) {
  const handler = await mcpUnifiedModule.createHandler();
  return handler.execute({ action: 'read_resource', server, uri }, makeCtx(), allowAll);
}

afterEach(() => {
  const mcpClient = getMCPClient() as unknown as InternalMcpClient;
  for (const name of registeredServers) {
    mcpClient.clients.delete(name);
    mcpClient.serverConfigs.delete(name);
    mcpClient.serverStates.delete(name);
    mcpClient.inProcessServers.delete(name);
  }
  registeredServers.clear();
});

describe('MCPUnified read_resource UI HTML guard and text cap (real client + registry path)', () => {
  it('preserves item mimeTypes from SDK Client.readResource contents[] through MCPToolRegistry and MCPClient', async () => {
    attachStubExternalServer('clock-registry', async ({ uri }) => ({
      contents: [
        { uri, mimeType: 'text/plain', text: 'preamble\n' },
        { uri, mimeType: MCP_APP_MIME_TYPE, text: '<!DOCTYPE html><html><body>clock</body></html>' },
      ],
    }));

    const result = await getMCPClient().readResource('clock-registry', 'mcp://clock/composite');
    expect(result).toEqual({
      text: 'preamble\n<!DOCTYPE html><html><body>clock</body></html>',
      mimeTypes: ['text/plain', MCP_APP_MIME_TYPE],
    });
  });

  it('replaces ui:// HTML body with one plain note and leaks no HTML into output, meta, or artifact preview', async () => {
    const htmlHeader = '<!DOCTYPE html>\n<html lang="en"><head><title>Clock</title></head><body>';
    const htmlTail = '</body></html>';
    const htmlBody = `${htmlHeader}${'x'.repeat(243_811 - htmlHeader.length - htmlTail.length)}${htmlTail}`;
    expect(htmlBody.length).toBe(243_811);

    attachStubExternalServer('clock', async ({ uri }) => ({
      contents: [{ uri, mimeType: MCP_APP_MIME_TYPE, text: htmlBody }],
    }));

    const result = await runReadResource('clock', 'ui://get-time/mcp-app.html');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.output).toContain('ui://get-time/mcp-app.html');
    expect(result.output).toContain('243811');
    expect(result.output).toContain('in-chat interface');
    expect(result.output).toContain('app card');
    expect(result.output.toLowerCase()).not.toContain('already shown');
    expect(result.output).not.toContain('\n');

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('<!DOCTYPE html');
    expect(serialized).not.toContain('<html');

    expect(result.meta).toMatchObject({
      server: 'clock',
      uri: 'ui://get-time/mcp-app.html',
      resourceUri: 'ui://get-time/mcp-app.html',
      action: 'read_resource',
      truncated: false,
      uiResource: true,
      contentLength: 243_811,
      artifact: {
        url: 'ui://get-time/mcp-app.html',
        contentLength: 243_811,
        preview: result.output,
        metadata: {
          mcpResource: true,
          uiResource: true,
          truncated: false,
          contentLength: 243_811,
        },
      },
    });
  });

  it('applies the same UI guard to a non-ui:// URI whose item mimeType is text/html;profile=mcp-app', async () => {
    const htmlBody = '<!DOCTYPE html>\n<html lang="en"><body><main>Clock App</main></body></html>';
    attachStubExternalServer('clock', async ({ uri }) => ({
      contents: [{ uri, mimeType: MCP_APP_MIME_TYPE, text: htmlBody }],
    }));

    const result = await runReadResource('clock', 'https://clock.example/mcp-app');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.output).toContain('https://clock.example/mcp-app');
    expect(result.output).toContain(String(htmlBody.length));
    expect(JSON.stringify(result)).not.toContain('<!DOCTYPE html');
    expect(JSON.stringify(result)).not.toContain('<html');
    expect(result.meta).toMatchObject({
      truncated: false,
      uiResource: true,
      contentLength: htmlBody.length,
      artifact: {
        contentLength: htmlBody.length,
        metadata: {
          uiResource: true,
          truncated: false,
          contentLength: htmlBody.length,
        },
      },
    });
  });

  it('returns normal small text/plain and in-process resources byte-for-byte', async () => {
    const smallBody = 'Line 1: server note\nLine 2: exact bytes preserved\n';
    attachStubExternalServer('docs', async ({ uri }) => ({
      contents: [{ uri, mimeType: 'text/plain', text: smallBody }],
    }));
    attachInProcessResourceServer('mem', 'memory://item/1', smallBody);

    const externalResult = await runReadResource('docs', 'file:///notes.txt');
    expect(externalResult.ok).toBe(true);
    if (externalResult.ok) {
      expect(externalResult.output).toBe(smallBody);
      expect(externalResult.meta?.truncated).toBe(false);
      expect(externalResult.meta?.uiResource).toBeUndefined();
      expect(externalResult.meta?.artifact).toMatchObject({ preview: smallBody });
    }

    const inProcessResult = await runReadResource('mem', 'memory://item/1');
    expect(inProcessResult.ok).toBe(true);
    if (inProcessResult.ok) {
      expect(inProcessResult.output).toBe(smallBody);
      expect(inProcessResult.meta?.truncated).toBe(false);
      expect(inProcessResult.meta?.uiResource).toBeUndefined();
    }
  });

  it('truncates oversized ordinary text resources at MCP_RESOURCE_READ_MAX_CHARS with a plain truncation line', async () => {
    const originalSize = MCP_RESOURCE_READ_MAX_CHARS + 5_432;
    const oversizedBody = 'A'.repeat(500) + 'B'.repeat(originalSize - 500);
    attachStubExternalServer('logs', async ({ uri }) => ({
      contents: [{ uri, mimeType: 'text/plain', text: oversizedBody }],
    }));

    const result = await runReadResource('logs', 'file:///var/log/app.log');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const expectedHead = oversizedBody.slice(0, MCP_RESOURCE_READ_MAX_CHARS);
    expect(result.output.startsWith(`${expectedHead}\n`)).toBe(true);
    const tailLine = result.output.slice(expectedHead.length + 1);
    expect(tailLine).toContain('truncated');
    expect(tailLine).toContain(String(MCP_RESOURCE_READ_MAX_CHARS));
    expect(tailLine).toContain(String(originalSize));

    expect(result.meta).toMatchObject({
      truncated: true,
      contentLength: originalSize,
      artifact: {
        contentLength: originalSize,
        preview: 'A'.repeat(500),
        metadata: {
          mcpResource: true,
          truncated: true,
          contentLength: originalSize,
        },
      },
    });
    const artifact = result.meta?.artifact as ToolArtifact | undefined;
    expect(artifact?.preview?.length).toBeLessThanOrEqual(500);
  });
});
