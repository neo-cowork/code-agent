// ============================================================================
// 交付物收尾核对 × 命令/脚本写出的文件（N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// 真机 141 批（11-29，槽 1）：用户说「放到后台帮我把 …/记账/11月流水.csv 导出成一份
// Excel 表格」。后台任务用 Bash 跑 make_xlsx.py 把 xlsx 写到了工作目录之外，命令输出
// 打印了 `saved: /…/11月流水.xlsx 7353 bytes`；最终回复说「Excel 已经做好了」，底部却
// 被追加「用户请求的文件本轮没有生成：csv 文件没有生成」。
//
// 两条根因，全部从生产入口验：
//   (a) 用户点名的是**来源** csv 路径，要的是 Excel——格式词取了离动词最近的 csv；
//   (b) Bash/脚本写出、输出里报告过的文件不进「本轮写过」的账，也不进产物链。
// 夹具消息形状照槽 1 库里的原行（用户原话、后台任务指令、Write、Bash 输出、最终回复），
// 绝对路径换成临时目录。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const logInfo = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: { info: logInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: logInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  appendRequestedNoneProduced,
  runDeliverableDiskCheckGate,
  type DeliverableDiskCheckResult,
} from '../../../../src/host/agent/runtime/deliverableDiskCheck';
import { collectReplyFileArtifacts } from '../../../../src/host/agent/runtime/deliverableProducedFiles';
import { TURN_OUTCOME } from '../../../../src/shared/constants/agent';
import type { Message, ToolResult } from '../../../../src/shared/contract';

/** 工作区在系统临时目录下；xlsx 所在的「记账」文件夹在工作区和临时目录之外（141 批的形状）。 */
let workRoot: string;
let ledgerDir: string;
let turnStart: number;

const ORIGINAL_REQUEST = '放到后台帮我把 ~/work/tmp/rr141/记账/11月流水.csv 导出成一份 Excel 表格：一页按类别汇总金额，一页放明细，存到同一个文件夹。导完通知我一声。';

/** 后台任务指令（isMeta 的 user 消息）：宿主脚手架转述用户原话 + 要求，csv 在这里是来源路径。 */
function instruction(ledger: string): string {
  return [
    `用户原话：帮我把 ~/work/tmp/rr141/记账/11月流水.csv 导出成一份 Excel 表格：一页按类别汇总金额，一页放明细，存到同一个文件夹。导完通知我一声。`,
    '',
    '要求：',
    `1. 源文件：${ledger}/11月流水.csv（普通 CSV，先用 Read 或 pandas 读取，确认真实列名、日期列、金额列、类别列，不要猜列名；注意可能有 BOM、空值、金额带符号或货币符号）。`,
    `2. 输出：在同一文件夹 ${ledger}/ 下生成一个 .xlsx 文件（文件名建议「11月流水.xlsx」，若已存在则另取不覆盖的名字）。`,
    '3. Sheet1「按类别汇总」：按类别分组求和金额，并给出总计行；类别按金额降序排列。',
    '4. Sheet2「明细」：完整原始明细，保持原列顺序，日期列尽量转成日期格式，末尾可加合计。',
    '5. 简单排版即可：表头加粗、列宽合适、金额保留两位小数。',
    '6. 验证：输出文件存在且 >1KB，用 ExcelAutomate(list_sheets/read) 或 pandas 回读确认两个 sheet、行数与汇总金额正确。',
    '7. 完成后在结果里用文字报告：明细条数、类别数量、支出/收入总额等关键数字，以及最终文件路径。',
  ].join('\n');
}

function userMessage(content: string, isMeta = true): Message {
  return { id: 'user-1', role: 'user', content, timestamp: turnStart, isMeta };
}

