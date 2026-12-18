import WebSocket from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';
import { qwenSession, tokenCost } from './qwen';
import { minuteCost, seedCreate, seedSession } from './seed';
import { qwen, type Ear, type Ledger } from './ledger';
import type { Frame } from './ear';

export type Clip = { id: string; set: string; pcm: Buffer; afterMs: number };
export type Turn = {
  id: string; set: string; speaking: boolean; startAt: number; endAt?: number;
  stopMs?: number; responseMs?: number; replyMs?: number; heard: string; reply: string;
};

// Numbered neutral sentences. The greeting must outlast every recording.
const sentences = [
  '这周主要完成了三件事，第一是客户回访，一共完成了十二家。', '第二是合同续签，有八家已经签完，还有两家正在走流程。',
  '第三是新功能的试用，大家的反馈总体不错。', '主要的问题集中在加载速度和通知太多这两点上。',
  '下周我们会先处理加载速度，预计需要三到四天。', '通知太多的问题，我们打算把同类消息合成一条。',
  '培训材料已经写好初稿，正在请两位同事帮忙看。', '仓库那边的盘点也做完了，数量和账面基本对得上。',
  '有一批包装箱在运输途中受潮，供应商答应补发。', '办公室的打印机换了新的，旧的那台送去维修了。',
  '月底的总结会定在周四下午，会议室已经订好。', '请大家提前一天把各自的数据填到共享表格里。',
  '另外，新来的两位同事下周一报到，座位已经安排好。', '最后提醒一下，假期值班表还差两个人没有确认。',
  '如果时间有冲突，可以找行政同事调换。', '以上就是这周的全部进展，后面有变化我会再补充。',
];
export function greeting(ms: number) {
  // 5.5 characters per second is faster than either voice was measured to speak.
  let text = '';
  for (let i = 0; text.length < ms / 1000 * 5.5; i++) text += sentences[i % sentences.length];
  return text;
}

const TAIL_MS = 4000;
const SILENT_MS = 10000;
const turnDetection = { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 500, silence_duration_ms: 1000 };

