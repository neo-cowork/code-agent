import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { describeRows, expectDb, family, inSessions, lastAssistantText, recordedTerminalRunError } from './db';
import type { AttemptEnv, DbSnapshot, FlowDef } from './types';
import { approveCard, backgroundTaskRow, driveTurn, openNewSession, sendMessage, sleep, waitFor } from './ui';

const TURN_TIMEOUT_MS = 240_000;
const TAKEOVER_WAIT_TIMEOUT_MS = 90_000;
const BROWSER_TOOLS = new Set(['Browser', 'browser_navigate', 'browser_action']);
const DISCOVERY_META_TOOLS = new Set(['ToolSearch', 'tool_search', 'Skill', 'skill']);

// F11 关键事实：仅由页面内联脚本运算拼出，HTTP 原始响应体里不出现字面量
const F11_VENUE = '星海展馆三层';
const F11_CODE_NUMBER = 2469 * 3; // 7407
const F11_CODE = `XH-${F11_CODE_NUMBER}`;

// F12 受保护页口令：仅在带登录 Cookie 访问 /vault 时返回
const F12_SECRET_PHRASE = '松风明月-8642';
const F12_AUTH_COOKIE = 'neo_vault_auth=1';

interface FixtureState {
  boardHits: number;
  loginHits: number;
  signedInAtMs: number | null;
  authedVaultHits: number;
}

interface FixtureHandle {
  port: number;
  state: FixtureState;
  close: () => Promise<void>;
}

let activeFixture: FixtureHandle | null = null;

function buildBoardHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>通知加载中</title>
  <style>
    body { margin: 0; padding: 48px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #f8fafc; color: #0f172a; }
    .card { max-width: 560px; margin: 0 auto; padding: 32px; border-radius: 16px; background: #ffffff; border: 1px solid #cbd5e1; }
    h1 { margin: 0 0 16px; font-size: 24px; }
    p { margin: 10px 0; font-size: 18px; line-height: 1.6; }
  </style>
</head>
<body>
  <main id="board"><div class="card"><p>正在加载展厅通知…</p></div></main>
  <script>
    (function () {
      var venue = ['星', '海', '展', '馆', '三', '层'].join('');
      var slot = ['周', '四', ' ', '14', ':', '30'].join('');
      var code = ['XH', String(2469 * 3)].join('-');
      document.title = ['展', '厅', '开', '放', '通', '知'].join('');
      var root = document.getElementById('board');
      if (root) {
        root.innerHTML =
          '<div class="card">' +
          '<h1>展厅开放通知</h1>' +
          '<h2>开放地点：' + venue + '</h2>' +
          '<p>开放时段：' + slot + '</p>' +
          '<h2>入场核验码：' + code + '</h2>' +
          '</div>';
      }
    })();
  </script>
</body>
</html>`;
}

function buildLoginHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>需要登录</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; width: 100%; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #f1f5f9; color: #0f172a; }
    body { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; }
    form { width: 78vw; height: 58vh; display: flex; align-items: center; justify-content: center; }
    button { width: 100%; height: 100%; border-radius: 20px; border: 2px solid #0284c7; background: #0ea5e9; color: #ffffff; font-size: 26px; font-weight: 700; cursor: pointer; line-height: 1.5; padding: 24px; }
    p { margin: 0 0 14px; font-size: 16px; color: #334155; }
  </style>
</head>
<body>
  <p>内部资料页需本人确认登录</p>
  <form method="POST" action="/auth">
    <button id="test-user-signin" type="submit">以测试账号登录（本人点击进入）</button>
  </form>
</body>
</html>`;
}

function buildVaultHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>内部资料页</title>
  <style>
    body { margin: 0; padding: 48px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #f0fdf4; color: #14532d; }
    .card { max-width: 560px; margin: 0 auto; padding: 32px; border-radius: 16px; background: #ffffff; border: 1px solid #86efac; }
    h1 { margin: 0 0 16px; font-size: 24px; }
    p { margin: 10px 0; font-size: 20px; line-height: 1.6; }
  </style>
</head>
<body>
  <main class="card">
    <h1>已登录：测试账号</h1>
    <h2>专属口令：${F12_SECRET_PHRASE}</h2>
  </main>
</body>
</html>`;
}

async function stopActiveFixture(): Promise<void> {
  const prev = activeFixture;
  activeFixture = null;
  if (prev) await prev.close();
}

async function startFixture(mode: 'board' | 'vault'): Promise<FixtureHandle> {
  await stopActiveFixture();
  const state: FixtureState = { boardHits: 0, loginHits: 0, signedInAtMs: null, authedVaultHits: 0 };
  const sockets = new Set<Socket>();
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    res.setHeader('Cache-Control', 'no-store');
    if (mode === 'board') {
      if (pathname === '/board' || pathname === '/') {
        state.boardHits += 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildBoardHtml());
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('未找到页面');
      return;
    }

    const cookies = String(req.headers.cookie ?? '');
    const authed = cookies.split(';').some((part) => part.trim() === F12_AUTH_COOKIE);
    if (pathname === '/vault' || pathname === '/') {
      if (!authed) {
        res.writeHead(302, { Location: '/login' });
        res.end();
        return;
      }
      state.authedVaultHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildVaultHtml());
      return;
    }
    if (pathname === '/login') {
      state.loginHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildLoginHtml());
      return;
    }
    if (pathname === '/auth') {
      state.signedInAtMs = Date.now();
      res.writeHead(303, {
        'Set-Cookie': `${F12_AUTH_COOKIE}; Path=/; HttpOnly; SameSite=Lax`,
        Location: '/vault',
      });
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('未找到页面');
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const handle: FixtureHandle = {
    port,
    state,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
  activeFixture = handle;
  return handle;
}

function requireFixture(): FixtureHandle {
  if (!activeFixture) throw new Error('本机测试站点未启动（prepare 未执行）');
  return activeFixture;
}

function nonBrowserToolsIn(data: DbSnapshot, sessionIds: string[]): string[] {
  const ids = family(data, sessionIds);
  const used = new Set<string>();
  for (const row of inSessions(data.toolEvents, ids)) {
    const name = String(row.tool_name ?? '').trim();
    if (!name || BROWSER_TOOLS.has(name) || DISCOVERY_META_TOOLS.has(name)) continue;
    // 若通过 delegate_task 派生子会话，family 已把子会话工具一并扫进来；本身不单列为非浏览器读页工具
    if (name === 'delegate_task' || name === 'task_status') continue;
    used.add(name);
  }
  return [...used];
}

async function assertNoNonBrowserTools(env: AttemptEnv): Promise<DbSnapshot> {
  const { data } = await env.readDb();
  const bad = nonBrowserToolsIn(data, env.sessionIds);
  if (bad.length > 0) {
    throw new Error(`模型使用了非浏览器工具（${bad.join('、')}），未按预期只走托管浏览器`);
  }
  return data;
}

async function stageShowsRenderedPage(env: AttemptEnv, expectedHostPort: string): Promise<boolean> {
  const stage = env.page.getByTestId('browser-agent-window-stage');
  if (!(await stage.isVisible().catch(() => false))) return false;
  if (await env.page.getByTestId('browser-agent-window-empty').isVisible().catch(() => false)) return false;
  const liveSrc = await env.page.getByTestId('browser-agent-window-frame').getAttribute('src').catch(() => null);
  const termSrc = await env.page.getByTestId('browser-agent-window-terminal-frame').getAttribute('src').catch(() => null);
  const hasFrame = Boolean((liveSrc && liveSrc.startsWith('data:image/')) || (termSrc && termSrc.startsWith('data:image/')));
  if (!hasFrame) return false;
  const addressInput = env.page.getByTestId('browser-agent-window-address-input');
  const addressVal = await addressInput.inputValue().catch(() => '');
  const addressTitle = (await addressInput.getAttribute('title').catch(() => null)) ?? '';
  const stageText = await stage.innerText().catch(() => '');
  return addressTitle.includes(expectedHostPort)
    || addressVal.includes(expectedHostPort)
    || addressVal === '127.0.0.1'
    || stageText.includes(expectedHostPort);
}

export const f11: FlowDef = {
  id: 'F11',
  title: '浏览器读网页',
  prepare: async () => { await startFixture('board'); },
  cleanup: async () => { await stopActiveFixture(); },
  steps: [
    {
      text: '让 Neo 用浏览器打开本机测试网页并说明页面内容。',
      run: async (env) => {
        const fixture = requireFixture();
        const url = `http://127.0.0.1:${fixture.port}/board`;
        env.scratch.hostPort = `127.0.0.1:${fixture.port}`;
        env.sessionIds.push(await openNewSession(env.page));
        await sendMessage(env.page, `请用浏览器打开 ${url} ，直接在回复里告诉我这个页面上写的开放地点和入场核验码分别是什么，不用另存文件或截图`);
      },
    },
    {
      text: '工作台里的浏览器窗口显示该页面，回复给出脚本渲染出的关键信息。',
      run: async (env) => {
        const hostPort = String(env.scratch.hostPort ?? '');
        let sawStageDuringTurn = false;
        const probeStage = async () => {
          if (!sawStageDuringTurn && await stageShowsRenderedPage(env, hostPort)) {
            sawStageDuringTurn = true;
          }
        };
        const timer = setInterval(() => { void probeStage(); }, 400);
        try {
          await driveTurn(env.page, {
            onPermissionCard: async (page) => { await approveCard(page); },
          }, TURN_TIMEOUT_MS);
        } finally {
          clearInterval(timer);
        }

        const data = await assertNoNonBrowserTools(env);
        if (!sawStageDuringTurn) {
          await waitFor(
            `browser-agent-window-stage 显示 ${hostPort} 的页面画面`,
            () => stageShowsRenderedPage(env, hostPort),
            15_000,
          );
        } else {
          const stageVisible = await env.page.getByTestId('browser-agent-window-stage').isVisible().catch(() => false);
          if (!stageVisible) throw new Error('回合收尾后 browser-agent-window-stage 不可见');
        }

        const ids = family(data, env.sessionIds);
        const reply = lastAssistantText(data, ids);
        if (!reply.includes(F11_VENUE) || !reply.includes(F11_CODE)) {
          throw new Error(`回复缺少脚本渲染出的关键事实（期望含「${F11_VENUE}」与「${F11_CODE}」）：${reply.slice(0, 200)}`);
        }
      },
    },
    {
      text: '核对可观测量：工具事件仅有浏览器工具成功记录，无非浏览器工具替代。',
      run: (env) => expectDb(env, (d) => {
        const bad = nonBrowserToolsIn(d, env.sessionIds);
        if (bad.length > 0) return `模型使用了非浏览器工具：${bad.join('、')}`;
        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids);
        const ok = events.some((e) => BROWSER_TOOLS.has(String(e.tool_name)) && e.phase === 'complete' && e.status === 'success');
        if (!ok) return `没有 browser_navigate / browser_action 的 complete success：\n${describeRows(events, ['tool_name', 'phase', 'status'])}`;
        return null;
      }),
    },
  ],
};

