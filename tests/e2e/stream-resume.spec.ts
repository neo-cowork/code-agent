// ============================================================================
// E2E: ADR-068 刀 4 断流续接 UI 信号 —— 真输入框起轮 + 刀 3 留的断流注入
// （E2E_STREAM_BREAK_RETRY：先流 PART1 再抛 loop 层认得的 socket hang up，network retry
// 兜住后续流 PART2）。验证链路：信号出现（同一 streaming 消息内嵌「连接中断，正在续接 n/N」）
// → B2 分段续接（断点段定格 + 续答段带一次性续接说明，不拼缝）→ 信号消除；重载后裸协议
// 标记不上屏、断点段/续答段两段正文都在、一次性说明不复现。
//
// 跑法（不进默认 e2e 批；CI 入口是按路径触发的 .github/workflows/swarm-ci.yml 的 stream-resume 作业）。每次
// 执行都新建 home 与数据目录：断流注入是 webServer 进程内一剂，本 spec 还要读这个目录里的库。
//   export CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 E2E_BROWSER_CHANNEL=chrome E2E_DISABLE_VIDEO=1 \
//     CODE_AGENT_E2E_HOME="$(mktemp -d)" CODE_AGENT_E2E_DATA_DIR="$(mktemp -d)"
//   npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/stream-resume.spec.ts --workers=1 --retries=0
//
// 走输入框而非裸 POST /api/run：直连轮的事件只在 /api/run 自己的响应流上，页面从那条流消费。
// 发送门只桩「模型就绪」的读取（settings/get、#3533 起覆盖默认 provider 的 getEffectiveModel）；
// 推理由 E2E 本地假模型截住，不打真实 provider、不需要凭据。判定方式见用例后的支撑函数一段。
// ============================================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// test、expect 与类型都从夹具取：spec 不直接 import '@playwright/test'（tests/scripts/a11yAxeRatchet.test.ts 的接线契约）。
import { expect, test, type APIRequestContext, type Page } from './fixtures/axeTest';

test.setTimeout(120_000);
test.skip(process.env.CODE_AGENT_E2E_LOCAL_AGENT_MODEL !== '1', '需要 CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1（本地假模型跑真轮次，不进默认 e2e 批）');

// 夹具正文的判据写在这里，不从宿主夹具模块 import（那要给它加只给测试用的导出）；
// 夹具源码里的两句变了而这里没跟上时，readFixtureSource 会把差异直接报出来。
const PROMPT = '请分两段回答这件事：E2E_STREAM_BREAK_RETRY';
const HEAD_SEGMENT = 'E2E_STREAM_BREAK_PART1__这段生成会被网络错误打断。';
const TAIL_SEGMENT = 'E2E_STREAM_BREAK_PART2__这是重发后的全新生成。';
const HEAD_TOKEN = 'E2E_STREAM_BREAK_PART1';
const TAIL_TOKEN = 'E2E_STREAM_BREAK_PART2';
const RAW_MARKER = '[连接中断 — 部分回答已保留]';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EVIDENCE_DIR = path.join(process.cwd(), 'test-results', 'stream-resume-evidence');

