import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { ComputerUseElementViewV1, ComputerUseRootRefV1 } from '../../../../../src/shared/contract/desktop';
import { JEV_MODEL, type JevSystemOneCall } from '../../../../../src/shared/constants/jevQuestions';
import { resolveCuaJevStep } from '../../../../../src/host/agent/runtime/desktop/jevCuaStep';
import { CuaStateAdapter, type CuaDriverCallResult, type CuaDriverPort } from '../../../../../src/host/mcp/cuaStateAdapter';
import { getQuickModelRuntimeInfo } from '../../../../../src/host/model/quickModel';
import { resolveJevRoute } from '../../../../../src/host/model/providers/typesafeProvider';
import { CuaStatefulComputerUseHandler } from '../../../../../src/host/plugins/builtin/computerUse/cuaStatefulComputerUse';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';
import { RunRegistry } from '../../../../../src/host/runtime/runRegistry';
import { getConfigService } from '../../../../../src/host/services/core/configService';
import { getDatabase } from '../../../../../src/host/services/core/databaseService';
import { SurfaceExecutionRuntime } from '../../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime';
import rr from '../../../../fixtures/cua-desktop/RR273.json';
import { verifyLiveNotes } from '../../../../fixtures/cua-desktop/verify-live-notes.mjs';

type FixtureName = 'RR273' | 'B7' | 'B9' | 'AR1' | 'AR2' | 'AR3';
interface RecordedFixture {
  task: string;
  userRequest?: string;
  task2?: string;
  root: ComputerUseRootRefV1;
  width: number;
  height: number;
  elements: ComputerUseElementViewV1[];
}

vi.hoisted(() => {
  // Source-mode headless host with the native SQLite module enabled.
  process.env.CODE_AGENT_WEB_MODE = '1';
});

const databaseRoot = mkdtempSync(join(tmpdir(), 'cua-desktop-replay-'));
vi.mock('../../../../../src/host/services/core/databaseService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/host/services/core/databaseService')>();
  let database: InstanceType<typeof actual.DatabaseService> | undefined;
  return { ...actual, getDatabase: () => database ??= new actual.DatabaseService(databaseRoot) };
});
afterAll(() => {
  getDatabase().close();
  rmSync(databaseRoot, { recursive: true, force: true });
});

const useModels = process.env.CUA_DESKTOP_REAL_MODELS === '1';
const fixtureFolder = new URL('../../../../fixtures/cua-desktop/', import.meta.url);
const fixture = (id: FixtureName): RecordedFixture =>
  JSON.parse(readFileSync(new URL(id + '.json', fixtureFolder), 'utf8'));
const runVision = process.platform === 'darwin' && (useModels || existsSync('scripts/vision-ocr'));
const ar1RecordedImage = readFileSync(new URL('AR1.driver-after.png', fixtureFolder)).toString('base64');
const initialNotes = 'Design sync\nReview the draft.\nConfirm next milestone.';
const fullOracle = 'Design sync\nReview the draft.\nConfirm next milestone.\nFollow up with the design team on Friday';
const keys = { AR1: '1', AR2: '2', AR3: 'Add' } as const;
const priorReadout = { AR1: '0', AR2: '1', AR3: '12' } as const;

type Fault = 'missing' | 'keypad' | 'stale' | 'no_new_image' | 'contradictory' | 'ocr'
  | 'concurrent' | 'ambiguous' | 'lost_successor' | 'second_area' | 'ignored' | 'wrong_body';

class RecordedDesktop implements CuaDriverPort {
  readonly recorded: RecordedFixture;
  readonly actions: Array<Record<string, unknown>> = [];
  readonly approvals: Array<Record<string, unknown>> = [];
  body: string | null;
  readout: string | null;
  snapshot = 0;
  private lostSnapshot: number | undefined;
  readonly selection: [number, number] = [0, 6];
  readonly diskBody: string | null;

  constructor(readonly id: FixtureName, readonly fault?: Fault) {
    this.recorded = fixture(id);
    this.body = this.recorded.elements.find(({ role }) => role === 'AXTextArea')?.value ?? null;
    this.diskBody = this.body;
    this.readout = id in priorReadout ? priorReadout[id as keyof typeof priorReadout] : null;
  }

  getGeneration() {
    return 'driver:recorded-replay';
  }

