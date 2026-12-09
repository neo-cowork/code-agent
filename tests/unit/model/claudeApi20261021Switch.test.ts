import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import { ClaudeProvider } from '../../../src/host/model/providers/claudeProvider';
import { API_VERSIONS, CLAUDE_API_2026_10_21, MODEL } from '../../../src/shared/constants';
import type { ModelConfig } from '../../../src/shared/contract';
import type { StreamChunk } from '../../../src/host/model/types';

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
        const shouldEmitCompaction =
          rawPrompt.includes('trigger-compaction') && !rawPrompt.includes('follow-up');

        if (jsonBody.stream === true) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
          const send = (type: string, data: Record<string, unknown>) => {
            res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
          };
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

  async function runLegacyClaude(config: ModelConfig, streaming: boolean) {
    const streamChunks: StreamChunk[] = [];
    const response = await new ClaudeProvider().inference(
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

  it('keeps API_VERSIONS.ANTHROPIC strictly 2023-06-01 alongside ANTHROPIC_2026_10_21', () => {
    expect(API_VERSIONS.ANTHROPIC).toBe('2023-06-01');
    expect(API_VERSIONS.ANTHROPIC_2026_10_21).toBe('2026-10-21');
  });

  describe('Switch OFF parity (default unset and non-truthy env values)', () => {
    it.each([
      ['built-in claude (non-streaming)', () => claudeConfig({ provider: 'claude' }), false],
      ['built-in claude (streaming)', () => claudeConfig({ provider: 'claude' }), true],
      ['built-in anthropic (non-streaming)', () => claudeConfig({ provider: 'anthropic' }), false],
      ['custom protocol=claude (streaming)', () => claudeConfig({ provider: 'custom-claude-relay', protocol: 'claude' }), true],
    ])('AiSdkAdapter %s sends anthropic-version 2023-06-01, temperature 0.7, and no context_management', async (_label, makeCfg, streaming) => {
      const unsetReq = await runAiSdk(makeCfg(), streaming);

      expect(unsetReq.url).toBe('/v1/messages');
      expect(unsetReq.headers['anthropic-version']).toBe('2023-06-01');
      expect(unsetReq.headers['anthropic-beta'] ?? '').not.toContain('compact-2026-01-12');
      expect(unsetReq.headers['anthropic-beta'] ?? '').not.toContain('context-management-2025-06-27');
      expect(unsetReq.jsonBody.temperature).toBe(0.7);
      expect(unsetReq.jsonBody).not.toHaveProperty('context_management');

      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = '0';
      const zeroReq = await runAiSdk(makeCfg(), streaming);
      expect(zeroReq.rawBody).toBe(unsetReq.rawBody);
      expect(zeroReq.headers['anthropic-version']).toBe(unsetReq.headers['anthropic-version']);
      expect(zeroReq.headers['anthropic-beta']).toBe(unsetReq.headers['anthropic-beta']);
    });

    it.each([false, true])('ClaudeProvider streaming=%s keeps exact 2023-06-01 headers and JSON body bytes', async (streaming) => {
      const unsetReq = await runLegacyClaude(claudeConfig(), streaming);

      expect(unsetReq.url).toBe('/v1/messages');
      expect(unsetReq.headers['anthropic-version']).toBe('2023-06-01');
      expect(unsetReq.headers['anthropic-beta']).toBeUndefined();
      expect(unsetReq.jsonBody).not.toHaveProperty('temperature');
      expect(unsetReq.jsonBody).not.toHaveProperty('context_management');

      process.env[CLAUDE_API_2026_10_21.SWITCH_ENV] = 'false';
      const falseReq = await runLegacyClaude(claudeConfig(), streaming);
      expect(falseReq.rawBody).toBe(unsetReq.rawBody);
      expect(falseReq.headers['anthropic-version']).toBe(unsetReq.headers['anthropic-version']);
      expect(falseReq.headers['anthropic-beta']).toBe(unsetReq.headers['anthropic-beta']);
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
  });
});
