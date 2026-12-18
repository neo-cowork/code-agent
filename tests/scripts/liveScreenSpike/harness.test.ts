import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import sharp from 'sharp';
import { batch } from '../../../scripts/live-screen-spike/run';
import { plan } from '../../../scripts/live-screen-spike/plan';
import { FakeTalk } from '../../../scripts/live-screen-spike/fakeEar';
import { greeting, score } from '../../../scripts/live-screen-spike/replay';
import { ark, estimate } from '../../../scripts/live-screen-spike/ledger';
import { tokenCost } from '../../../scripts/live-screen-spike/qwen';
import type { CuaDriverPort } from '../../../src/host/mcp/cuaStateAdapter';

const parent = process.env.SPIKE_TEST_OUT ?? tmpdir();
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(join(parent, 'fake-'));
const tasks = join(root, 'tasks.json');
const dummy = 'offline-probe-value';
const source = async () => sharp({ create: { width: 200, height: 100, channels: 3, background: 'red' } }).jpeg().toBuffer();
const clicks: Record<string, unknown>[] = [];
const port: CuaDriverPort = {
  getGeneration: () => 'local',
  async call(name, args) {
    if (name === 'list_windows') return { success: true, structured: { windows: [{
      pid: 42, window_id: 7, app_name: 'Notes', title: 'Test', is_on_screen: true, on_current_space: true,
    }, { pid: 42, window_id: 8, app_name: 'Notes', title: 'Other window', is_on_screen: true, on_current_space: true }] } };
    if (name === 'get_window_state') return {
      success: true, structured: {
        snapshot_id: 'snapshot', screenshot_width: 200, screenshot_height: 100,
        elements: [{ element_index: 1, element_token: 'button', role: 'AXButton', label: 'Submit' }],
      }, screenshot: { mimeType: 'image/jpeg', data: (await source()).toString('base64') },
    };
    if (name === 'click') clicks.push(args);
    return { success: true, output: 'ok' };
  },
};

let action = 'click';
let target = 'Submit';
let probability = 0.9;
let compact = false;
let failedProgress = false;
let stall = false;
let disconnectDuringArk = false;
let coordinateOnly = false;
let omitQwenInputAudio = false;
let minSpeech = 0;
let gui = 0;
let guiActions = 1;
let app = 'Notes';
const approvals: string[][] = [];
const requests: string[] = [];
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(req.url!);
  if (req.url === '/api/run') {
    expect(body.prompt).toContain('computer_use');
    res.setHeader('Content-Type', 'text/event-stream');
    const emit = (type: string, data: object) => res.write('event: ' + type + '\r\ndata: ' + JSON.stringify({ sessionId: 's', ...data }) + '\r\n\r\n');
    emit('task_start', { runId: 'r' });
    if (!compact) emit('tool_call_end', { metadata: { computerUseStateV1: { elements: [{ label: 'Submit' }] } } });
    emit('tool_call_start', { id: 't', name: 'computer_use', arguments: { operation: 'act', mutation: { kind: 'click', elementRef: 'e1' } } });
    emit('permission_request', { id: 'p', tool: 'computer_use', details: { targetApp: compact ? app : { name: app } } });
    setTimeout(() => {
      emit('tool_call_end', { toolCallId: 't', success: true });
      if (!compact) {
        if (failedProgress) emit('task_progress', { turnId: 'r', phase: 'failed', step: 'outcome_not_done' });
        emit('agent_complete', {});
        res.end();
        return;
      }
      setTimeout(() => {
        emit('tool_call_start', { id: 't2', name: 'computer_use', arguments: { operation: 'act', mutation: { kind: 'click', elementRef: 'e1' } } });
        emit('tool_call_end', { toolCallId: 't2', success: true });
        emit('agent_complete', {});
        res.end();
      }, 500);
    }, 35);
  } else if (req.url === '/api/agent/permission-response') {
    approvals.push(body);
    res.end('{"success":true}');
  } else {
    expect(body.tools).toBeUndefined();
    expect(body.model).toBe('doubao-seed-2-0-lite-260428');
    expect(req.headers.authorization === 'Bearer ' + dummy).toBe(true);
    if (disconnectDuringArk && req.url === '/ark') {
      // Leave fetch pending until the ear cancels its executor.
      for (const client of ws.clients) client.terminate();
      return;
    }
    const content = req.url === '/judge' ? JSON.stringify({ choice: 1, probability }) : ++gui > guiActions ? 'DONE' :
      '<seed:tool_call><function name="click"><parameter name="point" string="true"><point>500 500</point></parameter></function></seed:tool_call>';
    res.end(JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 10 }, choices: [{ message: { content } }] }));
  }
});
const ws = new WebSocketServer({ server });
const sessions: { ear: string; images: Buffer[]; bytes: number; start: number; end: number; stamps: number[] }[] = [];
ws.on('connection', (socket, req) => {
  const url = new URL(req.url!, 'http://127.0.0.1');
  const ear = url.pathname.slice(1);
  const seed = ear === 'seed';
  expect(url.searchParams.get('model')).toBe(seed ? 'Seed-Realtime-1.0' : 'qwen3.5-omni-flash-realtime');
  expect(seed ? req.headers['x-api-key'] === dummy : req.headers.authorization === 'Bearer ' + dummy).toBe(true);
  const item = { ear, images: [] as Buffer[], bytes: 0, start: Date.now(), end: 0, stamps: [] as number[] };
  sessions.push(item);
  const send = (type: string, payload: Record<string, unknown> = {}) => socket.send(JSON.stringify({ type, ...payload }));
  const talk = new FakeTalk(send, seed, minSpeech);
  let talking = false;
  let sawVideo = false;
  socket.on('message', data => {
    const e = JSON.parse(data.toString());
    if (e.type === (seed ? 'session.create' : 'session.update')) {
      talking = !e.session.tools;
      if (!talking) {
        expect(e.session.tools).toHaveLength(1);
        expect(e.session.tools[0].name).toBe('dispatch_action');
        expect(Object.keys(e.session.tools[0].parameters.properties)).toEqual(['action', 'target_description']);
      }
      if (seed) {
        expect(e.session).toMatchObject({ model: '1.3.0.0', audio: { input: { format: { type: 'pcm', rate: 16000 } },
          output: { format: { type: 'pcm_s16le', rate: 24000 } } } });
        sawVideo = e.extension?.video?.frame_format === 'JPEG' && !e.session.video;
      }
      send(seed ? 'session.created' : 'session.updated');
    }
    if (e.type === 'input_audio_buffer.append') {
      const chunk = Buffer.from(e.audio, 'base64');
      if (seed) expect(chunk).toHaveLength(640);
      item.bytes += chunk.length;
      if (talking) item.end = Date.now(); // replay never commits, so the last chunk marks the end
      if (talking && !stall) talk.hear(chunk);
    }
    if (talking && !stall && e.type === (seed ? 'speech_text_buffer.commit' : 'response.create')) { talk.speak(60000); return; }
    if (e.type === 'input_image_buffer.append') {
      if (seed) expect(sawVideo && /^frame_\d+$/.test(e.frame_id)).toBe(true);
      item.images.push(Buffer.from(e.image, 'base64'));
      item.stamps.push(Date.now());
      send('input_image_buffer.appended');
    }
    if (e.type === (seed ? 'input_audio_buffer.commit' : 'response.create') && !stall && !talking) {
      item.end = Date.now();
      const call = (extra: object) => {
        // Seed names the action field description and wraps calls in items.
        const data = { name: 'dispatch_action', arguments: JSON.stringify({
          [seed ? 'description' : 'action']: action, target_description: target, ...extra }) };
        send('response.function_call_arguments.done', seed ? { items: [{ call_id: 'c', ...data }] } : data);
      };
      for (const field of ['x', 'y', 'point', 'coordinates']) call({ [field]: 11 });
      if (!coordinateOnly) call({});
      if (disconnectDuringArk) return;
      const inputDetails = { image_tokens: item.images.length ? 405 : 0, ...(omitQwenInputAudio ? {} : { audio_tokens: 5 }) };
      send('response.done', { response: { usage: { input_tokens: 410, output_tokens: 20,
        input_tokens_details: inputDetails, output_tokens_details: { audio_tokens: 10 } } } });
    }
  });
});