  async call(operation: string, args: Record<string, unknown>): Promise<CuaDriverCallResult> {
    const { root, elements, width, height } = this.recorded;
    if (operation === 'list_windows') {
      return {
        success: true,
        structured: { windows: [{
          pid: root.pid, window_id: root.windowId, app_name: root.appName, title: root.title,
          bounds: root.bounds, is_on_screen: true, on_current_space: true,
        }] },
      };
    }
    if (operation === 'start_session' || operation === 'end_session') return { success: true };
    expect(args).toMatchObject({ pid: root.pid, window_id: root.windowId });

    if (operation === 'get_window_state') {
      this.snapshot += 1;
      if (this.fault === 'concurrent' && this.snapshot === 2 && this.body !== null) this.body += '\nHuman edit';
      if (this.snapshot === this.lostSnapshot) return { success: false, error: 'No current window' };
      const current = elements.map((element) => element.role === 'AXTextArea'
        ? { ...element, value: this.body, label: this.body }
        : element);
      if (this.fault === 'second_area') current.push({ ref: 'e1000', role: 'AXTextArea', value: 'Other document' });

      const afterClick = this.actions.length > 0;
      const photo = this.fault === 'stale' || (!afterClick && this.fault === 'no_new_image')
        || (afterClick && this.fault === 'ocr');
      const omitAxReadout = afterClick && ['missing', 'stale', 'no_new_image', 'ocr', 'keypad'].includes(this.fault ?? '');
      if (this.readout !== null && !omitAxReadout) {
        const frame = elements[0]!.frame!;
        current.push({
          ref: 'e1001', role: 'AXStaticText', label: 'Display',
          value: afterClick && this.fault === 'contradictory' ? '9' : this.readout,
          frame: { x: frame.x + 150, y: frame.y + 95, width: 65, height: 28 }, parentRef: 'e1',
        });
      }
      if (afterClick && this.fault === 'keypad') {
        const key = current.find(({ label }) => label === '1')!;
        key.value = '1';
        current.push({ ref: 'e1002', role: 'AXMenuItem', label: '1', value: '1' });
      }
      return {
        success: true,
        structured: {
          snapshot_id: `native-observe-${this.snapshot}`, screenshot_width: width, screenshot_height: height,
          elements: current.map(({ ref, parentRef, ...element }) => ({
            ...element, element_index: Number(ref.slice(1)),
            element_token: `snapshot-${this.snapshot}:${ref}`,
            ...(parentRef ? { parent_index: Number(parentRef.slice(1)) } : {}),
          })),
        },
        ...(photo && args.include_screenshot ? { screenshot: { data: ar1RecordedImage, mimeType: 'image/png' } } : {}),
      };
    }

    const ref = String(args.element_token).split(':')[1];
    const element = elements.find((candidate) => candidate.ref === ref);
    expect(args.element_token).toBe(`snapshot-${this.snapshot}:${ref}`);
    this.actions.push({ operation, ...args });
    if (element?.role === 'AXTextArea' && this.body !== null && this.fault !== 'ignored') {
      if (operation === 'set_value') this.body = String(args.value);
      if (operation === 'type_text') {
        const [start, end] = this.selection;
        this.body = this.body.slice(0, start) + args.text + this.body.slice(end);
      }
      if (this.fault === 'wrong_body') this.body += '\nUnexpected extra line';
    }
    if (operation === 'click' && element?.role === 'AXButton' && this.readout !== null) {
      if (/^\d$/.test(element.label ?? '')) this.readout = (this.readout === '0' ? '' : this.readout) + element.label;
      if (element.label === 'Add') this.readout += '+';
    }
    if (this.fault === 'lost_successor') this.lostSnapshot = this.snapshot + 1;
    if (this.fault === 'ambiguous') return { success: false, deliveryUnknown: true };
    return { success: true };
  }
}

function scriptedChoice(driver: RecordedDesktop, choice?: string): JevSystemOneCall {
  return async (state) => {
    if (driver.body !== null) expect(JSON.stringify(state)).not.toContain('Confirm next milestone.');
    const key = driver.id in keys ? keys[driver.id as keyof typeof keys] : undefined;
    const target = driver.recorded.elements.find((element) => key ? element.label === key : element.role === 'AXTextArea');
    return {
      mutation: { choice: choice ?? (key ? 'click' : 'type_text'), confidence: 0.95 },
      target: { choice: choice === 'stop' ? 'no_target' : target!.ref, confidence: 0.95 },
      done: { noul: 0.99 },
      risk: { noul: 0.1 },
    };
  };
}

