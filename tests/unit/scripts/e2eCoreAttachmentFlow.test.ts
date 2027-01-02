import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { executeExcelAutomate } from '../../../src/host/tools/modules/excel/excelAutomate';
import { writeSalesXlsx } from '../../../scripts/e2e-core/fixtures';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

const { openFolderSessionMock, sendMessageMock } = vi.hoisted(() => ({
  openFolderSessionMock: vi.fn<(env: AttemptEnv, title: string) => Promise<string>>(async () => 'session-f10'),
  sendMessageMock: vi.fn<(page: AttemptEnv['page'], text: string) => Promise<void>>(async () => undefined),
}));

vi.mock('../../../scripts/e2e-core/ui', () => ({
  approveCard: vi.fn(async () => '允许一次'),
  driveTurn: vi.fn(async () => undefined),
  openFolderSession: openFolderSessionMock,
  sendMessage: sendMessageMock,
  settleBackground: vi.fn(async () => undefined),
  sleep: vi.fn(async () => undefined),
}));

import { f10 } from '../../../scripts/e2e-core/attachmentFlow';

const WORKSPACE = '/tmp/f10-workspace';
const SALES_PATH = `${WORKSPACE}/q1-sales.xlsx`;

type MessageRow = { session_id: string; role: string; content: string; timestamp?: number; metadata?: string; tool_calls?: string; tool_results?: unknown; is_meta?: number };
type ToolEventRow = Record<string, unknown> & { session_id: string; tool_name: string; phase: string; status?: string | null };

function createStepEnv(
  messages: MessageRow[],
  toolEvents: ToolEventRow[] = [],
  extra: { sessions?: Array<Record<string, unknown>>; permissionDecisions?: Array<Record<string, unknown>> } = {},
): AttemptEnv {
  return {
    page: {} as AttemptEnv['page'],
    server: { workspace: WORKSPACE } as AttemptEnv['server'],
    sessionIds: ['session-f10'],
    startedAtMs: 0,
    sseFile: 'test.sse',
    scratch: {},
    note: vi.fn(),
    readDb: vi.fn(async () => ({
      file: 'db-1.json',
      data: {
        sessions: extra.sessions ?? [{ id: 'session-f10' }],
        messages,
        toolEvents,
        pendingApprovals: [],
        permissionDecisions: extra.permissionDecisions ?? [],
        cronJobs: [],
        cronExecutions: [],
      },
    })),
  };
}

/** 一次成功的工具调用 = begin（带 params_json）+ complete/success，和 ToolExecutionEventRepository 落库形状一致。 */
function toolCall(executionId: string, tool: string, params: Record<string, unknown>, sessionId = 'session-f10', status = 'success'): ToolEventRow[] {
  return [
    { execution_id: executionId, session_id: sessionId, tool_name: tool, phase: 'begin', status: null, params_json: JSON.stringify(params), tool_call_id: `call-${executionId}` },
    { execution_id: executionId, session_id: sessionId, tool_name: tool, phase: 'complete', status, params_json: null, tool_call_id: null },
  ];
}

const READ_SALES = toolCall('exec-read', 'ExcelAutomate', { action: 'read', file_path: SALES_PATH });
const FULL_REPLY = '看完了 q1-sales.xlsx：卖得最好的是华东区 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。';
const WAN_REPLY = '最好的是华东 3 月，15 万元。\n各区域一季度合计：\n- 华东：40.5 万元\n- 华北：31 万元\n- 华南：23.4 万元';
const TABLE_REPLY = [
  '峰值：华东区 3 月，¥150,000。',
  '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
  '| --- | --- | --- | --- | --- |',
  '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
  '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
  '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
].join('\n');
// 模型写出来再跑的读表脚本。读表证据只认这次会话里记下来的脚本内容（Write / Edit 的工具事件），命令行上点名的文件名只是个参数
const READ_SCRIPT = 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))';

const user = (content: string): MessageRow => ({ session_id: 'session-f10', role: 'user', content });
const assistant = (content: string, sessionId = 'session-f10'): MessageRow => ({ session_id: sessionId, role: 'assistant', content });
const PROMPT = user('帮我看一下 q1-sales.xlsx，哪个区域哪个月卖得最好，再告诉我各区域一季度的合计');

// 真正写出本题工作簿，重放持久层看到的工具文本。只执行本测试内固定的本地命令，
// 旧快照里的跨平台脚本、包管理器和故障注入命令一律不交给 shell。
const EXTRACT = 'unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml';
const LIST = 'ls q1-sales.xlsx';
const PY_ROWS = `import zipfile, xml.etree.ElementTree as ET
sheet = ET.fromstring(zipfile.ZipFile("q1-sales.xlsx").read("xl/worksheets/sheet1.xml"))
rows = [[int(v.text) for v in row.findall(".//{*}v") if v.text.isdigit()] for row in sheet.findall(".//{*}row")][1:]`;
const python = (code: string) => `python3 -I - <<'PY'\n${PY_ROWS}\n${code}\nPY`;
const PY_TABLE = python('for row in rows: print(*row)');
const PY_TOTALS = python('print(*map(sum, rows), max(map(max, rows)))');
let temp: string;
let xml: string;
let table: string;
let excel: string;

function capture(command: string, cwd = temp, home = temp) {
  const start = new Date().getTime();
  const r = spawnSync('bash', ['--noprofile', '--norc', '-c', command], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, TMPDIR: temp, LC_ALL: 'C' },
  });
  if (r.error) throw r.error;
  return { start, end: new Date().getTime(), cwd, status: r.status, stdout: r.stdout, stderr: r.stderr,
    output: r.stdout + (r.stderr ? `\n[stderr]: ${r.stderr}` : '') };
}

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'f10-sales-'));
  const file = writeSalesXlsx({ workspace: temp } as AttemptEnv['server']);
  copyFileSync(file, join(temp, 'copy.xlsx'));
  writeFileSync(join(temp, 'other.xml'), capture(EXTRACT.replace('q1-sales', 'copy')).stdout);
  const result = await executeExcelAutomate(
    { action: 'read', file_path: file },
    { workingDir: temp, abortSignal: new AbortController().signal, logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } } as never,
    async (_tool, args) => args.file_path === file && args.action === 'read' ? { allow: true } : { allow: false, reason: 'fixture only' },
  );
  if (!result.ok) throw new Error(result.error);
  excel = result.output;
  xml = capture(EXTRACT).stdout;
  table = capture(PY_TABLE).stdout;
  expect(xml).toContain('<v>150000</v>');
  expect(table.trim()).toBe('120000 135000 150000\n98000 110000 102000\n70000 76000 88000');
  expect(excel).toContain('| 2 | 华东 | 120000 | 135000 | 150000 |');
});

afterAll(() => { if (temp) rmSync(temp, { recursive: true, force: true }); });

function resultRow(begin: ToolEventRow, output: string, overrides: Record<string, unknown> = {}, cwd = WORKSPACE): MessageRow {
  const body = begin.tool_name === 'Bash' ? `[cwd: ${cwd}]\n${output}` : output;
  return { session_id: begin.session_id, role: 'tool', content: '', timestamp: Number(begin.recorded_at ?? 20) + 1,
    tool_results: JSON.stringify([{ toolCallId: begin.tool_call_id, success: true, output: body, ...overrides }]) };
}

// 复合命令的临时文件需要对照工具开始和完成的实际时间。测试轮询用的 Date.now 是快钟。
function capturedResult(events: ToolEventRow[], run: ReturnType<typeof capture>): MessageRow {
  events[0].recorded_at = run.start;
  events[1].recorded_at = run.end;
  return { ...resultRow(events[0], run.output, {}, run.cwd), timestamp: run.end };
}

// 旧路径用例也附上数据，读错文件即使返回完全相同的数值也必须拒绝。
// 只给最后一个读取调用附结果，写脚本的事件本身没有销售数据。
function createReadEnv(messages: MessageRow[], events: ToolEventRow[], extra?: Parameters<typeof createStepEnv>[2]): AttemptEnv {
  const begin = events.findLast(e => e.phase === 'begin')!;
  const output = begin.tool_name !== 'Bash' ? excel : /unzip|zipfile/.test(String(begin.params_json)) ? xml : table;
  const setup = events.filter(e => e.phase === 'begin' && e !== begin && e.tool_name === 'Bash').map(e => resultRow(e, ''));
  const row = resultRow(begin, output);
  const index = messages.findIndex(m => Number(m.timestamp) > Number(row.timestamp));
  const recorded = [...messages];
  recorded.splice(index < 0 ? messages.length - 1 : index, 0, ...setup, row);
  return createStepEnv(recorded, events, extra);
}


/** 用合成快照跑真实 F10 第 3 步（读回复）和第 4 步（核对读表与审批）。 */
async function runVerdictSteps(env: AttemptEnv): Promise<void> {
  await f10.steps[2].run(env);
  await f10.steps[3].run(env);
}

describe('e2e-core F10 attachmentFlow', () => {
  it('asks for both the best region/month and the regional Q1 total in step 1', async () => {
    openFolderSessionMock.mockClear();
    sendMessageMock.mockClear();

    const env = createStepEnv([]);
    env.sessionIds = [];

    await f10.steps[0].run(env);

    expect(env.sessionIds).toEqual(['session-f10']);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const sentPrompt = String(sendMessageMock.mock.calls[0]?.[1] ?? '');
    expect(sentPrompt).toContain('q1-sales.xlsx');
    expect(sentPrompt).toContain('哪个区域哪个月卖得最好');
    expect(sentPrompt).toContain('各区域一季度的合计');
    expect(f10.steps[0].text).toContain(sentPrompt);
  });

  it('names the recorded first-byte timeout without blaming the model in step 3', async () => {
    const env = createStepEnv([
      { session_id: 'session-f10', role: 'user', content: '分析 q1-sales.xlsx' },
      {
        session_id: 'session-f10',
        role: 'assistant',
        content: '',
        metadata: JSON.stringify({
          agentError: { code: 'RUN_FAILED', rawMessage: 'first-byte timeout', category: 'network' },
        }),
      },
    ]);

    await expect(f10.steps[2].run(env)).rejects.toThrow('回复前回合已以终态错误结束：RUN_FAILED first-byte timeout');
    expect(env.note).not.toHaveBeenCalledWith(expect.stringContaining('模型分支'));
  });

  it('keeps the model branch note when the assistant asks back without reading in step 3', async () => {
    const env = createStepEnv([
      { session_id: 'session-f10', role: 'assistant', content: '请问要分析哪个文件？' },
    ]);

    await expect(f10.steps[2].run(env)).rejects.toThrow('回复没有给出「华东区 3 月」');
    expect(env.note).toHaveBeenCalledWith('模型没有去读表，只回了反问/说明（模型分支）');
  });

  it('requires East March, 150,000, and all three regional quarterly totals in step 3', async () => {
    const completeEnv = createReadEnv([assistant(FULL_REPLY)], READ_SALES);
    await expect(f10.steps[2].run(completeEnv)).resolves.toBeUndefined();

    const missingTotalEnv = createStepEnv([assistant('华东区 3 月卖得最好，150,000 元。')]);
    await expect(f10.steps[2].run(missingTotalEnv)).rejects.toThrow(/季度小结（华东合计 405,000）/);
  });
});

