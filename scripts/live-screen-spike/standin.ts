import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';
import { FakeTalk } from './fakeEar';

const { values } = parseArgs({
  options: {
    port: { type: 'string' },
    receipts: { type: 'string' },
    manifest: { type: 'string' },
  },
  strict: true,
});

const port = values.port === undefined ? NaN : Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535 || !values.receipts || !values.manifest) {
  console.error('Usage: standin.ts --port <port> --receipts <file> --manifest <file>');
  process.exit(1);
}

const receiptsFile = resolve(values.receipts);
const manifestFile = resolve(values.manifest);
// Recordings arrive inside a steady stream of silence, so each one is located by its bytes.
const recordings = (JSON.parse(readFileSync(manifestFile, 'utf8')).rows as { pcm: string }[])
  .map(row => readFileSync(resolve(dirname(manifestFile), row.pcm)));
mkdirSync(dirname(receiptsFile), { recursive: true });

const nowMs = () => Math.round(performance.timeOrigin + performance.now());
const wss = new WebSocketServer({ noServer: true });
const server = createServer((_req, res) => {
  res.writeHead(404).end();
});

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (pathname !== '/qwen' && pathname !== '/seed') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (socket, req) => {
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
  const ear = pathname === '/seed' ? 'seed' : 'qwen';
  const chunks: { at: number; data: Buffer }[] = [];
  const writeReceipt = () => {
    const stream = Buffer.concat(chunks.map(c => c.data));
    const timeAt = (byte: number) => {
      let end = 0;
      return chunks.find(c => (end += c.data.length) > byte)!.at;
    };
    for (const pcm of recordings) {
      const offset = stream.indexOf(pcm);
      if (offset < 0) continue;
      appendFileSync(receiptsFile, JSON.stringify({
        ear, receivedSha256: createHash('sha256').update(stream.subarray(offset, offset + pcm.length)).digest('hex'),
        byteLength: pcm.length, readySentAt: talk.firstAudioAt,
        firstAudioAt: timeAt(offset), lastAudioAt: timeAt(offset + pcm.length - 1),
      }) + '\n');
    }
  };
  const send = (type: string, payload: Record<string, unknown> = {}) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type, ...payload }));
    }
  };

  const talk = new FakeTalk(send, ear === 'seed');
  socket.on('message', raw => {
    let event: { type?: unknown; audio?: unknown };
    try {
      event = JSON.parse(raw.toString()) as { type?: unknown; audio?: unknown };
    } catch {
      socket.close(1003);
      return;
    }
    if (event.type === (ear === 'seed' ? 'session.create' : 'session.update')) {
      send(ear === 'seed' ? 'session.created' : 'session.updated');
    } else if (event.type === 'input_audio_buffer.append' && typeof event.audio === 'string') {
      const data = Buffer.from(event.audio, 'base64');
      chunks.push({ at: nowMs(), data });
      talk.hear(data);
    } else if (event.type === (ear === 'seed' ? 'speech_text_buffer.commit' : 'response.create')) {
      talk.speak(60000);
    }
  });
  socket.on('close', writeReceipt);
  socket.on('error', () => undefined);
});

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  const boundPort = typeof address === 'object' && address ? address.port : port;
  console.log(`standin listening on ws://127.0.0.1:${boundPort}`);
});

const shutdown = () => {
  for (const client of wss.clients) client.terminate();
  wss.close(() => {
    server.close(() => process.exit(0));
  });
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