let flags: string[];
let out: string;
let base: string;
const ready = ['--init-ledger', '--cap-cny', '50'];
const allow = ['--approve', 'allow-listed'];
function manifest(count: number) {
  const file = join(root, 'manifest' + count + '.json');
  const rows = Array.from({ length: count }, (_, i) => {
    const pcm = count === 2 ? resolve('tests/eval/voice/fixtures/audio', i ? 'fragA2.pcm' : 'fullB.pcm') : join(root, 'short.pcm');
    const content = readFileSync(pcm);
    return { sessionId: 's' + i, text: 'test', playedMs: 75, durationMs: content.length / 32,
      byteLength: content.length, sha256: createHash('sha256').update(content).digest('hex'), pcm };
  });
  writeFileSync(file, JSON.stringify({ format: { sampleRate: 16000, channels: 1, encoding: 's16le' }, interrupts: rows }));
  return file;
}

function upstreamManifest() {
  const source = JSON.parse(readFileSync('tests/eval/voice/fixtures/turnTakingAudio.json', 'utf8'));
  const ids = ['71d3de6d5859f30e8b12257291c9799a', '480d71853a949a4f09d537dbf96fb9fb'];
  const rows = ids.map(id => source.interrupts.find((row: { sessionId: string }) => row.sessionId === id));
  expect(rows.every(Boolean)).toBe(true);
  const dir = join(root, 'upstream-manifest');
  mkdirSync(join(dir, 'audio/interrupts'), { recursive: true });
  for (const row of rows) {
    writeFileSync(join(dir, 'audio', row.pcm), readFileSync(join('tests/eval/voice/fixtures/audio', row.pcm)));
  }
  const file = join(dir, 'turnTakingAudio.json');
  writeFileSync(file, JSON.stringify({ dataset: source.dataset, revision: source.revision, format: source.format, interrupts: rows }));
  return { file, rows };
}