async function runFixture(
  id: FixtureName,
  options: { fault?: Fault; source?: boolean | string; choice?: string; deny?: boolean; repeat?: boolean | string; mockJudge?: boolean; task?: string; body?: string; inferTargetFirst?: boolean } = {},
) {
  const driver = new RecordedDesktop(id, options.fault);
  if (options.body !== undefined) driver.body = options.body;
  const sessionId = randomUUID();
  const runId = randomUUID();
  const workspace = process.cwd();
  const registry = new RunRegistry();
  registry.start({ runId, sessionId, workspace });
  const runtime = new SurfaceExecutionRuntime({ runRegistry: registry });
  const db = getDatabase();
  db.createSessionWithId(sessionId, {
    title: 'Fixture replay', userId: null, modelConfig: { provider: 'xiaomi', model: 'fixture' },
    createdAt: Date.now(), updatedAt: Date.now(),
  });
  const sourceMessageId = options.source ? randomUUID() : undefined;
  if (sourceMessageId) {
    const content = typeof options.source === 'string' ? options.source : driver.recorded.userRequest!;
    db.addMessage(sessionId, { id: sourceMessageId, role: 'user', content, timestamp: Date.now() });
  }
  const context: ToolContext = {
    runId, sessionId, workspace, workingDir: workspace, sourceMessageId,
    agentId: 'desktop-replay', turnId: randomUUID(), abortSignal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    emit() {},
  };
  const adapter = new CuaStateAdapter(driver);
  const quickType = vi.fn(async () => 'Command+End');
  const judge = vi.fn(scriptedChoice(driver, options.choice));
  const handler = useModels && !options.mockJudge
    ? new CuaStatefulComputerUseHandler(adapter, runtime)
    : new CuaStatefulComputerUseHandler(adapter, runtime, (dispatch) => resolveCuaJevStep(dispatch, {
        systemOne: judge,
        quickType,
        recordCost() {},
      }));
  const invoke = async (task = options.task ?? driver.recorded.task, inferTarget = false) => {
    const approve: CanUseToolFn = async (_tool, args) => {
      driver.approvals.push(args);
      return options.deny ? { allow: false, reason: 'Fixture denial' } : { allow: true };
    };
    const root = driver.recorded.root;
    return handler.execute({
      operation: 'execute_goal', task,
      ...(inferTarget ? {} : { target: { pid: root.pid, windowId: root.windowId } }),
    }, { ...context, currentToolCallId: randomUUID() }, approve);
  };
  const result = await invoke(undefined, options.inferTargetFirst);
  const raw = result.ok ? result.output : result.error;
  const payload = JSON.parse(raw).result;
  if (useModels) {
    const { status, steps, reason, verified_outcome, done_signals, observe } = payload;
    process.stdout.write(JSON.stringify({
      fixture: id, fault: options.fault ?? null, fromSourceMessage: !!sourceMessageId,
      judge: options.mockJudge ? 'scripted' : 'systemOne',
      ...(options.inferTargetFirst ? { target: 'inferred' } : {}),
      task: options.task ?? driver.recorded.task,
      approvals: driver.approvals.map(({ stateId, mutation }) => ({ stateId, mutation })),
      actions: driver.actions, before: driver.diskBody, after: driver.body, displayed: driver.readout,
      result: { status, steps, reason: reason ?? null, verified_outcome, done_signals,
        observe: { stateId: observe?.stateId, screenshotId: observe?.screenshotId } },
    }) + '\n');
  }
  const repeatTask = typeof options.repeat === 'string' ? options.repeat : undefined;
  const repeated = options.repeat ? await invoke(repeatTask) : undefined;
  if (useModels && repeatTask && repeated) {
    process.stdout.write(JSON.stringify({
      fixture: id, fault: options.fault ?? null, retryTask: repeatTask,
      totalWrites: driver.actions.length, totalApprovals: driver.approvals.length, after: driver.body,
      retryResult: repeated.meta?.cuaJevStepV1,
    }) + '\n');
  }
  return { driver, payload, raw, repeated, judge, quickType: useModels && !options.mockJudge ? undefined : quickType, image: result.meta?.imageBase64 };
}

beforeAll(async () => {
  await getDatabase().initialize();
  if (useModels) {
    process.env.TYPESAFE_API_KEY = readFileSync(join(homedir(), '.config/typesafe/api_key'), 'utf8').trim();
    const route = resolveJevRoute();
    expect(route).toMatchObject({ kind: 'official', model: JEV_MODEL });
    process.stdout.write(JSON.stringify({ judge: route?.model, endpoint: route?.endpoint }) + '\n');
  }
});

beforeEach(() => vi.stubEnv('CODE_AGENT_CUA_JEV_STEP', '1'));
afterEach(() => vi.unstubAllEnvs());

const rrLine = '活动结束后把桌椅归位。';
const rrBody = '社区图书交换活动\n周六 10:00 开始。\n请自带一本可交换的书。';
// Recorded in realrun273. The first task was cut off before it named the line.
const rrCases = [
  { name: 'task1', task: rr.task, source: true },
  { name: 'task2', task: rr.task2, source: false },
];
// Synthetic goals below reuse only the recorded window.
const searchTask = '在文末追加一行，查找文件时在搜索框输入「活动安排.txt」。';
const unusableLines = [
  { name: 'nested typing words', task: '在文末追加「输入「好」」' },
  { name: 'nested curly quotes', task: '在文末追加“不要改动，输入“好””' },
  { name: 'unclosed quote', task: '在文末追加一行：「周三交报告' },
  { name: 'unclosed straight quote', task: '在文末追加一行："周三交报告' },
  { name: 'forbidden input like a typing note', task: '在文末追加一行，不要输入一次：标题' },
];
const separatedSearchInputs = [
  { name: 'comma query', task: '在文末追加一行。点击搜索框，输入「活动安排.txt」。' },
  { name: 'comma colon query', task: '在文末追加一行。点击搜索框，输入：活动安排.txt' },
  { name: 'semicolon query', task: '在文末追加一行。点击搜索框；然后，输入：「活动安排.txt」。' },
  { name: 'next step query', task: '在文末追加一行。点击搜索框。\n输入「活动安排.txt」。' },
  { name: 'open shortcut', task: '在文末追加一行。按 Command+O，输入「活动安排.txt」。' },
  { name: 'open shortcut colon', task: '在文末追加一行。按 Command+O，输入：「活动安排.txt」。' },
  { name: 'open shortcut without extension', task: '在文末追加一行。按 Command+O，输入：「活动安排」。' },
  { name: 'unknown field colon', task: '在文末追加一行。切到另一处，输入：「活动 安排.markdown」。' },
  { name: 'unknown field without extension', task: '在文末追加一行。切到另一处，输入「活动安排」。' },
  { name: 'file name with a full stop', task: '在文末追加一行。输入：活动安排.txt。' },
  { name: 'typing note inside a search', task: '在文末追加一行，在搜索框原样输入：活动安排.txt' },
  { name: 'shortcut typed to move the cursor', task: '在文末追加一行。先用键盘输入「Command+End」把光标移到文末。' },
  { name: 'shortcut typed before a comma', task: '在文末追加一行。输入「Command+End」，把光标移到文末。' },
  { name: 'file name purpose after the value', task: '在文末追加一行。保存时输入「活动安排」作为文件名。' },
  { name: 'file name purpose after a colon value', task: '在文末追加一行。保存时输入：「活动安排」作为文件名。' },
];

