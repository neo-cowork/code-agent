import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import { isFallbackEligible } from '../../../src/host/model/providers/retryStrategy';
import { ClaudeProvider } from '../../../src/host/model/providers/claudeProvider';
import { API_VERSIONS, CLAUDE_API_2026_10_21, MODEL } from '../../../src/shared/constants';
import type { ModelConfig } from '../../../src/shared/contract';
import type { ModelMessage, StreamChunk } from '../../../src/host/model/types';
import { CompressionState } from '../../../src/host/context/compressionState';
import { ContextHealthService } from '../../../src/host/context/contextHealthService';
import { assessContextPressure } from '../../../src/host/context/contextPressureController';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { decideNextAction } from '../../../src/host/agent/loopDecision';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: () => 'test-anthropic-key',
    getSettings: () => ({}),
  }),
}));

interface CapturedWireRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  rawBody: string;
  jsonBody: Record<string, unknown>;
}

const ENV_KEYS = [
  CLAUDE_API_2026_10_21.SWITCH_ENV,
  CLAUDE_API_2026_10_21.COMPACT_TOKENS_ENV,
  'DISABLE_PROXY',
  'ANTHROPIC_BASE_URL',
] as const;

describe('Claude API 2026-10-21 dual-engine switch & server compaction wire capture', () => {
  const captured: CapturedWireRequest[] = [];
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let midCompactionDropAttempts = 0;
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    Object.assign(globalThis, { AI_SDK_LOG_WARNINGS: false });
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const jsonBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(',');
          else if (typeof v === 'string') headers[k.toLowerCase()] = v;
        }
        captured.push({
          method: req.method ?? 'POST',
          url: req.url ?? '',
          headers,
          rawBody,
          jsonBody,
        });

        if ((req.url ?? '').includes('/chat/completions')) {
          res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
          res.end(JSON.stringify({
            id: 'chatcmpl-1',
            object: 'chat.completion',
            created: 1,
            model: 'gpt-test',
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          }));
          return;
        }

        const rawPrompt = JSON.stringify(jsonBody.messages ?? []);
        const shouldDropMidCompaction = rawPrompt.includes('trigger-mid-compaction-drop');
        const shouldEmitFallbackIterations = rawPrompt.includes('trigger-fallback-iterations');
        const shouldEmitAdvisorIterations = rawPrompt.includes('trigger-advisor-iterations');
        const shouldEmit150kCompaction = rawPrompt.includes('trigger-150k-compaction-200k-window');
        const shouldEmitCompaction =
          rawPrompt.includes('trigger-compaction') && !rawPrompt.includes('follow-up');

        if (jsonBody.stream === true) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
          const send = (type: string, data: Record<string, unknown>) => {
            res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
          };
          if (shouldDropMidCompaction) {
            midCompactionDropAttempts += 1;
            send('message_start', {
              message: {
                id: `msg_drop_${midCompactionDropAttempts}`,
                type: 'message',
                role: 'assistant',
                model: String(jsonBody.model ?? 'claude-haiku-4-5-20251001'),
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 1_400, output_tokens: 0 },
              },
            });
            if (midCompactionDropAttempts === 1) {
              send('content_block_start', { index: 0, content_block: { type: 'compaction', content: null } });
              send('content_block_delta', { index: 0, delta: { type: 'compaction_delta', content: 'UNFINISHED_SUMMARY_CHUNK' } });
              setTimeout(() => {
                res.socket?.destroy();
              }, 25);
              return;
            }
            send('content_block_start', { index: 0, content_block: { type: 'compaction', content: null } });
            send('content_block_delta', { index: 0, delta: { type: 'compaction_delta', content: 'RECOVERED_SERVER_SUMMARY' } });
            send('content_block_stop', { index: 0 });
            send('content_block_start', { index: 1, content_block: { type: 'text', text: '' } });
            send('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'RECOVERED_VISIBLE_REPLY' } });
            send('content_block_stop', { index: 1 });
            send('message_delta', {
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: {
                output_tokens: 24,
                iterations: [
                  { type: 'compaction', input_tokens: 55_000, output_tokens: 1_100 },
                  { type: 'message', input_tokens: 1_400, output_tokens: 24 },
                ],
              },
            });
            send('message_stop', {});
            res.end();
            return;
          }
          if (shouldEmitFallbackIterations || shouldEmitAdvisorIterations) {
            send('message_start', {
              message: {
                id: 'msg_iter_unsummed',
                type: 'message',
                role: 'assistant',
                model: String(jsonBody.model ?? 'claude-sonnet-4-6'),
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: shouldEmitFallbackIterations
                  ? {
                      input_tokens: 4_321,
                      output_tokens: 1,
                      cache_read_input_tokens: 1_200,
                      cache_creation_input_tokens: 300,
                    }
                  : {
                      input_tokens: 2_468,
                      output_tokens: 1,
                      cache_read_input_tokens: 500,
                    },
              },
            });
            send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
            send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'iter-ok' } });
            send('content_block_stop', { index: 0 });
            send('message_delta', {
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: shouldEmitFallbackIterations
                ? {
                    output_tokens: 65,
                    iterations: [{ type: 'fallback_message', input_tokens: 900, output_tokens: 65 }],
                  }
                : {
                    output_tokens: 42,
                    iterations: [{ type: 'advisor_message', input_tokens: 700, output_tokens: 20 }],
                  },
            });
            send('message_stop', {});
            res.end();
            return;
          }
          if (shouldEmit150kCompaction) {
            send('message_start', {
              message: {
                id: 'msg_150k_stream',
                type: 'message',
                role: 'assistant',
                model: String(jsonBody.model ?? 'claude-haiku-4-5-20251001'),
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 18_000, output_tokens: 0, cache_read_input_tokens: 2_000 },
              },
            });
            send('content_block_start', { index: 0, content_block: { type: 'compaction', content: null } });
            send('content_block_delta', { index: 0, delta: { type: 'compaction_delta', content: 'COMPACTED_AT_150K' } });
            send('content_block_stop', { index: 0 });
            send('content_block_start', { index: 1, content_block: { type: 'text', text: '' } });
            send('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'POST_COMPACT_REPLY' } });
            send('content_block_stop', { index: 1 });
            send('message_delta', {
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: {
                output_tokens: 600,
                iterations: [
                  { type: 'compaction', input_tokens: 155_000, output_tokens: 1_500, cache_read_input_tokens: 10_000 },
                  { type: 'message', input_tokens: 18_000, output_tokens: 600, cache_read_input_tokens: 2_000 },
                ],
              },
            });
            send('message_stop', {});
            res.end();
            return;
          }
          send('message_start', {
            message: {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: String(jsonBody.model ?? 'claude-sonnet-4-6'),
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 12, output_tokens: 0 },
            },
          });
          if (rawPrompt.includes('legacy-empty-end')) {
            res.end();
            return;
          }
          if (rawPrompt.includes('trigger-compaction-legacy-')
            && (captured.length === 1 || rawPrompt.includes('legacy-always'))) {
            send('content_block_start', { index: 0, content_block: { type: 'compaction', content: null } });
            send('content_block_delta', { index: 0, delta: { type: 'compaction_delta', content: 'DISCARDED_SUMMARY' } });
            if (!rawPrompt.includes('legacy-open')) send('content_block_stop', { index: 0 });
            res.end();
            return;
          }
          if (shouldEmitCompaction) {
            send('content_block_start', { index: 0, content_block: { type: 'compaction', content: null } });
            send('content_block_delta', { index: 0, delta: { type: 'compaction_delta', content: 'SERVER_COMPACTION_' } });
            send('content_block_delta', { index: 0, delta: { type: 'compaction_delta', content: 'SUMMARY_V1' } });
            send('content_block_stop', { index: 0 });
            send('content_block_start', { index: 1, content_block: { type: 'text', text: '' } });
            send('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'VISIBLE_ANSWER_ONLY' } });
            send('content_block_stop', { index: 1 });
            send('message_delta', {
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: {
                output_tokens: 18,
                iterations: [
                  { type: 'compaction', input_tokens: 60_000, output_tokens: 1_400 },
                  { type: 'message', input_tokens: 1_520, output_tokens: 18 },
                ],
              },
            });
            send('message_stop', {});
            res.end();
            return;
          }
          send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
          send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } });
          send('content_block_stop', { index: 0 });
          send('message_delta', {
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 2 },
          });
          send('message_stop', {});
          res.end();
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        if (shouldEmit150kCompaction) {
          res.end(JSON.stringify({
            id: 'msg_150k_json',
            type: 'message',
            role: 'assistant',
            model: String(jsonBody.model ?? 'claude-haiku-4-5-20251001'),
            content: [
              { type: 'compaction', content: 'COMPACTED_AT_150K' },
              { type: 'text', text: 'POST_COMPACT_REPLY' },
            ],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: {
              input_tokens: 18_000,
              output_tokens: 600,
              cache_read_input_tokens: 2_000,
              iterations: [
                { type: 'compaction', input_tokens: 155_000, output_tokens: 1_500, cache_read_input_tokens: 10_000 },
                { type: 'message', input_tokens: 18_000, output_tokens: 600, cache_read_input_tokens: 2_000 },
              ],
            },
          }));
          return;
        }
        if (shouldEmitCompaction) {
          res.end(JSON.stringify({
            id: 'msg_compact_1',
            type: 'message',
            role: 'assistant',
            model: String(jsonBody.model ?? 'claude-sonnet-4-6'),
            content: [
              { type: 'compaction', content: 'SERVER_COMPACTION_SUMMARY_V1' },
              { type: 'text', text: 'VISIBLE_ANSWER_ONLY' },
            ],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: {
              input_tokens: 1_520,
              output_tokens: 18,
              iterations: [
                { type: 'compaction', input_tokens: 60_000, output_tokens: 1_400 },
                { type: 'message', input_tokens: 1_520, output_tokens: 18 },
              ],
            },
          }));
          return;
        }
        res.end(JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: String(jsonBody.model ?? 'claude-sonnet-4-6'),
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 2 },
        }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP loopback server address');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    captured.length = 0;
    midCompactionDropAttempts = 0;
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.DISABLE_PROXY = 'true';
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const prev = savedEnv[key];
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  });

  function claudeConfig(overrides: Partial<ModelConfig> = {}): ModelConfig {
    return {
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      apiKey: 'test-anthropic-key',
      baseUrl,
      temperature: MODEL.DEFAULT_TEMPERATURE,
      promptCaching: { enabled: false },
      ...overrides,
    };
  }

  async function runAiSdk(config: ModelConfig, streaming: boolean) {
    const streamChunks: StreamChunk[] = [];
    const response = await inferenceViaAiSdk(
      [{ role: 'user', content: 'ping' }],
      [],
      config,
      streaming ? (chunk) => { if (typeof chunk !== 'string') streamChunks.push(chunk); } : undefined,
    );
    expect(response.content).toBe('ok');
    const req = captured.at(-1);
    if (!req) throw new Error('No request captured on loopback');
    return req;
  }

  async function runLegacyClaude(
    config: ModelConfig,
    streaming: boolean,
    messages: ModelMessage[] = [{ role: 'user', content: 'ping' }],
  ) {
    const streamChunks: StreamChunk[] = [];
    const response = await new ClaudeProvider().inference(
      messages,
      [],
      config,
      streaming ? (chunk) => { if (typeof chunk !== 'string') streamChunks.push(chunk); } : undefined,
    );
    expect(response.content).toBe('ok');
    const req = captured.at(-1);
    if (!req) throw new Error('No request captured on loopback');
    return req;
  }

  it('keeps API_VERSIONS.ANTHROPIC strictly 2023-06-01 alongside ANTHROPIC_2026_10_21', () => {
    expect(API_VERSIONS.ANTHROPIC).toBe('2023-06-01');
    expect(API_VERSIONS.ANTHROPIC_2026_10_21).toBe('2026-10-21');
  });

  describe('Switch OFF parity (default unset and non-truthy env values)', () => {
    // Captured through both providers at 6ecd091d6d, the first parent of #4561.
    function expectPreSwitchWire(req: CapturedWireRequest, body: string, accept = 'application/json, text/plain, */*') {
      const transportHeaders = ['host', 'connection', 'user-agent', 'accept-encoding', 'content-length', 'transfer-encoding'];
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([key]) => !transportHeaders.includes(key)));
      expect({ method: req.method, url: req.url, headers, body: req.rawBody }).toEqual({
        method: 'POST',
        url: '/v1/messages',
        headers: {
          accept,
          'content-type': 'application/json',
          'x-api-key': 'test-anthropic-key',
          'anthropic-version': '2023-06-01',
        },
        body,
      });
    }

    it.each([
      ['built-in claude (non-streaming)', () => claudeConfig({ provider: 'claude' }), false],
      ['built-in claude (streaming)', () => claudeConfig({ provider: 'claude' }), true],
      ['built-in anthropic (non-streaming)', () => claudeConfig({ provider: 'anthropic' }), false],
      ['custom protocol=claude (streaming)', () => claudeConfig({ provider: 'custom-claude-relay', protocol: 'claude' }), true],
    ])('AiSdkAdapter %s sends anthropic-version 2023-06-01, temperature 0.7, and no context_management', async (_label, makeCfg, streaming) => {
      const streamField = streaming ? ',"stream":true' : '';
      const body = `{"model":"claude-sonnet-4-6","max_tokens":128000,"temperature":0.7,"messages":[{"role":"user","content":[{"type":"text","text":"ping"}]}]${streamField}}`;
      expectPreSwitchWire(await runAiSdk(makeCfg(), streaming), body);

      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '0';
      expectPreSwitchWire(await runAiSdk(makeCfg(), streaming), body);
    });

    it.each([false, true])('ClaudeProvider streaming=%s keeps exact 2023-06-01 headers and JSON body bytes', async (streaming) => {
      const streamField = streaming ? ',"stream":true' : '';
      const body = `{"model":"claude-sonnet-4-6","max_tokens":128000,"messages":[{"role":"user","content":"ping"}]${streamField}}`;
      const accept = streaming ? 'text/event-stream' : undefined;
      expectPreSwitchWire(await runLegacyClaude(claudeConfig(), streaming), body, accept);

      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = 'false';
      expectPreSwitchWire(await runLegacyClaude(claudeConfig(), streaming), body, accept);
    });

    it('ClaudeProvider merges an empty user block array and adjacent user text without adding whitespace', async () => {
      const req = await runLegacyClaude(claudeConfig({ maxTokens: 8192 }), false, [
        { role: 'user', content: [] },
        { role: 'user', content: 'ping' },
      ]);

      expectPreSwitchWire(req, '{"model":"claude-sonnet-4-6","max_tokens":8192,"messages":[{"role":"user","content":[{"type":"text","text":"ping"}]}]}');
    });
  });

  describe('Switch ON dual-engine symmetry (CODE_AGENT_CLAUDE_API_20261021=1 / true)', () => {
    it.each([
      ['built-in claude (non-streaming, flag=1)', '1', () => claudeConfig({ provider: 'claude' }), false],
      ['built-in claude (streaming, flag=true)', 'true', () => claudeConfig({ provider: 'claude' }), true],
      ['built-in anthropic (non-streaming, flag=1)', '1', () => claudeConfig({ provider: 'anthropic' }), false],
      ['custom protocol=claude (streaming, flag=1)', '1', () => claudeConfig({ provider: 'custom-claude-relay', protocol: 'claude' }), true],
    ])('AiSdkAdapter %s sends 2026-10-21, omits sampling params, and wires compact_20260112', async (_label, flag, makeCfg, streaming) => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = flag;

      const req = await runAiSdk(makeCfg(), streaming);

      expect(req.headers['anthropic-version']).toBe('2026-10-21');
      expect(req.jsonBody).not.toHaveProperty('temperature');
      expect(req.jsonBody).not.toHaveProperty('top_p');
      expect(req.jsonBody).not.toHaveProperty('top_k');
      expect(req.headers['anthropic-beta'] ?? '').toContain('compact-2026-01-12');
      expect(req.headers['anthropic-beta'] ?? '').toContain('context-management-2025-06-27');
      expect(req.jsonBody.context_management).toEqual({
        edits: [
          {
            type: 'compact_20260112',
            trigger: { type: 'input_tokens', value: 150_000 },
          },
        ],
      });
    });

    it.each([
      ['non-streaming, flag=1', '1', false],
      ['streaming, flag=true', 'true', true],
    ])('ClaudeProvider (%s) sends 2026-10-21, omits sampling params, and wires compact_20260112', async (_label, flag, streaming) => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = flag;

      const req = await runLegacyClaude(claudeConfig(), streaming);

      expect(req.headers['anthropic-version']).toBe('2026-10-21');
      expect(req.jsonBody).not.toHaveProperty('temperature');
      expect(req.jsonBody).not.toHaveProperty('top_p');
      expect(req.jsonBody).not.toHaveProperty('top_k');
      expect(req.headers['anthropic-beta'] ?? '').toContain('compact-2026-01-12');
      expect(req.headers['anthropic-beta'] ?? '').toContain('context-management-2025-06-27');
      expect(req.jsonBody.context_management).toEqual({
        edits: [
          {
            type: 'compact_20260112',
            trigger: { type: 'input_tokens', value: 150_000 },
          },
        ],
      });
    });

    it('preserves interleaved-thinking-2025-05-14 alongside compaction betas on both engines', async () => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      const thinkingCfg = claudeConfig({ thinkingBudget: 4096, maxTokens: 8192 });

      const aiSdkReq = await runAiSdk(thinkingCfg, false);
      const legacyReq = await runLegacyClaude(thinkingCfg, false);

      for (const req of [aiSdkReq, legacyReq]) {
        const beta = req.headers['anthropic-beta'] ?? '';
        expect(beta).toContain('interleaved-thinking-2025-05-14');
        expect(beta).toContain('compact-2026-01-12');
        expect(beta).toContain('context-management-2025-06-27');
      }
    });

    it('clamps CODE_AGENT_CLAUDE_API_20261021_COMPACT_TOKENS to >= 50_000 and honors valid overrides on both engines', async () => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      process.env[CLAUDE_API_2026_10_21.COMPACT_TOKENS_ENV] = '12000';

      const clampedAiSdk = await runAiSdk(claudeConfig(), false);
      const clampedLegacy = await runLegacyClaude(claudeConfig(), false);

      expect(clampedAiSdk.jsonBody.context_management).toEqual({
        edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 50_000 } }],
      });
      expect(clampedLegacy.jsonBody.context_management).toEqual({
        edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 50_000 } }],
      });

      process.env[CLAUDE_API_2026_10_21.COMPACT_TOKENS_ENV] = '80000';
      const customAiSdk = await runAiSdk(claudeConfig(), false);
      const customLegacy = await runLegacyClaude(claudeConfig(), false);

      expect(customAiSdk.jsonBody.context_management).toEqual({
        edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 80_000 } }],
      });
      expect(customLegacy.jsonBody.context_management).toEqual({
        edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 80_000 } }],
      });
    });

    it('does not affect non-Claude protocol providers when switch is ON', async () => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      const openAiReq = await runAiSdk(
        claudeConfig({ provider: 'custom-openai-relay', protocol: 'openai', model: 'gpt-4o-mini' }),
        false,
      );

      expect(openAiReq.url).toContain('/chat/completions');
      expect(openAiReq.headers['anthropic-version']).toBeUndefined();
      expect(openAiReq.jsonBody.temperature).toBe(0.7);
      expect(openAiReq.jsonBody).not.toHaveProperty('context_management');
    });

    it.each([
      ['AiSdkAdapter non-streaming', 'aisdk', false],
      ['AiSdkAdapter streaming', 'aisdk', true],
      ['ClaudeProvider non-streaming', 'legacy', false],
      ['ClaudeProvider streaming', 'legacy', true],
    ] as const)('%s separates server compaction blocks from visible content, sums usage.iterations, and replays type=compaction on next turn', async (_label, engine, streaming) => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      const streamedText: string[] = [];
      const onStream = streaming
        ? (chunk: string | StreamChunk) => {
            if (typeof chunk !== 'string' && chunk.type === 'text' && chunk.content) {
              streamedText.push(chunk.content);
            }
          }
        : undefined;
      const cfg = claudeConfig();

      const turn1 = engine === 'aisdk'
        ? await inferenceViaAiSdk([{ role: 'user', content: 'trigger-compaction' }], [], cfg, onStream)
        : await new ClaudeProvider().inference([{ role: 'user', content: 'trigger-compaction' }], [], cfg, onStream);

      expect(turn1.content).toBe('VISIBLE_ANSWER_ONLY');
      expect(turn1.content).not.toContain('SERVER_COMPACTION_SUMMARY_V1');
      if (streaming) {
        expect(streamedText.join('')).toBe('VISIBLE_ANSWER_ONLY');
      }
      expect(turn1.responsesOutput).toEqual([
        { type: 'compaction', content: 'SERVER_COMPACTION_SUMMARY_V1' },
      ]);
      expect(turn1.usage).toMatchObject({
        inputTokens: 61_520,
        outputTokens: 1_418,
      });

      const replayHistory = [
        { role: 'user', content: 'trigger-compaction' },
        {
          role: 'assistant',
          content: turn1.content ?? '',
          responsesOutput: turn1.responsesOutput,
        },
        { role: 'user', content: 'follow-up' },
      ];
      if (engine === 'aisdk') {
        await inferenceViaAiSdk(replayHistory, [], cfg, streaming ? () => {} : undefined);
      } else {
        await new ClaudeProvider().inference(replayHistory, [], cfg, streaming ? () => {} : undefined);
      }

      const turn2Req = captured.at(-1);
      if (!turn2Req) throw new Error('Expected Turn 2 wire request');
      const wireMessages = turn2Req.jsonBody.messages as Array<{ role: string; content: unknown }>;
      expect(wireMessages[1]).toEqual({
        role: 'assistant',
        content: [
          { type: 'compaction', content: 'SERVER_COMPACTION_SUMMARY_V1' },
          expect.objectContaining({ type: 'text', text: 'VISIBLE_ANSWER_ONLY' }),
        ],
      });

      delete process.env[CLAUDE_API_2026_10_21.SWITCH_ENV];
      if (engine === 'aisdk') {
        await inferenceViaAiSdk(replayHistory, [], cfg, streaming ? () => {} : undefined);
      } else {
        await new ClaudeProvider().inference(replayHistory, [], cfg, streaming ? () => {} : undefined);
      }

      const offReplayReq = captured.at(-1);
      if (!offReplayReq) throw new Error('Expected switch-OFF replay request');
      expect(offReplayReq.headers['anthropic-version']).toBe('2023-06-01');
      expect(JSON.stringify(offReplayReq.jsonBody.messages)).not.toContain('SERVER_COMPACTION_SUMMARY_V1');
      expect(JSON.stringify(offReplayReq.jsonBody.messages)).not.toContain('"type":"compaction"');
    });

    describe('legacy compaction clean EOF', () => {
      beforeEach(() => {
        process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      });

      function replay(prompt: string, disableProviderTransientRetry = false, signal?: AbortSignal) {
        const chunks: StreamChunk[] = [];
        const response = new ClaudeProvider().inference(
          [{ role: 'user', content: prompt }],
          [],
          claudeConfig(),
          (chunk) => { if (typeof chunk !== 'string') chunks.push(chunk); },
          signal,
          { disableProviderTransientRetry },
        );
        return { response, chunks };
      }

      it.each(['finished', 'open'])('replays %s compaction and returns only the second answer', async (state) => {
        const { response, chunks } = replay(`trigger-compaction-legacy-${state}`);
        const result = await response;
        expect(captured).toHaveLength(2);
        expect(captured[1]).toEqual(captured[0]);
        expect(result.type).toBe('text');
        expect(result.content).toBe('VISIBLE_ANSWER_ONLY');
        expect(result.responsesOutput).toEqual([{ type: 'compaction', content: 'SERVER_COMPACTION_SUMMARY_V1' }]);
        expect(chunks.filter(c => c.type === 'text')).toEqual([{ type: 'text', content: 'VISIBLE_ANSWER_ONLY' }]);
        expect(chunks.filter(c => c.type === 'complete')).toHaveLength(1);
      });

      it('exhausts two retries and allows fallback', async () => {
        const { response } = replay('trigger-compaction-legacy-always');
        const error = await response.catch((cause: unknown) => cause);
        if (!(error instanceof Error)) throw new Error('Expected compaction truncation');
        expect(error.message).toContain('stream ended before message_stop');
        expect(isFallbackEligible(error.message)).toBe(true);
        expect(captured).toHaveLength(3);
      }, 10_000);

      it('cancels during backoff without sending again', async () => {
        const controller = new AbortController();
        const { response } = replay('trigger-compaction-legacy-always', false, controller.signal);
        await vi.waitFor(() => expect(captured).toHaveLength(1));
        controller.abort();
        await expect(response).rejects.toThrow('Request was cancelled');
        expect(captured).toHaveLength(1);
      });

      it('honors disableProviderTransientRetry', async () => {
        const { response } = replay('trigger-compaction-legacy-finished', true);
        await expect(response).rejects.toThrow('stream ended before message_stop');
        expect(captured).toHaveLength(1);
      });

      it('keeps empty EOF without compaction non-retryable', async () => {
        const { response } = replay('legacy-empty-end');
        await expect(response).rejects.toThrow('[Claude] Stream ended with no content');
        expect(captured).toHaveLength(1);
      });
    });

    it('I1 regression: mid-compaction stream disconnect before visible output takes full pre-first-byte retry (not stream-resume) and recovers summary', async () => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      const chunks: StreamChunk[] = [];
      const cfg = claudeConfig({ model: 'claude-haiku-4-5-20251001' });

      const result = await inferenceViaAiSdk(
        [{ role: 'user', content: 'trigger-mid-compaction-drop' }],
        [],
        cfg,
        (chunk) => {
          if (typeof chunk !== 'string') chunks.push(chunk);
        },
        undefined,
        { streamReconnectMax: 0 },
      );

      expect(captured).toHaveLength(2);
      expect(chunks.filter((c) => c.type === 'reconnecting' || c.type === 'stream_break')).toEqual([]);
      expect(result.content).toBe('RECOVERED_VISIBLE_REPLY');
      expect(result.responsesOutput).toEqual([
        { type: 'compaction', content: 'RECOVERED_SERVER_SUMMARY' },
      ]);
    });

    it('I2 regression: streaming message_delta.usage.iterations with fallback_message or non-compaction/message types preserves message_start inputTokens', async () => {
      const provider = new ClaudeProvider();
      const cfg = claudeConfig();

      const fallbackChunks: StreamChunk[] = [];
      const fallbackRes = await provider.inference(
        [{ role: 'user', content: 'trigger-fallback-iterations' }],
        [],
        cfg,
        (chunk) => {
          if (typeof chunk !== 'string') fallbackChunks.push(chunk);
        },
      );
      expect(fallbackRes.usage).toEqual({
        inputTokens: 4_321,
        outputTokens: 65,
        cacheReadTokens: 1_200,
        cacheCreationTokens: 300,
      });
      expect(fallbackChunks.find((c) => c.type === 'usage')).toMatchObject({
        type: 'usage',
        inputTokens: 4_321,
        outputTokens: 65,
        cacheReadTokens: 1_200,
        cacheCreationTokens: 300,
      });

      const advisorRes = await provider.inference(
        [{ role: 'user', content: 'trigger-advisor-iterations' }],
        [],
        cfg,
        () => {},
      );
      expect(advisorRes.usage).toEqual({
        inputTokens: 2_468,
        outputTokens: 42,
        cacheReadTokens: 500,
      });

      const aiSdkFallbackRes = await inferenceViaAiSdk(
        [{ role: 'user', content: 'trigger-fallback-iterations' }],
        [],
        cfg,
        () => {},
      );
      expect(aiSdkFallbackRes.usage).toEqual({
        inputTokens: 4_321,
        outputTokens: 65,
        cacheReadTokens: 1_200,
        cacheCreationTokens: 300,
      });
    });

    it.each([
      ['AiSdkAdapter non-streaming', 'aisdk', false],
      ['AiSdkAdapter streaming', 'aisdk', true],
      ['ClaudeProvider non-streaming', 'legacy', false],
      ['ClaudeProvider streaming', 'legacy', true],
    ] as const)('I3 regression (%s): 150k server compaction on 200k window keeps billed sum in usage.inputTokens while reporting post-compaction occupancy to context health & pressure checks', async (_label, engine, streaming) => {
      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '1';
      const cfg = claudeConfig({ model: 'claude-haiku-4-5-20251001' });

      const res = engine === 'aisdk'
        ? await inferenceViaAiSdk(
            [{ role: 'user', content: 'trigger-150k-compaction-200k-window' }],
            [],
            cfg,
            streaming ? () => {} : undefined,
          )
        : await new ClaudeProvider().inference(
            [{ role: 'user', content: 'trigger-150k-compaction-200k-window' }],
            [],
            cfg,
            streaming ? () => {} : undefined,
          );

      expect(res.usage).toEqual({
        inputTokens: 173_000,
        outputTokens: 2_100,
        cacheReadTokens: 12_000,
        contextUsage: {
          inputTokens: 18_000,
          cacheReadTokens: 2_000,
        },
      });

      const healthState = new ContextHealthState({
        compressionState: new CompressionState(),
        persistentSystemContext: [],
      });
      healthState.setPipelineAutocompactNeeded(true);
      healthState.setLastTurnProviderUsage({ ...res.usage!, provider: 'claude' });

      expect(healthState.pipelineAutocompactNeeded).toBe(false);
      expect(healthState.lastTurnProviderUsage).toEqual({
        inputTokens: 18_000,
        cacheReadTokens: 2_000,
        provider: 'claude',
      });

      const healthService = new ContextHealthService();
      const health = healthService.update(
        `sess-i3-${engine}-${streaming}`,
        [{ role: 'user', content: 'trigger-150k-compaction-200k-window' }],
        'system prompt',
        'claude-haiku-4-5-20251001',
        undefined,
        undefined,
        undefined,
        healthState.lastTurnProviderUsage,
      );
      expect(health.currentTokens).toBe(20_000);
      expect(health.usagePercent).toBe(10);

      const directHealth = healthService.update(
        `sess-i3-direct-${engine}-${streaming}`,
        [{ role: 'user', content: 'trigger-150k-compaction-200k-window' }],
        'system prompt',
        'claude-haiku-4-5-20251001',
        undefined,
        undefined,
        undefined,
        { ...res.usage!, provider: 'claude' },
      );
      expect(directHealth.currentTokens).toBe(20_000);
      expect(directHealth.usagePercent).toBe(10);

      const pressure = assessContextPressure({
        currentTokens: health.currentTokens,
        tokenThresholdHit: false,
        usageRatio: health.usagePercent / 100,
        warningThreshold: 0.75,
        pipelineAutocompactNeeded: healthState.pipelineAutocompactNeeded,
        compressionEnabled: true,
      });
      expect(pressure.action).toBe('none');

      const contextInputTokens = res.usage?.contextUsage
        ? res.usage.contextUsage.inputTokens
          + (res.usage.contextUsage.cacheReadTokens ?? 0)
          + (res.usage.contextUsage.cacheCreationTokens ?? 0)
        : (res.usage?.inputTokens ?? 0);
      const loopDecision = decideNextAction({
        stopReason: 'end_turn',
        tokenUsage: { input: contextInputTokens, output: res.usage?.outputTokens ?? 0 },
        maxTokens: 200_000,
        errorType: null,
        consecutiveErrors: 0,
        budgetRemaining: 1,
        iterationCount: 1,
        maxIterations: 10,
      });
      expect(loopDecision.action).toBe('continue');
    });
  });
});