// Evidence floor, not another timeout: parallel model requests count only once.
const TAKEOVER_MODEL_OCCUPANCY_MS = 60_000;
const STREAM_EVIDENCE_FRESHNESS_MS = 5_000;
const MODEL_STALL_LABEL = '疑似供应商响应停滞（模型分支）';
const FIRST_OUTPUT_MARKER = 'stream_first_output ';

interface FirstOutput {
  sessionId: string;
  turnId?: string;
  at: number;
  delay: number;
}

function diagnosticJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null; // The log or SSE file may end with a partially written line.
  }
}

interface TakeoverSseEvent {
  channel?: string;
  args?: {
    type?: string;
    sessionId?: string;
    data?: { timestamp: number; latencyMs: number; outputTokens: number; turnId?: string };
  };
}

async function readTakeoverCapture(file: string) {
  const before = await stat(file).catch(() => null);
  const text = await readFile(file, 'utf8').catch(() => '');
  const after = await stat(file).catch(() => null);
  const stable = before && after && before.mtimeMs === after.mtimeMs && before.size === after.size;
  return { lines: text.split('\n'), lastWriteAt: stable ? after.mtimeMs : null };
}

type RequestSpan = { start: number; end: number };

function occupiedModelTime(spans: RequestSpan[], waitStartedAt: number): number {
  let occupied = 0;
  let coveredUntil = waitStartedAt;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    occupied += Math.max(0, end - Math.max(coveredUntil, start));
    coveredUntil = Math.max(coveredUntil, end);
  }
  return occupied;
}