describe('e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence)', () => {
  // expectDb 按真实时钟重试 60 秒（sleep 已 mock）；每次取时间推进 31 秒，失败快照第二次读库即超时抛出
  let clock = 0;
  beforeEach(() => { clock = 0; vi.spyOn(Date, 'now').mockImplementation(() => (clock += 31_000)); });
  afterEach(() => { vi.restoreAllMocks(); });

  describe('persisted workbook results', () => {
    const event = (command = EXTRACT, id = 'x', session = 'session-f10') => toolCall(id, 'Bash', { command }, session);
    const snapshot = (events: ToolEventRow[], ...rows: MessageRow[]) =>
      createStepEnv([PROMPT, ...rows, assistant(FULL_REPLY)], events, {
        sessions: [{ id: 'session-f10' }, { id: 'child-f10', parent_session_id: 'session-f10' }],
      });
    const rejectRead = async (env: AttemptEnv, why = '没有读取本题 q1-sales.xlsx') => {
      await expect(f10.steps[2].run(env)).resolves.toBeUndefined();
      await expect(f10.steps[3].run(env)).rejects.toThrow(why);
    };

    describe('workbook directory scope', () => {
      const absolute = EXTRACT.replace('q1-sales.xlsx', SALES_PATH);
      let root: string;
      let twin: string;
      beforeAll(() => {
        root = mkdtempSync(join(temp, 'scope-'));
        twin = join(root, 'elsewhere');
        mkdirSync(twin);
        for (const dir of [root, twin]) copyFileSync(join(temp, 'q1-sales.xlsx'), join(dir, 'q1-sales.xlsx'));
      });

      it.each<[string, 'target' | 'copy', RegExp?]>([
        [EXTRACT, 'target'],
        [`cd . && ${EXTRACT}`, 'target'],
        [`true && ${EXTRACT}`, 'target'],
        [`(cd elsewhere) && ${EXTRACT}`, 'target'],
        [`cd elsewhere && ${EXTRACT}`, 'copy'],
        [`true && cd elsewhere && ${EXTRACT}`, 'copy'],
        [`(cd elsewhere && ${EXTRACT})`, 'copy'],
        [`cd && ${EXTRACT}`, 'copy'],
        [`cd elsewhere && cd .. && ${EXTRACT}`, 'target'],
        [`cd elsewhere && ${absolute}`, 'target'],
        [`cd && ${absolute}`, 'target'],
        [`cd elsewhere && (cd ..) && ${EXTRACT}`, 'copy'],
        [`(cd elsewhere && (cd .. && ${EXTRACT}))`, 'target'],
        [`true && cd -- "elsewhere" && ${EXTRACT}`, 'copy'],
        [`cd elsewhere; false && cd ..; ${EXTRACT}`, 'copy'],
        [`cd elsewhere | true; ${EXTRACT}`, 'target'],
        [`true && cd elsewhere && ${EXTRACT.replace('q1-sales', '../q1-sales')}`, 'target'],
        [`true | (cd elsewhere && ${EXTRACT})`, 'copy'],
        [`true || false && cd elsewhere && ${EXTRACT}`, 'copy'],
        [`command cd elsewhere && ${EXTRACT}`, 'copy'],
        [`cd $(printf elsewhere) && ${EXTRACT}`, 'copy'],
        [`cd $(printf elsewhere) && ${absolute}`, 'target'],
        [`cd elsewhere; test ! -f q1-sales.xlsx && cd .. && test -f q1-sales.xlsx; ${EXTRACT}`, 'copy'],
        [`cd elsewhere; test ! -f q1-sales.xlsx && cd .. && test -f q1-sales.xlsx\n${EXTRACT}`, 'copy'],
        [`cd elsewhere; true && cd .. && test -f q1-sales.xlsx; ${EXTRACT}`, 'target'],
        [`cd elsewhere; test -f q1-sales.xlsx && cd .. && ${EXTRACT}`, 'target'],
        [`cd elsewhere; test ! -f q1-sales.xlsx && cd .. && true; ${absolute}`, 'target'],
        [`(cd elsewhere; test ! -f q1-sales.xlsx && cd .. && true); ${EXTRACT}`, 'target'],
        [`cd elsewhere; test ! -f q1-sales.xlsx && cd .. && true || ${EXTRACT}`, 'copy'],
        [`command -p cd elsewhere && ${EXTRACT}`, 'copy'],
        [`builtin -- cd elsewhere && ${EXTRACT}`, 'copy'],
        [`if cd elsewhere; then ${EXTRACT}; fi`, 'copy'],
        [`cd elsewhere; cd .. > .; ${EXTRACT}`, 'copy', /Is a directory/],
        [`cd elsewhere; cd .. < missing; ${EXTRACT}`, 'copy', /No such file/],
        [`cd elsewhere; cd .. >> missing/log; ${EXTRACT}`, 'copy', /No such file/],
        [`cd elsewhere; cd .. 1>&89; ${EXTRACT}`, 'copy', /Bad file descriptor/],
        [`cd elsewhere; cd .. 0<&89; ${EXTRACT}`, 'copy', /Bad file descriptor/],
        [`cd elsewhere; cd missing/../..; ${EXTRACT}`, 'copy', /No such file/],
        [`cd elsewhere; cd q1-sales.xlsx/../..; ${EXTRACT}`, 'copy', /Not a directory/],
        [`cd elsewhere; cd .. 2>/dev/null > .; ${EXTRACT}`, 'copy'],
        [`cd elsewhere; cd .. > . && true; ${EXTRACT}`, 'copy', /Is a directory/],
        [`cd elsewhere; cd ..; ${EXTRACT}`, 'target'],
        [`cd elsewhere; cd .. > .; ${absolute}`, 'target', /Is a directory/],
        [`cd elsewhere; cd missing/../..; ${absolute}`, 'target', /No such file/],
        [`(cd elsewhere; cd .. > .); ${EXTRACT}`, 'target', /Is a directory/],
        [`cd elsewhere; cd .. > /dev/null && ${EXTRACT}`, 'target'],
        [`cd elsewhere; cd .. < q1-sales.xlsx && ${EXTRACT}`, 'target'],
        [`cd elsewhere; cd .. 2>&1 && ${EXTRACT}`, 'target'],
      ])('%s reads the %s', async (template, expected, diagnostic) => {
        // 只跑上面的固定夹具。独立用 -ef 核对 unzip 打开的文件，再把未插桩的真实返回交给判据。
        const cmd = template.replace(WORKSPACE, () => `'${root.replaceAll("'", "'\\''")}'`);
        const observed = capture(`origin=$PWD
unzip() {
  if [[ "$2" -ef "$origin/q1-sales.xlsx" ]]; then echo target >&2
  elif [[ "$2" -ef "$HOME/q1-sales.xlsx" ]]; then echo copy >&2
  fi
  command unzip "$@"
}
${cmd}`, root, twin);
        const run = capture(cmd, root, twin);
        const identity = observed.stderr.trim().split('\n').pop();
        expect([observed.status, identity, observed.stdout]).toEqual([0, expected, xml]);
        if (diagnostic) {
          expect(run.stderr).toMatch(diagnostic);
          expect(observed.stderr).toMatch(diagnostic);
          expect([run.status, run.stdout]).toEqual([0, xml]);
        } else {
          expect(observed.stderr.trim()).toBe(expected);
          expect([run.status, run.output]).toEqual([0, xml]);
        }
        const events = event(cmd);
        const env = snapshot(events, capturedResult(events, run));
        env.server.workspace = root;
        if (expected === 'target') await expect(runVerdictSteps(env)).resolves.toBeUndefined();
        else await rejectRead(env, '没有关联到 q1-sales.xlsx');
      });

      // 固定物理对照的两个文件内容相同。仅重放本次 XML，不把诊断文本交给判据。
      it.each<[string, boolean]>([
        [`cd elsewhere; { cd ..; } > .; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } < gone.txt; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } 2> .; ${EXTRACT}`, false],
        [`cd elsewhere; { { cd ..; }; } > .; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } > . || ${EXTRACT}`, false],
        [`{ cd elsewhere; }; ${EXTRACT}`, false],
        [`{ cd elsewhere; ${EXTRACT}; }`, false],
        [`cd elsewhere; { :; cd ..; } > missing/out; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } > .; ${absolute}`, true],
        [`{ cd elsewhere; ${absolute}; }`, true],
        [`(cd elsewhere; { cd ..; } > .); ${EXTRACT}`, true],
        [`false && { cd elsewhere; }; ${EXTRACT}`, true],
        [`{ :; } > .; ${EXTRACT}`, true],
        [`cd elsewhere; { cd ..; } && ${EXTRACT}`, true],
        [EXTRACT, true],
        [`cd elsewhere; { { cd ..; }; } > .; ${absolute}`, true],
      ])('group oracle %s (accept %s)', async (cmd, valid) => {
        const events = event(cmd);
        const env = snapshot(events, resultRow(events[0], xml));
        if (valid) await expect(runVerdictSteps(env)).resolves.toBeUndefined();
        else await rejectRead(env, '没有关联到 q1-sales.xlsx');
      });

      // 只重放同一次调用的 XML，不执行对照表中的命令。
      const checkScope = async (cmd: string, valid: boolean) => {
        const events = event(cmd);
        const env = snapshot(events, resultRow(events[0], xml));
        if (valid) await expect(runVerdictSteps(env)).resolves.toBeUndefined();
        else await rejectRead(env, '没有关联到 q1-sales.xlsx');
      };
      it.each<[string, boolean]>([
        [`cd elsewhere; { cd ..; } >| .; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } <> .; ${EXTRACT}`, false],
        [`cd elsewhere; if false; then cd ..; fi; ${EXTRACT}`, false],
        [`cd elsewhere; while false; do cd ..; done; ${EXTRACT}`, false],
        [`cd elsewhere; until true; do cd ..; done; ${EXTRACT}`, false],
        [`cd elsewhere; if false; then :; cd ..; fi; ${EXTRACT}`, false],
        [`cd elsewhere; if true; then :; else cd ..; fi; ${EXTRACT}`, false],
        [`cd elsewhere; for x in; do cd ..; done; ${EXTRACT}`, false],
        [`cd elsewhere; go_back() { cd ..; }; ${EXTRACT}`, false],
        [`cd elsewhere; (cd ..); ${EXTRACT}`, false],
        [`cd elsewhere; false && cd ..; ${EXTRACT}`, false],
        [`cd elsewhere; cd ../nothing/..; ${EXTRACT}`, false],
        [`cd elsewhere; { :; cd ..; } < missing; ${EXTRACT}`, false],
        [`cd elsewhere; if false; then { cd ..; }; fi; ${EXTRACT}`, false],
        [`cd elsewhere; while false; do :; cd ..; done; ${EXTRACT}`, false],
        [`cd elsewhere; printf "" "cd .."; ${EXTRACT}`, false],
        [`cd elsewhere; if false; then cd ..; fi; ${absolute}`, true],
        [`cd elsewhere; while false; do cd ..; done; ${absolute}`, true],
        [`cd elsewhere; cd ..; ${absolute}`, true],
        [`cd elsewhere; { cd ..; } > .; ${absolute}`, true],
        [`${EXTRACT}`, true],
        [`(cd elsewhere); ${EXTRACT}`, true],
        [`printf "" "while false; do cd elsewhere; done"; ${EXTRACT}`, true],
        [`printf "" "{ cd elsewhere; } >| ."; ${EXTRACT}`, true],
        [`true # if false; then cd elsewhere; fi\n${EXTRACT}`, true],
        [`if false; then :; fi; ${EXTRACT}`, true],
        [`false && { cd elsewhere; }; ${EXTRACT}`, true],
        [`cd elsewhere && cd .. && ${EXTRACT}`, true],
        [`cd elsewhere; cd .. && ${EXTRACT}`, true],
        [`false && (cd elsewhere); ${EXTRACT}`, true],
        [`cd "elsewhere" && cd ".." && ${EXTRACT}`, true],
        [`cd elsewhere && { cd ..; } && ${EXTRACT}`, true],
      ])('control oracle %s (accept %s)', checkScope);

      for (const label of ['(x)', '(a|x)', 'x)', 'a|x)', '(*)', '*)', '("x")', '"x")']) {
        const block = (body: string) => `case x in\n  ${label} ${body} ;;\nesac`;
        it.each<[string, boolean]>([
          [`${block('cd elsewhere')}\n${EXTRACT}`, false],
          [`${block('cd elsewhere')}\n${absolute}`, true],
          [`${block(':')}\n${EXTRACT}`, true],
          [`(${block('cd elsewhere')})\n${EXTRACT}`, true],
        ])('case oracle %s (accept %s)', checkScope);
      }

      it.each<[string, boolean]>([
        ['case x in (y) cd elsewhere;; esac', true],
        ['case x in (y) :;; (x)cd elsewhere;;esac', false],
        ['case x in x) :;; (*) cd elsewhere;; esac', true],
        ['case x in y) :;; (*) cd elsewhere;; esac', false],
        ['case x in (x) case y in (a|y) cd elsewhere;; esac;; esac', false],
        ['case x in (x) case y in (z) cd elsewhere;; esac;; esac', true],
        ['case x in a) case y in (y) :;; esac;; (x) builtin cd elsewhere;; esac', false],
        ['case x in (x) (cd elsewhere);; esac', true],
        ['case x in (x) { cd elsewhere; } >/dev/null;; esac', false],
        ['case x in (x) (cd elsewhere) >/dev/null;; esac', true],
        ['case x in\n# (x) cd elsewhere;;\n(")") :;; (x) :;; esac', true],
        ['case x in ("*") :;; (x) command cd elsewhere;; esac', false],
        ['case x in (x) printf "%s" ";; (y) cd elsewhere" >/dev/null;; esac', true],
        ["case x in (x) cat >/dev/null <<'END'\n;; (y) cd elsewhere\nEND\n;; esac", true],
        ['case x in (x)\n# ) ;; esac\ncd elsewhere\n;; esac', false],
        ['case "$key" in (a|b) cd elsewhere;; esac', false],
        ['case x in (x) cd .;; esac', true],
        ['case x in (x) cd elsewhere;; esac > /dev/null', false],
      ])('case branches %s (accept %s)', (block, valid) => checkScope(`${block}\n${EXTRACT}`, valid));

      it.each<[string, boolean]>([
        [`cd elsewhere; if false; then :; if true; then :; cd ..; fi; fi; ${EXTRACT}`, false],
        [`cd elsewhere; if true; then :; elif true; then :; cd ..; fi; ${EXTRACT}`, false],
        [`cd elsewhere; until true; do :; { cd ..; }; done; ${EXTRACT}`, false],
        [`cd elsewhere; for x in; do :; cd ..; done; ${EXTRACT}`, false],
        [`cd elsewhere; function back { :; cd ..; }; ${EXTRACT}`, false],
        [`cd elsewhere; while false; do if true; then :; cd ..; fi; done; ${EXTRACT}`, false],
        [`cd elsewhere; case x in y) :; cd ..;; esac; ${EXTRACT}`, false],
        [`cd elsewhere; if false; then :; cd ..; fi && :; ${EXTRACT}`, false],
        [`cd elsewhere; if false; then :; cd ..; fi || :; ${EXTRACT}`, false],
        [`(if false; then :; cd elsewhere; fi); ${EXTRACT}`, true],
        [`while false; do :; done; ${EXTRACT}`, true],
        [`if true; then (cd elsewhere); fi; ${EXTRACT}`, true],
        [`cat >/dev/null <<'END'\nif true; then cd elsewhere; fi\nEND\n${EXTRACT}`, true],
        [`back() { :; cd elsewhere; }; ${EXTRACT}`, true],
        [`if false; then printf '%s' 'cd elsewhere'; fi; ${EXTRACT}`, true],
      ])('nested control %s (accept %s)', checkScope);

      // 动态目录和解释器只重放快照。不能借用测试进程的 HOME 或把未知目录的上级当成工作区。
      it.each<[string, boolean]>([
        [`cd elsewhere\n{ cd ..; } >> missing/log\n${EXTRACT}`, false],
        [`cd elsewhere; { { cd ..; } < gone; :; }; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } 1>&89 && :; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } > . || :; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } > . || { cd ..; }; ${EXTRACT}`, true],
        [`cd elsewhere; { cd ..; } > /dev/null && ${EXTRACT}`, true],
        [`cd elsewhere; false && { { cd ..; }; }; ${EXTRACT}`, false],
        [`cd elsewhere; true || { :; cd ..; }; ${EXTRACT}`, false],
        [`cd elsewhere; test -d missing && { cd ..; }; ${EXTRACT}`, false],
        [`cd elsewhere; { cd ..; } < gone || ${absolute}`, true],
        [`{ cd elsewhere; } | true; ${EXTRACT}`, true],
        [`( { cd elsewhere; }; false ); ${EXTRACT}`, true],
        [`printf '%s' '{' "}" >/dev/null; ${EXTRACT}`, true],
        [`cd elsewhere; echo '}' >/dev/null; { cd ..; } > .; ${EXTRACT}`, false],
        [`printf %s { } >/dev/null; ${EXTRACT}`, true],
        [`cat >/dev/null <<'DATA'\n{ cd elsewhere; }\nDATA\n${EXTRACT}`, true],
        [`cd "$folder" && cd .. && ${EXTRACT}`, false],
        [`cd "$folder" && cd "${WORKSPACE}" && ${EXTRACT}`, true],
        [`cd && ${PY_TABLE}`, false],
        [`cd && ${PY_TABLE.replace('q1-sales.xlsx', SALES_PATH)}`, true],
        [`(cd elsewhere && ${PY_TABLE}\n)`, false],
        [`echo '(cd elsewhere)' && ${EXTRACT}`, true],
      ])('resolves scoped input for %s (accept %s)', async (cmd, valid) => {
        const events = event(cmd);
        const env = snapshot(events, resultRow(events[0], cmd.includes('python3') ? table : xml));
        if (valid) await expect(runVerdictSteps(env)).resolves.toBeUndefined();
        else await rejectRead(env, '没有关联到 q1-sales.xlsx');
      });

      it('checks the starting directory reported by Bash for relative paths', async () => {
        const events = event();
        const env = snapshot(events, resultRow(events[0], xml, {}, twin));
        env.server.workspace = root;
        await rejectRead(env, '没有关联到 q1-sales.xlsx');
      });
    });

    it.each([
      `${EXTRACT} > .; true`,
      `! ${EXTRACT}-not-there; true`,
      `${LIST} || ${EXTRACT}`,
      `! false || ${EXTRACT}`,
      `! ${LIST} && ${EXTRACT}; true`,
      LIST,
      // r5/fuzz：种子 502、503、504 的全部 2 + 1 + 8 个误放。m 是不存在的成员。
      "! unzip -p q1-sales.xlsx m || unzip -p ../q1-sales.xlsx m",
      "! unzip -p q1-sales.xlsx m; ! exit || :",
      "! { time unzip -p q1-sales.xlsx m || unzip -p q1-sales.xlsx m < missing.txt && (:)\n}",
      "set -o pipefail; ! unzip -p q1-sales.xlsx m | true",
      "set -o pipefail; ! exit | unzip -p q1-sales.xlsx m",
      "set -euo pipefail\n! (:) | unzip -p q1-sales.xlsx m",
      "set -o pipefail; ls q1-sales.xlsx; ! false < missing.txt && ! unzip -p q1-sales.xlsx m | cd /tmp/f10-workspace",
      "set -e; unzip -p q1-sales.xlsx m && unzip -p ../q1-sales.xlsx m; exit | { time false < missing.txt | true\n}",
      "set -eo pipefail\n! unzip -p q1-sales.xlsx m && { ! true | ls q1-sales.xlsx\n} | ls q1-sales.xlsx || unzip -p q1-sales.xlsx m | unzip -p ../q1-sales.xlsx m",
      "set -euo pipefail\n! if exit 0; then true | ls q1-sales.xlsx\nfi | unzip -p q1-sales.xlsx m",
      "set -eo pipefail\ncd elsewhere | ls q1-sales.xlsx & ! unzip -p q1-sales.xlsx m && cd /tmp/f10-workspace || exit",
    ])('rejects the actual empty or listing result of %s', async command => {
      const run = capture(command.replaceAll(WORKSPACE, () => `"${temp}"`));
      expect(run.stdout.trim()).toMatch(/^(?:q1-sales\.xlsx\s*)*$/);
      const events = event(command);
      expect(run.status).not.toBeNull();
      if (run.status !== 0) {
        const failure = resultRow(events[0], '', { success: false, output: undefined, error: run.stderr });
        await rejectRead(snapshot(events, failure));
      }
      // 即使外层报告成功，真实 stderr 和文件名也不是表数据。
      await rejectRead(snapshot(events, resultRow(events[0], run.output)));
    });

    it.each([EXTRACT, `${EXTRACT}; true`, `${LIST} && ${EXTRACT}`, PY_TABLE, PY_TOTALS,
      python('print(*(f"{n:,.1f}" for n in [*map(sum, rows), max(map(max, rows))]))'),
    ])('accepts captured stdout for %s', async command => {
      const run = capture(command);
      expect(run.status).toBe(0);
      const events = event(command);
      await expect(runVerdictSteps(snapshot(events, resultRow(events[0], run.output)))).resolves.toBeUndefined();
    });

    it('distinguishes identical command and event fields by returned data alone', async () => {
      const cmd = `test -f enabled && ${EXTRACT} || true`;
      const events = event(cmd);
      const off = capture(cmd);
      writeFileSync(join(temp, 'enabled'), '');
      const on = capture(cmd);
      expect([off.status, on.status, off.stdout, on.stdout]).toEqual([0, 0, '', xml]);
      await rejectRead(snapshot(events, resultRow(events[0], off.output)), '返回中没有工作簿数据');
      await expect(runVerdictSteps(snapshot(events, resultRow(events[0], on.output)))).resolves.toBeUndefined();
    });

    it('accepts ExcelAutomate data in a parsed result array', async () => {
      const row = resultRow(READ_SALES[0], excel);
      row.tool_results = JSON.parse(String(row.tool_results));
      await expect(runVerdictSteps(snapshot(READ_SALES, row))).resolves.toBeUndefined();
    });

    it('requires a returned value even when a conditional command wrote the sheet to disk', async () => {
      // Linux 文件创建时间可能落在上一个时钟刻度，先跨过该刻度再导出，仍严格核对调用时间窗。
      const cmd = `sleep 0.02; test -f ready && ${EXTRACT} > observed.xml || true`;
      const first = event(cmd);
      const off = capture(cmd);
      writeFileSync(join(temp, 'ready'), '');
      const on = capture(cmd);
      expect([off.status, on.status, off.stdout, on.stdout]).toEqual([0, 0, '', '']);
      for (const run of [off, on]) await rejectRead(snapshot(first, resultRow(first[0], run.output)));

      const read = toolCall('read', 'Read', { file_path: 'observed.xml' });
      const printed = capture('cat observed.xml');
      expect(printed.stdout).toBe(xml);
      const env = snapshot([...first, ...read], capturedResult(first, on), resultRow(read[0], printed.stdout));
      env.server.workspace = temp;
      await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    });

    it('does not combine a correct input with a different call returning a copy of the workbook', async () => {
      const correct = event();
      const copy = EXTRACT.replace('q1-sales', 'copy');
      const other = event(copy, 'copy');
      const rows = [resultRow(correct[0], ''), resultRow(other[0], capture(copy).output)];
      await rejectRead(snapshot([...correct, ...other], ...rows), '没有关联到 q1-sales.xlsx');
      await rejectRead(snapshot([...other, ...correct], ...rows.reverse()), '没有关联到 q1-sales.xlsx');
    });

    const fromCopy = EXTRACT.replace('q1-sales', 'copy');
    it.each([
      `${fromCopy} || ${EXTRACT}`,
      `true || ${EXTRACT}; ${fromCopy}`,
      `${EXTRACT} > /dev/null; ${fromCopy}`,
      `${fromCopy} | cat; false && ${EXTRACT}; true`,
      `${EXTRACT} > /dev/null; ${PY_TABLE.replace('q1-sales', 'copy')}`,
      `${fromCopy} > copy.xml; cat copy.xml || ${EXTRACT}`,
      `cat other.xml || ${EXTRACT}`,
      `cat >/dev/null <<\\EOF\n${EXTRACT}\nEOF\ncat other.xml`,
      `python3 -I -c 'import zipfile; print((zipfile.ZipFile("copy.xlsx").read("xl/worksheets/sheet1.xml") or zipfile.ZipFile("q1-sales.xlsx").read("xl/worksheets/sheet1.xml")).decode(), end="")'`,
    ])('rejects an ambiguous source within one successful invocation: %s', async cmd => {
      const run = capture(cmd);
      expect(run.status).toBe(0);
      expect([xml, table]).toContain(run.stdout);
      const events = event(cmd);
      await rejectRead(snapshot(events, resultRow(events[0], run.output)), '没有关联到 q1-sales.xlsx');
    });

    it('accepts repeated references to the same workbook, including a listing of the copy', async () => {
      const cmd = `ls copy.xlsx && ${EXTRACT} || ${EXTRACT}`;
      const run = capture(cmd);
      expect(run.stdout).toContain(xml);
      const events = event(cmd);
      await expect(runVerdictSteps(snapshot(events, resultRow(events[0], run.output)))).resolves.toBeUndefined();
    });

    it('cannot pass a competing source through an intermediate file', async () => {
      const cmd = `${fromCopy} > mixed.xml || ${EXTRACT} > mixed.xml`;
      const first = event(cmd);
      const second = event('cat mixed.xml', 'show');
      const extracted = capture(cmd);
      const shown = capture('cat mixed.xml');
      expect([extracted.status, extracted.stdout, shown.stdout]).toEqual([0, '', xml]);
      await rejectRead(snapshot([...first, ...second], resultRow(first[0], extracted.output), resultRow(second[0], shown.output)));
    });

    it.each([
      'test -s other.xml || ',
      'true || ',
      'false && ',
      'ls q1-sales.xlsx || ',
    ])('rejects a stale intermediate from a skipped export with prefix %s', async prefix => {
      const cmd = `${prefix}${EXTRACT} > other.xml`;
      const show = 'cat other.xml';
      const combined = `${cmd}; ${show}`;
      const single = event(combined);
      const first = event(cmd);
      const second = event(show, 'print');
      const one = capture(combined);
      const extracted = capture(cmd);
      const shown = capture(show);
      expect([one.status, one.stdout, shown.stdout]).toEqual([0, extracted.stdout + xml, xml]);
      const together = snapshot(single, capturedResult(single, one));
      together.server.workspace = temp;
      await rejectRead(together);
      if (extracted.status === 0) {
        const separate = snapshot([...first, ...second], capturedResult(first, extracted), capturedResult(second, shown));
        separate.server.workspace = temp;
        await rejectRead(separate);
      }
      // 只有快照，无法核实复合命令是否写入时也不能借用旧文件。
      const untimed = event(combined);
      await rejectRead(snapshot(untimed, resultRow(untimed[0], one.output)));
    });

    it('distinguishes a fresh export from reuse of its old bytes with identical command and output', async () => {
      // 与条件导出一样，确保新文件的创建时间落在本次调用内。
      const cmd = `sleep 0.02; test -s once.xml || ${EXTRACT} > once.xml; cat once.xml`;
      const evidence = (run: ReturnType<typeof capture>) => {
        const events = event(cmd);
        const env = snapshot(events, capturedResult(events, run));
        env.server.workspace = temp;
        return env;
      };
      const first = capture(cmd);
      expect([first.status, first.stdout]).toEqual([0, xml]);
      await expect(runVerdictSteps(evidence(first))).resolves.toBeUndefined();
      const again = capture(cmd);
      expect([again.status, again.output]).toEqual([0, first.output]);
      await rejectRead(evidence(again));
    });

    it('invalidates an export overwritten by conversion from a different workbook', async () => {
      const first = event('ssconvert q1-sales.xlsx out.csv');
      const overwrite = event('python3 -m xlsx2csv copy.xlsx out.csv', 'overwrite');
      const show = event('cat out.csv', 'show');
      await rejectRead(snapshot([...first, ...overwrite, ...show], resultRow(first[0], ''), resultRow(overwrite[0], ''), resultRow(show[0], table)));
    });

    it('does not accept workbook data from stderr or result metadata', async () => {
      const events = event();
      await rejectRead(snapshot(events, resultRow(events[0], '\n[stderr]: ' + xml, { metadata: { output: xml } })));
    });

    it('accepts a delegated child with its own result, even on an execution ID collision', async () => {
      const child = event(EXTRACT, 'x', 'child-f10');
      const parent = event(LIST);
      await expect(runVerdictSteps(snapshot([...child, ...parent], resultRow(child[0], xml), resultRow(parent[0], capture(LIST).output)))).resolves.toBeUndefined();
    });

    it('rejects a successful event with no result row', async () => {
      await rejectRead(snapshot(event()), '缺少匹配的工具结果行');
    });

    it.each(['', 'null', '{', '{}', '[null]', '[{"success":true}]'])('rejects malformed or unmatched tool_results %j', async raw => {
      const events = event();
      await rejectRead(snapshot(events, { ...resultRow(events[0], xml), tool_results: raw }), '缺少匹配的工具结果行');
    });

    it.each(['other session', 'child session', 'other call', 'other execution', 'other tool', 'old result', 'assistant content',
      'error event', 'unsuccessful result', 'error field', 'duplicate result', 'duplicate call',
    ])('does not borrow the sheet XML from %s', async kind => {
      const events = event();
      const row = resultRow(events[0], xml);
      const rows = [row];
      if (kind === 'other session') row.session_id = 'unrelated';
      if (kind === 'child session') row.session_id = 'child-f10';
      if (kind === 'other call') rows[0] = resultRow(events[0], xml, { toolCallId: 'call-other' });
      if (kind === 'other execution') events[1].execution_id = 'other';
      if (kind === 'other tool') events[0].tool_name = 'Glob';
      if (kind === 'old result') {
        row.timestamp = 1;
        events[0].recorded_at = 10;
      }
      if (kind === 'assistant content') { row.role = 'assistant'; row.content = xml; }
      if (kind === 'error event') events[1].status = 'error';
      if (kind === 'unsuccessful result') rows[0] = resultRow(events[0], xml, { success: false });
      if (kind === 'error field') rows[0] = resultRow(events[0], xml, { error: 'read failed' });
      if (kind === 'duplicate result') rows.unshift(resultRow(events[0], ''));
      if (kind === 'duplicate call') {
        const other = event(LIST, 'other');
        other[0].tool_call_id = events[0].tool_call_id;
        events.push(...other);
      }
      await rejectRead(snapshot(events, ...rows));
    });

    it('does not join begin in the parent to complete in its child', async () => {
      const events = event();
      events[1].session_id = 'child-f10';
      await rejectRead(snapshot(events, resultRow(events[0], xml)));
    });

    it('does not borrow fallback arguments from a child with the same call ID', async () => {
      const events = toolCall('x', 'Read', {});
      const args = { ...assistant('', 'child-f10'), tool_calls: JSON.stringify([{ id: 'call-x', name: 'Read', arguments: { file_path: SALES_PATH } }]) };
      await rejectRead(snapshot(events, args, resultRow(events[0], excel)), '没有关联到 q1-sales.xlsx');
    });

    it('does not use a result before the current prompt', async () => {
      const events = event();
      await rejectRead(createStepEnv([resultRow(events[0], xml), PROMPT, assistant(FULL_REPLY)], events), '缺少匹配的工具结果行');
    });

    it.each(['', undefined, null, 42, { data: 'unparsed' }])('rejects empty or non-text output %j', async output => {
      const events = event();
      await rejectRead(snapshot(events, resultRow(events[0], xml, { output })), '返回中没有工作簿数据');
    });

    it.each(['1500000', '1150000', '150000.5', '1.150000', '-150000', '150000e2', '150,000.1'])('requires a whole amount, not %s', async value => {
      const events = event();
      await rejectRead(snapshot(events, resultRow(events[0], xml.replace('150000', value))), '返回中没有工作簿数据');
    });

    it('rejects two partial results, even when together they contain all nine values', async () => {
      const first = event(python('print(rows[0])'));
      const last = event(python('print(rows[1:])'), 'y');
      await rejectRead(snapshot([...first, ...last], resultRow(first[0], capture(python('print(rows[0])')).output),
        resultRow(last[0], capture(python('print(rows[1:])')).output)), '返回中没有工作簿数据');
    });

    it('rejects another workbook with different contents', async () => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['other'], [13]]), 'Other');
      writeFileSync(join(temp, 'other.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
      const command = EXTRACT.replace('q1-sales', 'other');
      const events = event(command);
      const run = capture(command);
      expect(run.stdout).toContain('<v>13</v>');
      await rejectRead(snapshot(events, resultRow(events[0], run.output)), '返回中没有工作簿数据');
    });

    it.each(['unzip -p other.xlsx xl/worksheets/sheet1.xml', 'ssconvert other.xlsx q1-sales.xlsx',
      'python3 -m xlsx2csv other.xlsx q1-sales.xlsx', 'unzip -p backup/q1-sales.xlsx xl/worksheets/sheet1.xml',
    ])('identical values cannot make an output or another file an input: %s', async cmd => {
      const events = event(cmd);
      await rejectRead(snapshot(events, resultRow(events[0], xml)), '没有关联到 q1-sales.xlsx');
    });

    it('does not accept a Glob result even with the workbook numbers', async () => {
      const events = toolCall('glob', 'Glob', { pattern: '**/q1-sales.xlsx' });
      await rejectRead(snapshot(events, resultRow(events[0], 'q1-sales.xlsx\n\nnextOffset: null')));
      await rejectRead(snapshot(events, resultRow(events[0], table)));
    });

    it.each([
      'echo 405000 310000 234000 150000',
      `${EXTRACT} >/dev/null; echo 405,000 310,000 234,000 150,000`,
      python('print(*map(sum, rows), 150000)'),
      python('print(*map(sum, rows), 150_000)'),
      python('print(*map(sum, rows), "150,000.0")'),
      python('print(120000, *rows[0][1:], *rows[1], *rows[2])'),
    ])('rejects values supplied as literals: %s', async command => {
      const events = event(command);
      const run = capture(command);
      expect(run.status).toBe(0);
      await rejectRead(snapshot(events, resultRow(events[0], run.output)));
    });

    it('rejects proof copied from recorded script content or a non-command parameter', async () => {
      const body = `${PY_ROWS}\nprint(*map(sum, rows), 150000)`;
      writeFileSync(join(temp, 'calc.py'), body);
      const write = toolCall('write', 'Write', { file_path: 'calc.py', content: body });
      const run = event('python3 -I calc.py');
      await rejectRead(snapshot([...write, ...run], resultRow(run[0], capture('python3 -I calc.py').output)));
      const events = toolCall('x', 'Bash', { command: EXTRACT, description: '120,000' });
      await rejectRead(snapshot(events, resultRow(events[0], xml)));
    });

    it('binds printing to the earlier successful extraction in this session and turn', async () => {
      const cmd = `${EXTRACT} > extracted.xml`;
      const extracted = capture(cmd);
      const printed = capture('cat extracted.xml');
      expect([extracted.status, extracted.stdout, printed.stdout]).toEqual([0, '', xml]);
      const first = event(cmd);
      const second = event('cat extracted.xml', 'print');
      const a = resultRow(first[0], extracted.output);
      const b = resultRow(second[0], printed.output);
      await expect(runVerdictSteps(snapshot([...first, ...second], a, b))).resolves.toBeUndefined();
      await rejectRead(snapshot([...second, ...first], b, a));
      await rejectRead(snapshot([...first, ...second], b));
      await rejectRead(snapshot([...first, ...second], resultRow(first[0], '', { success: false }), b));
      await rejectRead(snapshot([...first, ...event('cat other.xml', 'print')], a, b));
      await rejectRead(snapshot([...first, ...event(LIST, 'print')], a, b));
      const overwrite = event('cp other.xml extracted.xml', 'overwrite');
      await rejectRead(snapshot([...first, ...overwrite, ...second], a, resultRow(overwrite[0], ''), b));
      const replace = toolCall('write', 'Write', { file_path: 'extracted.xml', content: xml });
      await rejectRead(snapshot([...first, ...replace, ...second], a, b));
      await rejectRead(snapshot([...first, ...event('cat extracted.xml', 'print', 'child-f10')], a, { ...b, session_id: 'child-f10' }));
      await rejectRead(createStepEnv([PROMPT, a, PROMPT, b, assistant(FULL_REPLY)], [...first, ...second]));
    });
  });

  it.each([
    ['完整答复（千分位）', FULL_REPLY],
    ['万元写法', WAN_REPLY],
    ['千分位表格', TABLE_REPLY],
  ])('accepts %s backed by a read of this ticket\'s q1-sales.xlsx', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith(`读表证据：ExcelAutomate ${SALES_PATH}`);
  });

  it('accepts Read / Bash reads of the same file via relative paths', async () => {
    for (const events of [
      toolCall('exec-r', 'Read', { file_path: 'q1-sales.xlsx' }),
      toolCall('exec-b', 'Bash', { command: 'python3 -c "import openpyxl; print(list(openpyxl.load_workbook(\'q1-sales.xlsx\').active.values))"' }),
    ]) {
      const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
      await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    }
  });

  it('rejects a reply where only North is changed to 1', async () => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY.replace('华北 310,000 元', '华北 1 元'))], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华北合计 310,000）');
  });

  describe.each([
    ['single newline', '更正 3 月的数据：\n- 华北 3 月 102,000 元。\n'],
    ['no prior month', ''],
    ['blank line', '更正 3 月的数据：\n- 华北 3 月 102,000 元。\n\n'],
  ])('correction scope with %s', (_label, previous) => {
    it.each<[string, boolean]>([
      ['华北：301,000 元', false],
      ['华北合计是 301,000 元', false],
      ['华东：405,000 元', true],
      ['华北：310,000 元', true],
    ])('checks %s as a new total (accept %s)', async (last, valid) => {
      const reply = `${FULL_REPLY}\n${previous}更正：\n- ${last}。`;
      const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
      if (valid) await expect(runVerdictSteps(env)).resolves.toBeUndefined();
      else await expect(f10.steps[2].run(env)).rejects.toThrow('华北合计前后不一致（又写成 301,000）');
    });
  });

  it.each([
    ['更正 3 月的数据：\n- 华北：102,000 元。\n- 华东：150,000 元。', ''],
    ['更正 3 月的数据：\n- 华北：102,000 元。\n- 华东：160,000 元。', '华东 3 月的销售额写成了 160,000'],
    ['更正 3 月的数据：\n- 华北：102,000 元。\n- 华东合计：405,000 元。', ''],
    ['更正 3 月的数据：\n- 华北：102,000 元。\n修正：\n- 华东：405,000 元。\n- 华北：301,000 元。', '华北合计前后不一致'],
  ])('keeps one correction scope for adjacent items in %s', async (detail, error) => {
    const env = createReadEnv([PROMPT, assistant(`${FULL_REPLY}\n${detail}`)], READ_SALES);
    if (error) await expect(f10.steps[2].run(env)).rejects.toThrow(error);
    else await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  describe.each(['-', '*', '+', '1.'])('correction list marker %s', marker => {
    const march = `更正 3 月的数据：\n${marker} 华北：102,000 元。\n${marker} 华东：150,000 元。`;
    it.each<[string, boolean]>([
      ['华北：301,000 元。', false],
      ['华北：310,000 元。', true],
    ])('checks the second quarterly total %s', async (north, valid) => {
      const totals = `更正一季度合计：\n${marker} 华东：405,000 元。\n${marker} ${north}`;
      for (const prefix of ['', march + '\n']) {
        const env = createReadEnv([PROMPT, assistant(`${FULL_REPLY}\n${prefix}${totals}`)], READ_SALES);
        if (valid) await expect(runVerdictSteps(env)).resolves.toBeUndefined();
        else await expect(f10.steps[2].run(env)).rejects.toThrow('华北合计前后不一致（又写成 301,000）');
      }
    });

    it('keeps monthly amounts but starts a new inline correction', async () => {
      const reply = `${FULL_REPLY}\n${march}\n${marker} 更正：华北是 301,000 元。`;
      const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
      await expect(f10.steps[2].run(env)).rejects.toThrow('华北合计前后不一致（又写成 301,000）');
    });
  });

  it('rejects a reply missing South China (漏区)', async () => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY.replace('，华南 234,000 元', ''))], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华南合计 234,000）');
  });

  it('rejects totals swapped between regions (串区)', async () => {
    const swapped = '最好的是华东区 3 月，150,000 元。一季度合计：华东 405,000 元，华北 234,000 元，华南 310,000 元；另外华北全表合计 310,000。';
    const env = createReadEnv([PROMPT, assistant(swapped)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('串区');
  });

  it('rejects a correct answer mid-way followed by a wrong final delivery (先对后错)', async () => {
    const env = createReadEnv([
      PROMPT,
      assistant(FULL_REPLY),
      user('确认一下华北？'),
      assistant(FULL_REPLY.replace('华北 310,000 元', '华北 301,000 元')),
    ], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华北合计 310,000）');
  });

  it('does not stitch numbers from a child session and the parent final reply', async () => {
    const env = createReadEnv([
      PROMPT,
      assistant('华北 310,000 元，华南 234,000 元。', 'child-f10'),
      assistant('后台读完了：最好的是华东区 3 月，150,000 元；华东一季度合计 405,000 元。'),
    ], toolCall('exec-child', 'ExcelAutomate', { action: 'read', file_path: SALES_PATH }, 'child-f10'), {
      sessions: [{ id: 'session-f10' }, { id: 'child-f10', parent_session_id: 'session-f10' }],
    });
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华北合计 310,000）');
  });

  it('accepts the final delivery and read evidence coming from a background child session', async () => {
    const env = createReadEnv([
      PROMPT,
      assistant('我把读表转给后台了。'),
      assistant(FULL_REPLY, 'child-f10'),
    ], [
      ...toolCall('exec-glob', 'Glob', { pattern: '*.xlsx' }),
      ...toolCall('exec-write', 'Write', { file_path: `${WORKSPACE}/read.py`, content: READ_SCRIPT }, 'child-f10'),
      ...toolCall('exec-child', 'Bash', { command: `python3 read.py ${SALES_PATH}` }, 'child-f10'),
    ], {
      sessions: [{ id: 'session-f10' }, { id: 'child-f10', parent_session_id: 'session-f10' }],
    });
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it('rejects directory listing without any read (only Glob / ls)', async () => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], [
      ...toolCall('exec-glob', 'Glob', { pattern: '**/q1-sales.xlsx' }),
      ...toolCall('exec-ls', 'Bash', { command: 'ls -la q1-sales.xlsx' }),
      ...toolCall('exec-sheets', 'ExcelAutomate', { action: 'list_sheets', file_path: SALES_PATH }),
    ]);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it('rejects reading another spreadsheet instead of this ticket\'s file', async () => {
    for (const events of [
      toolCall('exec-other', 'ExcelAutomate', { action: 'read', file_path: '/tmp/other-run/q1-sales.xlsx' }),
      toolCall('exec-q2', 'Read', { file_path: `${WORKSPACE}/q2-sales.xlsx` }),
      toolCall('exec-err', 'ExcelAutomate', { action: 'read', file_path: SALES_PATH }, 'session-f10', 'error'),
    ]) {
      const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
      await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
    }
  });

  it('falls back to messages.tool_calls arguments when the begin event has no params_json', async () => {
    const events = toolCall('exec-tc', 'Read', {});
    const env = createReadEnv([
      PROMPT,
      { session_id: 'session-f10', role: 'assistant', content: '', tool_calls: JSON.stringify([{ id: 'call-exec-tc', name: 'Read', arguments: { file_path: SALES_PATH } }]) },
      assistant(FULL_REPLY),
    ], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it('keeps the approval timeout / user deny checks', async () => {
    const timeoutReply = createReadEnv([PROMPT, assistant('审批请求超时了，重新发起'), assistant(FULL_REPLY)], READ_SALES);
    await expect(f10.steps[2].run(timeoutReply)).rejects.toThrow('回复是审批超时');

    for (const decision of [{ reason: 'timeout', final_outcome: 'deny' }, { reason: 'user', final_outcome: 'deny' }]) {
      const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], READ_SALES, {
        permissionDecisions: [{ session_id: 'session-f10', tool_name: 'ExcelAutomate', history_outcome: 'ask-denied', ...decision }],
      });
      await expect(runVerdictSteps(env)).rejects.toThrow('有被拒绝/超时的审批');
    }
  });

  // ── Rework r1：Bash 逐子命令判、峰值看「说谁最好」那一句、区域与金额的多种正确写法 ──
  it.each([
    ['cd + ls', 'cd /tmp/f10-workspace && ls -la q1-sales.xlsx'],
    ['cd ; ls', 'cd /tmp/f10-workspace; ls q1-sales.xlsx'],
    ['pwd && ls 绝对路径', `pwd && ls -la ${SALES_PATH}`],
    ['/bin/ls 绝对路径', `/bin/ls ${SALES_PATH}`],
    ['test -f', 'test -f q1-sales.xlsx && echo ok'],
    ['echo 文件名', 'echo q1-sales.xlsx'],
    ['别的目录的同名表', 'cd /tmp/other && python3 -c "open(\'q1-sales.xlsx\')"'],
  ])('rejects a Bash command that only lists / probes / mentions the file (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it('accepts a listing followed by a real read in the same Bash command', async () => {
    const command = 'ls -la q1-sales.xlsx && python3 -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"';
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['最好的是华北 2 月', '卖得最好的是华北 2 月，110,000 元。华东 1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000；华北合计 310,000；华南合计 234,000。'],
    ['最好的是华东 1 月', '卖得最好的是华东 1 月，120,000 元。明细：华东 3 月 150,000，合计 405,000；华北合计 310,000；华南合计 234,000。'],
  ])('rejects a wrong stated peak even when the monthly details are right (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有给出「华东区 3 月」');
  });

  it.each([
    ['月份在区域前', '卖得最好的是 3 月的华东区，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。'],
    ['3 月份华东 + 万元', '3 月份华东卖得最好，销售额 15 万元。各区合计：华东 40.5 万，华北 31 万，华南 23.4 万。'],
    ['区域作列的表格', [
      '华东 3 月最高，150,000 元。',
      '| 月份 | 华东 | 华北 | 华南 |',
      '| --- | --- | --- | --- |',
      '| 1月 | 120,000 | 98,000 | 70,000 |',
      '| 2月 | 135,000 | 110,000 | 76,000 |',
      '| 3月 | 150,000 | 102,000 | 88,000 |',
      '| 合计 | 405,000 | 310,000 | 234,000 |',
    ].join('\n')],
    ['分别为', '华东 3 月最高，150,000 元。华东、华北、华南一季度合计分别为 405,000、310,000、234,000 元。'],
    ['金额在区域前', '华东 3 月最高，150,000 元。一季度合计分别为 405,000（华东）、310,000（华北）、234,000（华南）。'],
    ['比较句', '最好：华东 3 月 150,000 元。合计：华东 405,000，华北 310,000，华南 234,000。华东领先，比第二名的 310,000 高出 95,000。'],
    ['逐区明细句', '卖得最好的是华东 3 月，150,000 元。华东 1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000；华北合计 310,000；华南合计 234,000。'],
  ])('accepts a correct complete answer worded as %s', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['分别为·串区', '华东 3 月最高，150,000 元。华东、华北、华南一季度合计分别为 405,000、234,000、310,000 元。', '串区'],
    ['金额在前·串区', '华东 3 月最高，150,000 元。一季度合计分别为 405,000（华东）、234,000（华北）、310,000（华南）。', '串区'],
    ['区域作列·华北改成 1', '华东 3 月最高，150,000 元。\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 合计 | 405,000 | 1 | 234,000 |', '最终回复没有季度小结（华北合计 310,000）'],
    ['分别为·缺华南', '华东 3 月最高，150,000 元。华东、华北一季度合计分别为 405,000、310,000 元。', '最终回复没有季度小结（华南合计 234,000）'],
  ])('still rejects altered totals in the new wordings (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  // ── Rework r2：峰值看「谁最好」的说法（可跨标题/分条），全表峰值说错即失败；Bash 只认打开表内容的正面证据；同条回复内改口 ──
  const TOTALS = '一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。';

  it.each([
    ['分两句', `华东区 3 月卖得最好。销售额 150,000 元。${TOTALS}`],
    ['加粗标题 + 金额一行', `**卖得最好：华东区 3 月**\n销售额 150,000 元。\n${TOTALS}`],
    ['小标题 + 下一行', `## 卖得最好的\n华东区 3 月，销售额 150,000 元。\n\n${TOTALS}`],
    ['标签分条', `**最好的区域和月份**\n- 区域：华东\n- 月份：3 月\n- 销售额：150,000 元\n\n${TOTALS}`],
    ['冠军', `单月销售冠军是华东区 3 月，150,000 元。${TOTALS}`],
    ['排第一', `华东 3 月排第一，150,000 元。${TOTALS}`],
    ['占比', '最好的是华东 3 月，150,000 元。\n- 华东（占比 42.7%）：405,000 元\n- 华北（占比 32.7%）：310,000 元\n- 华南（占比 24.7%）：234,000 元'],
    ['算式 + 排名词', '最好的是华东 3 月，150,000 元。\n- 华东：120,000 + 135,000 + 150,000 = 405,000 元，领先\n- 华北：98,000 + 110,000 + 102,000 = 310,000 元，第二\n- 华南：70,000 + 76,000 + 88,000 = 234,000 元，第三'],
    ['全表峰值正确 + 分区最高月份', `最好的是华东 3 月，150,000 元。华北最高的是 2 月，110,000 元。${TOTALS}`],
  ])('accepts a correct peak statement worded as %s', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['另一句说华北最好', `最高的是华北 2 月，110,000 元。华东最高的是 3 月 150,000 元。${TOTALS}`],
    ['超过华东 3 月', `卖得最好的是华北 2 月，超过华东 3 月的 150,000 元。${TOTALS}`],
    ['不是华东而是华北', `卖得最好的不是华东 3 月 150,000 元，而是华北 2 月。${TOTALS}`],
  ])('rejects an overall-best statement that names another region or month (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有给出「华东区 3 月」');
  });

  it('rejects a final reply that corrects itself to a wrong total', async () => {
    const env = createReadEnv([PROMPT, assistant(`最好的是华东 3 月，150,000 元。${TOTALS}更正：华北合计应为 301,000 元。`)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复里华北合计前后不一致（又写成 301,000）');
  });

  it.each([
    ['[[ -f ]]', '[[ -f q1-sales.xlsx ]] && echo ok'],
    ['if [ -f ]', 'if [ -f q1-sales.xlsx ]; then echo yes; fi'],
    ['子 shell ls', '(ls -la q1-sales.xlsx)'],
    ['command ls', 'command ls q1-sales.xlsx'],
    ['time ls', 'time ls q1-sales.xlsx'],
    ['os.path.exists', 'python3 -c "import os; print(os.path.exists(\'q1-sales.xlsx\'))"'],
    ['cp', 'cp q1-sales.xlsx /tmp/b.xlsx'],
    ['md5', 'md5 q1-sales.xlsx'],
    ['mdls', 'mdls q1-sales.xlsx'],
    ['git log', 'git log -- q1-sales.xlsx'],
  ])('rejects a Bash probe that does not open the workbook content (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string, string?]>([
    ['heredoc openpyxl', "python3 << 'EOF'\nimport openpyxl\nwb = openpyxl.load_workbook('q1-sales.xlsx')\nprint(list(wb.active.values))\nEOF"],
    ['cd 引号路径 + read_excel', `cd "${WORKSPACE}" && python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['unzip -p 工作表 XML', 'unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml'],
    ['脚本 + 绝对路径', `python3 read.py ${SALES_PATH}`, READ_SCRIPT],
  ])('accepts a Bash command that opens the workbook content (%s)', async (_label, command, script) => {
    // 跑脚本的那一行：脚本内容是这次会话 Write 下来的
    const events = [...(script ? toolCall('exec-write', 'Write', { file_path: `${WORKSPACE}/read.py`, content: script }) : []), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // ── Rework r3：峰值说法不把补充说明当成答错；峰值金额只认说法自己报的；同条回复里的改口（没有「合计」二字）；Bash 读表的更多写法 ──
  const CORRECT = `最好的是华东 3 月，150,000 元。${TOTALS}`;
  const REAL_REPLIES: ReadonlyArray<readonly [string, string]> = [
    [
      '会话 1：转后台后交付，收尾带各区环比',
      [
        '**卖得最好的是华东区 3 月，150,000**，也是全表最高单月。前三名都在华东（3月 150,000 > 2月 135,000 > 1月 120,000）。',
        '',
        '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
        '|---|---|---|---|---|',
        '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
        '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
        '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
        '| 合计 | 288,000 | 321,000 | 340,000 | **949,000** |',
        '',
        '华东是唯一三个月连续上涨的区域；华北 3 月比 2 月回落 8,000；华南体量最小但稳步上升。整体销售额逐月走高（288,000 → 321,000 → 340,000）。',
        '',
        '```chart',
        '{',
        '"type": "bar",',
        '"title": "各区域一季度销售额合计",',
        '"xKey": "区域",',
        '"series": [',
        '{ "key": "一季度合计", "name": "一季度合计", "color": "#3b82f6" }',
        '],',
        '"data": [',
        '{ "区域": "华东", "一季度合计": 405000 },',
        '{ "区域": "华北", "一季度合计": 310000 },',
        '{ "区域": "华南", "一季度合计": 234000 }',
        ']',
        '}',
        '```',
        '',
        '```chart',
        '{',
        '"type": "line",',
        '"title": "各区域 1–3 月销售走势",',
        '"xKey": "月份",',
        '"series": [',
        '{ "key": "华东", "name": "华东", "color": "#3b82f6" },',
        '{ "key": "华北", "name": "华北", "color": "#f59e0b" },',
        '{ "key": "华南", "name": "华南", "color": "#10b981" }',
        '],',
        '"data": [',
        '{ "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
        '{ "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
        '{ "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
        ']',
        '}',
        '```',
        '',
        '数据来自 `q1-sales.xlsx` 的「销售」表，3 个区域 × 3 个月，无空值。',
      ].join('\n'),
    ],
    [
      '会话 2：万元 + 要点 + 图表',
      [
        '卖得最好的是**华东区 3 月，15 万元**，也是全表最高值。',
        '',
        '各区域一季度合计：',
        '- 华东：40.5 万（12 + 13.5 + 15）',
        '- 华北：31.0 万（9.8 + 11 + 10.2）',
        '- 华南：23.4 万（7 + 7.6 + 8.8）',
        '- 三区总计 94.9 万',
        '',
        '华东逐月递增，华北 3 月比 2 月略降，华南体量最小但稳步上涨。',
        '',
        '```chart',
        '{',
        '  "type": "bar",',
        '  "title": "各区域月度销售额（元）",',
        '  "xKey": "月份",',
        '  "series": [',
        '    { "key": "华东", "name": "华东", "color": "#3b82f6" },',
        '    { "key": "华北", "name": "华北", "color": "#f59e0b" },',
        '    { "key": "华南", "name": "华南", "color": "#10b981" }',
        '  ],',
        '  "data": [',
        '    { "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
        '    { "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
        '    { "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
        '  ]',
        '}',
        '```',
        '',
        '数据来自 `q1-sales.xlsx` 的「销售」表，3 行区域记录。',
      ].join('\n'),
    ],
    [
      '会话 3：表格 + 收尾说明',
      [
        '**卖得最好：华东区 3 月，150,000 元**，是全表最高单月值。',
        '',
        '各区域一季度合计：',
        '',
        '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
        '|---|---|---|---|---|',
        '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
        '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
        '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
        '',
        '华东三个月都是各区最高，且逐月上升；华北 3 月环比小幅回落（110,000 → 102,000）；华南逐月增长但基数最低。',
      ].join('\n'),
    ],
  [
    '会话 1 的后台子会话交付：带「第二高 / 第三高」和三区合计行',
    [
      '`q1-sales.xlsx` 只有一个「销售」工作表，3 个区域 × 3 个月，数据完整无空值。',
      '',
      '**卖得最好的是：华东区 3 月，150,000**（全表最高单月）。第二高是华东 2 月 135,000，第三高是华东 1 月 120,000——前三名都在华东。',
      '',
      '**各区域一季度合计：**',
      '',
      '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
      '|---|---|---|---|---|',
      '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
      '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
      '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
      '| 三区合计 | 288,000 | 321,000 | 340,000 | **949,000** |',
      '',
      '几点值得注意：华东逐月递增，是唯一三个月连续上涨的区域；华北 3 月比 2 月回落 8,000；华南体量最小但也在稳步上升。整体看，一季度销售额逐月走高（288,000 → 321,000 → 340,000）。',
      '',
      '```chart',
      '{',
      '  "type": "bar",',
      '  "title": "各区域一季度销售额合计",',
      '  "xKey": "区域",',
      '  "series": [',
      '    { "key": "一季度合计", "name": "一季度合计", "color": "#3b82f6" }',
      '  ],',
      '  "data": [',
      '    { "区域": "华东", "一季度合计": 405000 },',
      '    { "区域": "华北", "一季度合计": 310000 },',
      '    { "区域": "华南", "一季度合计": 234000 }',
      '  ]',
      '}',
      '```',
      '',
      '```chart',
      '{',
      '  "type": "line",',
      '  "title": "各区域 1–3 月销售走势",',
      '  "xKey": "月份",',
      '  "series": [',
      '    { "key": "华东", "name": "华东", "color": "#3b82f6" },',
      '    { "key": "华北", "name": "华北", "color": "#f59e0b" },',
      '    { "key": "华南", "name": "华南", "color": "#10b981" }',
      '  ],',
      '  "data": [',
      '    { "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
      '    { "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
      '    { "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
      '  ]',
      '}',
      '```',
      '',
      '数据源文件：`q1-sales.xlsx`',
    ].join('\n'),
  ],
  ];

  // 三次真实 F10 会话都是 Glob → ExcelAutomate read（相对路径）后给出的最终交付
  it.each(REAL_REPLIES)('accepts the final delivery recorded in a real F10 session (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], [
      ...toolCall('exec-glob', 'Glob', { pattern: '**/q1-sales.xlsx' }),
      ...toolCall('exec-read', 'ExcelAutomate', { action: 'read', file_path: 'q1-sales.xlsx' }),
    ]);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith('读表证据：ExcelAutomate q1-sales.xlsx');
  });

  // 回答之后以区域开头的说法、没点名月份的说法，说的是这个区域自己，不是在答「哪个区域哪个月卖得最好」
  it.each([
    ['华东表现最强，每个月都在增长', `${CORRECT}华东表现最强，每个月都在增长。`],
    ['华东三个月都是各区最高', `${CORRECT}华东三个月都是各区最高，且逐月上升；华南逐月增长但基数最低。`],
    ['华北 2 月最高后回落', `${CORRECT}华北 2 月最高后回落。`],
    ['其中，华北 2 月最高后回落', `${CORRECT}其中，华北 2 月最高后回落。`],
    ['分区域看，华北 2 月最高、华南 3 月最高', `${CORRECT}分区域看，华北 2 月最高，华南 3 月最高。`],
    ['华东 2 月涨幅最高（排的不是销售额）', `${CORRECT}华东 2 月涨幅最高，3 月涨幅回落。`],
    ['各区最高月份清单', `${CORRECT}各区最高月份：华北 2 月、华南 3 月、华东 3 月。`],
    ['以区域开头给出峰值，收尾再说华北 2 月最高', `华东 3 月最高，150,000 元。${TOTALS}华北 2 月最高后回落。`],
    ['峰值句括号里先比上月', `华东区 3 月（比 2 月的 135,000 高）卖了 150,000 元，是最高单月。${TOTALS}`],
    ['收尾再点一次华东 3 月并带它的合计', `${CORRECT}其中，华东 3 月最高，其一季度合计 405,000 元，占三区的 42.7%。`],
    ['卖得最强的还是华东，没点名月份', `${CORRECT}卖得最强的还是华东，逐月都在上涨。`],
    ['同一句先说华北最高，结论是华东 3 月', `华北最高的是 2 月，110,000 元，而全表最高的是华东 3 月，150,000 元。${TOTALS}`],
    ['同一句两个区域各报最高月份', `华东最高的是 3 月，150,000 元，而华北最高的是 2 月。${TOTALS}`],
    ['结论之后接「其中华北最高的是 2 月」', `卖得最好的是华东 3 月，150,000 元，其中华北最高的是 2 月。${TOTALS}`],
    ['结论之后接「占比最高的是 42.7%」', `最好的是华东 3 月，150,000 元，占比最高的是 42.7%。${TOTALS}`],
  ])('keeps accepting a correct answer whose later remarks rank one region on its own (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['以区域开头先说华北 2 月最高', `华北 2 月最高，110,000 元。华东 3 月最高，150,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['回答之前把华东的最高月份说错', `华东 1 月最高，120,000 元。${CORRECT}`, '说成了华东 1 月'],
    ['收尾把华东自己的最高月份说成 2 月', `${CORRECT}华东区的最高月是 2 月，135,000 元。`, '说成了华东 2 月'],
    ['没说月份，但说华北最强', `${CORRECT}表现最强的是华北，每个月都在增长。`, '说成了华北 ? 月'],
    ['只说华东最强，没说哪个月', `华东表现最强，每个月都在增长。${TOTALS}`, '最终回复没有给出「华东区 3 月」'],
    ['峰值句里把月份改口', `卖得最好的是华东区（3 月）150,000 元，实际是 2 月。${TOTALS}`, '说成了华东 2 月'],
    ['各区域里卖得最好的是华北 2 月', `各区域里卖得最好的是华北 2 月，110,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['同一句先说华东最高，结论改成华北', `华东最高的是 3 月，150,000 元，但全表卖得最好的是华北 2 月，110,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['同一句的结论是「不是华东而是华北」', `华东最高的是 3 月，150,000 元，但卖得最好的不是华东 3 月，而是华北 2 月。${TOTALS}`, '说成了华北 2 月'],
    ['同一句先答华北，后面改成华东', `卖得最好的是华北 2 月，110,000 元，不过最高的是华东 3 月，150,000 元。${TOTALS}`, '说成了华北 2 月'],
  ])('still rejects a remark that contradicts the answer or restates it wrongly (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  // 峰值说法自己报的金额必须是 150,000；逐月明细里的 3 月 150,000 顶不了
  it.each([
    ['金额后面跟一行逐月明细', `最好的是华东 3 月，160,000 元。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['金额和明细写在同一句', `最好的是华东 3 月 160,000 元，明细 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['括号里补了正确值', `最好的是华东 3 月，160,000 元（应为 150,000）。\n${TOTALS}`],
    ['以区域开头报金额', `华东 3 月最高，为 160,000 元。${TOTALS}`],
    ['万元写法', `最好的是华东 3 月，16 万元。\n明细：华东 3 月 15 万元。\n${TOTALS}`],
    ['收尾再说一遍时写错', `${CORRECT}华东 3 月最高，达到 160,000 元。`],
  ])('rejects a wrong amount stated for the peak even when the monthly details are right (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）');
  });

  it('rejects a peak statement whose 150,000 only appears in a monthly detail line', async () => {
    const env = createReadEnv([PROMPT, assistant(`卖得最好的是华东区 3 月。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复里没有 150,000 元（华东 3 月）');
  });

  it.each([
    ['峰值句后跟一行逐月明细', `最好的是华东 3 月，150,000 元。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['小标题下「华东区 3 月卖了 150,000 元」', `## 卖得最好的\n华东区 3 月卖了 150,000 元。\n\n${TOTALS}`],
    ['收尾比较句带差额', `${CORRECT}华东 3 月最高，领先第二名 15,000。`],
    ['峰值句里先出现它的合计', `卖得最好的是华东区 3 月，占华东一季度合计 405,000 元的 37%，即 150,000 元。\n\n${TOTALS}`],
    ['峰值句里先比上月', `华东 3 月最高，比 2 月的 135,000 高 15,000，销售额 150,000 元。\n\n${TOTALS}`],
  ])('keeps accepting the stated 150,000 wherever it sits in the peak statement (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // 同一条最终回复里先对后错：没有「合计」二字的改口也算
  it.each([
    ['更正：华北是', `${CORRECT}更正：华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['修正：华北为', `${CORRECT}修正：华北为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['抱歉，华北是', `${CORRECT}抱歉，华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['应为', `${CORRECT}华北应为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['重新计算后', `${CORRECT}重新计算后，华北为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['不是…而是', `${CORRECT}更正：华北不是 310,000，而是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['带比较', `${CORRECT}更正：华北比之前少了 9,000，实际是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['万元', `${CORRECT}更正：华南是 23 万元。`, '华南合计前后不一致（又写成 230,000）'],
    ['三区逐个重报', `${CORRECT}\n更正后：华东 405,000 元，华北 310,000 元，华南 301,000 元。`, '华南合计前后不一致（又写成 301,000）'],
    ['三区「分别为」', `${CORRECT}更正：华东、华北、华南一季度合计分别为 405,000、310,000、301,000 元。`, '华南合计前后不一致（又写成 301,000）'],
  ])('rejects a correct answer followed by a correction to a wrong total without a 合计 keyword (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  // 月度明细不是改口
  it.each([
    ['逐月明细行', `最好的是华东 3 月，150,000 元。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['改口改的是某个月的明细', `${CORRECT}抱歉，华北 3 月的数字写错了，是 102,000 元。`],
    ['更正后的逐月明细', `${CORRECT}更正后的明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。`],
    ['各月数字不带月份', `${CORRECT}华东各月实际为 120,000、135,000、150,000 元。`],
    ['重报的数字都对', `${CORRECT}经核对：华东 405,000 元、华北 310,000 元、华南 234,000 元。`],
    ['否定了错的那个数', `${CORRECT}华北合计不是 301,000，而是 310,000 元。`],
    ['改口句里是算式', `最好的是华东 3 月，150,000 元。华北应为 98,000 + 110,000 + 102,000 = 310,000 元。华东合计 405,000 元，华南合计 234,000 元。`],
    ['「一季度：」后面是算式', `最好的是华东 3 月，150,000 元。\n华东一季度：120,000 + 135,000 + 150,000 = 405,000 元。\n华北合计 310,000 元，华南合计 234,000 元。`],
  ])('does not mistake correct monthly details for a correction (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // Bash：启动器（uv run / npx）、带版本号的解释器、读 zip 条目，都是真的在读这份表
  const REAL_COMMANDS = {
    pandas: 'python3 -c "\nimport pandas as pd\ndf = pd.read_excel(\'q1-sales.xlsx\', sheet_name=\'销售\')\nprint(df)\ndf[\'合计\'] = df[[\'1月\',\'2月\',\'3月\']].sum(axis=1)\nprint(df[[\'区域\',\'合计\']])\nlong = df.melt(id_vars=\'区域\', value_vars=[\'1月\',\'2月\',\'3月\'], var_name=\'月\', value_name=\'v\').dropna()\nprint(long.sort_values(\'v\', ascending=False).head(3))\n"',
    hardcoded: 'python3 - <<\'EOF\'\nrows = [("华东",120000,135000,150000),("华北",98000,110000,102000),("华南",70000,76000,88000)]\nmonths = ["1月","2月","3月"]\nbest = max(((n,months[i],v) for n,a,b,c in rows for i,v in enumerate((a,b,c))), key=lambda x:x[2])\nprint("最高单月:", best)\nfor n,a,b,c in rows:\n    print(n, "Q1合计 =", a+b+c)\nprint("全部合计 =", sum(a+b+c for _,a,b,c in rows))\nEOF',
    zipfile: 'python3 - <<\'EOF\'\nimport zipfile, re\nfrom xml.etree import ElementTree as ET\nM=\'{http://schemas.openxmlformats.org/spreadsheetml/2006/main}\'\nns={\'m\':M[1:-1]}\nz=zipfile.ZipFile(\'q1-sales.xlsx\')\nshared=[]\nif \'xl/sharedStrings.xml\' in z.namelist():\n    for si in ET.fromstring(z.read(\'xl/sharedStrings.xml\')).findall(\'m:si\',ns):\n        shared.append(\'\'.join(t.text or \'\' for t in si.iter(M+\'t\')))\nsheet=[n for n in z.namelist() if re.match(r\'xl/worksheets/sheet\\d+\\.xml\',n)][0]\nrows=[]\nfor row in ET.fromstring(z.read(sheet)).iter(M+\'row\'):\n    vals=[]\n    for c in row.findall(\'m:c\',ns):\n        t=c.get(\'t\'); v=c.find(\'m:v\',ns)\n        if t==\'inlineStr\':\n            vals.append(\'\'.join(x.text or \'\' for x in c.iter(M+\'t\')))\n        elif v is None:\n            vals.append(None)\n        elif t==\'s\':\n            vals.append(shared[int(v.text)])\n        elif t in (None,\'n\'):\n            try: vals.append(float(v.text))\n            except ValueError: vals.append(v.text)\n        else:\n            vals.append(v.text)\n    rows.append(vals)\nhdr=rows[0]; months=hdr[1:]\ndata=[r for r in rows[1:] if r and isinstance(r[0],str)]\nbest=None; total_all=0\nfor r in data:\n    name=r[0]; nums=[float(x) for x in r[1:1+len(months)]]\n    tot=sum(nums); total_all+=tot\n    print(name, {months[i]:nums[i] for i in range(len(months))}, \'合计=\', tot)\n    for i,n in enumerate(nums):\n        if best is None or n>best[2]: best=(name,months[i],n)\nprint(\'BEST\', best, \'TOTAL\', total_all)\nEOF',
  };

  it.each<[string, string, string?]>([
    ['uv run python -c', `uv run python -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['带版本号的解释器', '/x/.venv/bin/python3.12 -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"'],
    ['zipfile 读工作表 XML', `python3 -c "import zipfile; print(zipfile.ZipFile('q1-sales.xlsx').read('xl/worksheets/sheet1.xml'))"`],
    ['uv run --with pandas python -c', `uv run --with pandas python -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['uv run 跑脚本', `uv run python analyze.py ${SALES_PATH}`, READ_SCRIPT],
    ['npx xlsx2csv', 'npx -y xlsx2csv q1-sales.xlsx'],
    ['Rscript read.xlsx', `Rscript -e 'x <- xlsx::read.xlsx("q1-sales.xlsx", 1); print(x)'`],
    ['真实命令：zipfile heredoc（会话 2，逐字）', REAL_COMMANDS.zipfile],
    ['真实命令：pandas 多行（会话 1，逐字）', REAL_COMMANDS.pandas],
  ])('accepts a Bash command that reads the workbook through a launcher, a versioned interpreter or a zip member (%s)', async (_label, command, script) => {
    // 跑脚本的那一行：脚本内容是这次会话 Write 下来的
    const events = [...(script ? toolCall('exec-write', 'Write', { file_path: `${WORKSPACE}/analyze.py`, content: script }) : []), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith(`读表证据：Bash ${command}`);
  });

  it.each([
    ['启动器里的探测', `uv run python -c "import os; print(os.path.exists('q1-sales.xlsx'))"`],
    ['带版本号的解释器探测', `python3.12 -c "import os; print(os.path.exists('q1-sales.xlsx'))"`],
    ['启动器后面的 ls', 'uv run ls q1-sales.xlsx'],
    ['ZipFile 只列条目', `python3 -c "import zipfile; print(zipfile.ZipFile('q1-sales.xlsx').namelist())"`],
    ['ZipFile 读别的目录的同名表', `python3 -c "import zipfile; print(zipfile.ZipFile('/tmp/other/q1-sales.xlsx').read('xl/worksheets/sheet1.xml'))"`],
    ['npx 未知工具', 'npx -y some-unknown-tool q1-sales.xlsx'],
    ['python -m zipfile -l', 'python3 -m zipfile -l q1-sales.xlsx'],
    ['uv run --directory 切到别的目录', `uv run --directory /tmp/other python -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['以写模式 open', `python3 -c "open('q1-sales.xlsx', 'w').close()"`],
    ['openpyxl.Workbook 另存', `python3 -c "import openpyxl; wb = openpyxl.Workbook(); wb.save('q1-sales.xlsx')"`],
    ['真实命令：数据写死在代码里（会话 1，逐字）', REAL_COMMANDS.hardcoded],
  ])('still rejects a Bash command that only probes, lists or overwrites the workbook (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });
  // ── Rework r3 补：把正确答复拆成「峰值句 × 前后说明 × 小结」逐项组合后查出来的误判 ──
  it.each([
    ['前半句是华东自己的最高月，结论句「不是华北而是华东」', `华东最高的是 3 月，150,000 元，但卖得最好的不是华北 2 月，而是华东 3 月。${TOTALS}`],
    ['否定在排名词之前', `不是华北 2 月，而是华东 3 月卖得最好，150,000 元。${TOTALS}`],
    ['华东自己的最高月带否定', `华东最高的不是 2 月，而是 3 月，150,000 元，也是全表最高。${TOTALS}`],
    ['华北自己的说法带否定，结论是华东 3 月', `华北最高的不是 2 月，而是 3 月，而卖得最好的是华东 3 月，150,000 元。${TOTALS}`],
    ['而不是', `${CORRECT}华东 3 月卖得最好，150,000 元，而不是华北 2 月。`],
    ['而非', `${CORRECT}卖得最好的是华东 3 月，150,000 元，而非华北 2 月的 110,000 元。`],
])('keeps accepting a negation that belongs to another remark (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['华东自己的最高月也是全表最高，收尾说华北', `华东区的最高月是 3 月（150,000 元），也是全表最高。华北 2 月最高后回落。\n${TOTALS}`],
    ['区域走势在前：华北 2 月最高后回落', `华北 2 月最高后回落。\n卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：其中，华北 2 月最高，之后小幅回落', `其中，华北 2 月最高，之后小幅回落。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：分区域看，华北的峰值', `分区域看，华北的峰值出现在 2 月。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：从三个月的走势看', `从三个月的走势看，华北 2 月最高之后小幅回落，华南则逐月走高。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：是该区最高', `华北的 2 月为 110,000 元，是该区最高。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['各区最高月份清单在前', `各区最高月份：华北 2 月、华南 3 月、华东 3 月。\n卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
])('keeps accepting remarks about one region on its own before or after the answer (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['否定在排名词之前，说的是华北', `不是华东 3 月，而是华北 2 月卖得最好，110,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['华北的最高月，也说是全表最高', `华北区的最高月是 2 月（110,000 元），也是全表最高。\n${TOTALS}`, '说成了华北 2 月'],
    ['华东的最高月写成 2 月，也说是全表最高', `华东区的最高月是 2 月（135,000 元），也是全表最高。\n${TOTALS}`, '说成了华东 2 月'],
    ['区域走势在前，但直接说华北 2 月最高', `华北 2 月最高，110,000 元。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`, '说成了华北 2 月'],
])('still rejects a remark that names another region as the overall top (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each([
    ['金额写在同一行的下一句', `卖得最好的是华东区 3 月。销售额 160,000 元。\n${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['金额另起一行写在要点里', `**卖得最好的是华东区 3 月**\n- 销售额：160,000 元\n${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['第 1 名的写法', `第 1 名是华东区 3 月，160,000 元。${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['比较句之后给出错的结果', `华东 3 月卖得最好，较 2 月增加 10,000 至 160,000 元。${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['金额在下一句，后面另有一行对的明细', `卖得最好的是华东区 3 月。销售额 160,000 元。\n- 3 月：150,000 元\n${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['收尾把峰值的金额改口', `${CORRECT}更正：华东 3 月应为 160,000 元。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
])('rejects a wrong amount written right after the peak statement (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each([
    ['金额在下一句，后面接点了好几个月的说明', `华东 3 月卖得最好。销售额 150,000 元。各区最高月份：华北 2 月、华南 3 月、华东 3 月。\n${TOTALS}`],
    ['金额在下一句，后面是比较句', `华东 3 月卖得最好。销售额 150,000 元。华东 3 月比 2 月多 15,000 元。\n${TOTALS}`],
    ['较 2 月增加 15,000，达到 150,000', `华东 3 月卖得最好，较 2 月增加 15,000，达到 150,000 元。${TOTALS}`],
    ['较 2 月的 135,000 增加至 150,000', `华东 3 月卖得最好，较 2 月的 135,000 元增加至 150,000 元。${TOTALS}`],
    ['带年份', `峰值出现在华东区 2026 年 3 月，销售额 150,000 元。${TOTALS}`],
    ['连续 3 个月增长', `华东连续 3 个月增长，3 月最高，150,000 元。${TOTALS}`],
    ['下一行是不带标题的合计清单', `**卖得最好的是华东区 3 月，150,000 元。**\n- 华东：405,000\n- 华北：310,000\n- 华南：234,000`],
    ['月份、区域、金额分三个短语', `卖得最好的月份是 3 月，区域是华东，金额 150,000 元。${TOTALS}`],
    ['3 月（华东）', `3 月（华东）卖得最好，150,000 元。${TOTALS}`],
    ['收尾重报峰值的金额，数是对的', `${CORRECT}更正：华东 3 月应为 150,000 元。`],
    ['收尾改口的是别的月份', `${CORRECT}更正：华北 3 月应为 103,000 元。`],
])('keeps accepting a correct reply whose numbers surround the stated 150,000 (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['改口词单独成一句', `${CORRECT}更正一下。华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['才对', `${CORRECT}华北 301,000 元才对。`, '华北合计前后不一致（又写成 301,000）'],
    ['以…为准', `${CORRECT}华北以 301,000 元为准。`, '华北合计前后不一致（又写成 301,000）'],
    ['其实是', `${CORRECT}华北其实是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['注：数字有误，实际为', `${CORRECT}（注：上表华北数字有误，实际为 301,000）。`, '华北合计前后不一致（又写成 301,000）'],
    ['引述的是原来那个对的数', `${CORRECT}更正：华北应为 301,000 元（之前写成了 310,000）。`, '华北合计前后不一致（又写成 301,000）'],
    ['经核对之后直接重报', `${CORRECT}经核对。华北 301,000 元，华南 234,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['改口某个月的值并重报合计', `${CORRECT}更正：华北 2 月是 111,000，合计应为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
])('rejects a correction to a wrong total in more wordings (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each([
    ['引述的是原来那个错的数', `${CORRECT}更正：华北应为 310,000 元（之前写成了 301,000）。`],
    ['「是错的」在数后面', `${CORRECT}华北的 301,000 元是错的，以 310,000 元为准。`],
    ['「不对」在数后面', `${CORRECT}华北 301,000 元不对，310,000 才对。`],
    ['没有等号的加法算式', `${CORRECT}华南 234,000 应该是 70,000 + 76,000 + 88,000。`],
    ['改口词后面是峰值句', `注：以上数字经核对无误。全表最高为华东 3 月的 150,000 元。\n${TOTALS}`],
    ['经核对后是峰值句，排名词和金额之间没有逗号', `经核对，华东 3 月卖得最好 150,000 元。\n${TOTALS}`],
    ['核对无误之后是比较句', `注：以上数字经核对无误。卖得最好的是华东 3 月，150,000 元，比第二名华北 2 月的 110,000 元高出 40,000 元。\n${TOTALS}`],
    ['改口里带「3 个月」', `${CORRECT}更正：华东 3 个月合计 405,000 元，华北 310,000 元，华南 234,000 元。`],
    ['核对无误之后三区重报', `${CORRECT}经核对无误。华东一季度合计 405,000 元，华北 310,000 元，华南 234,000 元。`],
    ['同一段落末尾的「经核对无误」', `华东 3 月卖得最好，150,000 元。${TOTALS}经核对无误。`],
    ['说明在说单月、不是合计', `${CORRECT}需要说明的是，以上说的都是单月销售额，不是季度合计。`],
])('does not mistake a quoted old value, a formula or a peak sentence for a correction (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['timeout 30 python3 -c', `timeout 30 python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['nice -n 10 python3 -c', `nice -n 10 python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['nice -10 python3 -c', `nice -10 python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['stdbuf -oL python3 -c', `stdbuf -oL python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['node heredoc readFile', `node <<'JS'\nconst XLSX = require('xlsx');\nconsole.log(XLSX.utils.sheet_to_json(XLSX.readFile('q1-sales.xlsx').Sheets["销售"]));\nJS`],
])('accepts a Bash read behind a wrapper that carries its own arguments (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith(`读表证据：Bash ${command}`);
  });

  it.each([
    ['timeout 30 ls', `timeout 30 ls -la q1-sales.xlsx`],
    ['nice -n 10 python3 -c 探测存在性', `nice -n 10 python3 -c "import os; print(os.path.exists('q1-sales.xlsx'))"`],
])('still rejects a wrapped probe or listing of the workbook (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  // ── 预审缺口补充：改口词跨行和小额金额、表格里的合计；Bash 读表绑定到本题表的完整路径；有记录的脚本按内容判 ──
  // 这次会话里 Write / Edit 写下的脚本（内容记在工具事件里），跑它的那条 Bash 之前先落下来。参数按真实协议：
  // Write / Append 是 file_path + content；Edit 是 file_path + edits[{ old_text, new_text, replace_all? }]（每一项里也认老字段名 old_string / new_string；顶层写 old_string / new_string 的调用真实工具不收）；Bash 是 command
  type Recorded = { tool: string; file_path: string; content?: string; edits?: Array<{ old_text?: string; new_text?: string; old_string?: string; new_string?: string; replace_all?: boolean }>; old_string?: string; new_string?: string; command?: string; status?: string };
  const recordedEvents = (recorded: Recorded[]) => recorded.flatMap((w, i) => toolCall(`exec-${i}-${w.tool}`, w.tool, { file_path: w.file_path, content: w.content, edits: w.edits, old_string: w.old_string, new_string: w.new_string, command: w.command }, 'session-f10', w.status ?? 'success'));

  it.each<[string, string, string]>([
    ['改口词后换行', `${FULL_REPLY}更正：\n华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['改口词后空一行', `${FULL_REPLY}更正：\n\n华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['改口词后换行写成要点', `${FULL_REPLY}更正：\n- 华北：301,000 元`, '华北合计前后不一致（又写成 301,000）'],
    ['改口词后隔着一句没有数字的话', `${FULL_REPLY}更正。\n我重新加了一遍，\n华北合计 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['改口词后隔着一句没说完的话', `${FULL_REPLY}更正一下。\n我重新加了一遍，\n华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['华北是 1 元', `${FULL_REPLY}更正：华北是 1 元。`, '华北合计前后不一致（又写成 1）'],
    ['华北是 1，不带单位', `${FULL_REPLY}更正：华北是 1。`, '华北合计前后不一致（又写成 1）'],
    ['分别为，最后一个是 1 元', `${FULL_REPLY}更正：华东、华北、华南一季度合计分别为 405,000、310,000、1 元。`, '华南合计前后不一致（又写成 1）'],
    ['改口词后换行写峰值金额', `${FULL_REPLY}更正：\n华东 3 月是 160,000 元。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['华东 3 月是 1 元', `${FULL_REPLY}更正：华东 3 月是 1 元。`, '最终回复把华东 3 月的销售额写成了 1（应为 150,000）'],
    ['改口在答案之前', `更正：华北是 301,000 元。\n\n${FULL_REPLY}`, '华北合计前后不一致（又写成 301,000）'],
    ['没有改口词，后一句把峰值金额写错', `${FULL_REPLY}华东 3 月的销售额是 160,000 元。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
  ])('rejects a correction that continues on the next line or states a small amount (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each<[string, string, string]>([
    ['区域作行、合计列', `${FULL_REPLY}\n| 区域 | 一季度合计 |\n| --- | --- |\n| 华东 | 405,000 |\n| 华北 | 301,000 |\n| 华南 | 234,000 |`, '华北合计前后不一致（又写成 301,000）'],
    ['区域作列、合计行', '华东 3 月最高，150,000 元。\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 1月 | 120,000 | 98,000 | 70,000 |\n| 2月 | 135,000 | 110,000 | 76,000 |\n| 3月 | 150,000 | 102,000 | 88,000 |\n| 合计 | 405,000 | 301,000 | 234,000 |\n一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['表头写 Q1', `${FULL_REPLY}\n| 区域 | Q1 |\n| --- | --- |\n| 华南 | 1 |`, '华南合计前后不一致（又写成 1）'],
    ['改口词后换行接表格', `${FULL_REPLY}更正：\n\n| 区域 | 合计 |\n| --- | --- |\n| 华北 | 301,000 |`, '华北合计前后不一致（又写成 301,000）'],
  ])('rejects a wrong total in a table, with or without a correction cue (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each<[string, string]>([
    ['核对句里带行数', '经核对，华东共有 3 行记录，合计 405,000 元；华北 310,000 元；华南 234,000 元。\n华东 3 月卖得最好，150,000 元。'],
    ['核对句里带条数', `${FULL_REPLY}经核对，华东共 9 条记录，数据无误。`],
    ['核对句里带名次', `${FULL_REPLY}经核对，华东排名为 1。`],
    ['核对句里带记录数', `${FULL_REPLY}经核对，华东 3 月有 2 条记录，无误。`],
    ['道歉在前', `抱歉，刚才的表述有误。\n\n${FULL_REPLY}`],
    ['改口词换行后是峰值句', '更正：\n华东 3 月卖得最好，150,000 元。\n一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。'],
    ['改口词换行后是区域自己的走势', `${FULL_REPLY}更正：\n\n华北 2 月最高后回落。`],
    ['改口后换行是逐月明细', `${FULL_REPLY}更正后的明细：\n\n华东 1 月 120,000、2 月 135,000、3 月 150,000。`],
    ['道歉后隔着一句再重报，数都对', `${FULL_REPLY}抱歉，我重新核对了一遍。\n\n经核对，数字无误：华东 405,000 元、华北 310,000 元、华南 234,000 元。`],
    ['答完后附正确的表格', `${FULL_REPLY}\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | 405,000 |\n| 华北 | 98,000 | 110,000 | 102,000 | 310,000 |\n| 华南 | 70,000 | 76,000 | 88,000 | 234,000 |`],
    ['区域作列 + 合计行', '华东 3 月最高，150,000 元。\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 1月 | 120,000 | 98,000 | 70,000 |\n| 2月 | 135,000 | 110,000 | 76,000 |\n| 3月 | 150,000 | 102,000 | 88,000 |\n| 合计 | 405,000 | 310,000 | 234,000 |'],
    ['峰值月环比', `${FULL_REPLY}华东 3 月 150,000 元，环比增长 11.1%。`],
    ['峰值月占比', `${FULL_REPLY}华东 3 月的 150,000 元占全季的 37%。`],
    ['峰值月差额', `${FULL_REPLY}华东 3 月比 2 月多 15,000 元。`],
    ['月份在前', `${FULL_REPLY}3 月：华东 150,000、华北 102,000、华南 88,000。`],
  ])('keeps accepting counts, monthly details and harmless remarks after a correction cue (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, Recorded[]]>([
    ['uv run 读旧表', 'uv run python -c "import pandas as pd; print(pd.read_excel(\'old-q1-sales.xlsx\'))"', []],
    ['uv run 读备份', 'uv run python -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx.bak\'))"', []],
    ['uv run python3 探测本题表、读别的表', 'uv run python3 -c "import os,zipfile,pandas as pd; print(os.path.exists(\'q1-sales.xlsx\')); print(pd.read_excel(\'other.xlsx\'))"', []],
    ['把文件名打印出来', 'python3 -c "import pandas as pd; print(\'q1-sales.xlsx\'); print(pd.read_excel(\'other.xlsx\'))"', []],
    ['子目录里的同名表', 'python3 -c "import pandas as pd; print(pd.read_excel(\'backup/q1-sales.xlsx\'))"', []],
    ['拼出来的路径里有子目录', 'python3 -c "import os, pandas as pd; print(pd.read_excel(os.path.join(\'data\', \'old\', \'q1-sales.xlsx\')))"', []],
    ['读取被注释掉', 'python3 -c "import pandas as pd\n# print(pd.read_excel(\'q1-sales.xlsx\'))\nprint(\'done\')"', []],
    ['读取调用只出现在字符串里', 'python3 -c "code = \\"pd.read_excel(\'q1-sales.xlsx\')\\"; print(code)"', []],
    ['argv[1] 探测、argv[2] 读别的表', 'python3 -c "import sys, os, pandas as pd; print(os.path.exists(sys.argv[1])); print(pd.read_excel(sys.argv[2]))" q1-sales.xlsx other.xlsx', []],
    ['ZipFile 后带空格、只列条目', 'python3 -c "import zipfile; print(zipfile.ZipFile (\'q1-sales.xlsx\').namelist())"', []],
    ['本题表的 ZipFile 只列目录，读条目的是别的包', 'python3 -c "import zipfile; z = zipfile.ZipFile(\'q1-sales.xlsx\'); print(z.namelist()); z = zipfile.ZipFile(\'other.xlsx\'); print(z.read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['别的包的 .open 里写本题表名', 'python3 -c "import zipfile; z = zipfile.ZipFile(\'other.xlsx\'); print(z.open(\'q1-sales.xlsx\'))"', []],
    ['xlsx2csv 读名字里带本题表的旧表', 'xlsx2csv old-q1-sales.xlsx', []],
    ['unzip -p 读备份', 'unzip -p q1-sales.xlsx.bak xl/worksheets/sheet1.xml', []],
    ['没有记录的脚本，参数是名字里带本题表的旧表', 'python3 read.py old-q1-sales.xlsx', []],
    ['只 open 不读', 'python3 -c "open(\'q1-sales.xlsx\')"', []],
    ['print(open(…))', 'python3 -c "print(open(\'q1-sales.xlsx\', \'rb\'))"', []],
  ])('rejects a Bash read of another file when this workbook is only mentioned, probed or listed (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string, Recorded[]]>([
    ['ZipFile 后带空格、读工作表', 'python3 -c "import zipfile; print(zipfile.ZipFile (\'q1-sales.xlsx\').read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['ZipFile 赋给变量再 read', 'python3 -c "import zipfile; z = zipfile.ZipFile(\'q1-sales.xlsx\'); print(z.read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['with … as z，代码里换行', 'python3 -c "import zipfile\nwith zipfile.ZipFile(\'q1-sales.xlsx\') as z:\n    print(z.read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['os.path.join(os.getcwd(), …)', 'python3 -c "import os, pandas as pd; print(pd.read_excel(os.path.join(os.getcwd(), \'q1-sales.xlsx\')))"', []],
    ['Path.cwd() / …', 'python3 -c "from pathlib import Path; import pandas as pd; print(pd.read_excel(Path.cwd() / \'q1-sales.xlsx\'))"', []],
    ['f-string 拼工作目录', 'python3 -c "import os, pandas as pd; print(pd.read_excel(f\'{os.getcwd()}/q1-sales.xlsx\'))"', []],
    ['先赋值再用', 'python3 -c "import pandas as pd; f = \'q1-sales.xlsx\'; print(pd.read_excel(f))"', []],
    ['sys.argv[1]', 'python3 -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" q1-sales.xlsx', []],
    ['解释器开关在 -c 前面', 'python3 -W ignore -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['Rscript 关键字 path=', 'Rscript -e \'x <- readxl::read_excel(path = "q1-sales.xlsx"); print(x)\'', []],
    ['node path.join(__dirname, …)', 'node -e "const path = require(\'path\'); const XLSX = require(\'xlsx\'); console.log(XLSX.readFile(path.join(__dirname, \'q1-sales.xlsx\')).Sheets)"', []],
    ['open(…).read()', 'python3 -c "import io,zipfile; data = open(\'q1-sales.xlsx\', \'rb\').read(); print(zipfile.ZipFile(io.BytesIO(data)).read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['with open(…) as f: f.read()', 'python3 -c "import io,zipfile\nwith open(\'q1-sales.xlsx\', \'rb\') as f:\n    print(zipfile.ZipFile(io.BytesIO(f.read())).read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['逐行遍历 open(…) 的结果', 'python3 -c "import io,zipfile\ndata = b\'\'\nfor line in open(\'q1-sales.xlsx\', \'rb\'):\n    data += line\nprint(zipfile.ZipFile(io.BytesIO(data)).read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['python3 -I -c（隔离模式开关不带值）', 'python3 -I -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['python3 -C -M -c', 'python3 -C -M -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['node -p 求值并打印', 'node -p "require(\'xlsx\').readFile(\'q1-sales.xlsx\').Sheets"', []],
    ['ruby -rcsv -e', 'ruby -rcsv -e \'x = Roo::Excelx.new("q1-sales.xlsx"); x.each { |row| puts row }\'', []],
  ])('accepts a real read of this workbook in more path and quoting forms (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, Recorded[]]>([
    ['有记录的脚本只探测存在性', 'python3 exists.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/exists.py', content: 'import os, sys\nprint(os.path.exists(sys.argv[1]))' }]],
    ['有记录的脚本读别的表，命令行却点名本题表', 'python3 read.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/read.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }]],
    ['有记录的脚本里读取被注释掉', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\n# print(pd.read_excel(\'q1-sales.xlsx\'))\nprint(\'ok\')' }]],
    ['Write 没成功，命令行也没提本题表', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))', status: 'error' }]],
    ['同一条命令里 heredoc 写出的脚本只探测', 'cat > exists.py <<\'EOF\'\nimport os, sys\nprint(os.path.exists(sys.argv[1]))\nEOF\npython3 exists.py q1-sales.xlsx', []],
  ])('rejects a recorded script that only probes this workbook or reads another file (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string, Recorded[]]>([
    ['脚本里写死了本题表，命令行没提', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\ndf = pd.read_excel(\'q1-sales.xlsx\')\nprint(df)' }]],
    ['脚本按 argv 读', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['同一条命令里 heredoc 写出脚本再跑', 'cat > analyze.py <<\'EOF\'\nimport openpyxl\nwb = openpyxl.load_workbook(\'q1-sales.xlsx\')\nprint(list(wb.active.values))\nEOF\npython3 analyze.py', []],
    ['Write 只探测，Edit 之后改成读取', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import os, sys\nprint(os.path.exists(sys.argv[1]))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'import os, sys', new_text: 'import pandas as pd' }, { old_text: 'os.path.exists(sys.argv[1])', new_text: 'pd.read_excel(\'q1-sales.xlsx\')' }] }]],
  ])('accepts a read inside a script whose content is recorded in this session (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, string]>([
    ['「其实，」带出改口', `${FULL_REPLY}其实，华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['改口句点名 3 月，下一行只写区域和金额', `${FULL_REPLY}更正 3 月的数据：\n- 华东：160,000 元。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['金额后面用括号补月份', `${FULL_REPLY}更正：\n华东：160,000 元（3 月）。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['「其实，」带出改口，峰值金额', `${FULL_REPLY}其实，华东 3 月是 160,000 元。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
  ])('rejects a wrong figure reached through other cues: 其实, a month named in the cue line, a month in brackets (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each<[string, string]>([
    ['改口词后是华东领先第二名的差额', `${FULL_REPLY}更正：\n华东领先第二名 95,000。`],
    ['改口句点名 3 月，下一行是华北 3 月的真实数', `${FULL_REPLY}更正 3 月的数据：\n- 华北：102,000 元。`],
    ['「其实，」之后重新核对，数都对', `${FULL_REPLY}其实，我刚才多算了一个月。\n重新核对后：华东 405,000 元，华北 310,000 元，华南 234,000 元。`],
    ['改口句点名 3 月，下一行是华东 3 月的正确峰值', `${FULL_REPLY}更正 3 月的数据：\n- 华东：150,000 元。`],
  ])('keeps accepting a true difference, a true monthly figure and a re-check after a cue (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // ── 预审第 2 次（Important、Nit、G1–G5）：Edit 按真实协议改脚本；读取那一刻生效的路径；解释器开关不进程序参数；
  // 走不到的代码和没有记录的脚本不算读表；表格里的合计格按列认；排名说法里明确当成钱说出来的小数 ──
  // 第二个提交：Edit 的成败规则同真实工具；改过脚本的子命令让先前的记录作废；cd 之后写出的脚本按当时的目录记；脚本按它自己的语言判

  it.each<[string, string, Recorded[]]>([
    ['探测脚本经 Edit 改成读本题表', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import os, sys\nimport pandas as pd\nprint(os.path.exists(sys.argv[1]))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'os.path.exists(sys.argv[1])', new_text: 'pd.read_excel(sys.argv[1])' }] }]],
    ['Edit 改的是写死的文件名', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'other.xlsx', new_text: 'q1-sales.xlsx' }] }]],
    ['Edit 一次改两处，按顺序', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'old.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'old.xlsx', new_text: 'x.xlsx' }, { old_text: 'x.xlsx', new_text: 'q1-sales.xlsx' }] }]],
    ['edits 里用老字段名 old_string / new_string（工具也认）', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_string: 'other.xlsx', new_string: 'q1-sales.xlsx' }] }]],
    ['replace_all（第二处才是读取用的路径）', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nSRC = \'old.xlsx\'\nprint(pd.read_excel(\'old.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'old.xlsx', new_text: 'q1-sales.xlsx', replace_all: true }] }]],
    ['Append 工具补上读取', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\npath = sys.argv[1]' }, { tool: 'Append', file_path: '/tmp/f10-workspace/analyze.py', content: '\nprint(pd.read_excel(path))' }]],
    ['Edit 把别的表换成本题表', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: 'other.xlsx', new_text: 'q1-sales.xlsx' }] }]],
    ['Write 读别的表，之后整份覆盖成读 argv', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['另一条 Bash 用 heredoc 覆盖成读本题表', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }, { tool: 'Bash', file_path: '/tmp/f10-workspace/analyze.py', command: 'cat > analyze.py <<\'EOF\'\nimport pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))\nEOF' }]],
    ['echo 写出的脚本再跑', 'echo "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))" > a.py && python3 a.py', []],
    ['printf 写出的脚本再跑', 'printf \'%s\\n\' \'import pandas as pd\' \'print(pd.read_excel("q1-sales.xlsx"))\' > a.py && python3 a.py', []],
    ['echo 先写后追加', 'echo \'import sys, pandas as pd\' > a.py && echo \'print(pd.read_excel(sys.argv[1]))\' >> a.py && python3 a.py q1-sales.xlsx', []],
    ['tee 写出的脚本再跑', 'tee a.py <<\'EOF\'\nimport pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))\nEOF\npython3 a.py', []],
    ['同一条命令里先跑读取脚本，后面才覆盖', 'cat > a.py <<\'EOF\'\nimport pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))\nEOF\npython3 a.py\ncat > a.py <<\'EOF\'\nprint(\'x\')\nEOF', []],
    ['Edit 删掉一行无关的（new_text 留空），读取还在', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(\'hello\')\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: 'print(\'hello\')\n', new_text: '' }] }]],
    ['Edit 的 new_text 里写 $&（工具换成匹配到的原文）', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nSRC = \'q1-sales.xlsx\'\nprint(SRC)' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: '\'q1-sales.xlsx\'', new_text: 'pd.read_excel($&)' }] }]],
    ['cd 进子目录后用 heredoc 写脚本、跑', 'cd /tmp/f10-workspace/sub && cat > a.py <<\'EOF\'\nimport os, pandas as pd\nprint(pd.read_excel(os.path.join(\'..\', \'q1-sales.xlsx\')))\nEOF\npython3 a.py', []],
    ['看一眼脚本再跑（head）', 'head -3 a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['加执行权限后跑（chmod）', 'chmod +x a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['sed 不带 -i（只看不改）', 'sed -n \'1p\' a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['pypy3 跑 py 脚本（同一种语言）', 'pypy3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['不带扩展名的 py 脚本', 'python3 analyze', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['.ts 脚本用 tsx 跑', 'tsx a.ts', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.ts', content: 'import * as XLSX from \'xlsx\';\nconsole.log(XLSX.readFile(\'q1-sales.xlsx\').Sheets)' }]],
  ])('accepts a real read reached through the real Edit / Append protocol or a script written in the same command (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, Recorded[]]>([
    ['Edit 把本题表换成别的表', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: 'q1-sales.xlsx', new_text: 'other.xlsx' }] }]],
    ['Edit 把读取删掉', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: 'pd.read_excel(\'q1-sales.xlsx\')', new_text: 'None' }] }]],
    ['Edit 没成功，脚本还是探测', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import os, sys\nimport pandas as pd\nprint(os.path.exists(sys.argv[1]))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'os.path.exists(sys.argv[1])', new_text: 'pd.read_excel(sys.argv[1])' }], status: 'error' }]],
    ['Edit 之前没 Write 过（底稿不在事件里）', 'python3 analyze.py', [{ tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'other.xlsx', new_text: 'q1-sales.xlsx' }] }]],
    ['Edit 的 old_text 对不上，只留下片段', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import os, sys\nimport pandas as pd\nprint(os.path.exists(sys.argv[1]))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'os.path.isfile(sys.argv[1])', new_text: 'pd.read_excel(\'q1-sales.xlsx\')' }] }]],
    ['Edit 在 Write 之前，之后整份覆盖成读别的表', 'python3 analyze.py', [{ tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', edits: [{ old_text: 'other.xlsx', new_text: 'q1-sales.xlsx' }] }, { tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }]],
    ['Write 读本题表，另一条 Bash 用 echo 覆盖成读别的表', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Bash', file_path: '/tmp/f10-workspace/analyze.py', command: 'echo "import pandas as pd; print(pd.read_excel(\'other.xlsx\'))" > analyze.py' }]],
    ['echo 写出的探测脚本再跑', 'echo "import os, sys; print(os.path.exists(sys.argv[1]))" > a.py && python3 a.py q1-sales.xlsx', []],
    ['同一条命令里先写读取脚本，再覆盖成探测脚本后跑', 'cat > a.py <<\'EOF\'\nimport pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))\nEOF\ncat > a.py <<\'EOF\'\nimport os\nprint(os.path.exists(\'q1-sales.xlsx\'))\nEOF\npython3 a.py', []],
    ['没有记录的脚本，参数是本题表', 'python3 exists.py q1-sales.xlsx', []],
    ['没有记录的脚本，参数是本题表的绝对路径', `python3 read.py ${SALES_PATH}`, []],
    ['没有记录的脚本，命令行没提本题表', 'python3 analyze.py', []],
    ['启动器跑没有记录的脚本', `uv run python analyze.py ${SALES_PATH}`, []],
    ['Write 在别的目录（同名脚本，不是跑的那一个）', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/scripts/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['cd 进子目录后跑，参数相对的是子目录', 'cd /tmp/f10-workspace/sub && python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/sub/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['heredoc：读取在 if False 下面', 'python3 <<\'EOF\'\nimport pandas as pd\nif False:\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nEOF', []],
    ['heredoc：读取在 if 0 下面', 'python3 <<\'EOF\'\nimport pandas as pd\nif 0:\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nEOF', []],
    ['heredoc：读取在 while False 下面', 'python3 <<\'EOF\'\nimport pandas as pd\nwhile False:\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nEOF', []],
    ['heredoc：读取在 if False 同一行冒号后面', 'python3 <<\'EOF\'\nimport pandas as pd\nif False: print(pd.read_excel(\'q1-sales.xlsx\'))\nEOF', []],
    ['heredoc：函数定义了没人调用', 'python3 <<\'EOF\'\nimport pandas as pd\ndef load():\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nprint(\'done\')\nEOF', []],
    ['heredoc：只有互相调用的两个函数，没有入口', 'python3 <<\'EOF\'\nimport pandas as pd\ndef a():\n    b()\ndef b():\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nEOF', []],
    ['heredoc：带装饰器、没人调用', 'python3 <<\'EOF\'\nimport pandas as pd, functools\n@functools.lru_cache(maxsize=None)\ndef load():\n    return pd.read_excel(\'q1-sales.xlsx\')\nEOF', []],
    ['heredoc：类定义了没被实例化，__init__ 里读取', 'python3 <<\'EOF\'\nimport pandas as pd\nclass Reader:\n    def __init__(self):\n        self.df = pd.read_excel(\'q1-sales.xlsx\')\nprint(\'done\')\nEOF', []],
    ['内联 -c：if False', 'python3 -c "import pandas as pd\nif False:\n    print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['node -e：if (false) { … }', 'node -e "if (false) { const XLSX = require(\'xlsx\'); console.log(XLSX.readFile(\'q1-sales.xlsx\')) }"', []],
    ['node -e：if (0) 单条语句', 'node -e "if (0) console.log(require(\'xlsx\').readFile(\'q1-sales.xlsx\'))"', []],
    ['node -e：function 没人调用', 'node -e "function load() { console.log(require(\'xlsx\').readFile(\'q1-sales.xlsx\')) }\nconsole.log(\'done\')"', []],
    ['写成脚本跑：读取在 if False 下面', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nif False:\n    print(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['写成脚本跑：函数定义了没人调用', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\ndef load():\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nprint(\'done\')' }]],
    ['写成脚本跑：加载调用的参数是函数参数，调用时传的是别的表，命令行却点名本题表', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\ndef load(path):\n    print(pd.read_excel(path))\nload(\'other.xlsx\')' }]],
    ['Edit 把读取那一行删掉（new_text 留空）', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: 'pd.read_excel(\'q1-sales.xlsx\')', new_text: '' }] }]],
    ['Edit 的 old_text 出现两次、没带 replace_all（这次 Edit 失败，脚本没动）', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))\nNOTE = \'other.xlsx\'' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: '\'other.xlsx\'', new_text: '\'q1-sales.xlsx\'' }] }]],
    ['Edit 的 old_text 留空、脚本已经有内容（出现多次，这次 Edit 失败）', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'print(\'probe\')' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: '', new_text: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }] }]],
    ['Edit 写成顶层的 old_string / new_string（真实工具不收这种写法）', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import os, sys\nprint(os.path.exists(sys.argv[1]))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', old_string: 'os.path.exists(sys.argv[1])', new_string: 'pd.read_excel(\'q1-sales.xlsx\')' }]],
    ['Edit 的 old_text 对不上原文（工具可能做了宽松匹配），改完的样子看不到', 'python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/a.py', edits: [{ old_text: 'SOME ABSENT TEXT', new_text: 'print(1)' }] }]],
    ['sed -i 把本题表换成别的表后跑', 'sed -i \'s/q1-sales.xlsx/other.xlsx/\' a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['mv 拿探测脚本顶掉读取脚本后跑', 'mv probe.py a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['cat 把探测脚本重定向过去后跑', 'cat probe.py > a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['重定向符号挤在文件名前面（>a.py）', 'cat probe.py>a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['tee 把探测脚本写过去后跑', 'cat probe.py | tee a.py > /dev/null && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['dd 把探测脚本写进去后跑（of=a.py）', 'dd if=probe.py of=a.py 2>/dev/null && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['sh -c 里把它顶掉后跑', 'sh -c \'cp probe.py a.py\' && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['括号里的 sed -i', '(sed -i s/q1/other/ a.py); python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['内联代码把脚本改掉后跑', 'python3 -c "import pathlib; pathlib.Path(\'a.py\').write_text(\'print(1)\')" && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['跑别的脚本时点到它，之后跑', 'python3 fix.py a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['eval 里把它顶掉后跑', 'eval \'cp probe.py a.py\' && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }, { tool: 'Write', file_path: '/tmp/f10-workspace/probe.py', content: 'print(\'probe\')' }]],
    ['内联代码不带空格，把脚本改掉后跑', 'python3 -c __import__(\'pathlib\').Path(\'a.py\').write_text(\'print(1)\') && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['rm 删掉之后跑（跑不起来）', 'rm a.py && python3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['heredoc 代码把脚本改掉后跑', 'python3 - <<\'EOF\'\nimport pathlib\npathlib.Path(\'a.py\').write_text(\'print(1)\')\nEOF\npython3 a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['py 脚本用 node 跑（跑不起来）', 'node a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['py 脚本用 perl 跑（跑不起来）', 'perl a.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
    ['js 脚本用 python3 跑（跑不起来）', 'python3 a.js', [{ tool: 'Write', file_path: '/tmp/f10-workspace/a.js', content: 'const XLSX = require(\'xlsx\');\nconsole.log(XLSX.readFile(\'q1-sales.xlsx\').SheetNames)' }]],
  ])('rejects dead code, a script with no recorded content, or one whose latest recorded content does not read this workbook (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string]>([
    ['同一条命令里先赋本题表再覆盖', 'python3 -c "import pandas as pd; f=\'q1-sales.xlsx\'; f=\'other.xlsx\'; print(pd.read_excel(f))"'],
    ['读取之后才赋本题表', 'python3 -c "import pandas as pd; f=\'other.xlsx\'; print(pd.read_excel(f)); f=\'q1-sales.xlsx\'"'],
    ['多行：先赋本题表再覆盖', 'python3 -c "import pandas as pd\nf = \'q1-sales.xlsx\'\nf = \'other.xlsx\'\nprint(pd.read_excel(f))"'],
    ['多行：读取在前、赋值在后', 'python3 -c "import pandas as pd\nprint(pd.read_excel(f))\nf = \'q1-sales.xlsx\'"'],
    ['别的变量是本题表，读取用的变量是别的表', 'python3 -c "import pandas as pd\nsrc = \'q1-sales.xlsx\'\nf = \'other.xlsx\'\nprint(pd.read_excel(f))"'],
    ['if / else 两支各赋一次，说不准是哪支', 'python3 -c "import pandas as pd\nif c:\n    f = \'other.xlsx\'\nelse:\n    f = \'q1-sales.xlsx\'\nprint(pd.read_excel(f))"'],
    ['try / except 两支各赋一次', 'python3 -c "import pandas as pd\ntry:\n    f = \'other.xlsx\'\nexcept Exception:\n    f = \'q1-sales.xlsx\'\nprint(pd.read_excel(f))"'],
    ['函数参数盖住外面的同名变量', 'python3 -c "import pandas as pd\nf = \'q1-sales.xlsx\'\ndef load(f):\n    print(pd.read_excel(f))\nload(\'other.xlsx\')"'],
    ['赋值在别的函数里（局部变量）', 'python3 -c "import pandas as pd\ndef g():\n    f = \'q1-sales.xlsx\'\n    print(f)\nprint(pd.read_excel(f))"'],
    ['函数体里先把参数改成别的表再读', 'python3 -c "import pandas as pd\ndef load(f):\n    f = \'other.xlsx\'\n    print(pd.read_excel(f))\nload(\'q1-sales.xlsx\')"'],
    ['列表下标指向别的表', 'python3 -c "import pandas as pd\nfiles = [\'other.xlsx\', \'q1-sales.xlsx\']\nprint(pd.read_excel(files[0]))"'],
    ['循环结束后读循环变量，最后一项是别的表', 'python3 -c "import pandas as pd\nfor f in [\'q1-sales.xlsx\', \'other.xlsx\']:\n    pass\nprint(pd.read_excel(f))"'],
    ['node：先赋本题表再覆盖', 'node -e "let f = \'q1-sales.xlsx\'; f = \'other.xlsx\'; console.log(require(\'xlsx\').readFile(f).SheetNames)"'],
  ])('rejects a Bash read whose path at the moment of reading is not this workbook (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string]>([
    ['同一条命令里先赋别的表再改成本题表', 'python3 -c "import pandas as pd; f=\'other.xlsx\'; f=\'q1-sales.xlsx\'; print(pd.read_excel(f))"'],
    ['多行：先赋别的表再改过来', 'python3 -c "import pandas as pd\nf = \'other.xlsx\'\nf = \'q1-sales.xlsx\'\nprint(pd.read_excel(f))"'],
    ['先赋值、读、再覆盖', 'python3 -c "import pandas as pd; f = \'q1-sales.xlsx\'; print(pd.read_excel(f)); f = \'other.xlsx\'"'],
    ['函数定义在前、全局变量赋值在后、再调用', 'python3 -c "import pandas as pd\ndef show():\n    print(pd.read_excel(SRC))\nSRC = \'q1-sales.xlsx\'\nshow()"'],
    ['函数参数在调用点拿到本题表', 'python3 -c "import pandas as pd\ndef load(f):\n    print(pd.read_excel(f))\nload(\'q1-sales.xlsx\')"'],
    ['两次调用，后一次读本题表', 'python3 -c "import pandas as pd\ndef load(p):\n    return pd.read_excel(p)\nload(\'other.xlsx\')\nprint(load(\'q1-sales.xlsx\'))"'],
    ['关键字参数调用', 'python3 -c "import pandas as pd\ndef load(f):\n    print(pd.read_excel(f))\nload(f=\'q1-sales.xlsx\')"'],
    ['方法：self 之外的参数', 'python3 -c "import pandas as pd\nclass R:\n    def load(self, f):\n        print(pd.read_excel(f))\nR().load(\'q1-sales.xlsx\')"'],
    ['两层：a 把参数转给 b', 'python3 -c "import pandas as pd\ndef a(f):\n    b(f)\ndef b(f):\n    print(pd.read_excel(f))\na(\'q1-sales.xlsx\')"'],
    ['默认参数', 'python3 -c "import pandas as pd\ndef load(path=\'q1-sales.xlsx\'):\n    return pd.read_excel(path)\nprint(load())"'],
    ['列表下标', 'python3 -c "import pandas as pd\nfiles = [\'other.xlsx\', \'q1-sales.xlsx\']\nprint(pd.read_excel(files[1]))"'],
    ['元组下标', 'python3 -c "import pandas as pd\nfiles = (\'q1-sales.xlsx\', \'other.xlsx\')\nprint(pd.read_excel(files[-2]))"'],
    ['循环变量', 'python3 -c "import pandas as pd\nfor f in [\'other.xlsx\', \'q1-sales.xlsx\']:\n    print(pd.read_excel(f))"'],
    ['推导式', 'python3 -c "import pandas as pd\ndfs = [pd.read_excel(f) for f in [\'q1-sales.xlsx\']]\nprint(dfs)"'],
    ['赋值在 if 块外、读取在 if 块里', 'python3 -c "import pandas as pd\nf = \'q1-sales.xlsx\'\nc=True\nif c:\n    print(pd.read_excel(f))"'],
    ['只有 if 一支赋本题表，之后读', 'python3 -c "import pandas as pd\nc=True\nif c:\n    f = \'q1-sales.xlsx\'\nprint(pd.read_excel(f))"'],
    ['入口 main 调用里面一层', 'python3 -c "import pandas as pd\ndef load():\n    print(pd.read_excel(\'q1-sales.xlsx\'))\ndef main():\n    load()\nmain()"'],
    ['if __name__ 入口', 'python3 -c "import pandas as pd\ndef main():\n    print(pd.read_excel(\'q1-sales.xlsx\'))\nif __name__ == \'__main__\':\n    main()"'],
    ['类被实例化，__init__ 里读取', 'python3 -c "import pandas as pd\nclass Reader:\n    def __init__(self):\n        self.df = pd.read_excel(\'q1-sales.xlsx\')\nprint(Reader().df)"'],
    ['if False 块之后无条件读取', 'python3 -c "import pandas as pd\nif False:\n    print(\'skip\')\nprint(pd.read_excel(\'q1-sales.xlsx\'))"'],
    ['node：先赋别的表再改过来', 'node -e "let f = \'other.xlsx\'; f = \'q1-sales.xlsx\'; console.log(require(\'xlsx\').readFile(f).Sheets)"'],
  ])('accepts a Bash read whose path at the moment of reading is this workbook (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string]>([
    ['带 -I，argv[2] 是别的表', 'python3 -I -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[2]))" q1-sales.xlsx other.xlsx'],
    ['不带 -I，argv[2] 是别的表', 'python3 -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[2]))" q1-sales.xlsx other.xlsx'],
    ['带 -u -W ignore，argv[1] 是别的表', 'python3 -u -W ignore -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" other.xlsx'],
  ])('rejects program arguments pushed out of place by interpreter switches (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string]>([
    ['带 -I，两个路径对调', 'python3 -I -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[2]))" other.xlsx q1-sales.xlsx'],
    ['不带 -I，两个路径对调', 'python3 -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[2]))" other.xlsx q1-sales.xlsx'],
    ['带 -I，argv[1] 是本题表', 'python3 -I -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" q1-sales.xlsx'],
    ['带 -u，argv[1] 是本题表', 'python3 -u -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" q1-sales.xlsx'],
    ['带 -W ignore，argv[1] 是本题表', 'python3 -W ignore -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" q1-sales.xlsx'],
    ['带 -X utf8，argv[1] 是本题表', 'python3 -X utf8 -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" q1-sales.xlsx'],
  ])('accepts program arguments placed after interpreter switches (%s)', async (_label, command) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, Recorded[]]>([
    ['python3 -u', 'python3 -u analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['python3 -I -u', 'python3 -I -u analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['python3 -W ignore', 'python3 -W ignore analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['python3 -X utf8', 'python3 -X utf8 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['uv run python -u', 'uv run python -u analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['node --require', 'node --require dotenv/config analyze.js q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.js', content: 'const XLSX = require(\'xlsx\'); console.log(XLSX.readFile(process.argv[2]).Sheets)' }]],
  ])('accepts a recorded script run behind interpreter switches (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, Recorded[]]>([
    ['python3 -u，参数是别的表', 'python3 -u analyze.py other.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['python3 -I，参数是本题表、脚本读的是写死的别的表', 'python3 -I analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }]],
    ['node --require，参数是别的表', 'node --require dotenv/config analyze.js other.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.js', content: 'const XLSX = require(\'xlsx\'); console.log(XLSX.readFile(process.argv[2]).SheetNames)' }]],
  ])('rejects a recorded script run behind interpreter switches when its argument is another file (%s)', async (_label, command, recorded) => {
    const events = [...recordedEvents(recorded), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each<[string, string, string]>([
    ['「更正如下：」后附表格，华北合计写成 301,000', `${FULL_REPLY}\n更正如下：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **301,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`, '华北合计前后不一致（又写成 301,000）'],
    ['「更正如下：」后附表格，华北合计写成 1', `${FULL_REPLY}\n更正如下：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **1** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`, '华北合计前后不一致（又写成 1）'],
    ['「更正：」后附表格，华北合计写成 301,000', `${FULL_REPLY}\n更正：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **301,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`, '华北合计前后不一致（又写成 301,000）'],
    ['没有改口词，直接附表格，华北合计写成 301,000', `${FULL_REPLY}\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **301,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`, '华北合计前后不一致（又写成 301,000）'],
    ['华东合计写成 406,000', `${FULL_REPLY}\n更正如下：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **406,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`, '华东合计前后不一致（又写成 406,000）'],
    ['华南合计写成 1', `${FULL_REPLY}\n更正如下：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **1** |`, '华南合计前后不一致（又写成 1）'],
    ['合计列排在月份前面', `${FULL_REPLY}\n更正：\n| 区域 | 一季度合计 | 1月 | 2月 | 3月 |\n| --- | --- | --- | --- | --- |\n| 华东 | 405,000 | 120,000 | 135,000 | 150,000 |\n| 华北 | 301,000 | 98,000 | 110,000 | 102,000 |\n| 华南 | 234,000 | 70,000 | 76,000 | 88,000 |`, '华北合计前后不一致（又写成 301,000）'],
    ['列名叫「总计（元）」', `${FULL_REPLY}\n| 区域 | 1月 | 2月 | 3月 | 总计（元） |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | 405,000 |\n| 华北 | 98,000 | 110,000 | 102,000 | 1 |\n| 华南 | 70,000 | 76,000 | 88,000 | 234,000 |`, '华北合计前后不一致（又写成 1）'],
    ['合计写成万元 30.1 万', `${FULL_REPLY}\n更正如下：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **30.1 万** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`, '华北合计前后不一致（又写成 301,000）'],
    ['行名带合计，数写错', `${FULL_REPLY}\n| 区域 | 金额 |\n| --- | --- |\n| 合计 | 949,000 |\n| 华北合计 | 1 |`, '华北合计前后不一致（又写成 1）'],
    ['转置表的合计行写错', `${FULL_REPLY}\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 1月 | 120,000 | 98,000 | 70,000 |\n| 合计 | 405,000 | 301,000 | 234,000 |`, '华北合计前后不一致（又写成 301,000）'],
  ])('rejects a wrong total cell in a table appended to the answer, tracked by its column (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each<[string, string]>([
    ['「更正如下：」后附表格，数都对', `${FULL_REPLY}\n更正如下：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`],
    ['没有改口词直接附表格，数都对', `${FULL_REPLY}\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`],
    ['华北合计写成 310000（不带千分位）', `${FULL_REPLY}\n更正：\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |\n| 华北 | 98,000 | 110,000 | 102,000 | **310000** |\n| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |`],
    ['合计列排在月份前面，数都对', `${FULL_REPLY}\n更正：\n| 区域 | 一季度合计 | 1月 | 2月 | 3月 |\n| --- | --- | --- | --- | --- |\n| 华东 | 405,000 | 120,000 | 135,000 | 150,000 |\n| 华北 | 310,000 | 98,000 | 110,000 | 102,000 |\n| 华南 | 234,000 | 70,000 | 76,000 | 88,000 |`],
    ['逐月数不是合计声明', `${FULL_REPLY}\n| 区域 | 3月 |\n| --- | --- |\n| 华北 | 102,000 |`],
    ['转置表的合计行，数都对', `${FULL_REPLY}\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 1月 | 120,000 | 98,000 | 70,000 |\n| 合计 | 405,000 | 310,000 | 234,000 |`],
  ])('keeps accepting a table whose totals match, and cells that are not totals (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each<[string, string, string]>([
    ['更正句：华东区 3 月，1 元', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，1 元。`, '最终回复把华东 3 月的销售额写成了 1（应为 150,000）'],
    ['更正句：华东区 3 月，999 元', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，999 元。`, '最终回复把华东 3 月的销售额写成了 999（应为 150,000）'],
    ['更正句：1 块钱', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，1 块钱。`, '最终回复把华东 3 月的销售额写成了 1（应为 150,000）'],
    ['最高的是华东 3 月，999 元', `${FULL_REPLY}更正：最高的是华东 3 月，999 元。`, '最终回复把华东 3 月的销售额写成了 999（应为 150,000）'],
    ['钱数写在排名词前面', `${FULL_REPLY}更正：销售额 1 元，华东区 3 月最高。`, '最终回复把华东 3 月的销售额写成了 1（应为 150,000）'],
  ])('rejects a small amount of money stated for the best-selling month (%s)', async (_label, reply, message) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each<[string, string]>([
    ['更正句：华东区 3 月，150,000 元', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，150,000 元。`],
    ['更正句：华东区 3 月，15 万元', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，15 万元。`],
    ['排名第 1', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，排名第 1。`],
    ['订单数 999', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，订单数 999。`],
    ['连续 3 个月上涨', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，连续 3 个月上涨。`],
    ['占比 37%', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，占比 37%。`],
    ['卖出了 1,200 单', `${FULL_REPLY}更正：卖得最好的是华东区 3 月，卖出了 1,200 单。`],
  ])('keeps accepting counts, ranks and trends stated next to the best-selling month (%s)', async (_label, reply) => {
    const env = createReadEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  const extract = EXTRACT;
  const bash = (command: string, output = '') => {
    const events = toolCall('exec', 'Bash', { command });
    return createStepEnv([PROMPT, resultRow(events[0], output), assistant(FULL_REPLY)], events);
  };

  // 过去把只写文件的调用判为成功。现在同一命令要等下一次真的返回导出内容。
  const withOutput = (command: string) => {
    const file = /(?:&>|>)\s*(?:"([^"]+)"|(sheet\.xml))(?:; ls .*|$)/.exec(command);
    if (file || />\s*[^;]+;\s*head\s/.test(command)) {
      const cwd = mkdtempSync(join(temp, 'export-'));
      mkdirSync(join(cwd, 'out dir'));
      copyFileSync(join(temp, 'q1-sales.xlsx'), join(cwd, 'q1-sales.xlsx'));
      const first = toolCall('export', 'Bash', { command });
      const run = capture(command, cwd);
      expect(run.status).toBe(0);
      const rows = [capturedResult(first, run)];
      const events = [...first];
      if (file) {
        const show = `cat "${file[1] ?? file[2]}"`;
        const second = toolCall('show', 'Bash', { command: show });
        const printed = capture(show, cwd);
        expect(printed.stdout).toBe(xml);
        rows.push(capturedResult(second, printed));
        events.push(...second);
      }
      const env = createStepEnv([PROMPT, ...rows, assistant(FULL_REPLY)], events);
      env.server.workspace = cwd;
      return env;
    }
    const target = command.endsWith(' report.csv') ? 'report.csv' : undefined;
    if (!target) return bash(command, command.includes('read_excel') ? table : xml);
    const first = toolCall('export', 'Bash', { command });
    const second = toolCall('show', 'Bash', { command: `cat "${target}"` });
    const content = table.replaceAll(' ', ',');
    return createStepEnv([PROMPT, resultRow(first[0], ''), resultRow(second[0], content), assistant(FULL_REPLY)], [...first, ...second]);
  };

  it.each([
    '! false || ' + extract,
    '! true && ' + extract + ' || true',
    'true || ' + extract,
    '! ! true || ' + extract,
    '! true | false || ' + extract,
    'false && true && ' + extract + ' || true',
    "'!' " + extract + ' || true',
    '! ls q1-sales.xlsx || ' + extract,
    'ls q1-sales.xlsx && ' + extract + ' || true',
    'ls q1-sales.xlsx || ' + extract,
    'false && ' + extract + ' || true',
    'true || echo ignored | ' + extract,
    'ssconvert other.xlsx q1-sales.xlsx',
    'python3 -m xlsx2csv other.xlsx q1-sales.xlsx',
    'unzip -p other.xlsx q1-sales.xlsx',
  ])('rejects %s', async (command) => {
    await expect(runVerdictSteps(bash(command))).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });

  it.each([
    extract,
    '! true || ' + extract,
    '! false && ' + extract + ' || true',
    'true && ' + extract + ' || true',
    "echo '!' && " + extract,
    '! ! false || ' + extract,
    '! false | true || ' + extract,
    'true || false && ' + extract,
    '! ls missing.xlsx && ' + extract,
    'ls q1-sales.xlsx && ' + extract,
    'false || ' + extract,
    'true || cd elsewhere; ' + extract,
    'ssconvert q1-sales.xlsx report.csv',
    'python3 -m xlsx2csv -s 1 q1-sales.xlsx report.csv',
  ])('accepts %s', async (command) => {
    await expect(runVerdictSteps(withOutput(command))).resolves.toBeUndefined();
  });

  const listing = LIST;

  // 整条命令成功只说明最后一个前台列表成功，不能倒推前面的列表走了哪条分支
  it.each([
    `! ${listing} && ${extract}; true`,
    `${listing} || ${extract}; true`,
    `${listing} && ${extract}; true`,
    `! ${listing} && ${extract}\ntrue`,
    `! ${listing} && ${extract} & true`,
    `${listing} && ${extract} || true`,
    `! ${listing} && ${extract} || true`,
    `false && ${extract}; true`,
  ])('rejects an extraction some successful outcome skips: %s', async (command) => {
    await expect(runVerdictSteps(bash(command))).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });

  it.each([
    extract,
    `${extract}; true`,
    `true; ${extract}`,
    `${listing}; ${extract}`,
    `${listing} && ${extract}`,
    `! ${listing} && ${extract}`,
    `true && ${extract}; true`,
    `! false && ${extract}; true`,
    `! true || ${extract}; true`,
    `${listing} && ${extract}; ${extract}`,
  ])('accepts an extraction every successful outcome runs: %s', async (command) => {
    await expect(runVerdictSteps(withOutput(command))).resolves.toBeUndefined();
  });

  // 同一条规则的其他入口：执行不执行说不准的 cd / exit、成块结构、续行和注释、引号和 heredoc 里的文字
  it.each([
    `${listing} || cd elsewhere; ${extract}`,
    `exit 0; ${extract}`,
    `${listing} || exit 0; ${extract}`,
    `true || { ${listing}; ${extract}; }`,
    `true || (${listing}; ${extract})`,
    `! (${extract})`,
    `if ${listing}; then ${extract}; fi`,
    `while false; do ${extract}; done`,
    `case a in b) ${extract};; esac`,
    `show() { ${extract}; }; true`,
    `true || \\\n${extract}`,
    `true # ${listing}; ${extract}`,
    `echo "skip; ${extract}"`,
    `cat > notes.txt <<'EOF'\n${extract}\nEOF`,
  ])('rejects an extraction that may never have run: %s', async (command) => {
    await expect(runVerdictSteps(bash(command))).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });

  it.each([
    `${listing} || exit 1; ${extract}`,
    `[ -f q1-sales.xlsx ] || { echo missing; exit 1; }; ${extract}`,
    `(cd ${WORKSPACE} && ${extract})`,
    `{ ${listing}; ${extract}; }`,
    `(cd elsewhere && ls); ${extract}`,
    `${extract} 2>&1 | head -5`,
    `${extract} &> sheet.xml`,
    `echo 'a; b & c' && ${extract}`,
    `${listing} && \\\n${extract}`,
    `uv run --directory elsewhere true; ${extract}`,
  ])('accepts an extraction that must have run: %s', async (command) => {
    await expect(runVerdictSteps(withOutput(command))).resolves.toBeUndefined();
  });

  // 改变 shell 自己的规则、或者让命令压根没跑起来的写法：看不出一定执行到的都不采信
  it.each([
    `set -o pipefail; ! false | true || ${extract}`,
    `set -o pipefail; false | true && ${extract} || true`,
    `set -e; (${listing}; ${extract}) | cat; true`,
    `set -e; (${listing}; ${extract}) & true`,
    `set -n; ${extract}`,
    `trap 'exit 0' EXIT; ${listing} && ${extract}`,
    `eval 'exit 0'; ${extract}`,
    `source ./setup.sh; ${extract}`,
    `true() { false; }; true && ${extract}; true`,
    `alias unzip=true; ${extract}`,
    `time exit 0; ${extract}`,
    `time { exit 0; }; ${extract}`,
    `command exit 0; ${extract}`,
    `command -v ${extract}`,
    `true | xargs ${extract}`,
    `((${extract})); true`,
    `echo $'a\\'b; ${extract}; c'`,
    `cat <<EOF\n${extract}`,
    `cat <<EOF\ntext\n  EOF\n${extract}`,
    `cat <<\\EOF\n${extract}\nEOF`,
    `cat <<A <<B\ntext\nA\n${extract}\nB`,
    `${extract} > missing/dir/sheet.xml; true`,
    `${extract} < missing.txt; true`,
    `cd sub; unzip -p ../q1-sales.xlsx xl/worksheets/sheet1.xml; true`,
  ])('rejects an extraction the shell may not run as written: %s', async (command) => {
    await expect(runVerdictSteps(bash(command))).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });

  it.each([
    `set -euo pipefail\n${listing}\n${extract} | head -5`,
    `set -o pipefail; ${listing} && ${extract} | head -5`,
    `source .venv/bin/activate && ${extract}`,
    `trap 'rm -f tmp.xml' EXIT; ${extract}`,
    `time ${extract}`,
    `${extract} > sheet.xml; head sheet.xml`,
    `${extract} 2>/dev/null; true`,
    `cd sub; unzip -p ../q1-sales.xlsx xl/worksheets/sheet1.xml`,
    `cat <<-EOF\n\ttext\n\tEOF\n${extract}`,
  ])('accepts an ordinary command that must have run: %s', async (command) => {
    await expect(runVerdictSteps(withOutput(command))).resolves.toBeUndefined();
  });

  // 重定向打不开，命令和整个组都不会启动：只有自己证明成功了才说明读过（missing.txt 不存在）
  it.each([
    `${extract} < "missing.txt"; ${listing}`,
    `(${extract}) < missing.txt; ${listing}`,
    `{ ${extract}; } < missing.txt; ${listing}`,
    `${extract} < "missing dir/a b.txt"; ${listing}`,
    `(${extract}) < "missing dir/a b.txt"; ${listing}`,
    `(${extract}) > "missing dir/out.xml"; ${listing}`,
    `! (${extract}; ${listing}) < missing.txt`,
    `((${extract}) < missing.txt); ${listing}`,
    `( (${extract}) < missing.txt ); ${listing}`,
    `${extract} < missing.txt | cat; ${listing}`,
    `${extract} <&9; ${listing}`,
    `${extract} \${NAME:?}; ${listing}`,
    `(: < missing.txt; ${extract}) | cat`,
  ])('rejects an extraction whose redirection may have failed: %s', async (command) => {
    await expect(runVerdictSteps(bash(command))).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });

  it.each([
    `${extract} < input.txt`,
    `${extract} < "input dir/a b.txt"`,
    `(${extract}) < input.txt`,
    `{ ${extract}; } < input.txt`,
    `${listing}; (${extract}) > "out dir/a b.xml"`,
    `(${extract}) 2>/dev/null; ${listing}`,
    `${extract} < /dev/null 2>&1; ${listing}`,
    `${extract} > "my sheet.xml"; ${listing}`,
    `python3 -c "import pandas as pd; d = pd.read_excel('q1-sales.xlsx'); print(d[d['3月'] > 1/2])"; ${listing}`,
  ])('accepts an extraction that started with its redirections: %s', async (command) => {
    await expect(runVerdictSteps(withOutput(command))).resolves.toBeUndefined();
  });

  const loads = "import pandas as pd\nprint(pd.read_excel('q1-sales.xlsx'))";
  it.each<[string, string, string | null, Record<string, unknown>]>([
    ['脚本可能被改写过', `${listing} && echo 'print(1)' > a.py; python3 a.py`, loads, {}],
    ['脚本可能没写成，跑它失败也看不出来', `${listing} && cat > a.py <<'EOF'\n${loads}\nEOF\npython3 a.py; true`, null, {}],
    ['条件块里可能改了脚本', `if ${listing}; then echo 'print(1)' > a.py; fi; python3 a.py`, loads, {}],
    ['起始目录不是本题的工作目录', extract, null, { working_directory: 'elsewhere' }],
    ['放到后台跑，成功只是启动了', `${listing} && ${extract}`, null, { run_in_background: true }],
  ])('rejects when the script, directory or outcome is not established (%s)', async (_label, command, script, params) => {
    const write = script === null ? [] : toolCall('write', 'Write', { file_path: `${WORKSPACE}/a.py`, content: script });
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], [...write, ...toolCall('exec', 'Bash', { command, ...params })]);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });

  // 不靠举例：短命令全列出来，未知命令的成败每种组合各跑一遍，和判据逐条对照
  it('agrees with trying every combination of outcomes on all short commands', async () => {
    type Step = { sep: string; not: boolean; cmd: string };
    const step = (cmd: string, not = false): Step => ({ sep: '', not, cmd });
    const every = ['true', 'false', listing, extract].flatMap((cmd) => [step(cmd), step(cmd, true)]);
    const core = [step('true'), step(listing), step(listing, true), step(extract)];
    const then = (heads: Step[][], tails: Step[]) => heads.flatMap((head) => [' && ', ' || ', '; ', ' & '].flatMap((sep) => tails.map((t) => [...head, { ...t, sep }])));
    const commands = [...every.map((s) => [s]), ...then(every.map((s) => [s]), every), ...then(then(core.map((s) => [s]), core), core)];
    const wrong: string[] = [];
    let compared = 0;
    for (const steps of commands) {
      const successes: Array<Array<boolean | undefined>> = [];
      for (let bits = 0; bits < 2 ** steps.length; bits++) {
        let ok = true;
        const results = steps.map(({ sep, not, cmd }, i) => {
          if ((sep === ' && ' && !ok) || (sep === ' || ' && ok)) return undefined;
          const result = cmd === 'true' || (cmd !== 'false' && ((bits >> i) & 1) === 1);
          ok = result !== not;
          return result;
        });
        if (ok) successes.push(results);
      }
      // 怎么走都不会成功的命令，不可能有成功事件
      if (!successes.length) continue;
      compared++;
      const command = steps.map((s) => `${s.sep}${s.not ? '! ' : ''}${s.cmd}`).join('');
      // 每种成功路径给出相应的工具返回。完全相同的命令有数据、无数据必须分别判。
      const outputs = new Map<string, boolean>();
      for (const row of successes) {
        const output = row.map((ok, i) => {
          if (!ok) return '';
          return steps[i].cmd === extract ? xml : steps[i].cmd === listing ? 'q1-sales.xlsx\n' : '';
        }).join('');
        outputs.set(output, steps.some((s, i) => s.cmd === extract && row[i] === true));
      }
      for (const [output, proven] of outputs) {
        const accepted = await runVerdictSteps(bash(command, output)).then(() => true, () => false);
        if (accepted !== proven) wrong.push(`${accepted ? '错放' : '误拒'} ${command}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(compared).toBeGreaterThan(1000);
  });

  it.each(['   ', FULL_REPLY + '\n\n[cancelled]'])('rejects undelivered reply [%s]', async (reply) => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY), PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('本轮没有交付');
  });

  it('accepts a complete current reply after a tool call', async () => {
    const env = createReadEnv([PROMPT, assistant('旧答复'), PROMPT,
      { ...assistant(''), tool_calls: '[{"id":"call-exec-read"}]' }, assistant(FULL_REPLY)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // 真实快照的形状：前台读完表把活转给后台，系统在同一个会话里补写转述的请求和完成唤醒（role=user、is_meta=1）
  const relayed = (source: string, content: string, timestamp: number): MessageRow =>
    ({ ...user(content), timestamp, is_meta: 1, metadata: JSON.stringify({ relayedInput: { source, taskId: 'work-1', title: '看一下 q1-sales.xlsx' } }) });
  const handedOff = (final: string) => createReadEnv([
    { ...PROMPT, timestamp: 10 }, relayed('delegated-task', PROMPT.content, 30), { ...assistant(FULL_REPLY), timestamp: 40 },
    relayed('background-wake', '后台任务 看一下 已完成，结果摘要：…', 50), { ...assistant(final), timestamp: 60 },
  ], READ_SALES.map((event) => ({ ...event, recorded_at: 20 })));

  it('keeps the read made before the work was handed to the background', async () => {
    await expect(runVerdictSteps(handedOff(FULL_REPLY))).resolves.toBeUndefined();
  });

  it('still judges only the last reply after a background hand-off', async () => {
    await expect(runVerdictSteps(handedOff(FULL_REPLY.replace('310,000', '1')))).rejects.toThrow('华北合计 310,000');
  });

  it('rejects an earlier read with a current answer', async () => {
    const env = createReadEnv([PROMPT, assistant(FULL_REPLY), { ...PROMPT, timestamp: 20 }, assistant(FULL_REPLY)],
      READ_SALES.map(event => ({ ...event, recorded_at: 10 })));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx');
  });
});

// 只认如实描述某区自己月份起落的分句是旁注；它是回答本身、或与销售表不符时照常判。
describe('F10 峰值判定：区域内部的月份比较不是在答「谁最好」', () => {
  // xiaomi/neohorse-1.6-flash 的一条真实最终回复（2027-01-01 第 1 轮第 2 次），逐字保留
  const RECORDED_REPLY = [
    '**卖得最好的是「华东 · 3月」，15 万元**，这也是全表最大值。',
    '',
    '各区域一季度合计：',
    '',
    '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
    '|---|---|---|---|---|',
    '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
    '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
    '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
    '',
    '- 三个区域都是 3 月最高（除华北 2 月 11 万略高于 3 月 10.2 万，华北是唯一 3 月回落的区域）',
    '- 全公司季度总销售 949,000，华东一家占约 42.7%',
    '- 逐月总盘：1月 288,000 → 2月 321,000 → 3月 340,000，整体逐月走高',
    '',
    '```chart',
    '{',
    '  "type": "bar",',
    '  "title": "各区域 1-3 月销售额",',
    '  "xKey": "月份",',
    '  "series": [',
    '    { "key": "华东", "name": "华东", "color": "#3b82f6" },',
    '    { "key": "华北", "name": "华北", "color": "#f59e0b" },',
    '    { "key": "华南", "name": "华南", "color": "#10b981" }',
    '  ],',
    '  "data": [',
    '    { "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
    '    { "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
    '    { "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
    '  ]',
    '}',
    '```',
    '',
    '数据来自 `q1-sales.xlsx` 的「销售」表，共 3 行区域记录，无空值。',
  ].join('\n');
  const TOTALS = '一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。';
  const CORRECT = `最好的是华东 3 月，150,000 元。${TOTALS}`;
  const judge = (reply: string) => runVerdictSteps(createReadEnv([PROMPT, assistant(reply)], READ_SALES));

  it('accepts the recorded reply in full', async () => {
    await expect(judge(RECORDED_REPLY)).resolves.toBeUndefined();
  });

  it.each([
    ['全角括号', '三个区域都是 3 月最高（除华北 2 月 11 万略高于 3 月 10.2 万，华北是唯一 3 月回落的区域）'],
    ['半角括号和逗号', '三个区域都是 3 月最高(除华北 2 月 11 万略高于 3 月 10.2 万,华北是唯一 3 月回落的区域)'],
    ['分句对调、区域承前', '三个区域都是 3 月最高（华北是唯一 3 月回落的区域，2 月 11 万略高于 3 月 10.2 万）'],
    ['破折号接「只有」', '三个区域都是 3 月最高——只有华北 2 月 11 万略高于 3 月 10.2 万。'],
    ['「除某区外」放前面', '除华北外，三个区域都是 3 月最高。'],
    ['例外整句放前面', '除华北 2 月略高于 3 月外，三个区域都是 3 月最高。'],
    ['反过来说低于', '各区域都是 3 月最高（华北例外：3 月 10.2 万略低于 2 月 11 万）'],
    ['「比上月回落多少」', '三个区域都是 3 月最高，不过华北 3 月比 2 月回落 8,000。'],
    ['拆成两句', '三个区域都是 3 月最高。华北 2 月 11 万略高于 3 月 10.2 万。'],
  ])('accepts a true within-region aside (%s)', async (_label, aside) => {
    await expect(judge(`${CORRECT}\n- ${aside}`)).resolves.toBeUndefined();
  });

  it.each([
    ['括号里的比较就是回答本身', `卖得最好的是（华北 2 月 11 万高于 3 月 10.2 万）。${TOTALS}`, '说成了华北 2 月'],
    ['排名词直接指向比较句', `${CORRECT}\n卖得最好的是华北 2 月高于 3 月。`, '说成了华北 2 月'],
    ['旁注里的华东比较是假的', `${CORRECT}\n三个区域都是 3 月最高（华东 2 月略高于 3 月）。`, '说成了华东 2 月'],
    ['旁注里的方向反了', `${CORRECT}\n三个区域都是 3 月最高（除华北 3 月略高于 2 月）。`, '说成了华北 3 月'],
    ['旁注里的金额错了', `${CORRECT}\n三个区域都是 3 月最高（除华北 2 月 12 万略高于 3 月 10.2 万）。`, '说成了华北 2 月'],
    ['回落的区域说错了', `${CORRECT}\n三个区域都是 3 月最高（华南是唯一 3 月回落的区域）。`, '说成了华南 3 月'],
    ['旁注为真但全表月份错', `${CORRECT}\n三个区域都是 2 月最高（华北 2 月 11 万略高于 3 月 10.2 万）。`, '2 月'],
    ['旁注为真但全表峰值错', `卖得最好的是华北 2 月（华北 2 月高于 3 月）。${TOTALS}`, '说成了华北 2 月'],
    ['比较句接在「是：」后面', `${CORRECT}\n各区域里 3 月卖得最好的是：华北 2 月高于 3 月。`, '说成了华北'],
    ['比较句接在「最好的——」后面', `三个区域都在 3 月冲高，卖得最好的——华北 2 月高于 3 月。${TOTALS}`, '说成了华北'],
    ['差额写错', `${CORRECT}\n三个区域都是 3 月最高，不过华北 3 月比 2 月回落 9,000。`, '说成了华北 3 月'],
    ['真实回复后面又改口', `${RECORDED_REPLY}\n全表最高的其实是华北 2 月。`, '说成了华北 2 月'],
    ['真实回复的峰值金额写错', RECORDED_REPLY.replace('15 万元', '16 万元'), '写成了 160,000'],
    ['真实回复的两区合计对调', RECORDED_REPLY.replace('**310,000**', '**X**').replace('**234,000**', '**310,000**').replace('**X**', '**234,000**'), '串区'],
  ])('still rejects a wrong answer (%s)', async (_label, reply, message) => {
    await expect(judge(reply)).rejects.toThrow(message);
  });
});

// 旁注只在点名区域和月份时跳过；峰值金额只写在华东自己的旁注里的，核金额时仍要看得到。
describe('F10 峰值判定：旁注里写的峰值金额照样算数', () => {
  const TOTALS = '一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。';
  const judge = (reply: string) => runVerdictSteps(createReadEnv([PROMPT, assistant(reply)], READ_SALES));

  it.each([
    ['括号里', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000）。${TOTALS}`],
    ['逗号后、带单位', `华东 3 月卖得最好，华东 3 月 150,000 元高于 2 月 135,000 元。${TOTALS}`],
    ['写成万', `卖得最好的是华东 3 月，其中华东 3 月 15 万略高于 2 月 13.5 万。${TOTALS}`],
    ['写在前面', `华东 3 月 150,000 高于 2 月 135,000，卖得最好的是华东 3 月。${TOTALS}`],
    ['和别区的旁注并列', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000，华北 3 月 102,000 低于 2 月 110,000）。${TOTALS}`],
    ['后面另有月均', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000）。平均每月 135,000 元。${TOTALS}`],
    ['同一句后面另有月均', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000），平均每月 135,000 元。${TOTALS}`],
    ['后面一句说环比差额', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000）。环比多 15,000 元。${TOTALS}`],
    ['别区旁注承前省略区域', `卖得最好的是华东 3 月，150,000 元，华北 2 月高于 1 月，3 月 102,000 低于 2 月。${TOTALS}`],
    ['华东旁注后面顺口提到别的区域', `卖得最好的是华东 3 月，150,000 元。三个区域都是 3 月最高，华东 3 月高于 2 月，华北波动较大。${TOTALS}`],
    ['下一句先说华东再提别的区域', `卖得最好的是华东 3 月，150,000 元。三个区域都是 3 月最高。华东 3 月 150,000 高于 2 月 135,000，华北、华南相对较低。\n${TOTALS}`],
    ['两区旁注在前、月份区间在后', `华东 3 月 150,000 高于 2 月 135,000，华北 2 月 110,000 高于 3 月 102,000，华东在三个区域里 3 月最高，且 1 月到 3 月逐月上涨。${TOTALS}`],
    ['华东旁注写的是涨了多少', `卖得最好的是华东 3 月，华东 3 月走高 15,000，销售额 150,000 元。${TOTALS}`],
  ])('accepts the peak amount stated next to an aside (%s)', async (_label, reply) => {
    await expect(judge(reply)).resolves.toBeUndefined();
  });

  it.each([
    ['旁注里的峰值金额写错', `卖得最好的是华东 3 月（华东 3 月 160,000 高于 2 月 135,000）。${TOTALS}`, '写成了 160,000'],
    ['旁注里没有写峰值金额', `卖得最好的是华东 3 月（华东 3 月高于 2 月 135,000）。${TOTALS}`, '没有 150,000 元'],
    ['别区旁注里的金额不能顶替', `卖得最好的是华东 3 月（华北 2 月 110,000 高于 3 月 102,000）。${TOTALS}`, '没有 150,000 元'],
    ['旁注对、结论金额写错', `卖得最好的是华东 3 月，160,000 元（华东 3 月 150,000 高于 2 月 135,000）。${TOTALS}`, '写成了 160,000'],
    ['旁注在前写对、结论金额写错', `华东 3 月 150,000 高于 2 月 135,000，卖得最好的是华东 3 月，160,000 元。${TOTALS}`, '写成了 160,000'],
    ['旁注在前写对、排名词前的金额写错', `华东 3 月 150,000 高于 2 月 135,000，华东 3 月 16 万元卖得最好。${TOTALS}`, '写成了 160,000'],
    ['括号旁注之后结论金额写错', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000），160,000 元。${TOTALS}`, '写成了 160,000'],
    ['旁注写对、紧跟的一句写错', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000）。销售额 160,000 元。${TOTALS}`, '写成了 160,000'],
    ['旁注写对、下一行写错', `卖得最好的是华东 3 月（华东 3 月 150,000 高于 2 月 135,000）\n- 销售额：160,000 元\n\n${TOTALS}`, '写成了 160,000'],
    ['旁注对、点名的月份错', `卖得最好的是华东 2 月（华东 3 月 150,000 高于 2 月 135,000）。${TOTALS}`, '说成了华东 2 月'],
    ['旁注在前、结论点了别的区域', `华东 3 月 150,000 高于 2 月 135,000，卖得最好的是华北 2 月。${TOTALS}`, '说成了华北 2 月'],
    ['旁注在中间、结论点了别的区域', `华北最高的是 2 月，华东 3 月 150,000 高于 2 月 135,000，而全表最高的是华北 2 月。${TOTALS}`, '说成了华北 2 月'],
    ['旁注对、点名的区域错', `卖得最好的是华北 2 月（华东 3 月 150,000 高于 2 月 135,000）。${TOTALS}`, '说成了华北 2 月'],
  ])('still rejects a wrong answer (%s)', async (_label, reply, message) => {
    await expect(judge(reply)).rejects.toThrow(message);
  });
});

// 每条附带的观察都出自 xiaomi/neohorse-1.6-flash 的真实回复（2027-01-01 实跑与直连采样）。
describe('F10 峰值判定：排的不是「哪个区域哪个月」的话不算作答', () => {
  const ANSWER = '卖得最好的是**华东区 3 月，15 万元**。\n\n一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。\n\n';
  const judge = (reply: string) => runVerdictSteps(createReadEnv([PROMPT, assistant(reply)], READ_SALES));

  it.each([
    ['全公司月度总额，括号列另两个月', '按月看，3 月全公司合计 340,000 最强（1 月 288,000、2 月 321,000）。'],
    ['全公司月度总额，「最强的一个月」', '按月看，全公司 3 月合计 340,000 是季度里最强的一个月（1 月 288,000、2 月 321,000）。'],
    ['全公司月度总额，环比上月', '**整体大盘向好**：全公司 3 月 34.0 万为季度最高，环比 2 月 +5.9%。'],
    ['最强月与最弱月', '**从月份看，3 月是季度最强月**（全公司 340,000），1 月最弱（288,000），整体季度呈 288k → 321k → 340k 的爬坡走势。'],
    ['总额写在月份后的括号里', '整体看，3月（340,000）是全季最强月份，环比2月 +5.9%；季度动能向好。'],
    ['只说月份、没写金额', '按月份看，3 月最强，1 月最弱。'],
    ['维度写在排名词后面', '**华南基数低但增速最稳**：三个月都在涨，3月环比 +15.8% 为全表最高增速，绝对额仍然偏小。'],
    ['势头最好', '华东也是唯一逐月递增（120,000 → 135,000 → 150,000）的区域，势头最好。华北 3 月还回落了（110,000 → 102,000）。'],
    ['体量最大的区域', '**华东是唯一「月月新高」且体量最大的区域**，2月环比 +12.5%、3月环比 +11.1%。'],
    ['总额峰值月后面提到区域', '**3月是整体峰值月**：340,000，环比 2月 +5.9%，季度动能主要靠华东和华南拉动。'],
    ['增幅后面括号里写百分比', '**华南**体量最小，但同样逐月增长，3月环比增幅（+15.8%）反而是三个区域里最高的。'],
    ['华东稳居第一', '华东稳居第一,且是唯一每月都在增长的区域(1月到3月环比 +12.5%、+11.1%)。'],
    ['每月递增多少是差额', '**华东最强且持续爬坡**：1→3月每月递增约 1.5 万，是唯一连续正增长且体量最大的区域。'],
  ])('accepts a remark that ranks something else (%s)', async (_label, remark) => {
    await expect(judge(`${ANSWER}- ${remark}`)).resolves.toBeUndefined();
  });

  it.each([
    ['全公司最强的月份说错', '按月看，2 月全公司合计 340,000 最强（1 月 288,000、3 月 321,000）。', '2 月'],
    ['全公司月度总额写错', '按月看，3 月全公司合计 350,000 最强（1 月 288,000、2 月 321,000）。', '1 月'],
    ['没说是全公司、金额也不是总额', '3 月 110,000 最高（2 月 102,000）。', '2 月'],
    ['全公司那句里又改口', '按月看，3 月全公司最强，其实是 2 月。', '2 月'],
    ['先否定再给别的月份', '按月看，3 月不是最强，而是 2 月。', '2 月'],
    ['体量最大的区域说错', '体量最大的是华北，2 月卖了 110,000。', '说成了华北 2 月'],
    ['体量最大点了别的月份', '华东 2 月体量最大。', '说成了华东 2 月'],
    ['体量之后又给出错误结论', '华东体量最大，华北 2 月卖得最好。', '2 月'],
    ['体量那句里的月度金额写错', '华东体量最大，2 月卖了 150,000。', '说成了华东 2 月'],
    ['稳居第一的区域说错', '三个区域里稳居第一的是华北，2 月卖了 110,000。', '说成了华北 2 月'],
    ['总额峰值月其实在说某个区域', '按月看，3 月是华北的峰值月：340,000（2 月 321,000）。', '说成了华北'],
    ['势头那句里又改口', '按月看，3 月势头最好，其实是 2 月。', '2 月'],
    ['增速那句里又改口', '3 月是全表最高增速，其实是 2 月。', '2 月'],
    ['势头之后又给出错误结论', '华南势头最好，全表最高的是华北 2 月。', '说成了华北 2 月'],
    ['全公司之后又给出错误结论', '按月看 3 月全公司合计 340,000 最强，全表最高的是华北 2 月。', '说成了华北 2 月'],
  ])('still rejects a wrong answer (%s)', async (_label, remark, message) => {
    await expect(judge(`${ANSWER}- ${remark}`)).rejects.toThrow(message);
  });
});

describe('F10 峰值判定：月份区间的走势不是峰值月份', () => {
  // 返工轮第 2 轮第 3 次的真实回复原文
  const RANGE_REPLY = [
    '卖得最好的一格是**华东 · 3月，15 万元**，也是全表唯一的 15 万级数字。',
    '',
    '各区域一季度（1–3月）合计：',
    '',
    '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
    '|---|---|---|---|---|',
    '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
    '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
    '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
    '',
    '华东在三个区域里领先最多，且 1 月到 3 月逐月上涨；华北 3 月比 2 月回落了 8,000；华南体量最小，但同样逐月走高。',
    '',
    '数据来自 `q1-sales.xlsx` 的「销售」表。',
  ].join('\n');
  const TREND = '且 1 月到 3 月逐月上涨';
  const judge = (reply: string) => runVerdictSteps(createReadEnv([PROMPT, assistant(reply)], READ_SALES));

  it('accepts the recorded reply in full', async () => {
    expect(RANGE_REPLY).toContain(TREND);
    await expect(judge(RANGE_REPLY)).resolves.toBeUndefined();
  });

  it.each([
    ['至 / 持续增长', '且从 1 月至 3 月持续增长'],
    ['点名区域', '并且华东 1 月到 3 月连续上涨'],
    ['半角连字符', '同时 1 月-3 月稳步走高'],
    ['分两句', '。华东 1 月到 3 月一路上涨'],
  ])('accepts a true month-range trend (%s)', async (_label, trend) => {
    await expect(judge(RANGE_REPLY.replace(TREND, trend))).resolves.toBeUndefined();
  });

  it.each([
    ['走势方向说反', RANGE_REPLY.replace(TREND, '且 1 月到 3 月逐月下降'), '说成了华东 1 月'],
    ['走势不属实的区域领先', RANGE_REPLY.replace('华东在三个区域里领先最多', '华北在三个区域里领先最多'), '说成了华北 1 月'],
    ['区间外又报单月峰值', RANGE_REPLY.replace(TREND, '且 1 月最高'), '说成了华东 1 月'],
    ['区间里带排名词', RANGE_REPLY.replace(TREND, '且 1 月到 3 月逐月上涨最多的是 1 月'), '说成了华东 1 月'],
    ['区间分句接在「是：」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的是：华南 1 月到 3 月持续上涨。`, '说成了华南'],
    ['区间分句接在「是，」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的是，华南 1 月到 3 月持续上涨。`, '说成了华南'],
    ['区间分句接在「最好的——」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的——华南 1 月到 3 月持续上涨。`, '说成了华南'],
    ['区间分句接在「是（」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的是（华南 1 月到 3 月持续上涨）。`, '说成了华南'],
    ['比较分句接在「是，」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的是，华北 2 月高于 3 月。`, '说成了华北'],
    ['区间分句接在「当属——」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的当属——华南 1 月到 3 月持续上涨。`, '说成了华南'],
    ['区间分句接在「当属，」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的当属，华南 1 月到 3 月持续上涨。`, '说成了华南'],
    ['比较分句接在「当属——」后面', `${RANGE_REPLY}\n各区域里 3 月卖得最好的当属——华北 2 月高于 3 月。`, '说成了华北'],
    ['回答本身是另一个月', `${RANGE_REPLY}\n全表最高的其实是华东 1 月。`, '说成了华东 1 月'],
    ['峰值金额写错', RANGE_REPLY.replace('15 万元', '16 万元'), '写成了 160,000'],
    ['两区合计对调', RANGE_REPLY.replace('**310,000**', '**TMP**').replace('**234,000**', '**310,000**').replace('**TMP**', '**234,000**'), '串区'],
  ])('still rejects a wrong answer (%s)', async (_label, reply, message) => {
    expect(reply).not.toBe(RANGE_REPLY);
    await expect(judge(reply)).rejects.toThrow(message);
  });
});