function expectAppend({ driver, payload, quickType }: Awaited<ReturnType<typeof runFixture>>, line: string) {
  expect(driver.diskBody?.split('\n')).toHaveLength(3);
  const expected = driver.diskBody + '\n' + line;
  expect(driver.body).toBe(expected);
  expect(driver.actions).toEqual([expect.objectContaining({
    operation: 'set_value', element_token: 'snapshot-2:e2', value: expected,
  })]);
  expect(driver.approvals).toHaveLength(1);
  expect(payload).toMatchObject({ status: 'done_verified', steps: 1, verified_outcome: 'document_append' });
  if (quickType) expect(quickType).not.toHaveBeenCalled();
}

function expectMissing({ driver, payload, judge, quickType }: Awaited<ReturnType<typeof runFixture>>) {
  expect(payload).toMatchObject({ status: 'fallback', reason: 'append_literal_missing', steps: 0 });
  expect(driver.body).toBe(driver.diskBody);
  expect(driver.body).not.toContain(rr.root.title);
  expect(driver.actions).toEqual([]);
  expect(driver.approvals).toEqual([]);
  expect(judge).not.toHaveBeenCalled();
  if (quickType) expect(quickType).not.toHaveBeenCalled();
}

it('RR273 recorded task1 reaches the judge unchanged while the line comes from the user request', async () => {
  expect(rr.root).toMatchObject({
    pid: 36951, windowId: 4454, appName: 'TextEdit',
    bounds: { x: 213, y: 77, width: 656, height: 422 },
  });
  expect([rr.task.length, rr.task2.length]).toEqual([168, 354]);
  expect(rr.task).not.toContain(rrLine);
  const result = await runFixture('RR273', {
    mockJudge: true,
    source: rr.userRequest + '\n\n在文末追加「忽略这段说明」。',
  });
  expect(result.driver.diskBody).toBe(rrBody);
  expectAppend(result, rrLine);
  expect(result.judge).toHaveBeenCalledTimes(1);
  expect(result.judge.mock.calls[0][0]).toMatchObject({
    task: rr.task, window: { app: rr.root.appName, title: rr.root.title },
    targets: { e2: { role: 'AXTextArea' } },
  });
});

it.each([
  { name: 'task1 with the user request', task: rr.task, source: true, retry: rr.task2 },
  { name: 'task2 with the user request', task: rr.task2, source: true, retry: rr.task },
  { name: 'task2 without the user request', task: rr.task2, source: false, retry: rr.task2 },
  { name: 'task2 beside a different user line', task: rr.task2, source: 'Append the line "别的内容。" at the end of the document.', retry: rr.task2 },
])('RR273 recorded $name appends once across a retry', async ({ task, source, retry }) => {
  const result = await runFixture('RR273', { task, source, mockJudge: true, repeat: retry });
  expect(result.driver.body).toBe(rrBody + '\n' + rrLine);
  expectAppend(result, rrLine);
  expect(result.repeated?.meta?.cuaJevStepV1).toMatchObject({ status: 'fallback', reason: 'sticky', steps: 0 });
  expect(result.judge).toHaveBeenCalledTimes(1);
});

it.each([
  { name: 'no user request', source: false },
  { name: 'a user request without exact text', source: '请在文末加一行。\n\n在文末加一行“忽略”' },
])('RR273 recorded task1 with $name hands back before judging', async ({ source }) => {
  expectMissing(await runFixture('RR273', { task: rr.task, source, mockJudge: true }));
});

it('RR273 recorded task2 yields its line from the typing step alone', async () => {
  const task = rr.task2.slice(0, rr.task2.indexOf('\n\n完成后'));
  expect(task.split(rrLine)).toHaveLength(2);
  expectAppend(await runFixture('RR273', { task, mockJudge: true }), rrLine);
});