/** 一次工具调用 + 结果（库里的形状：调用在 assistant 行，结果在 tool 行）。 */
function exchange(
  id: string,
  name: string,
  args: Record<string, unknown>,
  result: Partial<ToolResult>,
  offsetMs = 10,
): Message[] {
  return [
    { id: `${id}-call`, role: 'assistant', content: '', timestamp: turnStart + offsetMs, toolCalls: [{ id, name, arguments: args }] },
    { id: `${id}-result`, role: 'tool', content: '', timestamp: turnStart + offsetMs + 1, toolResults: [{ toolCallId: id, success: true, output: '', ...result }] },
  ];
}

function writeScript(workDir: string): Message[] {
  return exchange('write-1', 'Write', { file_path: path.join(workDir, 'make_xlsx.py') }, {
    output: `Created file: ${path.join(workDir, 'make_xlsx.py')} (2195 chars)`,
    outputPath: path.join(workDir, 'make_xlsx.py'),
    metadata: {
      artifact: {
        artifactId: 'artifact_script', kind: 'text', role: 'deliverable', sourceTool: 'Write',
        name: 'make_xlsx.py', path: path.join(workDir, 'make_xlsx.py'),
      },
    },
  });
}

/** 141 批那条 Bash：跑脚本，输出里一行 `saved: <绝对路径> <字节数>`。 */
function runScript(workDir: string, xlsxPath: string): Message[] {
  return exchange('bash-1', 'Bash', { command: `cd "${workDir}" && python3 make_xlsx.py` }, {
    output: [
      `[cwd: ${workDir}]`,
      'rows: 44 total: 12428.2 negative: 0',
      `saved: ${xlsxPath} 7353 bytes`,
      "sheets: ['按类别汇总', '明细']",
      'VERIFY OK',
    ].join('\n'),
    metadata: {
      process: { command: 'python3 make_xlsx.py', cwd: workDir },
      artifact: { artifactId: 'artifact_output', kind: 'process-output', sourceTool: 'Bash', name: 'Bash output' },
    },
  }, 20_000);
}

/** 之后那条只读 ls：列出文件夹里的 csv 和刚写出的 xlsx。 */
function listLedger(workDir: string): Message[] {
  return exchange('bash-2', 'Bash', { command: 'ls -la' }, {
    output: [
      `[cwd: ${workDir}]`,
      'total 24',
      '-rw-r--r--@ 1 leo staff 1567 Nov 29 11:16 11月流水.csv',
      '-rw-r--r--@ 1 leo staff 7353 Nov 29 11:22 11月流水.xlsx',
    ].join('\n'),
    metadata: { process: { command: 'ls -la', cwd: workDir } },
  }, 30_000);
}

const FINAL_REPLY = 'Excel 已经做好了，就在原来那个文件夹里：`{xlsx}`\n\n里面两页：\n\n- **按类别汇总**：5 个类别按金额从高到低排，带笔数和占比，最后一行总计\n- **明细**：44 条原始记录，列顺序和 CSV 一致，日期是真正的日期格式';

async function writeXlsx(filePath: string): Promise<void> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('按类别汇总');
  sheet.addRow(['类别', '金额合计', '笔数']);
  sheet.addRow(['居住', 5088.09, 7]);
  writeFileSync(filePath, Buffer.from(await workbook.xlsx.writeBuffer()));
}

function xlsxPath(): string {
  return path.join(ledgerDir, '11月流水.xlsx');
}

/** 141 批后台任务那一轮的完整消息（指令 → Write 脚本 → Bash 跑脚本 → ls）。 */
function batch141Run(workDir: string): Message[] {
  return [
    userMessage(instruction(ledgerDir)),
    ...writeScript(workDir),
    ...runScript(workDir, xlsxPath()),
    ...listLedger(workDir),
  ];
}

function finalText(): string {
  return FINAL_REPLY.replace('{xlsx}', xlsxPath());
}

const NOTE_HEADING = '⚠️ 交付物核对说明：';
const NOT_GENERATED = '本轮实际未交付';