beforeAll(async () => {
  for (const key of ['DASHSCOPE_API_KEY', 'VOLC_SPEECH_API_KEY', 'ARK_API_KEY', 'JUDGE_API_KEY', 'NEO_API_TOKEN']) vi.stubEnv(key, dummy);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('address');
  base = 'http://127.0.0.1:' + address.port;
  const socket = base.replace('http:', 'ws:');
  flags = ['--qwen-url', socket + '/qwen', '--seed-url', socket + '/seed',
    '--neo-url', base, '--ark-url', base + '/ark', '--judge-url', base + '/judge'];
  console.log('local only', flags.join(' '));
  const pcm = readFileSync('tests/eval/voice/fixtures/audio/fullB.pcm');
  writeFileSync(join(root, 'short.pcm'), pcm.subarray(0, 3200));
  writeFileSync(tasks, JSON.stringify(['open', 'form', 'find', 'draft', 'switch'].map(id => ({
    id, targetApp: 'Notes', text: 'click submit', pcm: id === 'find' ? resolve('tests/eval/voice/fixtures/audio/fullB.pcm') : 'short.pcm',
  }))));
});
beforeEach(() => {
  out = mkdtempSync(join(root, 'run-'));
  sessions.length = requests.length = clicks.length = approvals.length = gui = 0;
  guiActions = 1;
  action = 'click';
  target = 'Submit';
  probability = 0.9;
  compact = false;
  failedProgress = false;
  stall = false;
  disconnectDuringArk = false;
  coordinateOnly = false;
  omitQwenInputAudio = false;
  minSpeech = 0;
  app = 'Notes';
});
afterAll(() => {
  vi.unstubAllEnvs();
  ws.close();
  server.close();
});