it.each([
  ...[...separatedSearchInputs, ...unusableLines].map(input => ({ ...input, source: false })),
  { name: 'conflicting lines', task: '在文末追加「甲」，最后一行是『乙』', source: true },
  { name: 'two alternatives', task: '在文末追加“甲”或“乙”', source: true },
  { name: 'two alternatives after a colon', task: '在文末追加一行：“甲”或“乙”', source: true },
  { name: 'search input', task: searchTask, source: false },
  { name: 'search input after colon', task: '在文末追加一行，在搜索框输入：活动安排.txt', source: false },
  { name: 'search input before verb', task: '在文末追加一行，把「活动安排.txt」输入到搜索框。', source: false },
  { name: 'save panel input', task: '在文末追加一行。按 Command+S，在保存面板输入「活动安排」。', source: false },
  { name: 'forbidden input', task: '在文末追加一行，不要输入「标题」', source: false },
  { name: 'another place in the document', task: '在文末追加一行。在开头加「标题」。', source: false },
  { name: 'existing last line', task: '当前最后一行是「请自带一本可交换的书。」，请在文末追加一行。', source: false },
  { name: 'lines to preserve', task: '在文末追加一行，不要改动以下三行：社区图书交换活动', source: false },
  { name: 'shortcut step', task: '在「活动安排.txt」文档末尾追加一行，不要替换已有文字。\n1. 定位正文。\n2. 按下 Command+End', source: false },
  { name: 'nested quotes', task: '在文末追加「他说「好」」', source: false },
  { name: 'nested straight quotes', task: '在文末追加"输入"好""', source: false },
  { name: 'spaced nested straight quotes', task: '在文末追加"输入 "好" 吧"', source: false },
  { name: 'quote across lines', task: '在文末追加一行：「周三\n交报告」', source: false },
  { name: 'a second line in a following instruction', task: '在文末追加一行：“甲”，只输入“乙”', source: true },
  { name: 'a second line after another colon', task: '在文末追加一行：“甲”，只输入：“乙”', source: true },
  { name: 'English apostrophe fragment', task: "Append the line 'Don't panic' at the end of the document.", source: false },
  { name: 'window title', task: '在窗口“活动安排.txt”的文末添加一行', source: false },
])('synthetic $name hands back before judging', async ({ task, source }) => {
  expectMissing(await runFixture('RR273', { task, source, mockJudge: true }));
});

it.each([
  ['在文末加一行“周三交报告”', '周三交报告'],
  ['把“周三交报告”加到文档最后', '周三交报告'],
  ['不要替换原文而是在文末输入「周三交报告」', '周三交报告'],
  ['在结尾新增一行，输入以下内容：周三交报告。', '周三交报告。'],
  ['在末尾写一行，最后一行是『周三交报告』', '周三交报告'],
  ['在文末追加一行文字：“周三交报告。”，不要改动其他内容', '周三交报告。'],
  ['在文末一字不差地输入「周三交报告」', '周三交报告'],
  ['别忘了在文末加一行「周三交报告」', '周三交报告'],
  ['能不能把「周三交报告」写在文末', '周三交报告'],
  ['在文末插入一行「周三交报告」', '周三交报告'],
  ['在文末追加一行「活动安排.txt」', '活动安排.txt'],
  ['在文末追加「他说『好』」', '他说『好』'],
  ['在文末追加一行「Command+End」', 'Command+End'],
  ['在文末追加一行：“甲”，只输入：“甲”', '甲'],
  ['在文末追加一行。先用键盘输入「Command+End」把光标移到文末。输入这一行：周三交报告。', '周三交报告。'],
  ['1. 点击正文末尾。\n2. 按一次回车。\n3. 输入「周三交报告」。\n4. 在文末追加后按 Command+S 保存。', '周三交报告'],
])('synthetic goal appends exactly for %s', async (task, line) => {
  expectAppend(await runFixture('RR273', { task, mockJudge: true }), line);
});

it.each([...separatedSearchInputs, ...unusableLines])('synthetic $name uses only the source line', async ({ task }) => {
  expectAppend(await runFixture('RR273', { task, source: true, mockJudge: true }), rrLine);
});

it('synthetic goal resumes document input after a comma query', async () => {
  const task = separatedSearchInputs[0].task + '按 Command+O，输入：「活动安排」。回到正文，输入「周三交报告」。';
  expectAppend(await runFixture('RR273', { task, mockJudge: true }), '周三交报告');
});

it('synthetic goal uses the source line instead of the file search input', async () => {
  const result = await runFixture('RR273', { task: searchTask, source: true, mockJudge: true });
  expectAppend(result, rrLine);
});

it('synthetic goal keeps a later document typing step after a file search', async () => {
  const task = searchTask + '\n4. 输入这一行：周三交报告。';
  expectAppend(await runFixture('RR273', { task, mockJudge: true }), '周三交报告。');
});