// 首启/ reload 遮罩（与 turn-rail.spec.ts 同一套）
async function dismissOverlays(page: Page): Promise<void> {
  for (const name of ['关闭', '信任并加载', '跳过，稍后在设置里配置']) {
    const btn = page.getByRole('dialog').getByRole('button', { name }).first();
    await btn.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
  const backToApp = page.getByRole('button', { name: '返回应用' });
  await backToApp.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
  if (await backToApp.isVisible().catch(() => false)) {
    await backToApp.click();
    await expect(backToApp).toBeHidden({ timeout: 10_000 });
  }
}

async function waitForAppReady(page: Page): Promise<void> {
  const ssePromise = page.waitForResponse(
    (response) => response.url().includes('/api/events'),
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  await dismissOverlays(page);
}

async function getAuthToken(page: Page): Promise<string> {
  const token = await page.evaluate(() =>
    (window as unknown as Record<string, unknown>).__CODE_AGENT_TOKEN__ as string | undefined,
  );
  expect(token, 'window.__CODE_AGENT_TOKEN__ missing').toBeTruthy();
  return token!;
}

async function createSessionViaApi(request: APIRequestContext, token: string, title: string): Promise<string> {
  const response = await request.post('/api/sessions', {
    data: { title },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `create session failed: ${response.status()} ${await response.text()}`).toBe(true);
  const body = await response.json();
  expect(body.data?.id).toBeTruthy();
  return body.data.id as string;
}

async function openSession(page: Page, sessionId: string): Promise<void> {
  const item = page.locator(`[data-session-id="${sessionId}"]`).first();
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.click();
  // 🔴 必须等到会话真正成为 current（aria-current）：[data-chat-input] 在空态欢迎页
  // 也有，等它会在会话尚未挂载时就放行——随后发送的事件按「非当前会话」整批掉。
  await expect(item).toHaveAttribute('aria-current', 'true', { timeout: 10_000 });
}

test('断流续接：信号出现 → B2 分段续接（断点段定格+续答段说明）→ 信号消除；重载裸标记不上屏', async ({ page, request }) => {
  // 本 spec 直接读隔离数据目录里的库：目录必须显式给且每次新建（配置里按端口兜底的目录会跨次复用）。
  const dataDir = process.env.CODE_AGENT_E2E_DATA_DIR;
  expect(process.env.CODE_AGENT_E2E_HOME && dataDir, '需要显式的隔离目录：CODE_AGENT_E2E_HOME 与 CODE_AGENT_E2E_DATA_DIR（每次执行新建）').toBeTruthy();
  writeCheckpoint('fixture', readFixtureSource());
  await armStreamCapture(page);

  await waitForAppReady(page);
  const token = await getAuthToken(page);
  const sessionId = await createSessionViaApi(request, token, '断流续接信号 e2e');
  await openSession(page, sessionId);

  // 模型未配的发送门：只桩「模型就绪」的读取（first-turn-feedback 同款），实际推理被 E2E 本地
  // 假模型截住，不打真实 provider。routing 四槽齐给是 contract settings.ts 的必填槽。
  await page.route('**/api/domain/settings/get', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      success: true,
      data: {
        models: {
          default: 'openai',
          providers: { openai: { enabled: true, apiKey: 'e2e-placeholder', model: 'gpt-4o' } },
          routing: {
            code: { provider: 'openai', model: 'gpt-4o' },
            vision: { provider: 'openai', model: 'gpt-4o' },
            fast: { provider: 'openai', model: 'gpt-4o' },
            gui: { provider: 'openai', model: 'gpt-4o' },
          },
        },
      },
    }),
  }));
  await page.route('**/api/domain/session/getEffectiveModel', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ success: true, data: { provider: 'openai', model: 'gpt-4o', adaptive: false } }),
  }));

  // 观察器、响应流旁存与请求计数都在发送之前装好：瞬态说明只存活约 0.05 秒，事后补装会漏。
  const readTimeline = await armLiveObserver(page);
  const runPosts = trackRunPosts(page);
  const runResponse = page.waitForResponse((incoming) => isRunPost(incoming.request()), { timeout: 30_000 });

  const composer = page.getByTestId('chat-composer-textarea');
  await expect(composer).toBeVisible({ timeout: 10_000 });
  await composer.fill(PROMPT);
  await composer.press('Enter');

  // ① 信号出现：同一 streaming 消息内嵌状态行（n/N = loop 层预算 1/1），PART1 已可见
  const statusLine = page.getByTestId('stream-resume-status');
  await expect(statusLine).toBeVisible({ timeout: 20_000 });
  await expect(statusLine).toContainText('1/1');
  await expect(page.getByText(HEAD_TOKEN)).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, '01-signal.png'), fullPage: false });

  // ② 两段同屏：断点段与续答段各占一个正文块，一次性说明挂在续答段上。这个状态只存活约 0.05 秒
  // （宿主的终态广播一到，页面就离开生成态、把断点段收起，重载后才回来）。页内在续答首帧之后
  // 压住响应流的余下帧与终态广播，同屏时读现场、截图，再放行收线。
  await waitForSideBySide(page);
  // 看得见才算数：折叠或隐藏的节点照样有 textContent，而下面的 checkpoint 只读文字。主线原有的两条
  // 检查留在这里（两段各一份、续答段可见），再加断点段可见与「两段各占一个助手正文块，两块都看得见」。
  const headBody = page.locator(ASSISTANT_ROOTS).filter({ hasText: HEAD_TOKEN });
  const tailBody = page.locator(ASSISTANT_ROOTS).filter({ hasText: TAIL_TOKEN });
  await expect(page.getByText(HEAD_TOKEN), '两段同屏时断点段应各一份').toHaveCount(1);
  await expect(page.getByText(TAIL_TOKEN), '两段同屏时续答段应各一份').toHaveCount(1);
  await expect(page.getByText(HEAD_TOKEN), '两段同屏时断点段应看得见').toBeVisible();
  await expect(page.getByText(TAIL_TOKEN), '两段同屏时续答段应看得见').toBeVisible({ timeout: 30_000 });
  await expect(headBody, '两段同屏时断点段应独占一个看得见的助手正文块').toBeVisible();
  await expect(tailBody, '两段同屏时续答段应独占一个看得见的助手正文块').toBeVisible();
  await page.screenshot({ path: path.join(EVIDENCE_DIR, '02-live-split.png'), fullPage: false });
  const splitShot = await captureDom(page);
  await releaseStreamHold(page);

  // ③ 本轮直连响应流收线：服务端对断过流的轮同样会收线，收不到流就没有终态证据。字节读页内
  // 旁存的那份——Playwright 的 response.body() 对不带 charset 的 SSE 按 windows-1252 解码，中文会乱。
  const response = await runResponse;
  expect(response.status(), 'POST /api/run 应以 200 开流').toBe(200);
  expect(await response.finished(), 'POST /api/run 的响应流应正常收尾').toBeNull();
  await expect.poll(async () => (await readCapturedRun(page)).done, { message: '输入框这次提交的响应流应在页内旁存完整', timeout: 20_000 }).toBe(true);
  const run = await readCapturedRun(page);
  writeArtifact('composer-run.sse.txt', run.raw);
  const stream = writeCheckpoint('stream', {
    ...summarizeStream(parseSseFrames(run.raw)),
    capturedSubmissions: run.submissions,
    captureError: run.error,
    heldMs: run.heldMs,
    releasedBy: run.releasedBy,
  });

  // ④ 信号消除：轮收尾（DB 两条 assistant：断点 partial + 续答终稿）后状态行与处理态更不许残留
  await expect.poll(() => countPersistedAssistantRows(request, token, sessionId), { timeout: 45_000, intervals: [500, 1000] })
    .toBeGreaterThanOrEqual(2);
  await expectSettled(page);
  const timeline = await readTimeline();
  writeCheckpoint('live', { splitShot, ...timeline });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, '03-final.png'), fullPage: false });
  const finalDom = await captureDom(page);
  const finalRows = await readPersistedRows(request, token, sessionId);
  const effects = readSideEffects(dataDir!, sessionId, runPosts.count(), finalRows);
  writeCheckpoint('final', { dom: finalDom, rows: finalRows, effects });

  expectComposerStream(stream);
  expectLiveSplit(timeline, splitShot, stream);
  expectAnswerIntegrity(finalDom, '收尾后');
  expectSignalsCleared(finalDom, '收尾后');
  expectPersistedRows(finalRows, '收尾后');
  expectSideEffects(effects);

  // ⑤ 重载视图：一次性说明不复现；裸协议标记不上屏（词表消费），断点段带样式行，两段正文各一份、按序
  await page.reload();
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await dismissOverlays(page);
  await openSession(page, sessionId);
  await expect(page.getByText(TAIL_TOKEN)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('stream-resume-note')).toHaveCount(0);
  await expect(page.getByTestId('stream-break-kept-segment')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(RAW_MARKER)).toHaveCount(0);
  await expect(page.getByText(HEAD_TOKEN)).toBeVisible({ timeout: 10_000 });
  await expectSettled(page);
  const reloadDom = await captureDom(page);
  const reloadRows = await readPersistedRows(request, token, sessionId);
  writeCheckpoint('reload', { dom: reloadDom, rows: reloadRows, runPosts: runPosts.count() });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, '04-reload.png'), fullPage: false });

  expectAnswerIntegrity(reloadDom, '重载后', [HEAD_TOKEN, TAIL_TOKEN]);
  expectSignalsCleared(reloadDom, '重载后');
  const keptIndex = reloadDom.bodies.findIndex((body) => body.blocks.join('').includes(HEAD_TOKEN));
  expect(reloadDom.bodies[keptIndex]?.keptIndicators, '重载后断点段应带「已分段保留」样式行').toBe(1);
  expect(reloadDom.keptIndicators, '重载后「已分段保留」样式行只挂在断点段上').toBe(1);
  expectPersistedRows(reloadRows, '重载后');
  expect(reloadRows.rows.map((row) => row.id), '重载前后应是同一批落库行（id 与条数不变）').toEqual(finalRows.rows.map((row) => row.id));
  expect(runPosts.count(), '重载后不应再有新的提交').toBe(1);
});

