// ============================================================================
// 命令/脚本输出里报告的新文件（N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// realrun141：脚本把 xlsx 写到工作目录之外，命令输出打印了 `saved: /…/11月流水.xlsx`，
// 但 Bash 工具结果只挂了 process-output，右栏产物只列了脚本。这里验两件事：
//   · helper：输出里哪些 token 算路径、盘上怎样才算「本轮新写出的文件」；
//   · Bash 工具真跑命令：报告过的新文件挂成产物链里的文件 artifact，列出来、点得开。
// 工作区之外的那个文件夹放在家目录下（工作区和系统临时目录都算「临时目录里的不算交付」）。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';
import { bashModule } from '../../../../../src/host/tools/modules/shell/bash';
import {
  collectReportedFilesOnDisk,
  isCommandOutputTool,
} from '../../../../../src/host/tools/artifacts/commandProducedFiles';
import { collectToolArtifactsFromMetadata } from '../../../../../src/shared/contract/artifactBlob';

vi.mock('../../../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: () => Promise.resolve(null),
}));

const allowAll: CanUseToolFn = async () => ({ allow: true });
const XLSX_BYTES = 'PK fake workbook';

function makeCtx(workingDir: string): ToolContext {
  const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    sessionId: 'reported-files-session',
    workingDir,
    abortSignal: new AbortController().signal,
    logger,
    emit: () => void 0,
    policyEnforcer: null,
  } as unknown as ToolContext;
}

let workDir: string;
/** 工作区之外、系统临时目录之外（141 批里用户点名的那个人物文件夹）。 */
let ledgerDir: string;

beforeEach(() => {
  workDir = realpathSync(mkdtempSync(join(tmpdir(), 'neo-reported-ws-')));
  ledgerDir = join(mkdtempSync(join(homedir(), '.neo-reported-ledger-')), '记账');
  mkdirSync(ledgerDir, { recursive: true });
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
  rmSync(join(ledgerDir, '..'), { recursive: true, force: true });
});

describe('isCommandOutputTool', () => {
  it('names the tools whose output is command stdout/stderr', () => {
    expect(isCommandOutputTool('Bash')).toBe(true);
    expect(isCommandOutputTool('process')).toBe(true);
    expect(isCommandOutputTool('Task_Output')).toBe(true);
    expect(isCommandOutputTool('Write')).toBe(false);
    expect(isCommandOutputTool(undefined)).toBe(false);
  });
});