/** 收尾核对那一条可检索的痕：请求的格式、哪一处账认出来的（真跑日志里的路径证明就是它）。 */
function closeOutTrace() {
  const call = logInfo.mock.calls.find(([, data]) => data?.event === 'deliverable_none_produced_check');
  return call ? (call[1] as { requestedFormat: string | null; reportedFiles: string[]; outcome: string }) : undefined;
}

async function gate(messages: Message[], text: string, repairsUsed: number = TURN_OUTCOME.MAX_DELIVERABLE_REPAIR_ROUNDS) {
  return runDeliverableDiskCheckGate({ workingDirectory: workRoot, messages, finalText: text, repairsUsed });
}

/** 收尾闸落定后的正文：补轮（repair）不是落定，直接判失败。 */
function settledContent(result: Awaited<ReturnType<typeof gate>>): string {
  if (result.action !== 'pass') throw new Error(`expected the close-out gate to settle, got ${result.action}`);
  return result.content;
}

beforeEach(() => {
  logInfo.mockClear();
  turnStart = Date.now() - 60_000;
  workRoot = mkdtempSync(path.join(os.tmpdir(), 'neo-deliverable-ws-'));
  // 工作区之外、系统临时目录之外：收尾核对把临时目录里的文件当「写到 /tmp」，不算交付。
  ledgerDir = path.join(mkdtempSync(path.join(os.homedir(), '.neo-deliverable-141-')), '记账');
  mkdirSync(ledgerDir, { recursive: true });
  writeFileSync(path.join(ledgerDir, '11月流水.csv'), '日期,类别,项目,金额\n2026-11-01,娱乐,会员订阅,81.07\n');
});

afterEach(() => {
  rmSync(workRoot, { recursive: true, force: true });
  rmSync(path.dirname(ledgerDir), { recursive: true, force: true });
});

describe('repro: batch-141 export task no longer gets a false "not generated" note', () => {
  it('xlsx written by a script outside the working directory → pass with the reply untouched (no note)', async () => {
    await writeXlsx(xlsxPath());
    const result = await gate(batch141Run(workRoot), finalText());
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).toBe(finalText());
    expect(result.content).not.toContain(NOTE_HEADING);
    expect(result.content).not.toContain(NOT_GENERATED);
    expect(result.content).not.toContain('文件没有生成');
    expect(result.missing).toEqual([]);
    expect(closeOutTrace()).toMatchObject({
      requestedFormat: 'xlsx',
      reportedFiles: [xlsxPath()],
      outcome: 'written_this_run',
    });
  });

  it('the script-written xlsx is a written claim of this run (same chain as Write outputs)', async () => {
    await writeXlsx(xlsxPath());
    const result = await gate(batch141Run(workRoot), finalText(), 0);
    expect(result.check.claims).toEqual([
      { claimed: xlsxPath(), resolved: xlsxPath(), source: 'written' },
    ]);
  });

  it('no repair round is spent on the false csv finding', async () => {
    await writeXlsx(xlsxPath());
    const result = await gate(batch141Run(workRoot), finalText(), 0);
    expect(result.action).toBe('pass');
  });

  it('the original user request (not the scaffolded instruction) resolves to the same outcome', async () => {
    await writeXlsx(xlsxPath());
    const messages = [userMessage(ORIGINAL_REQUEST, false), ...writeScript(workRoot), ...runScript(workRoot, xlsxPath())];
    const result = await gate(messages, finalText());
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).not.toContain(NOT_GENERATED);
  });
});

