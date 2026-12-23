// Fake WPS side for Kingsoft Docs tests. The production code keeps its real addresses; only the network is
// replaced: the MCP endpoint is redirected to a local HTTP MCP server and the token exchange is answered from a
// script. Like the live service (probed 2026-12-22), the MCP server accepts `initialize` and `tools/list` with any
// token and answers a tool call without a valid one with HTTP 200, no `isError`, and a 400006 body.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { vi } from 'vitest';
import { WPS_PERSONAL } from '../../../src/shared/constants';

export const SIGN_IN_REQUIRED_TEXT = '{"code":400006,"message":"未提供认证凭证，请在 Authorization 请求头中携带 Bearer Token"}';
const RANGE_TEXT = '{"code":0,"message":"成功","data":{"detail":{"rangeData":[{"cellText":"待确认","colFrom":0,"rowFrom":0}]}}}';

/** One answer of the token exchange: a JSON body, a bare HTTP status, or a dropped connection. */
export type ExchangeAnswer = { body: unknown; status?: number } | { status: number } | 'network-error';

export interface FakeWpsServices {
  /** Local address of the MCP server, for a connector that does not use the WPS sign-in. */
  localUrl: string;
  validTokens: Set<string>;
  /** Authorization and version header of every MCP request. */
  mcpHeaders: Array<{ authorization?: string; skillVersion?: string }>;
  toolCalls: string[];
  /** `code` of every exchange request. */
  exchangeCodes: string[];
  /** Answers in order; the last one repeats. */
  answerExchangeWith(...answers: ExchangeAnswer[]): void;
  /** Leave the next MCP `initialize` unanswered: `reached` resolves when it arrives, `answer` lets it finish. */
  holdHandshake(): { reached: Promise<void>; answer: () => void };
  close(): Promise<void>;
}

export async function startFakeWpsServices(): Promise<FakeWpsServices> {
  const validTokens = new Set<string>();
  const mcpHeaders: FakeWpsServices['mcpHeaders'] = [];
  const toolCalls: string[] = [];
  const exchangeCodes: string[] = [];
  let heldHandshake: { arrived: () => void; released: Promise<void> } | undefined;
  let answers: ExchangeAnswer[] = [{ body: { code: 202, message: 'waiting for login' } }];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      const authorization = req.headers.authorization;
      mcpHeaders.push({ authorization, skillVersion: req.headers['x-skill-version'] as string | undefined });
      const message = JSON.parse(raw) as { id?: number; method: string; params?: { name?: string } };
      if (message.id === undefined) { res.writeHead(202); res.end(); return; }
      const reply = (result: unknown) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      };
      if (message.method === 'initialize') {
        const held = heldHandshake;
        heldHandshake = undefined;
        held?.arrived();
        void (held?.released ?? Promise.resolve()).then(() => reply({
          protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'SkillHub MCP', version: '1.0.0' },
        }));
      } else if (message.method === 'tools/list') {
        reply({ tools: [{ name: 'sheet.get_range_data', description: 'Read cells', inputSchema: { type: 'object', properties: {} } }] });
      } else if (message.method === 'tools/call') {
        toolCalls.push(message.params?.name ?? '');
        const signedIn = validTokens.has((authorization ?? '').replace(/^Bearer /, ''));
        reply({ content: [{ type: 'text', text: signedIn ? RANGE_TEXT : SIGN_IN_REQUIRED_TEXT }] });
      } else {
        reply({});
      }
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const localUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

  const realFetch = globalThis.fetch;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === WPS_PERSONAL.MCP_ENDPOINT) return realFetch(localUrl, init);
    if (url === WPS_PERSONAL.TOKEN_EXCHANGE_URL) {
      exchangeCodes.push((JSON.parse(String(init?.body)) as { code: string }).code);
      const answer = answers.length > 1 ? answers.shift()! : answers[0];
      if (answer === 'network-error') throw new TypeError('fetch failed');
      return new Response('body' in answer ? JSON.stringify(answer.body) : 'upstream error', { status: answer.status ?? 200 });
    }
    if (url.startsWith(localUrl)) return realFetch(input, init);
    throw new Error(`Unexpected request to ${new URL(url).origin}`);
  });

  return {
    localUrl,
    validTokens,
    mcpHeaders,
    toolCalls,
    exchangeCodes,
    answerExchangeWith: (...next) => { answers = [...next]; },
    holdHandshake: () => {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      heldHandshake = { arrived: reached.resolve, released: released.promise };
      return { reached: reached.promise, answer: released.resolve };
    },
    close: async () => {
      fetchSpy.mockRestore();
      server.closeAllConnections();
      await new Promise<void>((resolve) => { server.close(() => resolve()); });
    },
  };
}