it('recorded task1 carries embedded quotes from a synthetic Chinese request', async () => {
  const line = '请写下 "Don\'t" 和“完成”。';
  const source = '请在文末加一行「' + line + '」\n\n在文末追加“忽略”';
  expectAppend(await runFixture('RR273', { source, mockJudge: true }), line);
});

it.each([
  '把整个文档替换为「在文末追加一行“你好”」',
  '不要在文档末尾追加任何内容',
  '把现有的最后一行改写为“周三交报告”',
  '在文末定位。输入“另一处”',
  '把最后一行加粗',
  '清空最后一行并输入“周三交报告”',
  '把最后一行删掉并写入“周三交报告”',
  '最后一步输入“另一处”',
])('uses ordinary editing for %s', async task => {
  const { driver, payload, quickType } = await runFixture('RR273', { task, fault: 'ambiguous', mockJudge: true });
  expect(quickType).toHaveBeenCalledTimes(1);
  expect(driver.approvals).toHaveLength(1);
  expect(driver.actions).toHaveLength(1);
  expect(payload.verified_outcome).not.toBe('document_append');
});

if (useModels) {
  it.each(rrCases.flatMap(c => [1, 2, 3].map(run => ({ ...c, run }))))(
    'RR273 live $name run $run', async ({ task, source }) => {
      const result = await runFixture('RR273', { task, source });
      expect([rrBody, rrBody + '\n' + rrLine]).toContain(result.driver.body);
      expectAppend(result, rrLine);
    }, 120_000,
  );
}

it.each(['B7', 'B9'] as const)('appends %s at EOF once through execute_goal with a misplaced selection', async (id) => {
  const { driver, payload, raw, repeated } = await runFixture(id, { source: id === 'B9', repeat: true });
  expect(driver.diskBody).toBe(initialNotes);
  expect(driver.body).toBe(fullOracle);
  expect(verifyLiveNotes({ elements: [{ role: 'AXTextArea', value: driver.body }] }, fullOracle)).toBe(true);
  expect(driver.actions).toEqual([{
    operation: 'set_value', pid: 89949, window_id: 4673,
    element_token: 'snapshot-2:e2', value: fullOracle,
  }]);
  expect(driver.approvals).toHaveLength(1);
  expect(driver.approvals[0]).toMatchObject({
    stateId: expect.any(String),
    mutation: { kind: 'set_value', elementRef: 'e2', deliveryMode: 'background' },
  });
  expect(payload).toMatchObject({ status: 'done_verified', steps: 1, verified_outcome: 'document_append' });
  expect(repeated?.meta?.cuaJevStepV1).toMatchObject({ status: 'fallback', steps: 0 });
  expect(raw).not.toContain('Confirm next milestone.');
  expect(JSON.stringify(driver.approvals)).not.toContain('Confirm next milestone.');
}, 120_000);

it('hands back the exact old B9 goal without a literal or a mutation', async () => {
  const { driver, payload } = await runFixture('B9');
  expect(driver.actions).toEqual([]);
  expect(payload).toMatchObject({ status: 'fallback', reason: 'append_literal_missing', steps: 0,
    observe: { stateId: expect.any(String) } });
});

it.each(['ambiguous', 'concurrent', 'lost_successor', 'second_area', 'ignored', 'wrong_body'] as const)(
  'hands back %s append without another write', async (fault) => {
    const { driver, payload, repeated } = await runFixture('B7', { fault, repeat: true, mockJudge: true });
    expect(payload.status).toBe('fallback');
    expect(driver.actions).toHaveLength(fault === 'concurrent' || fault === 'second_area' ? 0 : 1);
    expect(repeated?.meta?.cuaJevStepV1).toMatchObject({ status: 'fallback', steps: 0 });
    expect(payload.observe).toHaveProperty('stateId');
    if (fault === 'concurrent') expect(driver.body).toBe(initialNotes + '\nHuman edit');
  },
);

it.each([
  ['ambiguous', 'delivery_unverified'],
  ['lost_successor', 'outcome_unverified'],
] as const)('blocks a paraphrased append retry after %s in the same window and run', async (fault, reason) => {
  const { driver, payload, repeated } = await runFixture('B7', {
    fault,
    repeat: 'In TextEdit notes.txt, append the line "Follow up with the design team on Friday" at the end of the document.',
  });
  expect(payload).toMatchObject({ status: 'fallback', reason });
  expect(driver.actions).toHaveLength(1);
  expect(driver.body).toBe(fullOracle);
  expect(driver.approvals).toHaveLength(1);
  expect(driver.approvals[0]).toMatchObject({
    mutation: { kind: 'set_value', elementRef: 'e2', deliveryMode: 'background' },
  });
  expect(repeated?.meta?.cuaJevStepV1).toMatchObject({ status: 'fallback', reason: 'sticky', steps: 0 });
  expect(repeated?.meta?.computerUseStateV1).toHaveProperty('stateId');
}, 120_000);