/** Let the assistant talk, play each clip over it, and record whether playback stops. */
export async function converse(options: {
  ear: Ear; key?: string; endpoint?: string; signal: AbortSignal; clips: Clip[];
  frame?: () => Frame; ledger: Ledger; bound: number; log: (event: object) => void;
}): Promise<Turn[]> {
  const { ear, signal, clips, frame, ledger, log } = options;
  const seed = ear === 'seed';
  const config = seed ? seedSession(options.key, options.endpoint) : qwenSession(options.key, options.endpoint);
  if (!config.key) throw Error('missing key');
  const turns: Turn[] = [];
  const start = Date.now();
  const socket = new WebSocket(config.url, { headers: config.headers });
  let failure: Error | undefined;
  let ready = false;
  // Playback clock of a client speaker. Vendors generate faster than real time.
  let startedAt = 0;
  let until = 0;
  let muted = false;
  let responseAt = 0;
  let open = 0;
  let heardMs = 0; // audio received for the response in flight
  const pending: { usage: Record<string, number>; cny: number }[] = [];
  const send = (type: string, data: object = {}) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, ...data }));
  };
  // A cancelled Qwen response carries no usage. Price what it can have consumed at most:
  // the whole call as audio input, and the audio received so far.
  const cancelled = () => {
    const u = { audioIn: Math.ceil((Date.now() - start) / 1000 * 7), visualAndText: frame ? 2000 + Math.ceil((Date.now() - start) / 1000 * 405) : 2000,
      audioOut: Math.ceil(heardMs / 1000 * 12.5) + 13, textOut: 64 };
    log({ estimatedUsage: u });
    return { usage: u, cny: qwen(u.audioIn, u.visualAndText, u.audioOut, u.textOut) };
  };
  const flush = (reason: string) => {
    const now = Date.now();
    const turn = turns.at(-1);
    const playing = now < until;
    log({ flush: reason, playing });
    if (!playing) return;
    until = now;
    muted = true;
    if (turn) turn.stopMs ??= now - turn.startAt;
  };
  socket.on('error', () => { failure ??= Error('socket error'); });
  socket.on('close', () => { failure ??= Error('socket closed'); });
  socket.on('open', () => {
    const instructions = '你是语音助手，用中文回答。用户提问时讲四五句话。';
    if (seed) send('session.create', seedCreate(instructions, Boolean(frame)));
    else send('session.update', { session: {
      modalities: ['text', 'audio'], voice: 'Tina', input_audio_format: 'pcm16', output_audio_format: 'pcm24',
      instructions, turn_detection: turnDetection,
    } });
  });
  socket.on('message', bytes => {
    let event;
    try { event = JSON.parse(bytes.toString()); } catch { failure ??= Error('invalid event'); return; }
    const now = Date.now();
    const turn = turns.at(-1);
    switch (event.type) {
      case 'session.created': if (seed) ready = true; break;
      case 'session.updated': if (!seed) ready = true; break;
      case 'error': log({ vendorError: event.error ?? event }); failure ??= Error('vendor rejected request'); break;
      case 'response.created':
        open++;
        muted = false;
        responseAt = now;
        heardMs = 0;
        log({ response: 'created' });
        if (turn) turn.responseMs ??= now - turn.startAt;
        break;
      case 'response.canceled': if (seed) { open = Math.max(0, open - 1); flush(event.type); } break;
      case 'input_audio_buffer.speech_started': if (!seed) flush(event.type); break;
      case 'response.audio.delta':
      case 'response.output_audio.delta': {
        const ms = Buffer.from(event.delta ?? '', 'base64').length / 48;
        heardMs += ms;
        if (muted) break;
        if (now - until > 1000) startedAt = now;
        until = Math.max(until, now) + ms;
        if (turn && responseAt > turn.startAt && turn.replyMs === undefined) {
          turn.replyMs = now - turn.startAt;
          log({ replyAudio: turn.replyMs });
        }
        break;
      }
      case 'response.audio_transcript.delta':
      case 'response.output_text.delta':
        if (turn && responseAt > turn.startAt) turn.reply += event.delta ?? '';
        break;
      case 'conversation.item.input_audio_transcription.completed':
        log({ heard: event.transcript ?? event.text });
        if (turn) turn.heard += event.transcript ?? event.text ?? '';
        break;
      case 'response.done': {
        open = Math.max(0, open - 1);
        log({ response: 'done', status: event.response?.status, usage: event.response?.usage });
        if (seed) break;
        pending.push(tokenCost(event.response?.usage ?? {}) ?? cancelled());
      }
    }
  });
  const check = () => { signal.throwIfAborted(); if (failure) throw failure; };
  try {
    while (!ready) { check(); await sleep(10); }
    const audible = clips.reduce((sum, c) => sum + c.afterMs + c.pcm.length / 32, 0);
    const text = greeting(audible + TAIL_MS + 2000);
    log({ greeting: text });
    if (seed) send('speech_text_buffer.commit', { text });
    else send('response.create', { response: { instructions: '逐字朗读下面这段话，不要增减：' + text } });
    const epoch = performance.now();
    let lastImage = 0;
    let offset = -1;
    let index = 0;
    let idleSince = Date.now();
    for (let tick = 1; ; tick++) {
      check();
      const now = Date.now();
      const clip = clips[index];
      const previous = turns.at(-1);
      const playing = now < until;
      if (playing) idleSince = now;
      if (offset < 0) {
        const done = previous?.endAt !== undefined && (previous.set === 'interrupt'
          ? previous.replyMs !== undefined && now - previous.endAt >= 1000 || now - previous.endAt >= 2 * TAIL_MS
          : now - previous.endAt >= TAIL_MS);
        if (!clip && done) break;
        // Later clips count from the previous recording's end or the new reply's start.
        const from = Math.max(startedAt, previous?.endAt ?? 0);
        const due = clip && playing && now - from >= clip.afterMs;
        const silent = clip && now - idleSince >= SILENT_MS;
        if (silent && !turns.length) throw Error('assistant silent');
        if (due || silent) {
          turns.push({ id: clip.id, set: clip.set, speaking: playing, startAt: now, heard: '', reply: '' });
          log({ clip: clip.id, set: clip.set, playedMs: now - startedAt, speaking: playing, bytes: clip.pcm.length });
          offset = 0;
        }
      }
      const chunk = Buffer.alloc(640);
      if (offset >= 0) {
        clip.pcm.copy(chunk, 0, offset, offset + 640);
        offset += 640;
        if (offset >= clip.pcm.length) { turns.at(-1)!.endAt = now; offset = -1; index++; }
      }
      send('input_audio_buffer.append', { audio: chunk.toString('base64') });
      if (frame && now - lastImage >= config.interval) {
        lastImage = now;
        send('input_image_buffer.append', { image: frame().jpeg.toString('base64'), ...(seed ? { frame_id: 'frame_' + now } : {}) });
      }
      await sleep(Math.max(1, epoch + tick * 20 - performance.now()), undefined, { signal });
    }
    for (const turn of turns) log({ turn });
    return turns;
  } finally {
    if (!seed && open > 0 && socket.readyState === WebSocket.OPEN) {
      // The final usage only arrives with response.done.
      send('response.cancel');
      const limit = Date.now() + 3000;
      while (open > 0 && Date.now() < limit) await sleep(20);
    }
    if (seed) send('session.close');
    socket.terminate();
    if (seed) {
      const bill = minuteCost(Date.now() - start, Boolean(frame));
      ledger.charge(ear, bill.usage, bill.cny);
    } else {
      for (const bill of pending) ledger.charge(ear, bill.usage, bill.cny);
      if (open > 0 || !pending.length) ledger.charge(ear, { estimated: 1 }, options.bound);
    }
  }
}

/** One line per ear and set. Runs where the assistant was not speaking are left out of the rate. */
export function score(turns: (Turn & { ear: Ear })[]) {
  const groups = new Map<string, (Turn & { ear: Ear })[]>();
  for (const turn of turns) {
    const key = turn.ear + ' ' + turn.set;
    groups.set(key, [...groups.get(key) ?? [], turn]);
  }
  return [...groups].map(([key, list]) => {
    const valid = list.filter(t => t.speaking);
    const stopped = valid.filter(t => t.stopMs !== undefined);
    const interrupt = key.endsWith('interrupt');
    const good = interrupt ? stopped.length : valid.filter(t => t.stopMs === undefined && t.replyMs === undefined).length;
    const stops = stopped.map(t => t.stopMs!).sort((a, b) => a - b);
    return { key, good, valid: valid.length, total: list.length, stopped: stopped.length,
      replied: valid.filter(t => t.replyMs !== undefined).length, medianStopMs: stops[Math.floor(stops.length / 2)] };
  });
}
