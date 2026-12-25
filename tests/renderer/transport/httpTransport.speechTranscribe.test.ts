// @vitest-environment jsdom
// /api/speech/transcribe 的回包要把 host 的结构化 missingComponent 带到 renderer：
// 桌面壳和 web 都走这条 HTTP 通道，丢了它，错误卡只能退回按消息文字猜分类。
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/stores/localBridgeStore', () => ({
  useLocalBridgeStore: { getState: () => ({ status: 'disconnected' }) },
}));
vi.mock('../../../src/renderer/services/localBridge', () => ({
  getLocalBridgeClient: () => ({ invokeTool: vi.fn() }),
}));

import { createHttpCodeAgentAPI } from '../../../src/renderer/api/httpTransport';

const originalFetch = globalThis.fetch;

function respond(body: unknown): void {
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('httpTransport.transcribeSpeech — missingComponent', () => {
  it('keeps the host missingComponent next to the stable code', async () => {
    respond({
      success: false,
      error: 'Local transcription is not set up: speech model missing (ggml-large-v3-turbo.bin)',
      code: 'NOT_INITIALIZED',
      missingComponent: 'speech-model',
      recoverable: true,
    });

    const result = await createHttpCodeAgentAPI('http://localhost:8180').transcribeSpeech('YWJj', 'audio/webm');

    expect(result).toMatchObject({ success: false, code: 'NOT_INITIALIZED', missingComponent: 'speech-model' });
  });

  it('keeps the structured failure reason and its scalar placeholders', async () => {
    respond({
      success: false,
      error: '转写超时（超过 300 秒）。',
      code: 'TIMEOUT',
      failure: { reason: 'timeout', params: { seconds: 300, note: 'x', nested: { a: 1 }, list: [1] } },
    });

    const result = await createHttpCodeAgentAPI('http://localhost:8180').transcribeSpeech('YWJj', 'audio/webm');

    expect(result.failure).toEqual({ reason: 'timeout', params: { seconds: 300, note: 'x' } });
  });

  it.each([
    [{ reason: 'made-up-reason' }],
    [{ params: { seconds: 300 } }],
    ['timeout'],
    [null],
  ])('drops a failure outside the contract: %j', async (failure) => {
    respond({ success: false, error: 'x', code: 'TIMEOUT', failure });

    const result = await createHttpCodeAgentAPI('http://localhost:8180').transcribeSpeech('YWJj', 'audio/webm');

    expect(result.failure).toBeUndefined();
  });

  it('drops values outside the contract instead of passing arbitrary strings through', async () => {
    respond({ success: false, error: 'x', code: 'NOT_INITIALIZED', missingComponent: '/Users/someone/.cache/whisper' });

    const result = await createHttpCodeAgentAPI('http://localhost:8180').transcribeSpeech('YWJj', 'audio/webm');

    expect(result.missingComponent).toBeUndefined();
  });
});