// ---------------------------------------------------------------------------
// 以下是上面这条用例的支撑函数：checkpoint 的采集、落盘与断言（加固仍在这一条用例里，
// 不另起同构脚本）。
//
// 判定方式：
// • 瞬态信号靠发送前装好的页内观察器记时间线——一次性续接说明只在「两段同屏」的约 0.05 秒里
//   出现（宿主的终态广播一到，页面就离开生成态、把断点段收起，重载后才回来），事后轮询抓不到。
//   页内接管两条通道，把这个瞬态留到能读现场：响应流的字节原样旁存一份（Playwright 的
//   response.body() 对不带 charset 的 SSE 按 windows-1252 解码），并在续答首帧之后把响应流的
//   余下帧与 /api/events 上的广播一起压住，等用例读完同屏现场再按原顺序放行——内容不动，
//   只推迟到达。
// • 判定输入先落成 checkpoint（test-results/stream-resume-evidence/checkpoint-*.json），
//   断言只读 checkpoint：可见正文按完整片段文字与尾段记号计数（跨块合计、块内各查，两段各至多
//   一份、续答段必有一份），checkpoint 同时记下「看不看得见」；落库行独立按顺序逐字比对，副作用
//   （提交 / 工具执行 / 多出的回复）单独计数。文字在 DOM 里不等于看得见：流中两段同屏那一刻另由
//   Playwright 的可见性断言把关（见用例 ②）。
// • 缺数据一律按失败处理，不折算成 0；收尾与重载后都要求终态成功：状态行 0、输入框为空时
//   没有停止按钮、不在生成中。
// ---------------------------------------------------------------------------

interface SseFrame { event: string; data: unknown }

interface StreamCheckpoint {
  frameCount: number;
  eventTypes: string[];
  reconnects: Array<{ index: number; turnId: unknown; attempt: unknown; maxReconnects: unknown; segment: unknown }>;
  contentDeltas: Array<{ index: number; turnId: unknown; text: string }>;
  lastAssistantMessage: { index: number; event: string; content: unknown } | null;
  lastFinalSnapshot: { index: number; event: string; content: unknown } | null;
  terminalEvents: string[];
  toolsUsed: unknown;
  capturedSubmissions?: number;
  captureError?: string | null;
  /** 压流窗口时长（毫秒）与放行者：用例放行才算数，保险丝放行说明同屏现场没读到 */
  heldMs?: number;
  releasedBy?: string | null;
}

interface RunStream {
  chunks: Uint8Array[];
  done: boolean;
  error: string | null;
  heldMs: number;
  releasedBy: string | null;
  release: () => void;
}

interface CapturedRun {
  submissions: number;
  done: boolean;
  error: string | null;
  heldMs: number;
  releasedBy: string | null;
  raw: string;
}

interface PersistedRow { index: number; id: unknown; role: unknown; content: unknown; timestamp: unknown }

interface PersistedCheckpoint {
  rows: PersistedRow[];
  userPromptRows: number;
  assistant: PersistedRow[];
}

interface SignalCounts { statusLines: number; notes: number; keptIndicators: number }

/** 一个助手正文块的文字面：块内各段文字 + 挂在它身上的信号计数（观察器的逐格采样用这一层）。 */
interface BodyTextCheckpoint extends SignalCounts { blocks: string[] }

/** captureDom 读到的一个助手正文块：文字面之外再记「看不看得见」——文字在 DOM 里不等于看得见。 */
interface BodyCheckpoint extends BodyTextCheckpoint {
  /** 正文块本身看得见：有尺寸、不是 visibility: hidden（口径同 Playwright 的可见性断言）。 */
  visible: boolean;
  /** 块里看得见的段落个数（与 blocks 等长才是整块都看得见）。 */
  visibleBlocks: number;
}

/** 全页 checkpoint：各正文块 + 全页信号计数（全页没有「块」这一层，块在 bodies 里）。 */
interface DomCheckpoint extends SignalCounts {
  bodies: BodyCheckpoint[];
  stopButtons: number;
  approvalCards: number;
  generatingMarkers: number;
  composerText: string;
  rawMarkerHits: number;
}

interface SideEffectCheckpoint {
  runPostsObserved: number;
  userPromptRows: number;
  assistantRows: number;
  additionalReplies: number;
  sessionStatus: unknown;
  executionLedger: {
    tablePresent: boolean;
    columns: string[];
    sessionMessageRows: number;
    distinctExecutionIds: number | null;
    sentinelDetected: number | null;
  };
}

interface RootSample extends BodyTextCheckpoint { head: number; tail: number }

interface TimelineSample {
  at: number;
  roots: RootSample[];
  stopButtons: number;
  approvalCards: number;
  /** 采到这一格时是否两段同屏（判定在页内，同一份代码也供 waitForSideBySide 用） */
  sideBySide: boolean;
}

interface LiveTimeline {
  samples: TimelineSample[];
  statusTexts: string[];
  noteTexts: string[];
  /** 两段同屏的窗口：从两段同屏的第一次采样起，到界面换成下一种状态为止 */
  splitWindow: { from: number; to: number | null };
}

interface SqliteStatement { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown; run(...params: unknown[]): void }
interface SqliteDatabase { prepare(sql: string): SqliteStatement; exec(sql: string): void; close(): void }

