// Integration test from production entries (`runCheckpointWriterAgent` and
// `compactModelSummarizeWithMetadata`) with the real `ModelRouter` and real
// `XiaomiProvider`. Only the outbound HTTP transport (`https.request` /
// `http.request` / `axios`) and `ConfigService` input are stubbed.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, RequestOptions } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, Message } from '../../../src/shared/contract';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { CompressionState } from '../../../src/host/context/compressionState';
import {
  createCheckpointTemplate,
  ensureCheckpointStore,
  replaceSectionBody,
  resolveCheckpointStorePaths,
  tryInsertCheckpointRebuildBoundary,
  writeCheckpointFile,
  isMainSessionCheckpointAgent,
} from '../../../src/host/context/checkpoint';

interface CapturedOutboundRequest {
  url: string;
  host: string;
  method: string;
  authorization: string;
  body: string;
}

const USER_ENDPOINT_BASE_URL = 'https://user-endpoint.example/v1';
const USER_API_KEY = 'xiaomi-user-key';

const ENV_KEYS_TO_ISOLATE = [
  'KIMI_K25_API_KEY',
  'KIMI_K25_API_URL',
  'MOONSHOT_API_KEY',
  'LONGCAT_API_KEY',
  'XIAOMI_API_KEY',
  'XIAOMI_API_URL',
  'ZHIPU_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'CODE_AGENT_E2E',
  'CODE_AGENT_E2E_LOCAL_COMPACT_MODEL',
] as const;

const h = vi.hoisted(() => ({
  settings: null as AppSettings | null,
  apiKeys: {} as Record<string, string | undefined>,
  replyText: '',
  captured: [] as CapturedOutboundRequest[],
  httpsRequest: vi.fn(),
  httpRequest: vi.fn(),
  axiosCall: vi.fn(),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => JSON.parse(JSON.stringify(h.settings)) as AppSettings,
    getApiKey: (provider: string) => h.apiKeys[provider],
    getServiceApiKey: () => undefined,
  }),
}));

vi.mock('https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('https')>();
  return {
    ...actual,
    default: {
      ...actual,
      request: (...args: unknown[]) => h.httpsRequest(...args),
    },
    request: (...args: unknown[]) => h.httpsRequest(...args),
  };
});

vi.mock('http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('http')>();
  return {
    ...actual,
    default: {
      ...actual,
      request: (...args: unknown[]) => h.httpRequest(...args),
    },
    request: (...args: unknown[]) => h.httpRequest(...args),
  };
});

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  const mockAxios = Object.assign(
    (...args: unknown[]) => h.axiosCall(...args),
    actual.default,
  );
  return {
    ...actual,
    default: mockAxios,
  };
});

import { runCheckpointWriterAgent } from '../../../src/host/agent/checkpointWriterAgent';
import {
  compactModelSummarizeWithMetadata,
  resetCompactModel,
} from '../../../src/host/context/compactModel';

function buildXiaomiOnlySettings(model = 'user-mimo-model'): AppSettings {
  const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AppSettings;
  // Modern persisted shape: `models.default = 'xiaomi'`, no legacy `settings.model`.
  delete (base as { model?: unknown }).model;
  base.models.default = 'xiaomi';
  base.models.providers = {
    ...base.models.providers,
    xiaomi: {
      ...base.models.providers.xiaomi,
      enabled: true,
      model,
      baseUrl: USER_ENDPOINT_BASE_URL,
    },
  };
  return base;
}

function buildValidCheckpointReply(): string {
  let doc = createCheckpointTemplate();
  doc = replaceSectionBody(
    doc,
    1,
    '> "Help me plan a 3-day family trip to Hangzhou and keep `--budget 3000` in plan.md"',
  );
  doc = replaceSectionBody(doc, 2, 'Add a rainy-day backup itinerary next.');
  doc = replaceSectionBody(doc, 3, 'Exact constraint: `--budget 3000`');
  doc = replaceSectionBody(doc, 4, 'No active tasks.');
  doc = replaceSectionBody(doc, 5, 'Drafted initial 3-day Hangzhou itinerary.');
  doc = replaceSectionBody(doc, 6, '- plan.md - 3-day family trip outline');
  doc = replaceSectionBody(doc, 7, 'West Lake weekend boat queues fill before 10:00.');
  doc = replaceSectionBody(doc, 8, 'None yet.');
  doc = replaceSectionBody(doc, 9, '- destination: Hangzhou\n- days: 3');
  doc = replaceSectionBody(doc, 10, 'Grouped attractions by lakeside vs canal districts.');
  doc = replaceSectionBody(doc, 11, 'Confirm hotel neighborhood preference.');
  return `<checkpoint>\n${doc}\n</checkpoint>`;
}