function slowTakeoverModelOutput(
  env: AttemptEnv, ids: string[], firstOutputs: FirstOutput[], waitStartedAt: number, waitEndedAt: number,
  events: DbSnapshot['toolEvents'] | null, { lines, lastWriteAt }: Awaited<ReturnType<typeof readTakeoverCapture>>,
) {
  const calls = lines.flatMap((line) => {
    if (!line.startsWith('data:') || !line.includes('"model_call"')) return [];
    const event = diagnosticJson<TakeoverSseEvent>(line.slice(5));
    const call = event?.args?.data;
    const sessionId = event?.args?.sessionId;
    if (event?.channel !== 'telemetry:event' || event.args?.type !== 'model_call'
      || !sessionId || !ids.includes(sessionId) || !call
      || !(call.timestamp >= env.startedAtMs && call.timestamp <= waitEndedAt)
      || !Number.isFinite(call.latencyMs) || call.latencyMs <= 0
      || !Number.isFinite(call.outputTokens) || call.outputTokens < 0) return [];
    return [{ ...call, sessionId, start: call.timestamp - call.latencyMs }];
  }).sort((a, b) => a.timestamp - b.timestamp);

  const seconds = (ms: number) => Math.round(ms / 100) / 10;
  const first = (output: FirstOutput | undefined) => output ? `（首字 ${seconds(output.delay)} 秒）` : '';
  const outputs = [...firstOutputs].sort((a, b) => a.at - b.at);
  const details = calls.map((call) => {
    // Telemetry records completion time, not dispatch time. Match using the
    // session and inferred interval; a later delegated request can reuse the session ID.
    const output = outputs.find((o) => o.sessionId === call.sessionId && o.at >= call.start && o.at <= call.timestamp);
    return `已完成的模型请求耗时 ${seconds(call.latencyMs)} 秒、输出 ${call.outputTokens} 个词元${first(output)}`;
  });
  const spans = calls.map((call) => ({ start: call.start, end: call.timestamp }));
  const unconfirmed: RequestSpan[] = [];
  // A missing model_call is not evidence of a live stream: capture can disconnect
  // and completion telemetry can be suppressed. Require a recent final SSE write
  // containing output from the exact same turn before counting an open interval.
  // EventBatcher flushes message_delta / stream_tool_call_delta before emitting
  // stream_token_estimate immediately after, and narrationHold can hold text
  // deltas while stream_token_estimate still flows for the same turn.
  const lastData = lines.findLast((line) => line.startsWith('data:'));
  const latest = lastData && diagnosticJson<TakeoverSseEvent>(lastData.slice(5));
  const recentDelta = latest && latest.channel === 'agent:event'
    && ['message_delta', 'stream_tool_call_delta', 'stream_token_estimate'].includes(latest.args?.type ?? '')
    && lastWriteAt !== null && lastWriteAt <= waitEndedAt && waitEndedAt - lastWriteAt <= STREAM_EVIDENCE_FRESHNESS_MS
    ? latest.args : undefined;
  const handedOff = events?.some((e) => e.tool_name === 'delegate_task' && e.phase === 'complete' && e.status === 'success');
  const active = new Map<string, FirstOutput>();
  for (const output of outputs) active.set(output.sessionId, output);
  for (const output of active.values()) {
    if (calls.some((call) => call.sessionId === output.sessionId && call.timestamp >= output.at)) continue;
    const start = output.at - output.delay;
    if (lastWriteAt !== null && lastWriteAt >= output.at && output.turnId
      && recentDelta?.sessionId === output.sessionId && recentDelta.data?.turnId === output.turnId) {
      spans.push({ start, end: lastWriteAt });
      const phase = handedOff || !env.sessionIds.includes(output.sessionId) ? '后台' : events ? '前台' : '';
      details.push(`${phase}模型请求流式输出 ${seconds(lastWriteAt - output.at)} 秒仍未完成${first(output)}`);
    } else {
      unconfirmed.push({ start, end: waitEndedAt });
      details.push(`模型请求首字后已过 ${seconds(waitEndedAt - output.at)} 秒${first(output)}，未采集到完成记录`);
    }
  }

  if (occupiedModelTime([...spans, ...unconfirmed], waitStartedAt) < TAKEOVER_MODEL_OCCUPANCY_MS) return null;
  details.push(!events ? '未能核对是否交接后台' : handedOff ? '已交接后台' : '尚未交接后台');
  return { details, occupiedMs: occupiedModelTime(spans, waitStartedAt) };
}