const ASSISTANT_ROOTS = '[aria-label="助手消息"], [aria-label="Assistant message"]';
const SIGNAL_SELECTORS = {
  statusLines: '[data-testid="stream-resume-status"]',
  notes: '[data-testid="stream-resume-note"]',
  keptIndicators: '[data-testid="stream-break-kept-segment"]',
};
const STOP_SELECTORS = ['[data-testid="composer-stop-button"]', '[data-testid="composer-stop-stopping"]'];
/** 正文块：markdown 的段落 / 列表项 / 标题 / 代码块，外加流式纯文本那层 span。 */
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, dd, dt, span.whitespace-pre-wrap';
const EXPECTED_PERSISTED_CONTENT = [PROMPT, `${HEAD_SEGMENT}\n\n${RAW_MARKER}`, TAIL_SEGMENT];
const EXPECTED_ASSISTANT_ROWS = 2;
const TERMINAL_EVENTS = ['agent_complete', 'agent_cancelled', 'error'];
/** 压流保险丝：用例没来放行（半路断言红了）时到点自动放行，响应流不许卡死。 */
const HOLD_FUSE_MS = 30_000;

/** 本单的现场原件都落在 EVIDENCE_DIR：截图、响应流原文、各 checkpoint。 */
function writeArtifact(name: string, data: string | Buffer): void {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, name), data);
}

function writeCheckpoint<T>(name: string, checkpoint: T): T {
  writeArtifact(`checkpoint-${name}.json`, `${JSON.stringify(checkpoint, null, 2)}\n`);
  return checkpoint;
}

/** expect 不收窄类型：断言通过后把值交回给后面的代码用。 */
function present<T>(value: T | null | undefined, message: string): T {
  expect(value, message).toBeTruthy();
  if (!value) throw new Error(message);
  return value;
}

/** 夹具源码里声明的两句正文：本 spec 的判据要与它逐字一致，否则断言红得莫名其妙。 */
function readFixtureSource(): { segments: Array<{ line: number; text: string }> } {
  const source = fs.readFileSync(path.join(REPO_ROOT, 'src/host/testing/e2e/e2eLocalAgentModel.ts'), 'utf8').split('\n');
  const segments = [HEAD_SEGMENT, TAIL_SEGMENT].map((segment) => {
    const index = source.findIndex((line) => line.includes(`'${segment}'`));
    expect(index, `夹具源码里找不到本 spec 的判据正文：${segment}（夹具改了就同步改这里）`).toBeGreaterThanOrEqual(0);
    return { line: index + 1, text: source[index]!.trim() };
  });
  return { segments };
}

function isRunPost(request: { method(): string; url(): string }): boolean {
  return request.method() === 'POST' && new URL(request.url()).pathname === '/api/run';
}

/** 本页发出的提交次数（真输入框 → POST /api/run），重载后继续累计。 */
function trackRunPosts(page: Page): { count(): number } {
  let count = 0;
  page.on('request', (request) => { if (isRunPost(request)) count += 1; });
  return { count: () => count };
}

/**
 * 页内接管两条通道，只为把「两段同屏」这个约 0.05 秒的瞬态留到能读现场：
 * • POST /api/run 的响应：字节原样旁存一份（Playwright 的 response.body() 对不带 charset 的 SSE
 *   按 windows-1252 解码，断言中文会错）；应用拿到的那份按帧切块，内容与顺序不变。
 * • /api/events（EventSource）：宿主收尾时经它广播终态，页面一收到就离开生成态、把断点段收起。
 * 续答首帧放行后两条通道一起压住（广播按序存起），用例读完同屏现场再放行：先补投广播、后放行
 * 响应流，与不压时的到达顺序一致（宿主先广播终态、后发 agent_complete）。保险丝到点（用例半路
 * 红了）同样放行，流不许卡死。
 */
async function armStreamCapture(page: Page): Promise<void> {
  await page.addInitScript(({ key, tailToken, fuseMs }) => {
    const nativeFetch = window.fetch.bind(window);
    const captured: RunStream[] = [];
    const globals = window as unknown as Record<string, unknown>;
    globals[key] = captured;
    // 全局事件通道的闸门：压流期间到达的消息按序存起，放行时原样补投给当时挂着的处理函数。
    const gate: { holding: boolean; queued: MessageEvent[]; deliver: ((event: MessageEvent) => void) | null } = {
      holding: false, queued: [], deliver: null,
    };
    class GatedEventSource extends window.EventSource {
      set onmessage(handler: EventSource['onmessage']) {
        if (!handler) {
          gate.deliver = null;
          super.onmessage = null;
          return;
        }
        const gated = (event: MessageEvent) => {
          if (gate.holding) gate.queued.push(event);
          else handler.call(this, event);
        };
        gate.deliver = gated;
        super.onmessage = gated;
      }
      get onmessage() {
        return super.onmessage;
      }
    }
    window.EventSource = GatedEventSource as typeof EventSource;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await nativeFetch(input, init);
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.pathname !== '/api/run' || method.toUpperCase() !== 'POST' || !response.body) return response;
      const stream: RunStream = { chunks: [], done: false, error: null, heldMs: 0, releasedBy: null, release: () => undefined };
      captured.push(stream);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let pending = '';
      let hold: Promise<void> | null = null;
      let armed = false;
      const startHold = (): Promise<void> => {
        gate.holding = true;
        let unblock: () => void = () => undefined;
        const waiting = new Promise<void>((resolve) => { unblock = resolve; });
        const startedAt = performance.now();
        const release = (by: 'test' | 'fuse') => {
          window.clearTimeout(fuse);
          gate.holding = false;
          for (const event of gate.queued.splice(0)) gate.deliver?.(event);
          stream.heldMs = Math.round(performance.now() - startedAt);
          stream.releasedBy = by;
          unblock();
        };
        const fuse = window.setTimeout(() => release('fuse'), fuseMs);
        stream.release = () => release('test');
        return waiting;
      };
      const paced = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            if (hold) {
              const waiting = hold;
              hold = null;
              await waiting;
            }
            for (;;) {
              const terminator = /\r?\n\r?\n/.exec(pending);
              if (terminator) {
                const frame = pending.slice(0, terminator.index + terminator[0].length);
                pending = pending.slice(frame.length);
                controller.enqueue(encoder.encode(frame));
                if (!armed && frame.includes(tailToken)) {
                  armed = true;
                  hold = startHold();
                }
                return;
              }
              const { done, value } = await reader.read();
              if (done) {
                pending += decoder.decode();
                if (pending) controller.enqueue(encoder.encode(pending));
                pending = '';
                controller.close();
                stream.done = true;
                return;
              }
              stream.chunks.push(value);
              pending += decoder.decode(value, { stream: true });
            }
          } catch (error) {
            stream.error = error instanceof Error ? error.message : String(error);
            stream.done = true;
            controller.error(error);
          }
        },
        cancel(reason) {
          stream.done = true;
          return reader.cancel(reason);
        },
      });
      Object.defineProperty(response, 'body', { value: paced });
      return response;
    };
  }, { key: '__streamResumeRunStreams', tailToken: TAIL_TOKEN, fuseMs: HOLD_FUSE_MS });
}