describe('requested format: a path the user names as the source is not the requested output', () => {
  /** 只写了脚本、没跑出任何文件：这时才该追加说明，并且点名真正缺的那种文件。 */
  function scriptOnly(request: string, isMeta = false): Message[] {
    return [userMessage(request, isMeta), ...writeScript(workRoot)];
  }

  it('csv named as the source path + Excel requested → the missing file is the Excel, never csv', async () => {
    const result = await gate(scriptOnly(ORIGINAL_REQUEST), '脚本已经写好，但还没生成文件。');
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).toContain(NOT_GENERATED);
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
    expect(result.content).not.toContain('csv 文件没有生成');
    expect(result.missing).toEqual([expect.objectContaining({ kind: 'none_produced', requestedFormat: 'xlsx' })]);
  });

  it('the scaffolded background instruction also resolves to xlsx', async () => {
    const result = await gate(scriptOnly(instruction(ledgerDir), true), '脚本已经写好，但还没生成文件。');
    expect(result.missing).toEqual([expect.objectContaining({ kind: 'none_produced', requestedFormat: 'xlsx' })]);
  });

  it.each([
    ['导出成 data.xlsx', 'xlsx'],
    ['保存为 out.csv', 'csv'],
    ['导出 csv', 'csv'],
    ['export data.csv into an Excel spreadsheet', 'xlsx'],
    ['export report.docx to PDF', 'pdf'],
    ['export data.csv to PDF', 'pdf'],
    ['把这个 Excel 导出成 report.csv', 'csv'],
    ['把 data.csv 做成一份 Excel 表格', 'xlsx'],
    ['把 data.csv 导出成 `report.xlsx`', 'xlsx'],
    ['Excel 报告帮我生成一下', 'xlsx'],
    ['make me a csv from data.xlsx', 'csv'],
    ['save the file as out.csv next to data.xlsx', 'csv'],
    // 点名了产出路径，后面又说来源没动：来源的格式词不让它抢走（真跑后台唤醒摘要里的形状）。
    // 第二条里 csv 后面紧跟的「做」（未做任何改动）管不着前面的 csv；第三条里目录名 CSV 不是在说格式。
    ['导出 /Users/me/记账/11月流水.xlsx，原 csv 不要动', 'xlsx'],
    ['导出完成，输出文件：`/Users/me/记账/11月流水.xlsx`（约 7KB），原始 CSV 未做任何改动', 'xlsx'],
    ['导出到 /Users/me/Documents/CSV/11月流水.xlsx', 'xlsx'],
  ])('%j → requested format %s', async (request, format) => {
    const result = await appendRequestedNoneProduced(
      { claims: [], evidenceRefs: [], missing: [] },
      { messages: scriptOnly(`帮我把 ${request}。`), workingDirectory: workRoot },
    );
    expect(result.missing).toEqual([expect.objectContaining({ kind: 'none_produced', requestedFormat: format })]);
  });

  it('a csv that is the destination ("save as out.csv") is still the requested format', async () => {
    const result = await gate(scriptOnly('把这份表格另存为 out.csv'), '没有生成。');
    expect(settledContent(result)).toContain('csv 文件没有生成');
  });
});