function installFakeSseTransport(scheme: 'http' | 'https') {
  return (
    input: string | URL | RequestOptions,
    optionsOrCallback?: RequestOptions | ((res: IncomingMessage) => void),
    maybeCallback?: (res: IncomingMessage) => void,
  ) => {
    const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
    const opts: RequestOptions =
      typeof input === 'string' || input instanceof URL
        ? {
            ...(typeof optionsOrCallback === 'object' ? optionsOrCallback : {}),
            hostname: new URL(input.toString()).hostname,
            port: new URL(input.toString()).port,
            path: new URL(input.toString()).pathname + new URL(input.toString()).search,
          }
        : input;

    const hostname = opts.hostname || opts.host || 'localhost';
    const defaultPort = scheme === 'https' ? 443 : 80;
    const portPart = opts.port && Number(opts.port) !== defaultPort ? `:${opts.port}` : '';
    const reqPath = opts.path || '/';
    const url = `${scheme}://${hostname}${portPart}${reqPath}`;
    const rawHeaders = (opts.headers ?? {}) as Record<string, unknown>;
    const authHeader = String(rawHeaders.Authorization ?? rawHeaders.authorization ?? '');
    const chunks: string[] = [];

    const req = {
      on: vi.fn(() => req),
      write: vi.fn((chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        return true;
      }),
      destroy: vi.fn(),
      end: vi.fn((finalChunk?: Buffer | string) => {
        if (finalChunk) {
          chunks.push(Buffer.isBuffer(finalChunk) ? finalChunk.toString('utf8') : String(finalChunk));
        }
        h.captured.push({
          url,
          host: new URL(url).host,
          method: opts.method || 'GET',
          authorization: authHeader,
          body: chunks.join(''),
        });

        const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
        const res = {
          statusCode: 200,
          headers: { 'content-type': 'text/event-stream' },
          on: (event: string, fn: (arg?: unknown) => void) => {
            (listeners[event] ??= []).push(fn);
            return res;
          },
        } as unknown as IncomingMessage;

        queueMicrotask(() => {
          callback?.(res);
          const sseChunk = JSON.stringify({
            id: 'chatcmpl-user-endpoint-1',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: h.replyText },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 48, completion_tokens: 96, total_tokens: 144 },
          });
          const payload = Buffer.from(`data: ${sseChunk}\n\ndata: [DONE]\n\n`, 'utf8');
          for (const fn of listeners.data ?? []) fn(payload);
          for (const fn of listeners.end ?? []) fn();
        });
        return req;
      }),
    };
    return req;
  };
}

function message(id: string, role: 'user' | 'assistant', content: string): Message {
  return { id, role, content, timestamp: 1_700_000_000_000 } as Message;
}

