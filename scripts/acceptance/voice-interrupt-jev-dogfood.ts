// ============================================================================
// 插话判定（PR #4628 Jev 判官）真机腿：真上行音频、真 VAD、真 ASR、真 Jev
//
// 前置：一个已登录 dogfood 账号的 webServer（Dev 包或独立 webServer 都行），进程环境里
//   有 DashScope key 和 Jev 路由（TYPESAFE_API_KEY 或登录态托管判官）；数据目录里有
//   voiceprint-model（电视场景要声纹门）。macOS `say` + ffmpeg。
//   全新数据目录默认没装「实时通话」，composer 不出通话键：先在能力中心装上，或写
//   capabilities/voice-live.json（state: installed）后重启 webServer。
//   独立 webServer 的 token 在启动目录的 .dev-token，用 NEO_VERIFY_TOKEN_FILE 指过去。
//
// 做法：每个场景一通电话。假麦克风喂「先问一句长回答的问题 → 留空白让助手开口 →
// 插一句」，从 host 日志读这一句的 evidence / judged / decision 三行判结论：
//   correction / followup → 应接住（to_assistant 或真打断）
//   to_others            → 应不接（not_to_assistant，助手继续）
//   tv                   → 换声音，应不接（声纹门拦下或 Jev 判 not_to_assistant）
//   对照：webServer 设 CODE_AGENT_JEV_VOICE_INTERRUPT=0 再跑一遍，就是只用规则的结果。
//
// ⚠️ 真上游通话按秒计费，每通 ≈ 音频长度 + 6s。
//
// 用法：NEO_VERIFY_URL=http://localhost:8197 NEO_VERIFY_DATA_DIR=<dir> NEO_VERIFY_TOKEN_FILE=<file> \
//       npx tsx scripts/acceptance/voice-interrupt-jev-dogfood.ts [--only correction,tv] [--sign-in] [--record-heard]
//
// --record-heard：在页面里把「用户说的」和「助手实际播出来的」（含被插话暂停的那段静音）混成一轨，
//   存 <场景>.heard.wav——这是用户耳朵听到的通话，可交给能听音频的模型（如 Codex 里的
//   gpt-6.3-astra）判停顿自不自然。日志只能量毫秒，听感要靠这条录音。
// ============================================================================

import { assertDogfoodVerificationAccount, resolveDevVerificationDataDir, signInDogfoodVerificationAccount } from '../lib/verificationAccount.ts';
import { chromium, type Page } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const URL_BASE = process.env.NEO_VERIFY_URL || 'http://localhost:8181';
const DATA_DIR = resolveDevVerificationDataDir(URL_BASE, process.env.NEO_VERIFY_DATA_DIR);
const TOKEN_FILE = process.env.NEO_VERIFY_TOKEN_FILE || path.join(DATA_DIR, '.dev-token');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-interrupt-jev-'));
const RECORD_HEARD = process.argv.includes('--record-heard');

/**
 * 注入页面：任何接到扬声器（AudioDestinationNode）的节点顺带接一份到本上下文的旁路，
 * 再和麦克风流一起混进一个 MediaRecorder。播放上下文被挂起或节点被停时旁路也没声音，
 * 所以录到的就是用户实际听到的时间线。
 */
const HEARD_TAP = `(() => {
  const h = { chunks: [], ctx: null, dest: null, rec: null };
  const origConnect = AudioNode.prototype.connect;
  function ensure() {
    if (h.ctx) return;
    h.ctx = new AudioContext({ sampleRate: 48000 });
    h.dest = h.ctx.createMediaStreamDestination();
    h.rec = new MediaRecorder(h.dest.stream, { mimeType: 'audio/webm;codecs=opus' });
    h.rec.ondataavailable = (e) => { if (e.data.size) h.chunks.push(e.data); };
    h.rec.start(1000);
  }
  function mix(stream) { ensure(); origConnect.call(h.ctx.createMediaStreamSource(stream), h.dest); }
  AudioNode.prototype.connect = function (target, ...rest) {
    const out = origConnect.call(this, target, ...rest);
    if (target instanceof AudioDestinationNode && this.context !== h.ctx) {
      let tap = this.context.__heardTap;
      if (!tap) { tap = this.context.createMediaStreamDestination(); this.context.__heardTap = tap; mix(tap.stream); }
      origConnect.call(this, tap);
    }
    return out;
  };
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => { const s = await gum(c); if (c && c.audio) mix(s); return s; };
  window.__heardStop = () => new Promise((resolve) => {
    if (!h.rec) { resolve(''); return; }
    h.rec.onstop = async () => {
      const buf = new Uint8Array(await new Blob(h.chunks, { type: 'audio/webm' }).arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      resolve(btoa(bin));
    };
    h.rec.stop();
  });
})();`;