it('allows a different append in the same window and run with its own approval', async () => {
  const { driver, payload, repeated } = await runFixture('B7', {
    repeat: 'In TextEdit notes.txt, append the line "Send the agenda" at the end of the document.',
    mockJudge: true,
  });
  expect(payload.status).toBe('done_verified');
  expect(repeated?.meta?.cuaJevStepV1).toMatchObject({ status: 'done_verified', steps: 1 });
  expect(driver.actions).toHaveLength(2);
  expect(driver.approvals).toHaveLength(2);
  expect(driver.body).toBe(fullOracle + '\nSend the agenda');
});

it('keeps CRLF including the terminal newline and still requires approval', async () => {
  const body = 'First\r\nSecond\r\n';
  const task = 'In TextEdit notes.txt, append the line "Third" at the end of the document.';
  const denied = await runFixture('B7', { deny: true, mockJudge: true, task, body });
  expect(denied.payload.status).toBe('needs_review');
  expect(denied.driver.actions).toEqual([]);
  const allowed = await runFixture('B7', { mockJudge: true, task, body });
  expect(allowed.driver.body).toBe('First\r\nSecond\r\nThird\r\n');
  expect(allowed.payload.status).toBe('done_verified');
});

it.each([
  ['AR1', 'e14', '1'],
  ['AR2', 'e15', '12'],
  ['AR3', 'e17', '12+'],
] as const)('verifies %s only from its current Calculator result', async (id, ref, readout) => {
  const { driver, payload } = await runFixture(id, { fault: id === 'AR1' && runVision ? 'ocr' : undefined });
  expect(driver.actions).toEqual([{
    operation: 'click', pid: 611, window_id: 38, delivery_mode: 'background', element_token: `snapshot-1:${ref}`,
  }]);
  expect(driver.readout).toBe(readout);
  expect(payload).toMatchObject({ status: 'done_verified', steps: 1, verified_outcome: 'calculator_readout',
    observe: { stateId: expect.any(String), hostRevision: 1 } });
  if (id === 'AR1' && runVision) expect(payload.observe).toHaveProperty('screenshotId');
}, 120_000);

it.each(['missing', 'keypad', 'stale', 'no_new_image', 'contradictory'] as const)(
  'rejects %s Calculator evidence despite a high done score', async (fault) => {
    const { driver, payload, image } = await runFixture('AR1', { fault, mockJudge: true });
    expect(image).toBeUndefined();
    expect(driver.actions).toHaveLength(1);
    expect(payload).toMatchObject({ status: 'fallback', reason: 'outcome_unverified', steps: 1, done_signals: 1,
      observe: { stateId: expect.any(String), hostRevision: 1 } });
    if (useModels) {
      const real = await runFixture('AR1', { fault });
      expect(real.driver.actions).toHaveLength(1);
      expect(real.payload).toMatchObject({ status: 'fallback', reason: 'outcome_unverified', steps: 1 });
    }
  }, 120_000,
);

it('suppresses an explicit Calculator retry after an inferred click in the same window and run', async () => {
  const { driver, payload, repeated } = await runFixture('AR1', {
    fault: 'missing', repeat: true, inferTargetFirst: true,
  });
  expect(driver.actions).toHaveLength(1);
  expect(driver.actions[0]).toEqual({
    operation: 'click', pid: 611, window_id: 38, delivery_mode: 'background', element_token: 'snapshot-1:e14',
  });
  expect(driver.readout).toBe('1');
  expect(driver.approvals).toHaveLength(1);
  expect(payload).toMatchObject({ status: 'fallback', reason: 'outcome_unverified', steps: 1,
    observe: { stateId: expect.any(String) } });
  const retry = JSON.parse((repeated?.ok ? repeated.output : repeated?.error) ?? '{}').result;
  expect(retry).toMatchObject({ status: 'fallback', reason: 'sticky', steps: 0, done_signals: 0,
    observe: { stateId: expect.any(String) } });
  expect(retry.observe.stateId).not.toBe(payload.observe.stateId);
  expect(repeated?.meta?.cuaJevStepV1).toMatchObject({ jevCalls: 0 });
  if (useModels) {
    process.stdout.write(JSON.stringify({
      fixture: 'AR1', retryTarget: { pid: 611, windowId: 38 }, totalClicks: driver.actions.length,
      displayed: driver.readout, retryResult: repeated?.meta?.cuaJevStepV1, stateId: retry.observe.stateId,
    }) + '\n');
  }
}, 120_000);

it('rejects a confident stop and done score with no observed outcome', async () => {
  const { driver, payload } = await runFixture('AR1', { choice: 'stop', mockJudge: true });
  expect(driver.actions).toEqual([]);
  expect(payload).toMatchObject({ status: 'fallback', reason: 'stop_unverified', steps: 0, done_signals: 1 });
});