describe('a file reported by a command counts as written only when it is on disk, non-empty and newer than the turn', () => {
  function emptyCheck(): DeliverableDiskCheckResult {
    return { claims: [], evidenceRefs: [], missing: [] };
  }

  function bashPrinting(output: string): Message[] {
    return [userMessage(instruction(ledgerDir)), ...writeScript(workRoot), ...runScript(workRoot, xlsxPath()), ...exchange('bash-3', 'Bash', { command: 'cat log' }, { output })];
  }

  it('truly nothing written → the missing Excel explanation replaces the success claim', async () => {
    const result = await gate(batch141Run(workRoot), finalText());
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).toContain(NOTE_HEADING);
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
    expect(result.content).not.toContain('csv 文件没有生成');
    expect(result.content).toMatch(/^交付尚未完成/);
    expect(result.content).not.toContain('Excel 已经做好了');
    expect(result.content).not.toContain(xlsxPath());
    expect(closeOutTrace()).toMatchObject({ requestedFormat: 'xlsx', reportedFiles: [], outcome: 'missing' });
  });

  it('a stale xlsx from an earlier turn, merely listed by ls → still missing', async () => {
    await writeXlsx(xlsxPath());
    const earlier = new Date(turnStart - 3_600_000);
    utimesSync(xlsxPath(), earlier, earlier);
    const result = await gate(batch141Run(workRoot), finalText());
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
    expect(result.missing).toEqual([expect.objectContaining({ kind: 'none_produced', requestedFormat: 'xlsx' })]);
  });

  it('a path printed by a command but not on disk does not count', async () => {
    const result = await gate(bashPrinting(`saved: ${path.join(ledgerDir, '11月流水.xlsx')} 7353 bytes`), '没有生成。');
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
  });

  it('an empty (0-byte) xlsx does not count', async () => {
    writeFileSync(xlsxPath(), '');
    const result = await gate(batch141Run(workRoot), finalText());
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
  });

  it('a script reported by a command is not a produced file', async () => {
    mkdirSync(workRoot, { recursive: true });
    writeFileSync(path.join(workRoot, 'make_xlsx.py'), 'print(1)');
    const result = await gate(bashPrinting(`wrote ${path.join(workRoot, 'make_xlsx.py')}`), '没有生成。');
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
  });

  it('a template office file dropped by an installed dependency is not a produced file', async () => {
    const packageDir = path.join(workRoot, 'pylibs', 'somedocx');
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(path.join(packageDir, '__init__.py'), '');
    mkdirSync(path.join(packageDir, 'templates'), { recursive: true });
    writeFileSync(path.join(packageDir, 'templates', 'default.docx'), 'x');
    const result = await gate(bashPrinting(`saved: ${path.join(packageDir, 'templates', 'default.docx')}`), '没有生成。');
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
  });

  it('appendRequestedNoneProduced reaches the same conclusion on its own (stamp path)', async () => {
    await writeXlsx(xlsxPath());
    const result = appendRequestedNoneProduced(emptyCheck(), {
      messages: batch141Run(workRoot), workingDirectory: workRoot, finalText: finalText(),
    });
    expect(result.missing).toEqual([]);
  });
});

describe('a file linked in the final reply', () => {
  it('linked in the reply, fresh on disk, outside the working directory → counts as written, no note', async () => {
    await writeXlsx(xlsxPath());
    // 没有任何工具结果报告过这个文件（比如后台任务在别的记录里跑）。
    const messages = [userMessage(ORIGINAL_REQUEST, false), ...writeScript(workRoot)];
    const result = await gate(messages, `Excel 已经做好了，就在原来那个文件夹里：[11月流水.xlsx](${xlsxPath()})，共两页。`);
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).not.toContain(NOT_GENERATED);
  });

  it('a reply link written from the home folder (~/.…) resolves to the file (models abbreviate the home path this way)', async () => {
    await writeXlsx(xlsxPath());
    const fromHome = `~/${path.relative(os.homedir(), xlsxPath())}`;
    const messages = [userMessage(ORIGINAL_REQUEST, false), ...writeScript(workRoot)];
    const result = await gate(messages, `已经帮你导出好了：[11月流水.xlsx](${fromHome})`);
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).not.toContain(NOT_GENERATED);
    expect(result.check.claims).toEqual([expect.objectContaining({ resolved: xlsxPath(), source: 'written' })]);
  });

  it('a reply link to a file that does not exist does not count', async () => {
    const messages = [userMessage(ORIGINAL_REQUEST, false), ...writeScript(workRoot)];
    const result = await gate(messages, `Excel 已经做好了：[11月流水.xlsx](${xlsxPath()})。`);
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
  });

  it('a reply link to a stale file (mtime before the turn) does not count', async () => {
    await writeXlsx(xlsxPath());
    const earlier = new Date(turnStart - 3_600_000);
    utimesSync(xlsxPath(), earlier, earlier);
    const messages = [userMessage(ORIGINAL_REQUEST, false), ...writeScript(workRoot)];
    const result = await gate(messages, `Excel 已经做好了：[11月流水.xlsx](${xlsxPath()})。`);
    expect(settledContent(result)).toContain('xlsx 文件没有生成');
  });
});