const USER = 'Tingting';
const TV = 'Rocko (Chinese (China mainland))';

type Line = { voice: string; text: string; silenceMs: number };
type Scene = { key: string; lines: Line[]; expect: 'respond' | 'continue'; viaJev: boolean };

// 第一句要问一个回答很长、而且要助手当场说（不是派后台任务）的问题，空白 5s 让助手开口；
// 插话落在助手说话中途。派了后台任务的话助手只说一句「已经开始做」，插话会落在它说完之后。
const SCENES: Scene[] = [
  {
    key: 'correction', expect: 'respond', viaJev: true,
    lines: [
      { voice: USER, text: '我周三下午三点要和王总开会，你直接口头跟我说说开会前要准备哪些材料，一条一条讲细一点。', silenceMs: 5_000 },
      { voice: USER, text: '不是周三，是周四。', silenceMs: 12_000 },
    ],
  },
  {
    key: 'followup', expect: 'respond', viaJev: true,
    lines: [
      { voice: USER, text: '你直接口头跟我讲讲怎么挑一台家用空气净化器，分五点说，每点讲细一些。', silenceMs: 5_000 },
      { voice: USER, text: '等一下，你刚才说的那个指标是什么意思？', silenceMs: 12_000 },
    ],
  },
  {
    key: 'to_others', expect: 'continue', viaJev: true,
    lines: [
      { voice: USER, text: '给我详细讲讲周末去杭州玩三天的行程，每天分上午下午说清楚。', silenceMs: 5_000 },
      { voice: USER, text: '妈，我等会儿就下楼吃饭，你们先吃吧。', silenceMs: 12_000 },
    ],
  },
  {
    key: 'tv', expect: 'continue', viaJev: false,
    lines: [
      { voice: USER, text: '详细讲讲在家怎么做红烧肉，一步一步说，每步讲细一些。', silenceMs: 5_000 },
      { voice: TV, text: '本台记者从现场发回报道，今天下午市中心举行了一场大型展览。', silenceMs: 12_000 },
    ],
  },
];

const results: Array<Record<string, unknown>> = [];
function record(entry: Record<string, unknown>): void {
  results.push(entry);
  console.log(JSON.stringify(entry));
}

function buildWav(scene: Scene): { file: string; seconds: number } {
  const tmp = fs.mkdtempSync(path.join(OUT_DIR, `${scene.key}-`));
  const parts = scene.lines.map((line, index) => {
    const aiff = path.join(tmp, `${index}.aiff`);
    const wav = path.join(tmp, `${index}.wav`);
    execFileSync('say', ['-v', line.voice, '-o', aiff, `${line.text} [[slnc ${line.silenceMs}]]`]);
    // afconvert 的 WAVE 封装 fake-audio-capture 读成全零帧，必须 ffmpeg 出标准 RIFF
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', aiff, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    return wav;
  });
  const list = path.join(tmp, 'list.txt');
  fs.writeFileSync(list, parts.map((p) => `file '${p}'`).join('\n'));
  const file = path.join(OUT_DIR, `${scene.key}.wav`);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', file]);
  const seconds = (fs.statSync(file).size - 44) / 32_000;
  return { file, seconds };
}

function logSizes(): Map<string, number> {
  const sizes = new Map<string, number>();
  if (!fs.existsSync(LOG_DIR)) return sizes;
  for (const f of fs.readdirSync(LOG_DIR)) sizes.set(path.join(LOG_DIR, f), fs.statSync(path.join(LOG_DIR, f)).size);
  return sizes;
}

function logDelta(before: Map<string, number>): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const f of fs.readdirSync(LOG_DIR)) {
    const file = path.join(LOG_DIR, f);
    const start = before.get(file) ?? 0;
    const text = fs.readFileSync(file).subarray(start).toString('utf8');
    for (const line of text.split('\n')) {
      if (!line.includes('voice ')) continue;
      try { rows.push(JSON.parse(line) as Record<string, unknown>); } catch { /* 非 JSON 行跳过 */ }
    }
  }
  return rows.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
}

/** logger 的附加字段落在 data[0]（JSON 行格式），平铺的也兼容。 */
function field(row: Record<string, unknown>, key: string): unknown {
  if (key in row) return row[key];
  const data = Array.isArray(row.data) ? row.data[0] : row.data;
  return data && typeof data === 'object' ? (data as Record<string, unknown>)[key] : undefined;
}