async function readCapturedRun(page: Page): Promise<CapturedRun> {
  const captured = await page.evaluate((key) => {
    const globals = window as unknown as Record<string, unknown>;
    const streams = globals[key] as RunStream[] | undefined;
    const latest = streams?.[streams.length - 1];
    const bytes = new Uint8Array(latest ? latest.chunks.reduce((sum, chunk) => sum + chunk.length, 0) : 0);
    let offset = 0;
    for (const chunk of latest?.chunks ?? []) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
    return {
      submissions: streams?.length ?? 0,
      done: latest?.done ?? false,
      error: latest?.error ?? null,
      heldMs: latest?.heldMs ?? null,
      releasedBy: latest?.releasedBy ?? null,
      base64: btoa(binary),
    };
  }, '__streamResumeRunStreams');
  return {
    submissions: captured.submissions,
    done: captured.done,
    error: captured.error,
    heldMs: captured.heldMs ?? 0,
    releasedBy: captured.releasedBy,
    raw: Buffer.from(captured.base64, 'base64').toString('utf8'),
  };
}

/** 用例读完两段同屏的现场后放行余下的帧。 */
async function releaseStreamHold(page: Page): Promise<void> {
  await page.evaluate((key) => {
    const streams = (window as unknown as Record<string, unknown>)[key] as RunStream[] | undefined;
    streams?.[streams.length - 1]?.release();
  }, '__streamResumeRunStreams');
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSseFrames(raw: string): SseFrame[] {
  return raw.split(/\r?\n\r?\n/).filter((block) => block.trim().length > 0).map((block) => {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.replace(/^data: ?/, '')).join('\n');
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { parsed = data; }
    return { event: /^event: (.*)$/m.exec(block)?.[1] ?? '', data: parsed };
  });
}

/** 输入框那次提交的响应流里，断言要看的几类帧。 */
function summarizeStream(frames: SseFrame[]): StreamCheckpoint {
  const dataOf = (frame: SseFrame | undefined) => (isRecord(frame?.data) ? frame.data : {});
  const lastOf = (predicate: (frame: SseFrame) => boolean) => {
    const index = frames.reduce((found, frame, at) => (predicate(frame) ? at : found), -1);
    return index < 0 ? null : { index, event: frames[index]!.event, content: dataOf(frames[index]).content };
  };
  return {
    frameCount: frames.length,
    eventTypes: frames.map((frame) => frame.event),
    reconnects: frames.flatMap((frame, index) => (frame.event === 'stream_reconnecting'
      ? [{ index, turnId: dataOf(frame).turnId, attempt: dataOf(frame).attempt, maxReconnects: dataOf(frame).maxReconnects, segment: dataOf(frame).segment }]
      : [])),
    contentDeltas: frames.flatMap((frame, index) => {
      const data = dataOf(frame);
      return frame.event === 'message_delta' && data.path === 'content' && data.op === 'append' && data.isMeta !== true
        ? [{ index, turnId: data.turnId, text: String(data.text ?? '') }]
        : [];
    }),
    lastAssistantMessage: lastOf((frame) => frame.event === 'message' && dataOf(frame).role === 'assistant'),
    lastFinalSnapshot: lastOf((frame) => frame.event === 'message_snapshot' && dataOf(frame).isFinal === true),
    terminalEvents: frames.map((frame) => frame.event).filter((event) => TERMINAL_EVENTS.includes(event)),
    toolsUsed: dataOf(frames.find((frame) => frame.event === 'task_complete')).toolsUsed,
  };
}