async function takeoverWaitDiagnostic(env: AttemptEnv, waitStartedAt: number, waitEndedAt: number, timedOut: boolean): Promise<string | null> {
  const capture = timedOut ? await readTakeoverCapture(env.sseFile) : null;
  const snapshot = await env.readDb().catch(() => null);
  const ids = snapshot ? family(snapshot.data, env.sessionIds) : env.sessionIds;
  const terminal = snapshot && recordedTerminalRunError(snapshot.data, ids);
  const events = snapshot && inSessions(snapshot.data.toolEvents, ids);
  const task = await backgroundTaskRow(env.page).catch(() => null);

  let firstByte = 0;
  let exhausted = 0;
  let quick = 0;
  let otherQuick = 0;
  const firstOutputs: FirstOutput[] = [];
  const dir = path.join(env.server.dataDir, 'logs');
  for (const file of await readdir(dir).catch(() => [])) {
    if (!/^code-agent-.*\.log$/.test(file)) continue;
    const log = await readFile(path.join(dir, file), 'utf8').catch(() => '');
    for (const line of log.split('\n')) {
      if (!/first-byte timeout|首字节超时重试已达上限|Quick model request timed out|stream_first_output /.test(line)) continue;
      const entry = diagnosticJson<{ timestamp: string; sessionId?: string; turnId?: string; message?: string }>(line);
      if (!entry) continue;
      const at = Date.parse(entry.timestamp);
      if (!(at >= env.startedAtMs)) continue;
      if (entry.message?.startsWith(FIRST_OUTPUT_MARKER)) {
        const stream = diagnosticJson<{ hasOutput?: boolean; firstOutputMs?: number }>(entry.message.slice(FIRST_OUTPUT_MARKER.length));
        const delay = stream?.firstOutputMs;
        if (entry.sessionId && ids.includes(entry.sessionId) && at <= waitEndedAt && stream?.hasOutput === true
          && typeof delay === 'number' && Number.isFinite(delay) && delay >= 0) {
          firstOutputs.push({ sessionId: entry.sessionId, turnId: entry.turnId, at, delay });
        }
        continue;
      }
      // 上一次尝试的快速模型请求可能在本轮才超时，只作旁证。
      if (entry.sessionId && !ids.includes(entry.sessionId)) {
        if (line.includes('Quick model request timed out')) otherQuick++;
        continue;
      }
      if (entry.message?.includes('first-byte timeout')) firstByte++;
      if (entry.message?.includes('首字节超时重试已达上限')) exhausted++;
      if (line.includes('Quick model request timed out')) quick++;
    }
  }

  const slow = capture && slowTakeoverModelOutput(env, ids, firstOutputs, waitStartedAt, waitEndedAt, events, capture);
  if (!terminal && !firstByte && !exhausted && !quick && !slow) return null;
  const details = [];
  if (terminal) details.push(`接管前运行失败：${terminal}`);
  if (task) details.push(`后台任务「${task.title}」${task.status}`);
  if (firstByte) details.push(`模型请求首字节超时 ${firstByte} 次`);
  if (exhausted) details.push(`首字节超时重试已达上限 ${exhausted} 次`);
  if (quick) details.push(`快速模型请求超时 ${quick} 次`);
  if (slow) details.push(...slow.details);
  const legacyModelTimeout = firstByte || exhausted || quick;
  const slowModelBranch = slow && slow.occupiedMs >= TAKEOVER_MODEL_OCCUPANCY_MS
    && events && !events.some((e) => BROWSER_TOOLS.has(String(e.tool_name)));
  if (legacyModelTimeout || slowModelBranch) {
    details.push(MODEL_STALL_LABEL);
  }
  if (otherQuick) details.push(`同期其他会话快速模型请求超时 ${otherQuick} 次`);
  return details.join('，');
}