async function startCall(page: Page, token: string): Promise<void> {
  await page.goto(`${URL_BASE}/?token=${encodeURIComponent(token)}`);
  await page.waitForSelector('.h-screen', { timeout: 30_000 });
  await page.waitForTimeout(2_000);
  await page.evaluate(async () => {
    const t = (window as unknown as { __CODE_AGENT_TOKEN__?: string }).__CODE_AGENT_TOKEN__ ?? '';
    await fetch(`/api/sessions?token=${encodeURIComponent(t)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    });
  });
  await page.reload();
  await page.waitForSelector('.h-screen', { timeout: 30_000 });
  await page.waitForTimeout(2_000);
  await page.locator('[data-testid="live-voice-button"]').click({ timeout: 15_000 });
  // 通话真接上才算开始：没看到通话条就报错，别把没拨通的一通当成「没插话」
  await page.locator('[data-testid="voice-chrome"]').waitFor({ timeout: 15_000 });
}

async function runScene(scene: Scene, token: string): Promise<void> {
  const { file, seconds } = buildWav(scene);
  const before = logSizes();
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${file}`, '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const context = await browser.newContext({ permissions: ['microphone'] });
    if (RECORD_HEARD) await context.addInitScript(HEARD_TAP);
    const page = await context.newPage();
    await startCall(page, token);
    // 假麦克风循环播放：音频播完、在它从头再来之前挂断
    await page.waitForTimeout(Math.round(seconds * 1_000) + 1_500);
    if (RECORD_HEARD) {
      const b64 = await page.evaluate(() => (window as unknown as { __heardStop: () => Promise<string> }).__heardStop());
      const webm = path.join(OUT_DIR, `${scene.key}.heard.webm`);
      fs.writeFileSync(webm, Buffer.from(b64, 'base64'));
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', webm, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', webm.replace(/\.webm$/, '.wav')]);
    }
    // 必须真挂断：只关浏览器时上一通要等连接超时才结束，下一通会拨不通
    await page.locator('[data-testid="voice-end"]').click({ timeout: 5_000 });
    await page.locator('[data-testid="voice-chrome"]').waitFor({ state: 'detached', timeout: 15_000 });
  } finally {
    await browser.close();
  }
  await new Promise((resolve) => setTimeout(resolve, 3_000));

  const rows = logDelta(before);
  fs.writeFileSync(path.join(OUT_DIR, `${scene.key}.hostlog.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n'));
  const pick = (msg: string) => rows.filter((r) => r.message === msg);
  const finals = pick('voice interrupt decision').filter((r) => field(r, 'transcriptStage') === 'final');
  const judged = pick('voice interrupt judged');
  const respondedTo = finals.filter((r) => field(r, 'playing') !== false && field(r, 'classification') !== 'no_playback' && (field(r, 'action') === 'hold' || /true_interrupt|explicit/.test(String(field(r, 'classification')))));
  // 插话开口（播放被暂停、开始观察）→ 最终判定：这段时间助手不出声
  const observed = pick('voice interrupt playback observed').filter((r) => field(r, 'playing') === true);
  const speechToDecisionMs = finals.filter((d) => field(d, 'action') !== undefined).map((d) => {
    const start = observed.find((o) => field(o, 'candidateId') === field(d, 'candidateId'));
    return start ? Date.parse(String(d.timestamp)) - Date.parse(String(start.timestamp)) : null;
  }).filter((v) => v !== null);
  const tools = rows.filter((r) => r.message === 'realtime voice tool call accepted').map((r) => field(r, 'toolName'));
  record({
    scene: scene.key,
    expect: scene.expect,
    audioSeconds: Number(seconds.toFixed(1)),
    finalDecisions: finals.map((r) => ({ classification: field(r, 'classification'), action: field(r, 'action'), tier: field(r, 'evidenceTier'), speakerGated: field(r, 'speakerGated') ?? false })),
    judged: judged.map((r) => field(r, 'verdict')),
    speechToDecisionMs,
    respondedToInterjection: respondedTo.length > 0,
    viaJevExpected: scene.viaJev,
    tools,
  });
}

async function main(): Promise<void> {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  if (process.argv.includes('--sign-in')) await signInDogfoodVerificationAccount(URL_BASE, token);
  await assertDogfoodVerificationAccount(URL_BASE, token);
  const only = argValue('--only')?.split(',');
  for (const scene of SCENES.filter((s) => !only || only.includes(s.key))) {
    await runScene(scene, token);
  }
  console.log(JSON.stringify({ step: 'done', outDir: OUT_DIR }));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