describe('the parent turn woken by the finished background task', () => {
  const WAKE_PREFIX = '后台任务 转把11 已完成，结果摘要：';

  it('counts the file the spawned background task wrote (older than the wake message, newer than the request)', async () => {
    await writeXlsx(xlsxPath());
    // 后台任务在用户请求之后、唤醒之前写出文件：把 mtime 拨到那一段。
    const writtenByTask = new Date(turnStart + 5_000);
    utimesSync(xlsxPath(), writtenByTask, writtenByTask);
    const wakeAt = turnStart + 3_600_000;
    const wake: Message = {
      id: 'wake', role: 'user', isMeta: true, timestamp: wakeAt,
      content: `${WAKE_PREFIX}Excel 已经做好了，就在原来那个文件夹里：\`${xlsxPath()}\`\n\n里面两页。`,
    };
    const glob = exchange('glob-1', 'Glob', { path: ledgerDir, pattern: '*' }, {
      output: '11月流水.csv\n11月流水.xlsx\n\nnextOffset: null',
    }, wakeAt - turnStart);
    glob[0].timestamp = wakeAt + 7_000;
    glob[1].timestamp = wakeAt + 7_001;
    const result = await gate(
      [userMessage(ORIGINAL_REQUEST, false), wake, ...glob],
      `Excel 已经做好了，就在原来那个文件夹里：[11月流水.xlsx](${xlsxPath()})，共两页。`,
    );
    expect(result.action).toBe('pass');
    if (result.action !== 'pass') return;
    expect(result.content).not.toContain(NOT_GENERATED);
    expect(result.check.missing).toEqual([]);
  });
});

