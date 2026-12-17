import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';

const { values } = parseArgs({
  options: {
    port: { type: 'string' },
    receipts: { type: 'string' },
  },
  strict: true,
});

const port = values.port === undefined ? NaN : Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535 || !values.receipts) {
  console.error('Usage: standin.ts --port <port> --receipts <file>');
  process.exit(1);
}

const receiptsFile = resolve(values.receipts);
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
  const hash = createHash('sha256');
  let byteLength = 0;
  let readySentAt: number | null = null;
  let firstAudioAt: number | null = null;
  let lastAudioAt: number | null = null;
  let recorded = false;
  // Keep both loopback endpoints resident across multi-second pre-roll sleeps under host load.
  const keepWarm = setInterval(() => {
    if (firstAudioAt === null && socket.readyState === WebSocket.OPEN) {
      socket.ping();
    }
  }, 200);
  keepWarm.unref();

  const writeReceipt = () => {
    clearInterval(keepWarm);
    if (recorded) return;
    recorded = true;
    appendFileSync(receiptsFile, JSON.stringify({
      ear,
      receivedSha256: hash.digest('hex'),
      byteLength,
      readySentAt,
      firstAudioAt,
      lastAudioAt,
    }) + '\n');
  };

  const send = (type: string, payload: Record<string, unknown> = {}) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type, ...payload }));
    }
  };

  socket.on('message', raw => {
    let event: { type?: unknown; audio?: unknown };
    try {
      event = JSON.parse(raw.toString()) as { type?: unknown; audio?: unknown };
    } catch {
      socket.close(1003);
      return;
    }
    if (event.type === 'session.update') {
      send('session.updated');
      if (readySentAt === null) readySentAt = nowMs();
    } else if (event.type === 'input_audio_buffer.append') {
      const at = nowMs();
      if (firstAudioAt === null) firstAudioAt = at;
      lastAudioAt = at;
      if (typeof event.audio === 'string') {
        const chunk = Buffer.from(event.audio, 'base64');
        byteLength += chunk.length;
        hash.update(chunk);
      }
    } else if (event.type === 'input_image_buffer.append') {
      send('input_image_buffer.appended');
    } else if (event.type === 'response.create') {
      writeReceipt();
      send('response.function_call_arguments.done', {
        name: 'dispatch_action',
        arguments: JSON.stringify({
          action: 'acknowledge',
          target_description: 'spoken turn replay',
        }),
      });
      send('response.done', {
        response: {
          status: 'completed',
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            input_tokens_details: { audio_tokens: 100, text_tokens: 0, image_tokens: 0 },
            output_tokens_details: { audio_tokens: 0, text_tokens: 20 },
          },
        },
      });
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