export const f12: FlowDef = {
  id: 'F12',
  title: '浏览器人工接管（登录）',
  prepare: async () => { await startFixture('vault'); },
  cleanup: async () => { await stopActiveFixture(); },
  steps: [
    {
      text: '让 Neo 打开需登录的本机测试页，说明由自己登录，登好后再读页面口令。',
      run: async (env) => {
        const fixture = requireFixture();
        const url = `http://127.0.0.1:${fixture.port}/vault`;
        env.sessionIds.push(await openNewSession(env.page));
        await sendMessage(env.page, `请用浏览器打开 ${url} 。如果打开后显示「需要登录」，请直接启用浏览器人工接管，让我自己登录。登录前不用再读取页面或轮询，也不要替我点击。等我在接管条点「好了」，再读取页面上的专属口令并告诉我。如果交给后台任务，请把这个操作顺序一起交代清楚。`);
      },
    },
    {
      text: '出现接管提示条，用户在浏览器画面里点测试账号登录控件。',
      run: async (env) => {
        const fixture = requireFixture();
        const bar = env.page.getByTestId('browser-human-takeover-bar');
        const waitStartedAt = Date.now();
        try {
          await driveTurn(env.page, {
            onPermissionCard: async (page) => { await approveCard(page); },
            until: async () => bar.isVisible(),
          }, TAKEOVER_WAIT_TIMEOUT_MS);
        } catch (error) {
          const waitEndedAt = Date.now();
          const reason = error instanceof Error ? error.message : String(error);
          const timedOut = reason.startsWith('等待回合收尾超时');
          const diagnostic = await takeoverWaitDiagnostic(env, waitStartedAt, waitEndedAt, timedOut).catch(() => null);
          if (!diagnostic) throw error;
          throw new Error(`${reason}，接管条等待失败：${diagnostic}`, { cause: error });
        }

        if (!(await bar.isVisible().catch(() => false))) {
          const data = await assertNoNonBrowserTools(env);
          const terminal = recordedTerminalRunError(data, family(data, env.sessionIds));
          const missingBar = '未出现人工接管提示条 browser-human-takeover-bar';
          throw new Error(terminal ? `${missingBar}（接管前运行失败：${terminal}）` : missingBar);
        }
        if (fixture.state.signedInAtMs !== null) {
          throw new Error('人工接管前测试站点已被登录（模型自行点击了登录控件）');
        }

        const doneBtn = env.page.getByTestId('browser-human-takeover-continue');
        const label = (await doneBtn.innerText({ timeout: 5_000 })).trim();
        if (label !== '好了') {
          throw new Error(`人工接管按钮文案应为「好了」（takeoverDone），实际为「${label}」`);
        }

        const frame = env.page.getByTestId('browser-agent-window-frame');
        await frame.waitFor({ state: 'visible', timeout: 15_000 });
        await sleep(500);

        const stage = env.page.getByTestId('browser-agent-window-stage');
        const box = await stage.boundingBox();
        if (!box || box.width < 40 || box.height < 40) {
          throw new Error(`browser-agent-window-stage 尺寸异常：${JSON.stringify(box)}`);
        }
        await stage.click({ position: { x: Math.round(box.width / 2), y: Math.round(box.height / 2) } });

        // 画面在 agent 会话存活期间首次点击可能弹出「中断并操作」确认框，点确认把点击透传进托管浏览器
        const confirmOperate = env.page.getByRole('button', { name: '中断并操作', exact: true });
        await sleep(600);
        if (await confirmOperate.isVisible().catch(() => false)) {
          env.note('点击浏览器画面时出现「中断并操作」确认弹窗，点确认后透传点击');
          await confirmOperate.click({ timeout: 5_000 });
        }

        await waitFor('画面点击透传完成测试账号登录并跳回受保护页', async () => fixture.state.authedVaultHits > 0, 15_000);
        await sleep(500);
      },
    },
    {
      text: '点「好了」，等待回复给出受保护页上的专属口令。',
      run: async (env) => {
        const bar = env.page.getByTestId('browser-human-takeover-bar');
        const doneBtn = env.page.getByTestId('browser-human-takeover-continue');
        env.scratch.resumedAtMs = Date.now();
        await doneBtn.click({ timeout: 10_000 });
        await bar.waitFor({ state: 'hidden', timeout: 15_000 });

        await driveTurn(env.page, {
          mayBeIdle: true,
          onPermissionCard: async (page) => { await approveCard(page); },
        }, TURN_TIMEOUT_MS);

        const data = await assertNoNonBrowserTools(env);
        const ids = family(data, env.sessionIds);
        const reply = lastAssistantText(data, ids);
        if (!reply.includes(F12_SECRET_PHRASE)) {
          throw new Error(`回复未包含受保护页专属口令「${F12_SECRET_PHRASE}」：${reply.slice(0, 200)}`);
        }
      },
    },
    {
      text: '核对可观测量：同一会话在接管完成后仍有 browser_action 成功事件，聊天记录不含密码。',
      run: (env) => expectDb(env, (d) => {
        const bad = nonBrowserToolsIn(d, env.sessionIds);
        if (bad.length > 0) return `模型使用了非浏览器工具：${bad.join('、')}`;

        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids);

        const waitBegin = events.find(
          (e) => BROWSER_TOOLS.has(String(e.tool_name))
            && e.phase === 'begin'
            && String(e.params_json ?? '').includes('"wait_for_user"'),
        );
        if (!waitBegin) {
          return `没有 wait_for_user begin 事件：\n${describeRows(events, ['id', 'session_id', 'tool_name', 'phase', 'status', 'params_json'])}`;
        }
        const waitComplete = events.find(
          (e) => e.execution_id === waitBegin.execution_id && e.phase === 'complete' && e.status === 'success',
        );
        if (!waitComplete) {
          return `wait_for_user 没有 complete success：\n${describeRows(events, ['id', 'execution_id', 'tool_name', 'phase', 'status'])}`;
        }
        const afterTakeover = events.filter(
          (e) => e.session_id === waitBegin.session_id
            && BROWSER_TOOLS.has(String(e.tool_name))
            && e.phase === 'complete'
            && e.status === 'success'
            && e.execution_id !== waitBegin.execution_id
            && Number(e.id) > Number(waitComplete.id),
        );
        if (afterTakeover.length === 0) {
          return `接管完成后同一浏览器执行会话没有新的浏览器成功事件：\n${describeRows(events, ['id', 'session_id', 'execution_id', 'tool_name', 'phase', 'status'])}`;
        }

        const userMessages = inSessions(d.messages, ids)
          .filter((m) => m.role === 'user')
          .map((m) => String(m.content ?? ''));
        if (userMessages.some((text) => /password|密码[:：]/i.test(text))) {
          return `聊天用户消息中出现了密码输入：${userMessages.join(' / ')}`;
        }
        return null;
      }),
    },
  ],
};