const run = (args: string[], now?: () => number) => batch([...flags, '--out', out, '--tasks', tasks, ...args], { source, port, now });
const one = (name: string) => ['--cell', name, ...ready];
const journal = () => readFileSync(join(out, 'ledger.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
const events = () => readFileSync(join(out, journal()[1].id, 'events.jsonl'), 'utf8');

it('cap stops default and spent plus estimate before opening a socket', async () => {
  const cell = ['--cell', 'seed:neo:form:1'];
  await expect(run([...cell, '--init-ledger'])).rejects.toThrow('cap exceeded');
  expect(sessions).toHaveLength(0);
  await run([...cell, ...allow, '--cap-cny', '0.8']);
  await expect(run(['--cell', 'seed:neo:form:2', '--cap-cny', '0.8'])).rejects.toThrow('cap exceeded');
  expect(sessions).toHaveLength(1);
  expect(estimate('seed', 120, true).realtime).toBe(0.8);
  expect(ark(32768, 10)).toBeCloseTo(0.0196968, 7);
  expect(ark(32769, 10)).toBeCloseTo(0.0295461, 7);
  expect(ark(131073, 10)).toBeCloseTo(0.2360394, 7);
});

it('corrupt ledger never dials, including with init', async () => {
  const args = one('qwen:neo:form:1');
  await expect(run(args.slice(0, 2).concat('--cap-cny', '50'))).rejects.toThrow('ledger');
  const file = join(out, 'ledger.jsonl');
  for (const data of ['{"version":1}\nbroken\n', '{"version":1}\n{}\n', '']) {
    writeFileSync(file, data);
    await expect(run(args)).rejects.toThrow('ledger');
  }
  writeFileSync(file, '{"version":1}\n');
  chmodSync(file, 0);
  await expect(run(args)).rejects.toThrow('ledger');
  chmodSync(file, 0o600);
  expect(sessions).toHaveLength(0);
});

it.each(['qwen', 'seed'])('%s continuous frames and raw SSE timing', async ear => {
  const [result] = await run([...one(ear + ':neo:find:1'), ...allow]);
  expect(result.success).toBe(true);
  const { stamps, images, bytes } = sessions[0];
  if (ear === 'qwen') expect(bytes).toBe(40496);
  else expect(bytes).toBeGreaterThan(40496); // silence keeps Seed alive while the executor works
  expect(images.length).toBeGreaterThanOrEqual(ear === 'seed' ? 3 : 2);
  expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(ear === 'seed' ? 480 : 980);
  for (const image of images) expect(await sharp(image).metadata()).toMatchObject({ width: 854, height: 480, format: 'jpeg' });
  expect(approvals).toEqual([['p', 'allow', 's']]);
  const step = result.steps[0];
  const times = [step.frameCapturedAt, step.commandReadyAt, step.execStartAt, step.execEndAt, step.nextFrameAt!, step.screenSettledAt!];
  expect(times.every(Number.isFinite)).toBe(true);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  const frames = readdirSync(join(out, journal()[1].id)).filter(f => f.endsWith('.jpg'));
  expect(frames.length).toBeGreaterThanOrEqual(6);
  console.log('record', JSON.stringify(result), 'frames', frames.length, 'vendor frames', images.length);
  const bill = journal()[2];
  if (ear === 'qwen') expect(bill.cny).toBeCloseTo(0.0027415, 8);
  expect(bill.vendor).toBe(ear === 'qwen' ? 'aliyun' : 'volc');
});

it('coordinate guard rejects all four fields before execution', async () => {
  coordinateOnly = true;
  expect((await run(one('seed:neo:open:1')))[0].success).toBe(false);
  expect(requests).toEqual([]);
  expect(events().match(/coordinate-bearing/g)).toHaveLength(4);
});

it('permit denial blocks GUI driver input', async () => {
  const [result] = await run(one('qwen:seed-gui:form:1'));
  expect(clicks).toEqual([]);
  expect(result.success).toBe(false);
  expect(events()).toContain('PERMISSION_DENIED');
  expect(events()).toContain('"allow":false');
}, 90000);

it('drains an interrupted Ark request before releasing the ear reservation', async () => {
  disconnectDuringArk = true;
  const [result] = await run([...one('seed:seed-gui:form:1'), ...allow]);
  expect(requests).toEqual(['/ark']);
  expect(result.success).toBe(false);
  expect(clicks).toHaveLength(0);
  const [, hold, ...entries] = journal();
  expect(entries.map(row => row.service ?? row.kind)).toEqual(['ark', 'seed', 'release']);
  expect(entries.every(row => row.id === hold.id && row.cell === result.id)).toBe(true);
  expect(entries[0].usage.estimated).toBe(1);
  expect(result.cost).toBe(entries[0].cny + entries[1].cny);
}, 30000);

it('GUI clicks a screenshot-bound point and invoices both requests', async () => {
  const [result] = await run([...one('qwen:seed-gui:form:1'), ...allow]);
  expect(clicks).toMatchObject([{ x: 100, y: 50 }]);
  expect(result.steps[0].target).toMatchObject({ screenshotId: expect.stringMatching(/^shot_/) });
  expect(result.success).toBe(true);
  expect(journal().filter(r => r.service === 'ark')).toHaveLength(2);
  console.log('bills', JSON.stringify(journal().filter(r => r.kind === 'call')));
});

it.each(['resolve', 'seed-gui'])('%s keeps the ear dispatch time before executor planning', async mode => {
  target = 'something'; // Force the judge path in resolve.
  guiActions = 2;
  const [result] = await run([...one('qwen:' + mode + ':form:1'), ...allow]);
  expect(result.success).toBe(true);
  const dispatch = events().trim().split('\n').map(line => JSON.parse(line)).find(row => row.goal);
  const [first, next] = result.steps;
  console.log('dispatch timing', mode, JSON.stringify({ dispatch, steps: result.steps }));
  expect(first.frameCapturedAt).toBe(dispatch.captured);
  expect(first.commandReadyAt).toBe(dispatch.ready);
  expect(first.execStartAt).toBeGreaterThanOrEqual(dispatch.ready);
  if (mode === 'seed-gui') {
    expect(next.frameCapturedAt).toBeGreaterThanOrEqual(first.execEndAt);
    expect(next.commandReadyAt).toBeGreaterThanOrEqual(next.frameCapturedAt);
    expect(next.commandReadyAt).toBeLessThanOrEqual(next.execStartAt);
  }
}, 90000);

it('expired adapter state returns stale_state through handler.execute', async () => {
  let time = Date.now();
  const [result] = await run([...one('qwen:resolve:form:1'), ...allow], () => {
    const n = time;
    time += 120001;
    return n;
  });
  expect(result.success).toBe(false);
  expect(events()).toContain('stale_state');
  expect(clicks).toEqual([]);
});

it.each(['text', 'judge', 'unsure'])('resolve %s never emits a point', async tier => {
  if (tier !== 'text') target = 'something';
  if (tier === 'unsure') probability = 0.39;
  const [result] = await run([...one('qwen:resolve:form:1'), ...allow]);
  expect(result.success).toBe(true);
  expect(requests.includes('/judge')).toBe(tier !== 'text');
  expect(requests.includes('/api/run')).toBe(tier === 'unsure');
  expect(journal().some(r => r.service === 'judge')).toBe(tier !== 'text');
  expect(result.steps[0].target).toBe('e1');
  expect(clicks.length).toBe(tier === 'unsure' ? 0 : 1);
  for (const click of clicks) {
    expect(click.element_token).toBe('button');
    expect(click).not.toHaveProperty('x');
    expect(click).not.toHaveProperty('y');
  }
});

it('keeps failed task progress after a successful click and agent_complete on resume', async () => {
  failedProgress = true;
  const args = [...one('qwen:neo:form:1'), ...allow];
  const [result] = await run(args);
  expect(result.steps).toHaveLength(1);
  expect(approvals).toEqual([['p', 'allow', 's']]);
  expect(result.success).toBe(false);
  expect(events()).toContain('Neo incomplete');
  const [saved] = await run(args);
  expect(saved.success).toBe(false);
  expect(sessions).toHaveLength(1);
});

it('denies another app over SSE', async () => {
  app = 'Other';
  expect((await run([...one('seed:neo:form:2'), ...allow]))[0].success).toBe(false);
  expect(approvals).toEqual([['p', 'deny', 's']]);
});

it('plans 40+10 at 120 seconds and runs 8 bounded controls', async () => {
  const cells = plan({});
  expect(new Set(cells.map(c => c.id)).size).toBe(50);
  expect(cells.filter(c => c.executor === 'resolve')).toHaveLength(10);
  expect(cells.every(c => c.seconds === 120)).toBe(true);
  const recordings = manifest(4);
  expect(() => plan({ calls: '8', recordings, 'max-call-s': '91' })).toThrow();
  const results = await run([...ready, '--recordings', recordings, '--calls', '8', '--max-call-s', '90']);
  expect(results).toHaveLength(8);
  expect(results.every(r => r.success && r.elapsedMs <= 90000)).toBe(true);
  expect(sessions.filter(s => s.ear === 'seed')).toHaveLength(4);
  expect(sessions.every(s => s.images.length > 0)).toBe(true);
});

it('reads the upstream interrupts schema with audio-relative PCM paths', () => {
  const upstream = upstreamManifest();
  const cells = plan({ 'audio-replay': upstream.file });
  expect(cells).toHaveLength(4);
  expect(cells.map(cell => cell.ear)).toEqual(['qwen', 'seed', 'qwen', 'seed']);
  expect(cells.every(cell => !cell.video)).toBe(true);
  expect(cells[0].playedMs).toBeCloseTo(616.4375, 4);
  expect(cells[0].audio(root)).toHaveLength(upstream.rows[0].byteLength);
});

it('kills a running CLI replay then resumes only incomplete rows with real pacing', async () => {
  const upstream = upstreamManifest();
  expect(upstream.rows[0]).toMatchObject({ turnIndex: 5, timingStatus: 'training_aligned', fixtureMatch: true });
  const args = [...flags, '--out', out, ...ready, '--audio-replay', upstream.file];
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/live-screen-spike/index.ts', ...args], { stdio: 'ignore' });
  try {
    await vi.waitFor(() => expect(sessions).toHaveLength(2), { timeout: 12000 });
  } finally {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  const results = await batch(args);
  expect(results.every(r => r.success)).toBe(true);
  expect(results.length).toBe(4);
  expect(sessions).toHaveLength(5);
  expect(sessions.every(s => !s.images.length)).toBe(true);
  expect(sessions.filter(s => s.end).length).toBeGreaterThanOrEqual(4);
  for (const s of sessions.filter(s => s.end)) expect(s.end - s.start).toBeGreaterThanOrEqual(s.bytes / 32 - 40);
  // Waiting sends silence too, so check separately that each recording waited for playedMs.
  const clips = readdirSync(out).filter(id => existsSync(join(out, id, 'events.jsonl')))
    .flatMap(id => readFileSync(join(out, id, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)))
    .filter(e => e.clip);
  expect(clips.length).toBeGreaterThanOrEqual(4);
  for (const c of clips) {
    const row = upstream.rows.find(r => c.clip.includes(r.sessionId));
    expect(c.playedMs).toBeGreaterThanOrEqual(row.playedMs);
  }
  console.log('killed/resumed upstream interrupts replay', JSON.stringify(sessions));
}, 45000);

it.each(['qwen', 'seed'])('probes %s without exposing credentials', async ear => {
  const [result] = await run([...ready, '--self-check', ear]);
  expect(result.success).toBe(true);
  expect(JSON.stringify(journal()) + events()).not.toContain(dummy);
});

it.each(['qwen', 'seed'])('%s replay stops for an interruption and talks through a nod', async ear => {
  minSpeech = 500;
  const file = manifest(4);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const long = readFileSync('tests/eval/voice/fixtures/audio/fullB.pcm');
  const rows = [data.interrupts[0], { ...data.interrupts[1], pcm: join(root, 'long.pcm'), byteLength: long.length,
    durationMs: long.length / 32, sha256: createHash('sha256').update(long).digest('hex') }]
    .map((row, i) => ({ ...row, set: i ? 'interrupt' : 'backchannel' }));
  writeFileSync(join(root, 'long.pcm'), long);
  const path = join(root, 'sets.json');
  writeFileSync(path, JSON.stringify({ format: data.format, sets: { interrupt: { count: 1 }, backchannel: { count: 1 } }, rows }));
  const [nod, cut] = await run([...ready, '--audio-replay', path, '--ear', ear]);
  expect(nod.turns).toMatchObject([{ set: 'backchannel', speaking: true }]);
  expect(nod.turns![0].stopMs).toBeUndefined();
  expect(nod.turns![0].replyMs).toBeUndefined();
  expect(cut.turns).toMatchObject([{ set: 'interrupt', speaking: true }]);
  expect(cut.turns![0].stopMs).toBeGreaterThan(450);
  expect(cut.turns![0].replyMs).toBeGreaterThan(cut.turns![0].stopMs!);
  expect(score([nod, cut].flatMap(r => r.turns!.map(t => ({ ...t, ear: ear as 'qwen' }))))).toMatchObject([{ good: 1, valid: 1 }, { good: 1, valid: 1 }]);
}, 45000);

it('greeting outlasts the longest recording', () => {
  expect(greeting(60000).length).toBeGreaterThanOrEqual(330);
});

it('cuts stalled control sockets at the configured deadline', async () => {
  stall = true;
  const results = await run([...ready, '--recordings', manifest(4), '--calls', '8', '--max-call-s', '0.4']);
  expect(results.every(r => !r.success && r.elapsedMs < 1200)).toBe(true);
  expect(events()).toContain('timeout');
  expect(journal().filter(r => r.kind === 'call')).toHaveLength(8);
});

it('starts the cell clock after the capture helper delivers its first frame', async () => {
  stall = true;
  let waited = false;
  const slow = async () => {
    if (!waited) { waited = true; await new Promise(done => setTimeout(done, 1500)); }
    return source();
  };
  const [first] = await batch([...flags, '--out', out, '--tasks', tasks, ...ready, '--recordings', manifest(4), '--calls', '8', '--max-call-s', '0.4'],
    { source: slow, port });
  expect(first.elapsedMs).toBeLessThan(1200);
  expect(sessions.length).toBe(8);
});

it('summarizes ten Neo cells and skips all completed records', async () => {
  const args = [...ready, ...allow, '--ear', 'qwen', '--executor', 'neo'];
  const results = await run(args);
  expect(results).toHaveLength(10);
  expect(results.every(r => r.success && r.steps[0].screenSettledAt)).toBe(true);
  expect(await run(args)).toEqual(results);
  expect(sessions).toHaveLength(10);
});

it('rejects embedded coordinates in both strings before executor requests', async () => {
  for (const [field, text] of [['target', 'x 120 y 340'], ['action', 'click X:120 Y:340'],
    ['target', 'at (120 340)'], ['action', 'click 120,340'], ['target', '坐标１２０，３４０'],
    ['target', '横坐标为120，纵坐标为340'], ['action', '横坐标为120，纵坐标为340'],
    ['target', 'click at 120px 340px'], ['action', 'click at 120px 340px']]) {
    out = mkdtempSync(join(root, 'coords-'));
    action = field === 'action' ? text : 'click';
    target = field === 'target' ? text : 'Submit';
    await run([...one('qwen:neo:form:1'), ...allow]);
    console.log('embedded', field, text, 'executor requests', requests.length);
    expect(requests).toEqual([]);
    expect(events().match(/coordinate-bearing/g)).toHaveLength(5);
  }
  action = 'click';
  target = 'Invoice 120 dated May 3 for $1,234, reference QA-120-340, asset 120x340';
  expect((await run([...one('qwen:neo:open:1'), ...allow]))[0].success).toBe(true);
});

it('conservatively bills omitted qwen input audio before cap admission', async () => {
  omitQwenInputAudio = true;
  expect((await run([...one('qwen:neo:form:1'), ...allow]))[0].success).toBe(true);
  const bill = journal().find(row => row.service === 'qwen');
  sessions.length = 0;
  const seed = ['--cell', 'seed:neo:form:2', '--cap-cny', '0.8027', '--init-ledger', ...allow];
  await expect(run(seed)).rejects.toThrow('cap exceeded');
  expect(sessions).toHaveLength(0);
  expect(bill.usage).toEqual({ audioIn: 5, audioOut: 10, visualAndText: 405, textOut: 10 });
  expect(bill.cny).toBeCloseTo(0.0027415, 8);
  expect(tokenCost({ input_tokens: 410, output_tokens: 20,
    input_tokens_details: { audio_tokens: 400, image_tokens: 405 }, output_tokens_details: { audio_tokens: 10 } })).toBeUndefined();
  expect((await run([...one('seed:neo:form:2'), ...allow]))[0].success).toBe(true);
  expect(sessions).toHaveLength(1);
  console.log('omitted input audio bill', JSON.stringify(bill), 'cap 0.8027 disconnected then funded seed connected');
}, 90000);

it('rejects edited call cost before a 0.801 CNY resume even with init', async () => {
  const first = [...one('qwen:seed-gui:form:1'), ...allow];
  expect((await run(first))[0].success).toBe(true);
  const path = join(out, 'ledger.jsonl');
  const raw = readFileSync(path, 'utf8');
  const args = ['--cell', 'seed:neo:open:1', '--cap-cny', '0.801', '--init-ledger', ...allow];
  const rows = journal();
  expect(rows.at(-1).totals.combined).toBeCloseTo(0.0029335, 9);
  const call = rows.find(row => row.service === 'qwen');
  sessions.length = 0;
  for (const patch of [{ cny: 0 }, { vendor: 'volc' }, { service: 'ark' },
    { usage: { ...call.usage, audioIn: 0 } }, { totals: { ...call.totals, combined: 0 } }]) {
    writeFileSync(path, raw.replace(JSON.stringify(call), JSON.stringify({ ...call, ...patch })));
    try {
      await expect(run(args)).rejects.toThrow('ledger');
    } finally {
      console.log('ledger edit', Object.keys(patch)[0], 'new connections', sessions.length);
      writeFileSync(path, raw);
    }
    expect(sessions.length).toBe(0);
  }
  await expect(run(args)).rejects.toThrow('cap exceeded');
  expect(sessions.length).toBe(0);
  expect((await run([...one('seed:neo:open:1'), ...allow]))[0].success).toBe(true);
  expect(sessions.length).toBe(1);
  console.log('intact ledger 0.801 refused, funded resume connections', sessions.length);
}, 90000);

it('releases a reservation on PCM preparation failure before dialing', async () => {
  const invalid = join(out, 'bad.json');
  const rows = JSON.parse(readFileSync(tasks, 'utf8'));
  rows[0].pcm = 'missing.pcm';
  writeFileSync(invalid, JSON.stringify(rows));
  const cell = ['--cell', 'seed:neo:open:1', '--init-ledger', '--cap-cny', '0.8', ...allow];
  await expect(run([...cell, '--tasks', invalid])).rejects.toThrow();
  expect(sessions).toHaveLength(0);
  expect(journal().at(-1).kind).toBe('release');
  expect((await run(cell))[0].success).toBe(true);
});

it.each([['before dialing', 1], ['mid-call', 6]])('stops the batch on a system recording prompt %s, using one capture process', async (_name, asksAt) => {
  const fake = join(out, 'fake-capture.mjs');
  const starts = join(out, 'starts');
  writeFileSync(join(out, 'frame.jpg'), await source());
  writeFileSync(fake, `#!/usr/bin/env node
import { appendFileSync, copyFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
appendFileSync(${JSON.stringify(starts)}, 'x');
let n = 0;
for await (const path of createInterface({ input: process.stdin })) {
  if (++n >= ${asksAt}) { console.log('approval'); process.exit(3); }
  copyFileSync(${JSON.stringify(join(out, 'frame.jpg'))}, path);
  console.log('ok');
}
`);
  chmodSync(fake, 0o755);
  vi.stubEnv('LIVE_SPIKE_CAPTURE', fake);
  try {
    // The long recording keeps the second case on air until the prompt appears.
    await expect(batch([...flags, '--out', out, '--tasks', tasks, '--ear', 'qwen', '--executor', 'neo', '--cell', 'qwen:neo:find:1', ...ready], { port }))
      .rejects.toThrow('screen recording approval pending');
    expect(readFileSync(starts, 'utf8')).toBe('x');
    if (asksAt === 1) {
      const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/live-screen-spike/index.ts', ...flags, '--out', out,
        '--tasks', tasks, '--cell', 'qwen:neo:find:1', ...ready], { stdio: ['ignore', 'ignore', 'pipe'] });
      let shown = '';
      child.stderr.on('data', chunk => { shown += chunk; });
      await once(child, 'close');
      expect(shown).toContain('answer the macOS prompt on this Mac, then rerun');
    }
  } finally { vi.stubEnv('LIVE_SPIKE_CAPTURE', undefined); }
  expect(sessions).toHaveLength(asksAt === 1 ? 0 : 1);
  expect(journal().at(-1).kind).toBe('release');
  expect(existsSync(join(out, 'qwen:neo:find:1.json'))).toBe(false);
}, 30000);

it('samples local AX and a fresh frame for a second action on compact Neo SSE', async () => {
  compact = true;
  const [result] = await run([...one('qwen:neo:open:1'), ...allow]);
  console.log('compact SSE', JSON.stringify(result.steps));
  expect(result.steps).toHaveLength(2);
  for (const step of result.steps) expect(step.elements).toMatchObject([{ label: 'Submit' }]);
  expect(result.steps[1].frameCapturedAt).toBeGreaterThan(result.steps[0].execEndAt);
  expect(clicks).toHaveLength(0);
}, 90000);

it('targets the other window of the listed app for the switch task', async () => {
  const [result] = await run([...one('qwen:seed-gui:switch:1'), ...allow]);
  expect(result.success).toBe(true);
  expect(clicks).toMatchObject([{ window_id: 8 }]);
});

it('runs two-ear offline replay at zero cap with zero-cny ledger rows', async () => {
  const logSpy = vi.spyOn(console, 'log');
  try {
    const replay = await batch([
      ...flags.slice(0, 4), '--out', out, '--offline', '--init-ledger', '--cap-cny', '0', '--audio-replay', manifest(2),
    ]);
    expect(replay).toHaveLength(4);
    expect(replay.every(r => r.success && r.cost === 0)).toBe(true);
    expect(sessions.map(s => s.ear)).toEqual(['qwen', 'seed', 'qwen', 'seed']);
    const [header, ...rows] = journal();
    expect(header).toEqual({ version: 1, offline: true });
    expect(rows).toHaveLength(14);
    for (const row of rows) {
      if (row.kind !== 'release') expect(row.cny).toBe(0);
      expect(row.totals).toEqual({ aliyun: 0, volc: 0, combined: 0 });
    }
    expect(rows.filter(r => r.kind === 'call').every(r => Object.keys(r.usage).length > 0)).toBe(true);
    expect(logSpy).toHaveBeenCalledWith('ledger', '{"aliyun":0,"volc":0,"combined":0}');
    console.log('OFFLINE_REPLAY_LEDGER\n' + readFileSync(join(out, 'ledger.jsonl'), 'utf8').trim());
  } finally {
    logSpy.mockRestore();
  }
});

it('runs offline matrix cell qwen:resolve:form:1 and ark stand-in at zero cap', async () => {
  expect((await run(['--offline', '--init-ledger', '--cap-cny', '0', '--cell', 'qwen:seed-gui:form:1', ...allow]))[0].success).toBe(true);
  expect(requests).toContain('/ark');
  requests.length = sessions.length = 0;
  target = 'something';
  probability = 0.39;
  const [result] = await run(['--offline', '--cap-cny', '0', '--cell', 'qwen:resolve:form:1', ...allow]);
  expect(result.success).toBe(true);
  expect(result.cost).toBe(0);
  expect(sessions.map(s => s.ear)).toEqual(['qwen']);
  expect(requests).toEqual(['/judge', '/api/run', '/api/agent/permission-response']);
  const [header, ...rows] = journal();
  expect(header).toEqual({ version: 1, offline: true });
  for (const row of rows) {
    if (row.kind !== 'release') expect(row.cny).toBe(0);
    expect(row.totals).toEqual({ aliyun: 0, volc: 0, combined: 0 });
  }
  expect(rows.filter(r => r.kind === 'call').map(r => r.service)).toEqual(['ark', 'ark', 'qwen', 'judge', 'qwen']);
  console.log('OFFLINE_MATRIX_LEDGER\n' + readFileSync(join(out, 'ledger.jsonl'), 'utf8').trim());
});

it('offline rejects non-loopback, omitted and lookalike endpoints before ledger or dialing', async () => {
  const tweak = (flag: string, value?: string) => {
    const copy = [...flags];
    const index = copy.indexOf(flag);
    if (value === undefined) copy.splice(index, 2);
    else copy[index + 1] = value;
    return copy;
  };
  const cases: [string, string[], string][] = [
    ['--qwen-url non-loopback', tweak('--qwen-url', 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime'), 'qwen:neo:form:1'],
    ['--seed-url non-loopback', tweak('--seed-url', 'wss://openspeech.bytedance.com/api/v3/realtime'), 'seed:neo:form:1'],
    ['--neo-url non-loopback', tweak('--neo-url', 'https://neo.example.com'), 'qwen:neo:form:1'],
    ['--ark-url non-loopback', tweak('--ark-url', 'https://ark.cn-beijing.volces.com/api/v3/chat/completions'), 'qwen:seed-gui:form:1'],
    ['--judge-url non-loopback', tweak('--judge-url', 'https://judge.example.com/v3/chat/completions'), 'qwen:resolve:form:1'],
    ['--qwen-url omitted', tweak('--qwen-url'), 'qwen:neo:form:1'],
    ['--neo-url omitted', tweak('--neo-url'), 'qwen:neo:form:1'],
    ['lookalike host', tweak('--qwen-url', 'ws://127.0.0.1.example.com/qwen'), 'qwen:neo:form:1'],
    ['unused flag non-loopback', [...flags.slice(0, 4), '--neo-url', base, '--ark-url', 'https://example.com/ark'], 'qwen:neo:form:1'],
  ];
  const net = (await import('node:net')).default;
  const tls = (await import('node:tls')).default;
  const block = () => { throw Error('blocked outbound dial'); };
  const spies = [
    vi.spyOn(net, 'connect').mockImplementation(block as never),
    vi.spyOn(net, 'createConnection').mockImplementation(block as never),
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(block as never),
    vi.spyOn(tls, 'connect').mockImplementation(block as never),
  ];
  try {
    for (const [label, endpoints, cell] of cases) {
      const dir = mkdtempSync(join(root, 'offline-reject-'));
      await expect(batch([...endpoints, '--out', dir, '--tasks', tasks, '--offline', '--init-ledger', '--cap-cny', '0', '--cell', cell],
        { source, port }), label).rejects.toThrow('offline endpoint not loopback');
      expect(sessions, label).toHaveLength(0);
      expect(requests, label).toHaveLength(0);
      expect(readdirSync(dir), label).toEqual([]);
    }
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  const savedDir = mkdtempSync(join(root, 'offline-hosts-'));
  await batch([...flags, '--out', savedDir, '--tasks', tasks, '--offline', '--init-ledger', '--cap-cny', '0',
    '--cell', 'qwen:neo:form:1', ...allow], { source, port });
  sessions.length = requests.length = 0;
  for (const host of ['127.0.0.2', '[::1]', 'localhost']) {
    const res = await batch(['--qwen-url', `ws://${host}:9/qwen`, '--neo-url', `http://${host}:9`,
      '--out', savedDir, '--tasks', tasks, '--offline', '--cap-cny', '0', '--cell', 'qwen:neo:form:1'], { source, port });
    expect(res[0].success).toBe(true);
  }
  expect(sessions).toHaveLength(0);
  const cli = spawn(process.execPath, ['--import', 'tsx', 'scripts/live-screen-spike/index.ts',
    '--out', mkdtempSync(join(root, 'cli-')), '--tasks', tasks, '--offline', '--cell', 'qwen:neo:form:1']);
  let stderr = '';
  cli.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const [code] = await once(cli, 'exit');
  expect(code).toBe(1);
  expect(stderr.trim()).toBe('offline endpoint not loopback');
});

it('paid zero cap without offline or endpoint flags stops before any net or tls connect', async () => {
  const net = (await import('node:net')).default;
  const tls = (await import('node:tls')).default;
  const fail = () => { throw Error('unexpected network connect'); };
  const spies = [
    vi.spyOn(net, 'connect').mockImplementation(fail as never),
    vi.spyOn(net, 'createConnection').mockImplementation(fail as never),
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(fail as never),
    vi.spyOn(tls, 'connect').mockImplementation(fail as never),
  ];
  try {
    await expect(batch(['--out', out, '--tasks', tasks, '--cell', 'qwen:neo:form:1', '--init-ledger', '--cap-cny', '0'], { source, port }))
      .rejects.toThrow('cap exceeded');
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0);
    expect(sessions).toHaveLength(0);
    expect(requests).toHaveLength(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

it('refuses to mix offline and paid ledgers in either direction before dialing', async () => {
  const offlineDir = mkdtempSync(join(root, 'offline-ledger-'));
  const paidDir = mkdtempSync(join(root, 'paid-ledger-'));
  const cell = ['--tasks', tasks, '--cell', 'qwen:neo:form:1', ...allow];
  expect((await batch([...flags, '--out', offlineDir, '--offline', '--init-ledger', '--cap-cny', '0', ...cell], { source, port }))[0].success).toBe(true);
  expect((await batch([...flags, '--out', paidDir, '--init-ledger', '--cap-cny', '50', ...cell], { source, port }))[0].success).toBe(true);
  sessions.length = requests.length = 0;
  for (const extra of [[], ['--init-ledger']]) {
    await expect(batch([...flags, '--out', offlineDir, '--cap-cny', '50', ...extra, ...cell], { source, port }))
      .rejects.toThrow('missing or corrupt ledger');
    await expect(batch([...flags, '--out', paidDir, '--offline', '--cap-cny', '0', ...extra, ...cell], { source, port }))
      .rejects.toThrow('missing or corrupt ledger');
  }
  expect(sessions).toHaveLength(0);
  expect(requests).toHaveLength(0);
});
