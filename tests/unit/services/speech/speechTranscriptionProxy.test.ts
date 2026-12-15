import { once } from 'node:events';
import { createServer } from 'node:http';
import { Agent, Dispatcher1Wrapper } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setProviderProxyOverrides } from '../../../../src/host/model/providers/providerHttp';
import { getSpeechTranscriptionService } from '../../../../src/host/services/speech/speechTranscriptionService';

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ speech: { enabled: true, mode: 'cloud-only' } }),
    getApiKey: (provider: string) => provider === 'groq' ? 'test-only' : undefined,
  }),
}));

describe('Groq speech transcription with the real SDK', () => {
  // undici@8's setter also rewrites Node fetch's v1 slot from its separate v2 agent.
  // Swap only the v1 slot so a worker's native Agent is restored by identity.
  const nativeDispatcher = Symbol.for('undici.globalDispatcher.1');
  let previousDispatcher: unknown;
  const proxyRequests: string[] = [];
  const directHosts: string[] = [];
  let direct: Agent;
  let proxy: ReturnType<typeof createServer>;
  let proxyUrl: string;

  beforeEach(async () => {
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'DISABLE_PROXY', 'GROQ_BASE_URL']) {
      vi.stubEnv(name, undefined);
    }
    proxyRequests.length = directHosts.length = 0;
    // Stop direct attempts before DNS, including when the proxy wiring is removed.
    direct = new Agent({
      connect(options, callback) {
        directHosts.push(options.hostname);
        callback(new Error('Direct network disabled in test'), null);
      },
    });
    previousDispatcher = Reflect.get(globalThis, nativeDispatcher);
    Object.defineProperty(globalThis, nativeDispatcher, { value: new Dispatcher1Wrapper(direct) });
    proxy = createServer((req, res) => {
      proxyRequests.push(`${req.method} ${req.url}`);
      res.writeHead(502).end();
    });
    proxy.on('connect', (req, socket) => {
      proxyRequests.push(`CONNECT ${req.url}`);
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const address = proxy.address();
    if (!address || typeof address === 'string') throw new Error('Missing TCP address');
    proxyUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    setProviderProxyOverrides({});
    Object.defineProperty(globalThis, nativeDispatcher, { value: previousDispatcher });
    await direct.close();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
    expect(Reflect.get(globalThis, nativeDispatcher)).toBe(previousDispatcher);
  });

  async function transcribe() {
    const result = await getSpeechTranscriptionService().transcribe({
      audioBuffer: Buffer.alloc(2048, 1),
      mimeType: 'audio/webm',
      keepAudioOnFailure: false,
    });
    console.info('Proxy requests:', proxyRequests);
    expect(result.success).toBe(false);
  }

  it('HTTPS_PROXY receives CONNECT api.groq.com:443', async () => {
    vi.stubEnv('HTTPS_PROXY', proxyUrl);
    await transcribe();
    expect(proxyRequests).toContain('CONNECT api.groq.com:443');
    expect(directHosts).toEqual([]);
  });

  it('no proxy env sends zero proxy requests', async () => {
    await transcribe();
    expect(proxyRequests).toEqual([]);
    expect(directHosts).toContain('api.groq.com');
  });

  it('groq direct override sends zero proxy requests', async () => {
    vi.stubEnv('HTTPS_PROXY', proxyUrl);
    setProviderProxyOverrides({ groq: 'direct' });
    await transcribe();
    expect(proxyRequests).toEqual([]);
    expect(directHosts).toContain('api.groq.com');
  });
});