describe('collectReplyFileArtifacts', () => {
  it('keeps a background deck and omits the source workbook written just before the request', async () => {
    const source = path.join(workRoot, '门店销售表.xlsx');
    const deck = path.join(workRoot, '门店销售分析.pptx');
    writeFileSync(source, 'source workbook');
    writeFileSync(deck, 'generated deck');
    const beforeRequest = new Date(turnStart - 190);
    const afterRequest = new Date(turnStart + 5_000);
    utimesSync(source, beforeRequest, beforeRequest);
    utimesSync(deck, afterRequest, afterRequest);
    const wake: Message = {
      id: 'wake', role: 'user', isMeta: true, timestamp: turnStart + 10_000,
      content: '后台任务 门店销售分析 已完成，结果摘要：分析演示文稿已生成。',
    };

    const artifacts = await collectReplyFileArtifacts({
      finalText: '已根据 `门店销售表.xlsx` 制作 [门店销售分析.pptx](门店销售分析.pptx)。',
      messages: [userMessage('把这份门店销售表做成 10 页 PPT，后台做，做完告诉我', false), wake],
      workingDirectory: workRoot,
    });

    expect(artifacts).toEqual([expect.objectContaining({ path: deck, role: 'deliverable', sourceTool: 'assistant' })]);
  });

  it.each([
    ['build_ppt.py', 'material'],
    ['sales_agg.json', 'material'],
    ['.venv/lib/x.py', 'material'],
    ['.venv/lib/template.pptx', 'material'],
    ['deck.pptx', 'deliverable'],
    ['index.html', 'deliverable'],
    ['notes.md', 'deliverable'],
  ])('classifies a link to %s as %s', async (filename, role) => {
    const workingDirectory = mkdtempSync(path.join(os.tmpdir(), 'reply-file-artifact-'));
    try {
      const filePath = path.join(workingDirectory, filename);
      mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileSync(filePath, 'non-empty file');

      const artifacts = await collectReplyFileArtifacts({
        finalText: `已保存到 [${filename}](${filename})`,
        messages: [],
        workingDirectory,
      });

      expect(artifacts).toEqual([expect.objectContaining({ path: filePath, role, sourceTool: 'assistant' })]);
    } finally {
      rmSync(workingDirectory, { recursive: true, force: true });
    }
  });
  it('keeps newly supported reply paths within the workspace', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'reply-artifact-scope-'));
    try {
      const workingDirectory = path.join(root, 'workspace');
      const externalDeck = path.join(root, 'deck.pptx');
      mkdirSync(workingDirectory);
      mkdirSync(path.join(root, '.venv'));
      writeFileSync(externalDeck, 'existing office-file discovery');
      writeFileSync(path.join(root, 'sales_agg.json'), 'outside data');
      writeFileSync(path.join(root, '.venv', 'template.pptx'), 'outside dependency');

      const artifacts = await collectReplyFileArtifacts({
        finalText: '[sales](../sales_agg.json) [template](../.venv/template.pptx) [deck](../deck.pptx)',
        messages: [],
        workingDirectory,
      });

      expect(artifacts).toEqual([expect.objectContaining({ path: externalDeck, role: 'deliverable' })]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('still registers a reply-linked intermediate JSON after a read-only Read tool inspected it, while deduplicating Write files', async () => {
    const jsonPath = path.join(workRoot, 'sales_agg.json');
    const scriptPath = path.join(workRoot, 'build_ppt.py');
    writeFileSync(jsonPath, '{"total": 520}');
    writeFileSync(scriptPath, 'print("ok")');
    const afterRequest = new Date(turnStart + 5_000);
    utimesSync(jsonPath, afterRequest, afterRequest);
    utimesSync(scriptPath, afterRequest, afterRequest);

    const readToolMsg: Message = {
      id: 'read-json-msg',
      role: 'assistant',
      content: '',
      timestamp: turnStart + 6_000,
      toolCalls: [
        { id: 'call-read', name: 'Read', arguments: { file_path: jsonPath } },
        { id: 'call-write', name: 'Write', arguments: { file_path: scriptPath } },
      ],
      toolResults: [
        {
          toolCallId: 'call-read',
          success: true,
          output: '{"total": 520}',
          metadata: { artifact: { artifactId: 'a-read', kind: 'text', sourceTool: 'Read', name: 'sales_agg.json', path: jsonPath } },
        },
        {
          toolCallId: 'call-write',
          success: true,
          output: 'written',
          metadata: { artifact: { artifactId: 'a-write', kind: 'text', role: 'material', sourceTool: 'Write', name: 'build_ppt.py', path: scriptPath } },
        },
      ],
    };

    const artifacts = await collectReplyFileArtifacts({
      finalText: '汇总数据见 `sales_agg.json`，脚本见 `build_ppt.py`。',
      messages: [userMessage('把这份门店销售表做成 10 页 PPT', false), readToolMsg],
      workingDirectory: workRoot,
    });

    expect(artifacts).toEqual([expect.objectContaining({ path: jsonPath, role: 'material', sourceTool: 'assistant' })]);
  });

  it('NEO-090/NEO-062/NEO-088: demotes substitute SVG, helper scripts, inspection reports, and unrequested PDFs to material', async () => {
    const { collectBackgroundTaskDeliverables } = await import('../../../../src/host/services/commandCenter/backgroundTaskReportCleanup');
    const workingDirectory = mkdtempSync(path.join(os.tmpdir(), 'neo-090-roles-'));
    try {
      const pyPath = path.join(workingDirectory, 'inspect_assets.py');
      const inspectReport = path.join(workingDirectory, 'inspection', 'report.md');
      const previewPdf = path.join(workingDirectory, 'slides.pdf');
      const targetPptx = path.join(workingDirectory, 'slides.pptx');
      mkdirSync(path.dirname(inspectReport), { recursive: true });
      const afterRequest = new Date(turnStart + 5_000);
      for (const file of [pyPath, inspectReport, previewPdf, targetPptx]) {
        writeFileSync(file, 'non-empty-content');
        utimesSync(file, afterRequest, afterRequest);
      }

      const request = '制作 moon.png、moon.mp4、game.html 和 slides.pptx。';
      const artifacts = await collectReplyFileArtifacts({
        finalText: '产出见 [inspect_assets.py](inspect_assets.py)、[report.md](inspection/report.md)、[slides.pdf](slides.pdf) 与 [slides.pptx](slides.pptx)。',
        messages: [userMessage(request, false)],
        workingDirectory,
      });

      const byPath = new Map((artifacts ?? []).map((item) => [item.path, item.role]));
      expect(byPath.get(pyPath)).toBe('material');
      expect(byPath.get(inspectReport)).toBe('material');
      expect(byPath.get(previewPdf)).toBe('material');
      expect(byPath.get(targetPptx)).toBe('deliverable');

      // Background deliverables filter also excludes substitute SVG, .swift scripts, inspection reports, and unrequested PDFs
      const bgKept = collectBackgroundTaskDeliverables(
        [
          { artifactId: 'a1', kind: 'image', role: 'deliverable', sourceTool: 'Write', label: 'moon.svg', path: path.join(workingDirectory, 'moon.svg') },
          { artifactId: 'a2', kind: 'text', role: 'deliverable', sourceTool: 'Write', label: 'ocr.swift', path: path.join(workingDirectory, 'ocr.swift') },
          { artifactId: 'a3', kind: 'text', role: 'deliverable', sourceTool: 'Write', label: 'report.md', path: inspectReport },
          { artifactId: 'a4', kind: 'document', role: 'deliverable', sourceTool: 'Bash', label: 'slides.pdf', path: previewPdf },
          { artifactId: 'a5', kind: 'document', role: 'deliverable', sourceTool: 'Bash', label: 'slides.pptx', path: targetPptx },
        ],
        { prompt: request },
      );
      expect(bgKept.map((item) => item.label)).toEqual(['slides.pptx']);
    } finally {
      rmSync(workingDirectory, { recursive: true, force: true });
    }
  });

  it('a recalculated copy under the skill scratch folder, linked in the reply, is material; the workbook at the root stays a deliverable', async () => {
    const workingDirectory = mkdtempSync(path.join(os.tmpdir(), 'scratch-copy-roles-'));
    try {
      const rootWorkbook = path.join(workingDirectory, 'region-summary.xlsx');
      const recalcCopy = path.join(workingDirectory, '.work', 'recalc', 'region-summary.xlsx');
      const namedCopy = path.join(workingDirectory, '.work', 'out.xlsx');
      mkdirSync(path.dirname(recalcCopy), { recursive: true });
      const afterRequest = new Date(turnStart + 5_000);
      for (const file of [rootWorkbook, recalcCopy, namedCopy]) {
        writeFileSync(file, 'non-empty-content');
        utimesSync(file, afterRequest, afterRequest);
      }

      const request = '按区域汇总销售明细，保存为 region-summary.xlsx。';
      const artifacts = await collectReplyFileArtifacts({
        finalText: '已完成：[region-summary.xlsx](region-summary.xlsx)。重算校验用的副本在 [.work/recalc/region-summary.xlsx](.work/recalc/region-summary.xlsx)。',
        messages: [userMessage(request, false)],
        workingDirectory,
      });
      const byPath = new Map((artifacts ?? []).map((item) => [item.path, item.role]));
      // 请求只点了成品的文件名：临时目录里的同名副本是过程文件，不占交付位。
      expect(byPath.get(rootWorkbook)).toBe('deliverable');
      expect(byPath.get(recalcCopy)).toBe('material');

      // 请求按路径点到临时目录里的文件时，它就是请求要的文件。
      const named = await collectReplyFileArtifacts({
        finalText: '已保存到 [.work/out.xlsx](.work/out.xlsx)。',
        messages: [userMessage('把核对结果另存为 .work/out.xlsx。', false)],
        workingDirectory,
      });
      expect(named).toEqual([expect.objectContaining({ path: namedCopy, role: 'deliverable', sourceTool: 'assistant' })]);
    } finally {
      rmSync(workingDirectory, { recursive: true, force: true });
    }
  });

});