describe('collectReportedFilesOnDisk', () => {
  let sinceMs: number;

  beforeEach(() => {
    sinceMs = Date.now() - 60_000;
  });

  it('returns the file that exists, is non-empty and newer than the turn, with its size', () => {
    writeFileSync(join(ledgerDir, '11月流水.xlsx'), XLSX_BYTES);
    const files = collectReportedFilesOnDisk(`saved: ${join(ledgerDir, '11月流水.xlsx')} 18 bytes`, { cwd: workDir, sinceMs });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: join(ledgerDir, '11月流水.xlsx'), sizeBytes: XLSX_BYTES.length });
  });

  it('resolves a relative path against the command cwd', () => {
    mkdirSync(join(workDir, 'out'), { recursive: true });
    writeFileSync(join(workDir, 'out', 'report.pdf'), 'pdf');
    const files = collectReportedFilesOnDisk('wrote ./out/report.pdf', { cwd: workDir, sinceMs });
    expect(files.map((file) => file.path)).toEqual([join(workDir, 'out', 'report.pdf')]);
  });

  it('a path that is only mentioned but not on disk does not count', () => {
    expect(collectReportedFilesOnDisk(`saved: ${join(ledgerDir, 'nope.xlsx')}`, { cwd: workDir, sinceMs })).toEqual([]);
  });

  it('an empty (0-byte) file does not count', () => {
    writeFileSync(join(ledgerDir, 'empty.xlsx'), '');
    expect(collectReportedFilesOnDisk(`saved: ${join(ledgerDir, 'empty.xlsx')}`, { cwd: workDir, sinceMs })).toEqual([]);
  });

  it('a file left by an earlier turn does not count', () => {
    writeFileSync(join(ledgerDir, 'old.xlsx'), 'old');
    const earlier = new Date(sinceMs - 3_600_000);
    utimesSync(join(ledgerDir, 'old.xlsx'), earlier, earlier);
    expect(collectReportedFilesOnDisk(`-rw-r--r-- 1 me staff 3 Nov 29 11:22 ${join(ledgerDir, 'old.xlsx')}`, { cwd: workDir, sinceMs })).toEqual([]);
  });

  it('files installed into dependency or cache directories are not deliverables', () => {
    for (const dir of ['node_modules/pkg', '.venv/lib/python3.9/site-packages/pkg', 'Library/Caches/pip']) {
      const file = join(workDir, dir, 'template.docx');
      mkdirSync(join(workDir, dir), { recursive: true });
      writeFileSync(file, 'x');
      expect(collectReportedFilesOnDisk(`saved: ${file}`, { cwd: workDir, sinceMs })).toEqual([]);
    }
  });

  it('a template office file inside an installed Python package is not a deliverable', () => {
    const packageDir = join(workDir, 'pylibs', 'somedocx');
    mkdirSync(join(packageDir, 'templates'), { recursive: true });
    writeFileSync(join(packageDir, '__init__.py'), '');
    writeFileSync(join(packageDir, 'templates', 'default.docx'), 'x');
    expect(collectReportedFilesOnDisk(`saved: ${join(packageDir, 'templates', 'default.docx')}`, { cwd: workDir, sinceMs })).toEqual([]);
  });

  it('the same path reported twice is listed once, and a script is not a produced file', () => {
    writeFileSync(join(ledgerDir, '11月流水.xlsx'), XLSX_BYTES);
    writeFileSync(join(workDir, 'make_xlsx.py'), 'print(1)');
    const text = [
      `saved: ${join(ledgerDir, '11月流水.xlsx')} ${XLSX_BYTES.length} bytes`,
      `again: ${join(ledgerDir, '11月流水.xlsx')}`,
      `wrote ${join(workDir, 'make_xlsx.py')}`,
    ].join('\n');
    expect(collectReportedFilesOnDisk(text, { cwd: workDir, sinceMs })).toHaveLength(1);
  });

  // 下面几条验的是「文字里哪个 token 算文件路径」：都从生产入口 collectReportedFilesOnDisk 走，
  // 把文件真建出来，解析对了才认得出；解析歪了（切错、截断）就对不上盘上的文件。
  it('a quoted path with spaces stays in one piece', () => {
    const file = join(ledgerDir, 'My Report.xlsx');
    writeFileSync(file, XLSX_BYTES);
    expect(collectReportedFilesOnDisk(`saved: \`${file}\` (2 sheets)`, { cwd: workDir, sinceMs }).map((entry) => entry.path))
      .toEqual([file]);
  });

  it('a markdown link keeps the absolute target, not the link text', () => {
    const file = join(ledgerDir, '11月流水.xlsx');
    writeFileSync(file, XLSX_BYTES);
    expect(collectReportedFilesOnDisk(`做好了：[11月流水.xlsx](${file})，共两页。`, { cwd: workDir, sinceMs }).map((entry) => entry.path))
      .toEqual([file]);
  });

  it('Chinese prose glued in front of the path: the disk decides which reading is the file', () => {
    const file = join(ledgerDir, 'a.xlsx');
    writeFileSync(file, XLSX_BYTES);
    expect(collectReportedFilesOnDisk(`已保存到${file}，共两页`, { cwd: workDir, sinceMs }).map((entry) => entry.path))
      .toEqual([file]);
  });

  it('a Windows drive-letter path is not cut at the backslashes', () => {
    const file = join(workDir, 'C:', 'Users', 'me', 'report.xlsx');
    mkdirSync(join(workDir, 'C:', 'Users', 'me'), { recursive: true });
    writeFileSync(file, XLSX_BYTES);
    // 盘符路径在非 Windows 主机上按「相对当前目录」解析，只能落到当前目录下。
    const startCwd = process.cwd();
    try {
      process.chdir(workDir);
      expect(collectReportedFilesOnDisk('saved: C:\\Users\\me\\report.xlsx\r\nok', { cwd: workDir, sinceMs }).map((entry) => entry.path))
        .toEqual([file]);
    } finally {
      process.chdir(startCwd);
    }
  });

  it.each([
    ['backup report.xlsx.bak written', 'report.xlsx'],
    ['open a.html5 in the browser', 'a.html'],
  ])('%j is not a path to %s even when that file exists', (text, lookAlike) => {
    const file = join(workDir, lookAlike);
    writeFileSync(file, XLSX_BYTES);
    expect(collectReportedFilesOnDisk(text, { cwd: workDir, sinceMs })).toEqual([]);
  });

  it.each(['console.log v1.2.3', 'Node.js and Vue.js', '生成一个 .xlsx 文件'])('%j carries no deliverable path', (text) => {
    expect(collectReportedFilesOnDisk(text, { cwd: workDir, sinceMs })).toEqual([]);
  });
});