/** 页内观察器：发送前装好，界面每变一次记一格，并随时回答「现在是不是两段同屏」。 */
async function armLiveObserver(page: Page): Promise<() => Promise<LiveTimeline>> {
  await page.evaluate(({ rootSelector, blockSelector, signals, stopSelectors, head, tail }) => {
    const count = (scope: ParentNode, selector: string) => scope.querySelectorAll(selector).length;
    const occurrencesIn = (haystack: string, needle: string) => haystack.split(needle).length - 1;
    const blocksOf = (root: Element) => {
      const body = root.querySelector('.select-text .prose');
      return body
        ? [...body.querySelectorAll(blockSelector)].filter((block) => !block.parentElement?.closest(blockSelector)).map((block) => block.textContent ?? '')
        : [];
    };
    type Shape = Omit<TimelineSample, 'sideBySide'>;
    const shapeOf = (): Shape => ({
      at: Date.now(),
      roots: [...document.querySelectorAll(rootSelector)].map((root) => {
        const blocks = blocksOf(root);
        return {
          blocks,
          head: occurrencesIn(blocks.join('\n'), head),
          tail: occurrencesIn(blocks.join('\n'), tail),
          statusLines: count(root, signals.statusLines),
          notes: count(root, signals.notes),
          keptIndicators: count(root, signals.keptIndicators),
        };
      }),
      stopButtons: stopSelectors.reduce((sum, selector) => sum + count(document, selector), 0),
      approvalCards: count(document, '[data-testid="permission-card"]'),
    });
    // 两段同屏：恰好两个正文块，第一个只装断点段，第二个只装续答段。
    const sideBySideOf = (shape: Shape): boolean => {
      const [first, second] = shape.roots;
      return shape.roots.length === 2 && first!.head > 0 && first!.tail === 0 && second!.tail > 0 && second!.head === 0;
    };
    const sample = (): TimelineSample => {
      const shape = shapeOf();
      return { ...shape, sideBySide: sideBySideOf(shape) };
    };
    const keyOf = (item: TimelineSample) => JSON.stringify({ roots: item.roots, stopButtons: item.stopButtons, approvalCards: item.approvalCards });
    const samples: TimelineSample[] = [sample()];
    const statusTexts: string[] = [];
    const noteTexts: string[] = [];
    const collectText = (selector: string, seen: string[]) => {
      const text = document.querySelector(selector)?.textContent ?? '';
      if (text && !seen.includes(text)) seen.push(text);
    };
    const observer = new MutationObserver(() => {
      collectText(signals.statusLines, statusTexts);
      collectText(signals.notes, noteTexts);
      const current = sample();
      if (keyOf(current) !== keyOf(samples[samples.length - 1]!)) samples.push(current);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const globals = window as unknown as Record<string, unknown>;
    globals.__streamResumeObserver = {
      samples,
      statusTexts,
      noteTexts,
      sideBySideNow: () => sideBySideOf(shapeOf()),
      stop: () => observer.disconnect(),
    };
  }, {
    rootSelector: ASSISTANT_ROOTS,
    blockSelector: BLOCK_SELECTOR,
    signals: SIGNAL_SELECTORS,
    stopSelectors: STOP_SELECTORS,
    head: HEAD_TOKEN,
    tail: TAIL_TOKEN,
  });

  return async () => {
    const raw = await page.evaluate((probeKey) => {
      const globals = window as unknown as Record<string, Record<string, unknown>>;
      const probe = globals[probeKey] as {
        samples: TimelineSample[]; statusTexts: string[]; noteTexts: string[]; stop: () => void;
      };
      probe.stop();
      return { samples: [...probe.samples], statusTexts: [...probe.statusTexts], noteTexts: [...probe.noteTexts] };
    }, '__streamResumeObserver');
    return { ...raw, splitWindow: splitWindowOf(raw.samples) };
  };
}

/** 等到断点段与续答段同屏（响应流与终态广播此时都被压着，这个状态不会自己溜走）。 */
async function waitForSideBySide(page: Page): Promise<void> {
  await page.waitForFunction((probeKey) => {
    const probe = (window as unknown as Record<string, unknown>)[probeKey] as { sideBySideNow(): boolean } | undefined;
    return probe?.sideBySideNow() ?? false;
  }, '__streamResumeObserver', { polling: 'raf', timeout: 20_000 });
}

function splitWindowOf(samples: TimelineSample[]): LiveTimeline['splitWindow'] {
  const from = samples.findIndex((sample) => sample.sideBySide);
  if (from < 0) return { from: Number.NaN, to: null };
  let to = from;
  while (to < samples.length && samples[to]!.sideBySide) to += 1;
  return { from: samples[from]!.at, to: samples[to]?.at ?? null };
}

/** 当前界面的 checkpoint：助手正文块 + 各处信号计数。判定只读它，事后能对着原件复核。 */
async function captureDom(page: Page): Promise<DomCheckpoint> {
  return page.evaluate(({ rootSelector, blockSelector, signals, stopSelectors, rawMarker }) => {
    const count = (scope: ParentNode, selector: string) => scope.querySelectorAll(selector).length;
    const signalsOf = (scope: ParentNode) => ({
      statusLines: count(scope, signals.statusLines),
      notes: count(scope, signals.notes),
      keptIndicators: count(scope, signals.keptIndicators),
    });
    // 看得见：与 Playwright 的可见性断言同一口径——有尺寸、不是 visibility: hidden。文字在 DOM 里不算数。
    const shown = (element: Element): boolean => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && element.checkVisibility({ checkVisibilityCSS: true });
    };
    const bodyOf = (root: Element): BodyCheckpoint => {
      const body = root.querySelector('.select-text .prose');
      const elements = body
        ? [...body.querySelectorAll(blockSelector)].filter((block) => !block.parentElement?.closest(blockSelector))
        : [];
      return {
        blocks: elements.map((block) => block.textContent ?? ''),
        visibleBlocks: elements.filter(shown).length,
        visible: Boolean(body) && shown(root),
        ...signalsOf(root),
      };
    };
    const composer = document.querySelector('[data-testid="chat-composer-textarea"]');
    return {
      bodies: [...document.querySelectorAll(rootSelector)].map((root) => bodyOf(root)),
      ...signalsOf(document),
      stopButtons: stopSelectors.reduce((sum, selector) => sum + count(document, selector), 0),
      approvalCards: count(document, '[data-testid="permission-card"]'),
      generatingMarkers: count(document, '.streaming-text'),
      composerText: composer ? composer.textContent ?? '' : '',
      rawMarkerHits: (document.body.textContent ?? '').split(rawMarker).length - 1,
    };
  }, {
    rootSelector: ASSISTANT_ROOTS, blockSelector: BLOCK_SELECTOR, signals: SIGNAL_SELECTORS, stopSelectors: STOP_SELECTORS, rawMarker: RAW_MARKER,
  });
}

/** 处理态清空（状态行 / 一次性说明 / 停止按钮 / 生成中标记全为 0）后才读现场。 */
async function expectSettled(page: Page): Promise<void> {
  await expect.poll(async () => {
    const dom = await captureDom(page);
    return dom.statusLines + dom.notes + dom.stopButtons + dom.generatingMarkers;
  }, { message: '不应残留处理态（状态行 / 一次性说明 / 停止按钮 / 生成中标记）', timeout: 20_000 }).toBe(0);
}

async function fetchPersistedRows(request: APIRequestContext, token: string, sessionId: string): Promise<PersistedCheckpoint | null> {
  const response = await request.get(`/api/sessions/${sessionId}/messages`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok()) return null;
  const body = await response.json();
  if (!body?.success || !Array.isArray(body.data)) return null;
  const rows: PersistedRow[] = body.data.map((row: PersistedRow, index: number) => ({ index, id: row?.id, role: row?.role, content: row?.content, timestamp: row?.timestamp }));
  return {
    rows,
    userPromptRows: rows.filter((row) => row.role === 'user' && row.content === PROMPT).length,
    assistant: rows.filter((row) => row.role === 'assistant'),
  };
}

async function readPersistedRows(request: APIRequestContext, token: string, sessionId: string): Promise<PersistedCheckpoint> {
  const checkpoint = await fetchPersistedRows(request, token, sessionId);
  expect(checkpoint, '读不到会话消息（GET /api/sessions/:id/messages）').not.toBeNull();
  return checkpoint!;
}

async function countPersistedAssistantRows(request: APIRequestContext, token: string, sessionId: string): Promise<number> {
  return (await fetchPersistedRows(request, token, sessionId))?.assistant.length ?? -1;
}

/** 副作用计数。库、会话 id、连接三者先对上，再读执行账本；账本查询自带正对照，缺数据不当 0。 */
function readSideEffects(dataDir: string, sessionId: string, runPostsObserved: number, rows: PersistedCheckpoint): SideEffectCheckpoint {
  const dbPath = path.join(dataDir, 'code-agent.db');
  expect(fs.existsSync(dbPath), `隔离数据目录里找不到数据库：${dbPath}`).toBe(true);
  const require_ = createRequire(import.meta.url);
  const Database = require_('better-sqlite3') as new (file: string) => SqliteDatabase;
  const db = new Database(dbPath);
  try {
    const columns = (db.prepare("PRAGMA table_info('tool_execution_events')").all() as Array<{ name: string }>).map((column) => column.name);
    const tablePresent = ['execution_id', 'session_id'].every((column) => columns.includes(column));
    const sessionMessageRows = (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?').get(sessionId) as { n: number }).n;
    const countExecutions = (target: string): number => (db
      .prepare('SELECT COUNT(DISTINCT execution_id) AS n FROM tool_execution_events WHERE session_id = ?')
      .get(target) as { n: number }).n;
    let distinctExecutionIds: number | null = null;
    let sentinelDetected: number | null = null;
    if (tablePresent) {
      // 正对照：在随即回滚的事务里塞一行哨兵，同一条计数查询必须数到它——证明 0 是量出来的。
      db.exec('BEGIN');
      try {
        db.prepare('INSERT INTO tool_execution_events (execution_id, session_id, tool_name, phase, status, recorded_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run('e2e-stream-resume-sentinel', `${sessionId}-sentinel`, 'Read', 'complete', 'success', Date.now());
        sentinelDetected = countExecutions(`${sessionId}-sentinel`);
      } finally {
        db.exec('ROLLBACK');
      }
      distinctExecutionIds = countExecutions(sessionId);
    }
    const sessionStatus = (db.prepare('SELECT status FROM sessions WHERE id = ?').get(sessionId) as { status?: unknown } | undefined)?.status ?? null;
    return {
      runPostsObserved,
      userPromptRows: rows.userPromptRows,
      assistantRows: rows.assistant.length,
      additionalReplies: rows.assistant.length - EXPECTED_ASSISTANT_ROWS,
      sessionStatus,
      executionLedger: { tablePresent, columns, sessionMessageRows, distinctExecutionIds, sentinelDetected },
    };
  } finally {
    db.close();
  }
}

/** 响应流：同一轮恰切一次（attempt 1/1、b2），两段各到一次，终态成功、无错无取消。 */
function expectComposerStream(stream: StreamCheckpoint): void {
  expect(stream.capturedSubmissions, '输入框这次提交只应收到一条 POST /api/run 响应流').toBe(1);
  expect(stream.captureError, '响应流读取不应出错').toBeNull();
  expect(stream.frameCount, '直连响应流应有事件帧').toBeGreaterThan(0);
  expect(stream.reconnects, '续接事件 stream_reconnecting 应恰一次').toHaveLength(1);
  const reconnect = present(stream.reconnects[0], '应有续接事件 stream_reconnecting');
  expect({ attempt: reconnect.attempt, maxReconnects: reconnect.maxReconnects, segment: reconnect.segment }, '续接事件应是 attempt 1/1、b2 分段')
    .toEqual({ attempt: 1, maxReconnects: 1, segment: 'b2' });
  const turnDeltas = stream.contentDeltas.filter((delta) => delta.turnId === reconnect.turnId);
  expect(turnDeltas.map((delta) => delta.text).join(''), '同一轮的正文增量应恰为 断点段 + 续答段').toBe(HEAD_SEGMENT + TAIL_SEGMENT);
  expect(stream.contentDeltas.filter((delta) => delta.turnId !== reconnect.turnId && (delta.text.includes(HEAD_TOKEN) || delta.text.includes(TAIL_TOKEN))), '两段正文不应出自别的轮').toEqual([]);
  const firstTail = present(turnDeltas.find((delta) => delta.text.includes(TAIL_TOKEN)), '续答应在断点段之后到达');
  expect(reconnect.index, '续接事件应在断点段之后、续答段之前（同一轮）').toBeGreaterThan(present(turnDeltas[0], '断点段应先到').index);
  expect(reconnect.index).toBeLessThan(firstTail.index);
  expect(present(stream.lastAssistantMessage, '应有收尾消息（role=assistant）').content, '收尾消息的正文应恰为续答段').toBe(TAIL_SEGMENT);
  expect(present(stream.lastFinalSnapshot, '应有终态快照（isFinal）').content, '终态快照的正文应恰为续答段').toBe(TAIL_SEGMENT);
  expect(stream.terminalEvents, '终态事件应只有 agent_complete（没有 error，没有取消）').toEqual(['agent_complete']);
  expect(stream.eventTypes.at(-1), '最后一帧应是 agent_complete').toBe('agent_complete');
  expect(stream.toolsUsed, '本轮不应调用工具').toEqual([]);
}

/** 流中信号：状态行（1/1）与一次性说明都出现过、各挂各的段，两段同屏时各一份、不拼缝。 */
function expectLiveSplit(timeline: LiveTimeline, splitShot: DomCheckpoint, stream: StreamCheckpoint): void {
  const { samples } = timeline;
  expect(samples.some((sample) => sample.roots.some((root) => root.statusLines > 0)), '流中应出现过状态行').toBe(true);
  expect(timeline.statusTexts.some((text) => text.includes('1/1')), `状态行文案应带 1/1：${timeline.statusTexts.join(' / ')}`).toBe(true);
  expect(samples.some((sample) => sample.roots.some((root) => root.notes > 0)), '流中应出现过一次性续接说明').toBe(true);
  expect(samples.some((sample) => sample.roots.some((root) => root.statusLines > 0 && root.tail > 0)), '状态行不应挂到续答段上').toBe(false);
  expect(samples.some((sample) => sample.roots.some((root) => root.notes > 0 && root.head > 0)), '一次性说明不应挂到断点段上').toBe(false);
  expect(samples.some((sample) => sample.approvalCards > 0), '全程不应出现审批卡').toBe(false);
  expect(samples.filter((sample) => sample.sideBySide).length, '应出现过断点段与续答段同屏（两个独立正文块）').toBeGreaterThan(0);
  // 压流窗口里读到的现场：两段各占一个正文块、按序，续答段带着一次性说明。
  expect(stream.releasedBy, '两段同屏的现场应在压流窗口内读完、由用例放行').toBe('test');
  expect(stream.heldMs, '响应流应在续答首帧之后被压住过').toBeGreaterThan(0);
  // 看得见：两块本身与块里的段落都看得见（用例里 Playwright 的可见性断言已经把过关，这里让 checkpoint 自己也说得清）。
  splitShot.bodies.forEach((body, index) => {
    expect(body.visible, `两段同屏时第 ${index + 1} 个助手正文块应看得见`).toBe(true);
    expect(body.visibleBlocks, `两段同屏时第 ${index + 1} 个正文块里的段落应都看得见`).toBe(body.blocks.length);
  });
  expectAnswerIntegrity(splitShot, '两段同屏时', [HEAD_TOKEN, TAIL_TOKEN]);
  const tailBody = splitShot.bodies.find((body) => body.blocks.join('').includes(TAIL_TOKEN));
  expect(tailBody?.notes, '两段同屏时续答段应带一次性续接说明').toBe(1);
}

/**
 * 可见正文的完整性。段落文字由渲染器成形（夹具里成对的 `__` 会被配平，段尾多出一对），
 * 所以这里按出现次数计：两段各至多一份、续答段必有一份、带记号的正文块按序、每个块里完整片段
 * 文字恰好一次、跨块合计也不重复（跨块重放）、没有一块同时装着两段。
 * expectedOrder 给到时形状必须是它（两段同屏、重载后）；不给时（收尾后产品会把断点段折起来）只认
 * 「只有续答段」或「断点段 → 续答段」两种形状——两份保留片段加一份续答不在其内。
 */
function expectAnswerIntegrity(dom: { bodies: BodyCheckpoint[] }, label: string, expectedOrder?: readonly string[]): void {
  const segmentBodies = dom.bodies
    .map((body, index) => ({ index, text: body.blocks.join('\n') }))
    .filter((body) => body.text.includes(HEAD_TOKEN) || body.text.includes(TAIL_TOKEN));
  const tokensOf = (text: string) => [HEAD_TOKEN, TAIL_TOKEN].filter((token) => text.includes(token));
  const order = segmentBodies.flatMap((body) => tokensOf(body.text));
  const shapes: readonly (readonly string[])[] = expectedOrder ? [expectedOrder] : [[TAIL_TOKEN], [HEAD_TOKEN, TAIL_TOKEN]];
  const shapeText = shapes.map((shape) => shape.join(' → ')).join(' 或 ');
  expect(shapes, expectedOrder
    ? `${label}：可见正文应按顺序各一份（${shapeText}）`
    : `${label}：可见正文应按顺序、每段至多一份（${shapeText}）`).toContainEqual(order);
  for (const body of segmentBodies) {
    expect(tokensOf(body.text), `${label}：第 ${body.index + 1} 个正文块不应同时装着断点段和续答段（不拼缝）`).toHaveLength(1);
    expect(occurrences(body.text, body.text.includes(HEAD_TOKEN) ? HEAD_SEGMENT : TAIL_SEGMENT), `${label}：第 ${body.index + 1} 个正文块里完整片段文字应恰好一份`).toBe(1);
  }
  const totalOf = (token: string) => dom.bodies
    .reduce((sum, body) => sum + body.blocks.reduce((blockSum, block) => blockSum + occurrences(block, token), 0), 0);
  expect(totalOf(TAIL_TOKEN), `${label}：续答尾段在各正文块合计应恰好一次（跨块重放）`).toBe(1);
  expect(totalOf(HEAD_TOKEN), `${label}：断点段（保留片段）在各正文块合计至多一次（跨块重复显示）`).toBeLessThanOrEqual(1);
  for (const body of dom.bodies) {
    for (const block of body.blocks) {
      expect(occurrences(block, TAIL_TOKEN), `${label}：同一个正文块里续答尾段不应出现两次（同节点重放）`).toBeLessThanOrEqual(1);
      expect(occurrences(block, HEAD_TOKEN), `${label}：同一个正文块里断点段不应出现两次（同节点重复显示）`).toBeLessThanOrEqual(1);
    }
  }
}

/** 终态：信号收尽、处理态清空、裸协议标记不上屏、没有审批卡。 */
function expectSignalsCleared(dom: DomCheckpoint, label: string): void {
  expect(dom.statusLines, `${label}：状态行应收尽`).toBe(0);
  expect(dom.notes, `${label}：一次性续接说明不应残留`).toBe(0);
  expect(dom.stopButtons, `${label}：输入框为空时不应有停止按钮`).toBe(0);
  expect(dom.composerText.trim(), `${label}：输入框应为空`).toBe('');
  expect(dom.generatingMarkers, `${label}：不应仍在生成中`).toBe(0);
  expect(dom.rawMarkerHits, `${label}：裸协议标记不应上屏`).toBe(0);
  expect(dom.approvalCards, `${label}：不应出现审批卡`).toBe(0);
}

/** 落库行独立于界面比对：恰为 提问 → 断点段（带落库标记）→ 续答段，逐字、按序，id 互不相同。 */
function expectPersistedRows(rows: PersistedCheckpoint, label: string): void {
  expect(rows.rows.map((row) => row.content), `${label}：落库行应恰为 提问 → 断点段 → 续答段，逐字、按序`).toEqual(EXPECTED_PERSISTED_CONTENT);
  expect(new Set(rows.rows.map((row) => row.id)).size, `${label}：落库行 id 应互不相同`).toBe(rows.rows.length);
}

function expectSideEffects(effects: SideEffectCheckpoint): void {
  expect(effects.runPostsObserved, '提交次数应为 1').toBe(1);
  expect(effects.userPromptRows, '落库的用户提问应为 1 条').toBe(1);
  expect(effects.sessionStatus, '会话终态应为 completed').toBe('completed');
  expect(effects.additionalReplies, '两段之外不应再多出落库回复').toBe(0);
  const ledger = effects.executionLedger;
  expect(ledger.tablePresent, '执行账本 tool_execution_events 应带 execution_id / session_id 列').toBe(true);
  expect(ledger.sessionMessageRows, '同一连接应读得到本会话的落库行').toBeGreaterThanOrEqual(EXPECTED_PERSISTED_CONTENT.length);
  expect(ledger.sentinelDetected, '执行次数查询的正对照应数到哨兵行').toBe(1);
  expect(ledger.distinctExecutionIds, '本会话的工具执行（tool_execution_events 去重 execution_id）应为 0').toBe(0);
}