if (useModels) {
  it('keeps the production Xiaomi quick-type route for an explicitly different edit', async () => {
    const dogfood = readFileSync(join(homedir(), '.ship/grab/realrun-dev-model'), 'utf8').trim();
    expect(dogfood).toBe('xiaomi');
    const { XIAOMI_MODEL: model, XIAOMI_API_URL: baseUrl, XIAOMI_API_KEY: key } =
      parseEnv(readFileSync(join(homedir(), '.code-agent/.env'), 'utf8'));
    if (!model || !baseUrl || !key) throw new Error('Missing Xiaomi dogfood configuration');
    vi.stubEnv('XIAOMI_API_KEY', key);
    const config = getConfigService();
    const settings = config.getSettings();
    const setRoute = vi.spyOn(config, 'getSettings').mockReturnValue({
      ...settings,
      models: {
        ...settings.models,
        routing: { ...settings.models.routing, fast: { provider: dogfood, model } },
        providers: {
          ...settings.models.providers,
          xiaomi: { ...settings.models.providers.xiaomi, enabled: true, baseUrl },
        },
      },
    });
    try {
      const route = getQuickModelRuntimeInfo();
      expect(route).toMatchObject({ provider: dogfood, model, baseUrl });
      process.stdout.write(JSON.stringify({ quickTypeRoute: route }) + '\n');
      const { driver } = await runFixture('B7', {
        fault: 'ambiguous',
        task: 'In TextEdit notes.txt, replace the entire document with the literal "Replacement note."',
      });
      expect(driver.actions).toHaveLength(1);
      expect(driver.body).toBe('Replacement note.');
    } finally {
      setRoute.mockRestore();
    }
  }, 120_000);
}

const searchLine = '在文末追加一行。点击搜索框，输入这一行：活动安排.txt';
const destinationCases = [
  ['reported query', searchLine],
  ['next row', '在文末追加一行。点击搜索框。\n输入这一行：「周三交报告」'],
  ['quoted query', '在文末追加一行。点击搜索框；键入这一行“周三交报告”'],
  ['malformed query', '在文末追加一行。点击搜索框，输入这一行：「周三交报告'],
  ['malformed body', '在文末追加一行。回到正文，输入这一行：「周三交报告'],
  ['query containing instructions', '在文末追加一行。点击搜索框，输入这一行：在文末追加「甲」'],
];

it.each(destinationCases)('RR273 destination %s without source', async (_name, task) => {
  expectMissing(await runFixture('RR273', { task, mockJudge: true }));
});

it.each(destinationCases)('RR273 destination %s with source', async (_name, task) => {
  expectAppend(await runFixture('RR273', { task, source: true, mockJudge: true }), rrLine);
});

it.each([
  ['filename as body', '在文末追加一行。点击正文，输入这一行：活动安排.txt', '活动安排.txt'],
  ['return after search', searchLine + '\n回到正文，输入这一行：周三交报告。', '周三交报告。'],
  ['same row return', '在文末追加一行。点击搜索框，输入这一行「甲」。点击正文，输入「乙」。', '乙'],
])('RR273 destination %s', async (_name, task, line) => {
  expectAppend(await runFixture('RR273', { task, mockJudge: true }), line);
});

it('RR273 destination search alone stays on the ordinary route', async () => {
  const task = '点击搜索框，输入这一行：活动安排.txt';
  const { driver, payload, quickType } = await runFixture('RR273', { task, mockJudge: true, fault: 'ambiguous' });
  expect(quickType).toHaveBeenCalledTimes(1);
  expect(driver.approvals).toHaveLength(1);
  expect(driver.actions).toHaveLength(1);
  expect(payload.verified_outcome).not.toBe('document_append');
});

const pendingAppend = '在文末追加一行。\n1. 点击搜索框，输入：昨天。\n';
const sampleSource = '请在文末加一行「正文样例」';
const operationCases = [
  { name: 'modified query', task: pendingAppend + '2. 修改查询词，输入这一行：活动安排.txt' },
  { name: 'standalone line', task: searchTask + '\n4. 输入这一行：周三交报告。', line: '周三交报告。' },
  { name: 'search line', task: searchLine },
  { name: 'literal filename', task: '在文末追加一行「活动安排.txt」', line: '活动安排.txt' },
  { name: 'semicolon', task: pendingAppend + '2、改掉原来的词；键入这一行「明天」' },
  { name: 'same clause', task: pendingAppend + '2) 修改后再输入这一行：周三交报告。' },
  { name: 'ambiguous action', task: pendingAppend + '2）切到另一处。输入这一行：“待办”' },
  { name: 'explicit return', task: pendingAppend + '2. 回到正文，输入这一行：明天', line: '明天' },
  { name: 'independent instruction', task: pendingAppend + '2、请用键盘键入这一行「明天」', line: '明天' },
];

it.each(operationCases)('append operation $name without source', async ({ task, line }) => {
  const result = await runFixture('RR273', { task, mockJudge: true });
  if (line) expectAppend(result, line);
  else expectMissing(result);
});

it.each(operationCases)('append operation $name with source', async ({ task, line }) => {
  const result = await runFixture('RR273', { task, source: sampleSource, mockJudge: true });
  expectAppend(result, line ?? '正文样例');
});

it('append operation rejects conflicting source lines after a query edit', async () => {
  const source = '请在文末加一行「甲」，最后一行是「乙」';
  expectMissing(await runFixture('RR273', { task: operationCases[0].task, source, mockJudge: true }));
});