describe('Bash tool: files the command reported writing', () => {
  async function run(command: string) {
    const handler = await bashModule.createHandler();
    return handler.execute({ command }, makeCtx(workDir), allowAll);
  }

  function fileArtifacts(meta: Record<string, unknown>) {
    return collectToolArtifactsFromMetadata(meta).filter((artifact) => artifact.path);
  }

  it('attaches a deliverable spreadsheet artifact for an xlsx the script wrote outside the working directory', async () => {
    const xlsx = join(ledgerDir, '11月流水.xlsx');
    const result = await run(`node -e "require('fs').writeFileSync(process.argv[1], '${XLSX_BYTES}'); console.log('saved: ' + process.argv[1] + ' ${XLSX_BYTES.length} bytes')" "${xlsx}"`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [artifact, ...rest] = fileArtifacts(result.meta as Record<string, unknown>);
    expect(rest).toEqual([]);
    expect(artifact).toMatchObject({
      kind: 'spreadsheet',
      role: 'deliverable',
      sourceTool: 'Bash',
      label: '11月流水.xlsx',
      path: xlsx,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    expect(artifact?.sizeBytes).toBe(XLSX_BYTES.length);
    expect(artifact?.sha256).toBeTruthy();
  });

  it('a workbook written inside the working directory and also reported in the output is attached once', async () => {
    // 工作目录里的 office 文件本来就走快照那一条（officeArtifacts）；输出里又报了一遍时不重复挂
    // （realrun 实录：同一条工具结果里同一个 artifactId 出现两次）。
    const result = await run(`printf '${XLSX_BYTES}' > 11月流水.xlsx && echo "saved: $PWD/11月流水.xlsx ${XLSX_BYTES.length} bytes"`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.meta as { artifacts?: unknown[] }).artifacts).toHaveLength(1);
    expect(fileArtifacts(result.meta as Record<string, unknown>)).toEqual([
      expect.objectContaining({ kind: 'spreadsheet', role: 'deliverable', sourceTool: 'Bash', label: '11月流水.xlsx', path: join(workDir, '11月流水.xlsx') }),
    ]);
  });

  it('also attaches non-office deliverables the command wrote inside the working directory', async () => {
    const result = await run("printf '%%PDF-1.4 fake' > report.pdf && echo \"saved: $PWD/report.pdf\"");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fileArtifacts(result.meta as Record<string, unknown>)).toEqual([
      expect.objectContaining({ kind: 'document', role: 'deliverable', sourceTool: 'Bash', label: 'report.pdf', path: join(workDir, 'report.pdf') }),
    ]);
  });

  it('does not attach a file from an earlier turn that the command merely lists', async () => {
    const xlsx = join(ledgerDir, 'old.xlsx');
    writeFileSync(xlsx, 'old');
    const earlier = new Date(Date.now() - 3_600_000);
    utimesSync(xlsx, earlier, earlier);
    const result = await run(`ls -la "${xlsx}" && echo "found: ${xlsx}"`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fileArtifacts(result.meta as Record<string, unknown>)).toEqual([]);
  });

  it('does not attach a script the command reports writing', async () => {
    const result = await run(`printf 'print(1)' > make_xlsx.py && echo "wrote $PWD/make_xlsx.py"`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fileArtifacts(result.meta as Record<string, unknown>)).toEqual([]);
  });
});
