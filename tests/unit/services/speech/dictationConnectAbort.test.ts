import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import type WebSocket from 'ws';
import { expect, it, vi } from 'vitest';
import {
  attachDictationClient,
  hasActiveDictationStream,
} from '../../../../src/host/services/speech/dictationStreamService';

vi.mock('../../../../src/host/services/media/imageGenerationService', () => ({
  getDashscopeApiKey: () => 'local-test',
}));

let upstreamUrl: string;
vi.mock('../../../../src/shared/constants/voice', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/shared/constants/voice')>(),
  get GUMMY_REALTIME_WS_URL() { return upstreamUrl; },
}));

class Client extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

it.each(['close', 'error'])('client %s releases a real ws held at upgrade', async (event) => {
  const server = createServer();
  const peers = new Set<Socket>();
  const lateData = vi.fn();
  server.on('connection', (peer) => {
    peers.add(peer);
    peer.once('close', () => peers.delete(peer));
  });
  const client = new Client();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing TCP address');
    upstreamUrl = `ws://127.0.0.1:${address.port}/held`;
    const upgrade = once(server, 'upgrade', { signal: AbortSignal.timeout(3000) });
    expect(hasActiveDictationStream()).toBe(false);
    const attached = attachDictationClient(client as unknown as WebSocket);
    const [request, peer, head] = await upgrade;
    expect(request.url).toBe('/held');
    expect(head.length).toBe(0);
    expect(peers.size).toBe(1);
    expect(hasActiveDictationStream()).toBe(true);
    peer.on('data', lateData);
    peer.on('end', () => peer.end());
    const closed = once(peer, 'close', { signal: AbortSignal.timeout(3000) });
    if (event === 'close') client.close();
    else client.emit('error', new Error('client disconnected'));
    await Promise.all([attached, closed]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(hasActiveDictationStream()).toBe(false);
    expect(peers.size).toBe(0);
    expect(client.readyState).toBe(3);
    expect(client.listenerCount('message')).toBe(0);
    expect(client.send).not.toHaveBeenCalled();
    expect(lateData).not.toHaveBeenCalled();
  } finally {
    client.close();
    for (const peer of peers) peer.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