describe('user-only endpoint routing for checkpoint writer and compaction summary', () => {
  let rootDir: string;
  const savedEnv: Partial<Record<(typeof ENV_KEYS_TO_ISOLATE)[number], string | undefined>> = {};

  beforeEach(async () => {
    for (const key of ENV_KEYS_TO_ISOLATE) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    rootDir = await mkdtemp(path.join(tmpdir(), 'ckpt-user-endpoint-'));
    h.settings = buildXiaomiOnlySettings();
    h.apiKeys = {
      xiaomi: USER_API_KEY,
      longcat: undefined,
      moonshot: undefined,
    };
    h.captured = [];
    h.replyText = '';
    h.httpsRequest.mockReset().mockImplementation(installFakeSseTransport('https'));
    h.httpRequest.mockReset().mockImplementation(installFakeSseTransport('http'));
    h.axiosCall.mockReset().mockImplementation(
      async (cfg: { url?: string; method?: string; headers?: Record<string, unknown>; data?: unknown }) => {
        const url = String(cfg?.url ?? '');
        const rawHeaders = cfg?.headers ?? {};
        h.captured.push({
          url,
          host: url ? new URL(url).host : '',
          method: cfg?.method ?? 'POST',
          authorization: String(rawHeaders.Authorization ?? rawHeaders.authorization ?? ''),
          body: typeof cfg?.data === 'string' ? cfg.data : JSON.stringify(cfg?.data ?? ''),
        });
        return {
          status: 200,
          data: {
            id: 'chatcmpl-axios-1',
            choices: [{ index: 0, message: { role: 'assistant', content: h.replyText }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 48, completion_tokens: 96, total_tokens: 144 },
          },
        };
      },
    );
    resetCompactModel();
  });

  afterEach(async () => {
    for (const key of ENV_KEYS_TO_ISOLATE) {
      const prev = savedEnv[key];
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
    await rm(rootDir, { recursive: true, force: true });
  });

  it('1a: runCheckpointWriterAgent routes through real ModelRouter to user-endpoint.example with zero longcat/moonshot calls', async () => {
    h.replyText = buildValidCheckpointReply();

    const result = await runCheckpointWriterAgent({
      sessionId: 'session-user-endpoint-1a',
      workingDirectory: path.join(rootDir, 'workspace'),
      messages: [
        message(
          'm1',
          'user',
          'Help me plan a 3-day family trip to Hangzhou and keep `--budget 3000` in plan.md',
        ),
        message('m2', 'assistant', 'I have drafted the 3-day Hangzhou family trip plan.'),
      ],
      reason: 'test',
      rootDir,
      now: 1_700_000_000_000,
    });

    const capturedUrls = h.captured.map((entry) => entry.url);
    process.stdout.write(`[userEndpoint:1a] capturedUrls=${JSON.stringify(capturedUrls)}\n`);

    expect(result.success).toBe(true);
    expect(capturedUrls.length).toBeGreaterThan(0);
    for (const url of capturedUrls) {
      expect(new URL(url).host).toBe('user-endpoint.example');
      expect(url.toLowerCase()).not.toContain('longcat');
      expect(url.toLowerCase()).not.toContain('moonshot');
    }
    expect(capturedUrls).toEqual(['https://user-endpoint.example/v1/chat/completions']);
    expect(h.captured[0]?.authorization).toBe(`Bearer ${USER_API_KEY}`);

    const written = await readFile(result.checkpointPath, 'utf-8');
    expect(written).toContain('West Lake weekend boat queues fill before 10:00.');
    expect(written).toContain('`--budget 3000`');
  });

  it('1b: compactModelSummarizeWithMetadata falls back from factory moonshot to user xiaomi endpoint with compact_model_missing_api_key', async () => {
    h.replyText = 'Summary: 3-day Hangzhou family trip drafted with budget and museum schedule.';

    const result = await compactModelSummarizeWithMetadata(
      'Summarize the conversation so far:\n\n对话历史：\nUser: Plan a 3-day Hangzhou trip.',
      512,
    );

    const capturedUrls = h.captured.map((entry) => entry.url);
    process.stdout.write(
      `[userEndpoint:1b] metadata=${JSON.stringify(result.metadata)} capturedUrls=${JSON.stringify(capturedUrls)}\n`,
    );

    expect(result.summary).toBe(
      'Summary: 3-day Hangzhou family trip drafted with budget and museum schedule.',
    );
    expect(result.metadata.provider).toBe('xiaomi');
    expect(result.metadata.useMainModel).toBe(true);
    expect(result.metadata.fallbackReason).toBe('compact_model_missing_api_key');
    expect(capturedUrls).toEqual(['https://user-endpoint.example/v1/chat/completions']);
    for (const url of capturedUrls) {
      expect(new URL(url).host).toBe('user-endpoint.example');
      expect(url.toLowerCase()).not.toContain('longcat');
      expect(url.toLowerCase()).not.toContain('moonshot');
    }
    expect(h.captured[0]?.authorization).toBe(`Bearer ${USER_API_KEY}`);
  });

  it('1b-catalog: compactModelSummarizeWithMetadata also routes catalog xiaomi models directly to user-endpoint.example', async () => {
    h.settings = buildXiaomiOnlySettings('mimo-v2.6-flash');
    resetCompactModel();
    h.replyText = 'Summary: catalog model stayed on user endpoint.';

    const result = await compactModelSummarizeWithMetadata(
      'Summarize the conversation so far:\n\n对话历史：\nUser: Add rainy-day backup.',
      512,
    );

    const capturedUrls = h.captured.map((entry) => entry.url);
    expect(result.metadata.provider).toBe('xiaomi');
    expect(result.metadata.model).toBe('mimo-v2.6-flash');
    expect(capturedUrls).toEqual(['https://user-endpoint.example/v1/chat/completions']);
    for (const url of capturedUrls) {
      expect(new URL(url).host).toBe('user-endpoint.example');
      expect(url.toLowerCase()).not.toContain('longcat');
      expect(url.toLowerCase()).not.toContain('moonshot');
    }
    expect(h.captured[0]?.authorization).toBe(`Bearer ${USER_API_KEY}`);
  });

  it('isMainSessionCheckpointAgent recognizes AgentOrchestrator default agentId and excludes subagents and auxiliary runs', () => {
    expect(isMainSessionCheckpointAgent({ agentId: undefined })).toBe(true);
    expect(isMainSessionCheckpointAgent({ agentId: 'default' })).toBe(true);
    expect(isMainSessionCheckpointAgent({ agentId: 'default', auxiliaryRun: true })).toBe(false);
    expect(isMainSessionCheckpointAgent({ agentId: 'researcher' })).toBe(false);
  });

  it('tryInsertCheckpointRebuildBoundary inserts boundary for agentId="default" and rejects subagents and auxiliary runs', async () => {
    const sessionId = 'session-boundary-default';
    const workingDirectory = path.join(rootDir, 'workspace');
    const paths = resolveCheckpointStorePaths({ sessionId, workingDirectory, rootDir });
    await ensureCheckpointStore(paths);
    let checkpointDoc = createCheckpointTemplate();
    checkpointDoc = replaceSectionBody(checkpointDoc, 1, '> "Draft plan.md for Hangzhou trip"');
    await writeCheckpointFile(paths.checkpointPath, checkpointDoc);

    const makeMessages = () => [
      message('u1', 'user', 'Draft plan.md for Hangzhou trip'),
      message('a1', 'assistant', 'Drafted Day 1-3 itinerary'),
      message('u2', 'user', 'Add budget table'),
      message('a2', 'assistant', 'Added budget table ' + 'budget detail '.repeat(8_000)),
      message('u3', 'user', 'Move museum to day 2'),
      message('a3', 'assistant', 'Moved museum to day 2 ' + 'museum detail '.repeat(8_000)),
      message('u4', 'user', 'Add rainy-day backup'),
      message('a4', 'assistant', 'Added rainy-day backup'),
      message('u5', 'user', 'Summarize in 5 bullets'),
    ];

    const subagentAttempt = await tryInsertCheckpointRebuildBoundary({
      sessionId,
      agentId: 'researcher',
      workingDirectory,
      messages: makeMessages(),
      onEvent: vi.fn(),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      contextHealth: ContextHealthState.forTest({ compressionState: new CompressionState() }),
      checkpointRootDir: rootDir,
    });
    expect(subagentAttempt).toEqual({ inserted: false, reason: 'subagent-runtime' });

    const auxiliaryAttempt = await tryInsertCheckpointRebuildBoundary({
      sessionId,
      agentId: 'default',
      auxiliaryRun: true,
      workingDirectory,
      messages: makeMessages(),
      onEvent: vi.fn(),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      contextHealth: ContextHealthState.forTest({ compressionState: new CompressionState() }),
      checkpointRootDir: rootDir,
    });
    expect(auxiliaryAttempt).toEqual({ inserted: false, reason: 'subagent-runtime' });

    const mainMessages = makeMessages();
    const mainAttempt = await tryInsertCheckpointRebuildBoundary({
      sessionId,
      agentId: 'default',
      workingDirectory,
      messages: mainMessages,
      onEvent: vi.fn(),
      persistMessage: vi.fn().mockResolvedValue(undefined),
      contextHealth: ContextHealthState.forTest({ compressionState: new CompressionState() }),
      checkpointRootDir: rootDir,
    });
    expect(mainAttempt).toMatchObject({ inserted: true });
    expect(mainMessages[0]?.content).toContain('<checkpoint-rebuild>');
  });
});
