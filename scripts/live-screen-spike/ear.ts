import WebSocket from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';
import { qwenSession, tokenCost } from './qwen';
import { minuteCost, seedCreate, seedSession } from './seed';
import type { Ear, Ledger } from './ledger';

export type Command = { action: string; target_description: string };
export type Frame = { at: number; jpeg: Buffer };
const tool = {
  type: 'function', name: 'dispatch_action',
  description: 'Describe one goal for the executor. Never supply coordinates or directly operate the desktop.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['action', 'target_description'],
    properties: {
      action: { type: 'string', description: 'What to do, for example click, open, type, find or switch.' },
      target_description: { type: 'string', description: 'The full spoken goal and what it applies to.' },
    },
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
  if (!value || Object.keys(value).some(k => !['action', 'description', 'target_description'].includes(k))) return;
  // Seed was observed to answer with description instead of the required action.
  const { action = value.description, target_description } = value;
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
  const seed = ear === 'seed';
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
      let decidedAt = 0;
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
        send('input_image_buffer.append', { image: latest.jpeg.toString('base64'), ...(seed ? { frame_id: 'frame_' + latest.at } : {}) });
      };
      const commit = () => {
        // Later frames cannot inform this reply, so think time starts at the last one before it.
        decidedAt = sentAt;
        committed = true;
        log({ speechEnd: Date.now() });
        send('input_audio_buffer.commit');
      };
      // Seed closes or errors without a steady 20 ms stream, silence included.
      const streamSeed = async () => {
        const epoch = performance.now();
        const lead = Math.ceil(options.playedMs / 20) * 640;
        for (let offset = -lead; ; offset += 640) {
          const chunk = Buffer.alloc(640);
          if (offset >= 0 && offset < pcm.length) pcm.copy(chunk, 0, offset, offset + 640);
          send('input_audio_buffer.append', { audio: chunk.toString('base64') });
          if (!offset && frame) {
            image();
            timer = setInterval(() => { try { image(); } catch (error) { fail(error); } }, config.interval);
          }
          if (!committed && offset + 640 >= pcm.length) commit();
          await sleep(Math.max(1, epoch + (offset + lead + 640) / 32 - performance.now()), undefined, { signal: lifetime });
        }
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
        commit();
        send('response.create');
      };
      lifetime.addEventListener('abort', () => fail(Error('timeout')), { once: true });
      socket.on('error', () => { if (!done) fail(Error('socket error')); });
      socket.on('close', () => { if (!done) fail(Error('socket closed')); });
      socket.on('open', () => {
        try {
          const instructions = probe ? '听完用户的话后必须调用 dispatch_action，在 target_description 里写出当前画面的主要颜色。' :
            '听完用户的话后必须调用一次 dispatch_action，把完整目标交给执行器。结合画面描述动作和目标，不要给坐标，不要自己回答。';
          if (seed) send('session.create', seedCreate(instructions, Boolean(frame), [tool]));
          else send('session.update', { session: {
            modalities: ['text'], input_audio_format: 'pcm16', turn_detection: null,
            instructions, tools: [tool], tool_choice: 'required', max_response_output_tokens: 512,
          } });
        } catch (error) { fail(error); }
      });
      socket.on('message', bytes => {
        if (done || lifetime.aborted) return;
        try {
          const event = JSON.parse(bytes.toString());
          switch (event.type) {
            case 'error': log({ vendorError: event.error ?? event }); fail(Error('vendor rejected request')); break;
            case 'session.created':
            case 'session.updated':
              if ((event.type === 'session.created') !== seed) break;
              if (!status.sessionAccepted) void (seed ? streamSeed() : stream()).catch(fail);
              status.sessionAccepted = true;
              break;
            case 'input_image_buffer.appended':
              status.frameAccepted = Boolean(sentAt);
              break;
            case 'response.function_call_arguments.done': {
              for (const item of seed ? event.items ?? [] : [event]) {
                if (item.name !== tool.name || (!committed && !seed) || execution) continue;
                const command = dispatch(item.arguments);
                if (!command) { log({ rejected: 'invalid or coordinate-bearing dispatch' }); continue; }
                status.functionReceived = true;
                if (probe && /blue|蓝/i.test(command.target_description)) status.frameAccepted = true;
                execution = options.execute(command, decidedAt || sentAt, Date.now(), lifetime);
                // Seed only proves it read the frame in the usage of the turn that follows the tool result.
                if (seed && probe) send('conversation.item.create', { items: [
                  { call_id: item.call_id, role: 'tool', content: [{ type: 'input_text', text: '已完成' }] }] });
                if (seed) void execution.then(async () => {
                  for (let i = 0; probe && !status.frameAccepted && i < 50; i++) await sleep(100, undefined, { signal: lifetime });
                  done = true; ok();
                }).catch(fail);
                else void execution.catch(fail);
              }
              break;
            }
            case 'response.output_text.done': if (seed) log({ said: event.text }); break;
            case 'response.done':
              if (seed) {
                // Seed may speak before it calls the tool. Give the call a moment to arrive.
                log({ usage: event.response?.usage });
                if (sentAt && event.response?.usage?.input_token_details?.image_tokens > 0) status.frameAccepted = true;
                if (committed && !execution) void sleep(5000, undefined, { signal: lifetime })
                  .then(() => { if (!execution) fail(Error('no dispatch')); }, () => undefined);
                break;
              }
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
      const bill = seed ? minuteCost(Date.now() - start, Boolean(frame))
        : usage ?? { usage: { estimated: 1 }, cny: options.bound };
      // A socket failure can race an in-flight chat. Keep the reservation
      // until its finally block has charged usage, preserving the first error.
      await execution?.catch(() => undefined);
      ledger.charge(ear, bill.usage, bill.cny);
    }
    if (probe) console.log(ear, JSON.stringify(status));
  }
}
