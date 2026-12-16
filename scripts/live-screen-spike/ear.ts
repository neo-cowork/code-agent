import WebSocket from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';
import { qwenSession, tokenCost } from './qwen';
import { minuteCost, seedSession } from './seed';
import type { Ear, Ledger } from './ledger';

export type Command = { action: string; target_description: string };
export type Frame = { at: number; jpeg: Buffer };
const tool = {
  type: 'function', name: 'dispatch_action',
  description: 'Describe one goal for the executor. Never supply coordinates or directly operate the desktop.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['action', 'target_description'],
    properties: { action: { type: 'string' }, target_description: { type: 'string' } },
  },
};

function descriptive(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase();
  const axis = /(?:^|[^a-z0-9])[xy](?:\s*[:=]|\s*[-+]?\d)/;
  const pair = /\d(?:\.\d+)?\s*(?:[,;×]|\s+x\s+)\s*[-+]?\d/;
  const point = /<point>|(?:\b(?:at|click|point|coordinates?|pixels?)\b|坐标|点击|[([]|^)\s*[:=]?\s*[-+]?\d+(?:\.\d+)?\s+[-+]?\d/;
  const chineseAxis = /[横纵](?:坐标|轴)\s*(?:为|是|:|=)?\s*[-+]?\d/;
  const pixelPair = /\b\d+(?:\.\d+)?\s*px\b(?:\s*[,;]?\s*)\d+(?:\.\d+)?\s*px\b/;
  const positionedPair = /(?:\b(?:click|tap|press|move|at|point|coordinates?|pixels?)\b|点击|坐标|像素)[^\n]{0,40}?\b\d+(?:\.\d+)?\b(?:\s*[,;]\s*|\s+)\d+(?:\.\d+)?\b/;
  const withoutAmounts = text.replace(/[$€¥£]\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, 'amount');
  return !axis.test(text) && !pair.test(withoutAmounts) && !point.test(text)
    && !chineseAxis.test(text) && !pixelPair.test(text) && !positionedPair.test(withoutAmounts);
}

function dispatch(raw: string): Command | undefined {
  let value;
  try { value = JSON.parse(raw); } catch { return; }
  if (!value || Object.keys(value).some(k => !['action', 'target_description'].includes(k))) return;
  const { action, target_description } = value;
  if (!descriptive(action) || !descriptive(target_description)) return;
  return { action, target_description };
}

export async function listen(options: {
  ear: Ear; key?: string; endpoint?: string; signal: AbortSignal; pcm: Buffer; playedMs: number;
  frame?: () => Frame; probe: boolean; ledger: Ledger; bound: number;
  log: (event: object) => void;
  execute: (command: Command, captured: number, ready: number, signal: AbortSignal) => Promise<void>;
}) {
  const { ear, endpoint, signal, pcm, frame, probe, ledger, log } = options;
  const config = ear === 'seed' ? seedSession(options.key, endpoint) : qwenSession(options.key, endpoint);
  const status = { keyPresent: config.key ? 'yes' : 'no', sessionAccepted: false, frameAccepted: false, functionReceived: false };
  const start = Date.now();
  let usage: ReturnType<typeof tokenCost>;
  let ws: WebSocket | undefined;
  let timer: NodeJS.Timeout | undefined;
  let execution: Promise<void> | undefined;
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal, stop.signal]);
  try {
    if (!config.key) throw Error('missing key');
    signal.throwIfAborted();
    const socket = ws = new WebSocket(config.url, { headers: config.headers });
    await new Promise<void>((ok, fail) => {
      let sentAt = 0;
      let done = false;
      let committed = false;
      const send = (type: string, data: object = {}) => {
        lifetime.throwIfAborted();
        socket.send(JSON.stringify({ type, ...data }));
      };
      const image = () => {
        if (!frame || socket.readyState !== WebSocket.OPEN) return;
        const latest = frame();
        sentAt = latest.at;
        send('input_image_buffer.append', { image: latest.jpeg.toString('base64') });
      };
      const stream = async () => {
        await sleep(options.playedMs, undefined, { signal: lifetime });
        const epoch = performance.now();
        for (let offset = 0; offset < pcm.length; offset += 3200) {
          const chunk = pcm.subarray(offset, offset + 3200);
          send('input_audio_buffer.append', { audio: chunk.toString('base64') });
          if (!offset && frame) {
            image();
            timer = setInterval(() => { try { image(); } catch (error) { fail(error); } }, config.interval);
          }
          await sleep(Math.max(1, epoch + (offset + chunk.length) / 32 - performance.now()), undefined, { signal: lifetime });
        }
        committed = true;
        send('input_audio_buffer.commit');
        send('response.create');
      };
      lifetime.addEventListener('abort', () => fail(Error('timeout')), { once: true });
      socket.on('error', () => { if (!done) fail(Error('socket error')); });
      socket.on('close', () => { if (!done) fail(Error('socket closed')); });
      socket.on('open', () => {
        try {
          send('session.update', { session: {
            modalities: ['text'], input_audio_format: 'pcm16', turn_detection: null,
            instructions: probe ? 'Call dispatch_action describing the test frame.' :
              'Use dispatch_action once for the full spoken goal, with a descriptive target. No coordinates.',
            tools: [tool], tool_choice: 'required', max_response_output_tokens: 512,
          } });
        } catch (error) { fail(error); }
      });
      socket.on('message', bytes => {
        if (done || lifetime.aborted) return;
        try {
          const event = JSON.parse(bytes.toString());
          switch (event.type) {
            case 'error': fail(Error('vendor rejected request')); break;
            case 'session.updated':
              if (!status.sessionAccepted) void stream().catch(fail);
              status.sessionAccepted = true;
              break;
            case 'input_image_buffer.appended':
              status.frameAccepted = Boolean(sentAt);
              break;
            case 'response.function_call_arguments.done': {
              if (event.name !== tool.name || !committed || execution) break;
              const command = dispatch(event.arguments);
              if (!command) { log({ rejected: 'invalid or coordinate-bearing dispatch' }); break; }
              status.functionReceived = true;
              execution = options.execute(command, sentAt, Date.now(), lifetime);
              void execution.catch(fail);
              break;
            }
            case 'response.done':
              if (!committed || event.response?.status === 'failed') { fail(Error('invalid response')); break; }
              usage = tokenCost(event.response?.usage ?? {});
              if (sentAt && usage && event.response.usage.input_tokens_details?.image_tokens > 0) status.frameAccepted = true;
              if (!execution) { fail(Error('no dispatch')); break; }
              done = true;
              void execution.then(() => ok(), fail);
              break;
          }
        } catch (error) { fail(error); }
      });
    });
    if (probe && !status.frameAccepted) throw Error('frame unconfirmed');
  } finally {
    clearInterval(timer);
    stop.abort();
    if (ws) {
      ws.terminate();
      const bill = ear === 'seed' ? minuteCost(Date.now() - start, Boolean(frame))
        : usage ?? { usage: { estimated: 1 }, cny: options.bound };
      // A socket failure can race an in-flight chat. Keep the reservation
      // until its finally block has charged usage, preserving the first error.
      await execution?.catch(() => undefined);
      ledger.charge(ear, bill.usage, bill.cny);
    }
    if (probe) console.log(ear, JSON.stringify(status));
  }
}
