import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ExcelJS from 'exceljs';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, Logger, ToolContext } from '../../../src/host/protocol/tools';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';
import { scanDeliverablesForPlaceholders } from '../../../src/host/agent/runtime/deliverablePlaceholderScan';
import {
  getPermissionModeManager,
  resetPermissionModeManager,
} from '../../../src/host/permissions/modes';
import {
  bundledRequirementsPath,
  hashFile,
  readyJsonPath,
  resolvePythonRoot,
  resolveResourceDir,
  venvPythonPath,
} from '../../../src/host/runtime/pythonEnv/layout';
import { getDecisionHistory, resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { resetPolicyEnforcer } from '../../../src/host/security/policyEnforcer';
import { BUILTIN_SKILLS } from '../../../src/host/services/skills/builtinSkillsData';
import {
  buildSkillInvocationContext,
  resolveSkillInvocationFromSkills,
} from '../../../src/host/services/skills/skillInvocationResolver';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { executeExcelAutomate } from '../../../src/host/tools/modules/excel/excelAutomate';
import { executeExcelGenerate } from '../../../src/host/tools/modules/network/excelGenerate';
import { executeReadXlsx } from '../../../src/host/tools/modules/network/readXlsx';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { tryRedirectSkillTempWrite } from '../../../src/host/tools/skillTempWriteRedirect';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { PermissionRequestData } from '../../../src/host/tools/types';
import { resolveScriptPath } from '../../../src/host/tools/utils/pythonBridge';

const allowAll: CanUseToolFn = async () => ({ allow: true });

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeToolCtx(workingDir: string): ToolContext {
  return {
    sessionId: 'hermetic-office-skills-session',
    agentId: 'hermetic-office-skills-agent',
    workingDir,
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => void 0,
  } as unknown as ToolContext;
}

const TWELVE_REGIONAL_ORDERS = [
  { 订单号: 'ORD-01', 区域: '华东', 销售额: 40500 },
  { 订单号: 'ORD-02', 区域: '华北', 销售额: 31500 },
  { 订单号: 'ORD-03', 区域: '华东', 销售额: 42000 },
  { 订单号: 'ORD-04', 区域: '华南', 销售额: 28000 },
  { 订单号: 'ORD-05', 区域: '华东', 销售额: 46500 },
  { 订单号: 'ORD-06', 区域: '华北', 销售额: 34500 },
  { 订单号: 'ORD-07', 区域: '华南', 销售额: 30000 },
  { 订单号: 'ORD-08', 区域: '华东', 销售额: 40000 },
  { 订单号: 'ORD-09', 区域: '华西', 销售额: 25000 },
  { 订单号: 'ORD-10', 区域: '华北', 销售额: 27000 },
  { 订单号: 'ORD-11', 区域: '华南', 销售额: 29000 },
  { 订单号: 'ORD-12', 区域: '华西', 销售额: 26000 },
];

const OPENPYXL_STUB_PY = `import xml.etree.ElementTree as ET
import zipfile

NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
NS_REL_OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS_REL_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'


def _parse_val(val_text, cell_type, shared_strings):
    if val_text is None:
        return None
    if cell_type == 's':
        idx = int(val_text)
        return shared_strings[idx] if 0 <= idx < len(shared_strings) else val_text
    if cell_type == 'b':
        return val_text == '1'
    if cell_type in ('e', 'str', 'inlineStr'):
        return val_text
    try:
        num = float(val_text)
        return int(num) if num.is_integer() else num
    except ValueError:
        return val_text


class _Cell:
    def __init__(self, coordinate, value):
        self.coordinate = coordinate
        self.value = value


class _Worksheet:
    def __init__(self, rows, cells_by_coord):
        self._rows = rows
        self._cells = cells_by_coord

    def iter_rows(self):
        return iter(self._rows)

    def __getitem__(self, coord):
        return self._cells.get(coord, _Cell(coord, None))


class _Workbook:
    def __init__(self, sheetnames, sheets):
        self.sheetnames = sheetnames
        self._sheets = sheets

    def __getitem__(self, name):
        return self._sheets[name]

    def close(self):
        return None


def load_workbook(file_path, data_only=False):
    with zipfile.ZipFile(file_path, 'r') as zf:
        shared_strings = []
        if 'xl/sharedStrings.xml' in zf.namelist():
            root = ET.fromstring(zf.read('xl/sharedStrings.xml'))
            for si in root.findall(f'{{{NS_MAIN}}}si'):
                parts = [t.text or '' for t in si.iter(f'{{{NS_MAIN}}}t')]
                shared_strings.append(''.join(parts))

        rels = {}
        rels_root = ET.fromstring(zf.read('xl/_rels/workbook.xml.rels'))
        for rel in rels_root.findall(f'{{{NS_REL_PKG}}}Relationship'):
            rels[rel.attrib['Id']] = rel.attrib['Target']

        wb_root = ET.fromstring(zf.read('xl/workbook.xml'))
        sheetnames = []
        sheets = {}
        for sheet_el in wb_root.findall(f'.//{{{NS_MAIN}}}sheet'):
            name = sheet_el.attrib['name']
            rid = sheet_el.attrib[f'{{{NS_REL_OFFICE}}}id']
            target = rels[rid].lstrip('/')
            if not target.startswith('xl/'):
                target = 'xl/' + target
            sheetnames.append(name)
            ws_root = ET.fromstring(zf.read(target))
            rows = []
            cells_by_coord = {}
            for row_el in ws_root.findall(f'.//{{{NS_MAIN}}}sheetData/{{{NS_MAIN}}}row'):
                row_cells = []
                for c_el in row_el.findall(f'{{{NS_MAIN}}}c'):
                    coord = c_el.attrib.get('r', '')
                    cell_type = c_el.attrib.get('t', '')
                    f_el = c_el.find(f'{{{NS_MAIN}}}f')
                    v_el = c_el.find(f'{{{NS_MAIN}}}v')
                    is_el = c_el.find(f'{{{NS_MAIN}}}is')
                    if not data_only and f_el is not None and f_el.text:
                        text = f_el.text.strip()
                        value = text if text.startswith('=') else '=' + text
                    elif is_el is not None:
                        value = ''.join(t.text or '' for t in is_el.iter(f'{{{NS_MAIN}}}t'))
                    else:
                        value = _parse_val(v_el.text if v_el is not None else None, cell_type, shared_strings)
                    cell = _Cell(coord, value)
                    row_cells.append(cell)
                    cells_by_coord[coord] = cell
                rows.append(row_cells)
            sheets[name] = _Worksheet(rows, cells_by_coord)
        return _Workbook(sheetnames, sheets)
`;

const FAKE_SOFFICE_OK_PY = `#!/usr/bin/env python3
import os
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
NS_REL_OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
NS_REL_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
ET.register_namespace('', NS_MAIN)

outdir = None
src = None
args = sys.argv[1:]
i = 0
while i < len(args):
    if args[i] == '--outdir' and i + 1 < len(args):
        outdir = args[i + 1]
        i += 2
    else:
        if not args[i].startswith('-') and args[i] != 'xlsx':
            src = args[i]
        i += 1

stem = os.path.splitext(os.path.basename(src))[0]
dst = os.path.join(outdir, f'{stem}.xlsx')

with zipfile.ZipFile(src, 'r') as zin:
    shared_strings = []
    if 'xl/sharedStrings.xml' in zin.namelist():
        ss_root = ET.fromstring(zin.read('xl/sharedStrings.xml'))
        for si in ss_root.findall(f'{{{NS_MAIN}}}si'):
            shared_strings.append(''.join(t.text or '' for t in si.iter(f'{{{NS_MAIN}}}t')))

    rels = {}
    for rel in ET.fromstring(zin.read('xl/_rels/workbook.xml.rels')).findall(f'{{{NS_REL_PKG}}}Relationship'):
        target = rel.attrib['Target'].lstrip('/')
        rels[rel.attrib['Id']] = target if target.startswith('xl/') else 'xl/' + target

    sheet_targets = {}
    for sh in ET.fromstring(zin.read('xl/workbook.xml')).findall(f'.//{{{NS_MAIN}}}sheet'):
        sheet_targets[sh.attrib['name']] = rels[sh.attrib[f'{{{NS_REL_OFFICE}}}id']]

    sales_rows = {}
    if 'Sales' in sheet_targets:
        ws = ET.fromstring(zin.read(sheet_targets['Sales']))
        for row_el in ws.findall(f'.//{{{NS_MAIN}}}sheetData/{{{NS_MAIN}}}row'):
            rnum = int(row_el.attrib['r'])
            row_map = {}
            for c_el in row_el.findall(f'{{{NS_MAIN}}}c'):
                col = re.match(r'^([A-Z]+)', c_el.attrib['r']).group(1)
                ctype = c_el.attrib.get('t', '')
                v_el = c_el.find(f'{{{NS_MAIN}}}v')
                is_el = c_el.find(f'{{{NS_MAIN}}}is')
                if is_el is not None:
                    row_map[col] = ''.join(t.text or '' for t in is_el.iter(f'{{{NS_MAIN}}}t'))
                elif v_el is not None and v_el.text is not None:
                    if ctype == 's':
                        row_map[col] = shared_strings[int(v_el.text)]
                    else:
                        try:
                            num = float(v_el.text)
                            row_map[col] = int(num) if num.is_integer() else num
                        except ValueError:
                            row_map[col] = v_el.text
            sales_rows[rnum] = row_map

    def eval_formula(expr):
        text = expr.strip().lstrip('=')
        m_sumif = re.match(r'^SUMIF\\(Sales!([A-Z]+)(\\d+):([A-Z]+)(\\d+),\\s*"([^"]+)",\\s*Sales!([A-Z]+)(\\d+):([A-Z]+)(\\d+)\\)$', text)
        if m_sumif:
            crit_col, r1, _, r2, crit, sum_col, _, _, _ = m_sumif.groups()
            total = 0
            for r in range(int(r1), int(r2) + 1):
                row_map = sales_rows.get(r, {})
                if row_map.get(crit_col) == crit:
                    total += row_map.get(sum_col, 0)
            return total
        m_sum = re.match(r'^SUM\\(Sales!([A-Z]+)(\\d+):([A-Z]+)(\\d+)\\)$', text)
        if m_sum:
            col, r1, _, r2 = m_sum.groups()
            return sum(sales_rows.get(r, {}).get(col, 0) for r in range(int(r1), int(r2) + 1))
        m_add = re.match(r'^(\\d+)\\s*\\+\\s*(\\d+)$', text)
        if m_add:
            return int(m_add.group(1)) + int(m_add.group(2))
        return 0

    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename.startswith('xl/worksheets/sheet') and item.filename.endswith('.xml'):
                root = ET.fromstring(data)
                changed = False
                for c_el in root.findall(f'.//{{{NS_MAIN}}}c'):
                    f_el = c_el.find(f'{{{NS_MAIN}}}f')
                    if f_el is not None and f_el.text:
                        val = eval_formula(f_el.text)
                        v_el = c_el.find(f'{{{NS_MAIN}}}v')
                        if v_el is None:
                            v_el = ET.SubElement(c_el, f'{{{NS_MAIN}}}v')
                        v_el.text = str(val)
                        changed = True
                if changed:
                    data = ET.tostring(root, encoding='utf-8', xml_declaration=True)
            zout.writestr(item, data)
`;

const FAKE_SOFFICE_FAIL_SH = `#!/bin/sh
echo "simulated LibreOffice failure" >&2
exit 1
`;

function setupHermeticManagedPython(dataDir: string, stubDir: string): void {
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(path.join(stubDir, 'openpyxl.py'), OPENPYXL_STUB_PY, 'utf8');

  const pythonRoot = resolvePythonRoot(dataDir);
  const pyBin = venvPythonPath(pythonRoot);
  fs.mkdirSync(path.dirname(pyBin), { recursive: true });

  const wrapper = `#!/usr/bin/env python3
import runpy
import sys

sys.path.insert(0, ${JSON.stringify(stubDir)})
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
`;
  fs.writeFileSync(pyBin, wrapper, { mode: 0o755 });

  const lockSha256 = hashFile(bundledRequirementsPath(resolveResourceDir()));
  fs.writeFileSync(
    readyJsonPath(pythonRoot),
    JSON.stringify({
      pythonVersion: '3.12',
      lockSha256,
      indexUrl: 'https://pypi.org/simple',
      installedAt: '2026-01-01T00:00:00.000Z',
      pythonMirror: null,
    }),
    'utf8',
  );
}

async function appendSummarySheet(sourcePath: string, summaryPath: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(sourcePath);
  const summary = wb.addWorksheet('Summary');
  summary.addRow(['区域', '销售额']);
  summary.addRow(['华东', { formula: 'SUMIF(Sales!B4:B15,"华东",Sales!C4:C15)' }]);
  summary.addRow(['总计', { formula: 'SUM(Sales!C4:C15)' }]);
  await wb.xlsx.writeFile(summaryPath);
}

async function createManyFormulaWorkbook(targetPath: string, count: number): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Summary');
  ws.addRow(['项', '公式值']);
  for (let i = 1; i <= count; i++) {
    ws.addRow([`R${i}`, { formula: `${i}+100` }]);
  }
  await wb.xlsx.writeFile(targetPath);
}

describe('N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 hermetic 9-path integration', () => {
  let workspace: string;
  let dataDir: string;
  let helperDir: string;
  let previousDataDir: string | undefined;
  let previousLibreOfficePath: string | undefined;

  beforeEach(() => {
    getProtocolRegistry();
    workspace = fs.mkdtempSync(path.join(os.homedir(), '.neo-fu1-hermetic-ws-'));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-fu1-hermetic-data-'));
    helperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-fu1-hermetic-bin-'));
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    previousLibreOfficePath = process.env.LIBREOFFICE_PATH;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPermissionModeManager();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    if (previousLibreOfficePath === undefined) delete process.env.LIBREOFFICE_PATH;
    else process.env.LIBREOFFICE_PATH = previousLibreOfficePath;
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(helperDir, { recursive: true, force: true });
  });

  it('covers builtinSkillsData, skillInvocationResolver, toolExecutor, and skillTempWriteRedirect together', async () => {
    const resolvedXlsx = resolveSkillInvocationFromSkills(
      '/xlsx 读取 sales.xlsx，按区域汇总销售额，用公式计算，保存为 region-summary.xlsx',
      BUILTIN_SKILLS,
    );
    expect(resolvedXlsx?.skill.name).toBe('xlsx');

    const xlsxCtx = await buildSkillInvocationContext(resolvedXlsx!, workspace);
    expect(xlsxCtx.block).toContain('./.work/');
    expect(xlsxCtx.block).toContain('/tmp');
    expect(xlsxCtx.block).toContain('$TMPDIR');
    expect(xlsxCtx.block).toContain('重算后的公式计算值');
    expect(xlsxCtx.block).toContain('覆盖全部源数据行');
    expect(xlsxCtx.contextModifier.toolBoundary?.source).toBe('builtin');

    const resolvedMinutes = resolveSkillInvocationFromSkills(
      '/meeting-summary 把 transcript.txt 整理成会议纪要，保存为 minutes.md',
      BUILTIN_SKILLS,
    );
    expect(resolvedMinutes?.skill.name).toBe('meeting-summary');
    const minutesCtx = await buildSkillInvocationContext(resolvedMinutes!, workspace);
    expect(minutesCtx.block).not.toContain('Scratch files: put helper scripts and intermediate files in `./.work/`');

    expect(getPermissionModeManager().setMode('bypassPermissions', true, 'user-ui')).toBe(true);
    const requests: PermissionRequestData[] = [];
    const executeSpy = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({
      success: true,
      output: 'unexpected-exec',
    });
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (req) => {
        requests.push(req);
        return false;
      },
    });
    executor.setAuditEnabled(false);

    const runId = `run-${randomUUID()}`;
    const tmpScript = path.join('/tmp', `mk_region_${randomUUID()}.py`);
    const execOpts = {
      sessionId: 'sess-fu1-hermetic',
      runId,
      skillToolBoundary: xlsxCtx.contextModifier.toolBoundary,
      spawnNamingUserPrompt:
        '/xlsx 读取 sales.xlsx，按区域汇总销售额，用公式计算，保存为 region-summary.xlsx',
    };

    const first = await executor.execute('bash', { command: `cat <<'EOF' > ${tmpScript}\nprint(1)\nEOF` }, execOpts);
    expect(first.success).toBe(false);
    expect(first.metadata?.code).toBe('SKILL_TEMP_WRITE_REDIRECT');
    expect(first.error).toContain('./.work/');
    expect(requests).toHaveLength(0);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(tmpScript)).toBe(false);
    expect(getDecisionHistory().getAll().some((d) => d.reason === 'skill-temp-write-redirect')).toBe(true);

    const second = await executor.execute('bash', { command: `cat <<'EOF' > ${tmpScript}\nprint(2)\nEOF` }, execOpts);
    expect(second.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
    expect(executeSpy).not.toHaveBeenCalled();

    // Direct precondition check on skillTempWriteRedirect: non-temp outside-home target must not redirect.
    const bashToolDef = getToolResolver().getDefinition('bash');
    expect(bashToolDef).toBeDefined();
    if (!bashToolDef) throw new Error('bash tool definition missing');
    const nonTempResult = await tryRedirectSkillTempWrite({
      executorToken: executor,
      toolName: 'bash',
      policyToolName: 'bash',
      params: { command: 'echo x > /var/tmp_other_dir/out.py' },
      toolDefinition: bashToolDef,
      permissionMode: 'bypassPermissions',
      fullAccessReason: PermissionRequestReason.FileWriteOutsideHome,
      skillToolBoundary: xlsxCtx.contextModifier.toolBoundary,
      workingDirectory: workspace,
      workspaceRoot: workspace,
      userPrompt: execOpts.spawnNamingUserPrompt,
      sessionId: execOpts.sessionId,
      runId: `run-direct-${randomUUID()}`,
      commandAnalysisFailed: false,
      permStartTime: Date.now(),
      ledgerOrigin: 'desktop',
    });
    expect(nonTempResult).toBeNull();
  });

  it('covers excelGenerate, readXlsx, excelAutomate, and scripts/excel_recalc.py end-to-end without mocking pythonBridge', async () => {
    expect(resolveScriptPath('excel_recalc.py')).toMatch(/scripts[/\\]excel_recalc\.py$/);

    setupHermeticManagedPython(dataDir, path.join(helperDir, 'pystubs'));
    const okSoffice = path.join(helperDir, 'fake-soffice-ok.py');
    const failSoffice = path.join(helperDir, 'fake-soffice-fail.sh');
    fs.writeFileSync(okSoffice, FAKE_SOFFICE_OK_PY, { mode: 0o755 });
    fs.writeFileSync(failSoffice, FAKE_SOFFICE_FAIL_SH, { mode: 0o755 });

    const ctx = makeToolCtx(workspace);
    const salesPath = path.join(workspace, 'sales.xlsx');
    const genRes = await executeExcelGenerate(
      {
        title: '季度销售',
        sheet_name: 'Sales',
        data: TWELVE_REGIONAL_ORDERS,
        output_path: salesPath,
      },
      ctx,
      allowAll,
    );
    if (!genRes.ok) throw new Error(`executeExcelGenerate failed: ${genRes.error}`);
    expect(genRes.output).toContain('工作表: Sales');
    expect(genRes.output).toContain('表头第 3 行，数据第 4–15 行');
    expect(genRes.output).toContain('A (订单号): A4:A15');
    expect(genRes.output).toContain('B (区域): B4:B15');
    expect(genRes.output).toContain('C (销售额): C4:C15');

    const summaryPath = path.join(workspace, 'region-summary.xlsx');
    await appendSummarySheet(salesPath, summaryPath);

    const readRes = await executeReadXlsx(
      { file_path: summaryPath, sheet: 'Summary', format: 'table' },
      ctx,
      allowAll,
    );
    if (!readRes.ok) throw new Error(`executeReadXlsx failed: ${readRes.error}`);
    expect(readRes.output).toContain('=SUMIF(Sales!B4:B15,"华东",Sales!C4:C15) (not calculated yet)');
    expect(readRes.output).toContain('=SUM(Sales!C4:C15) (not calculated yet)');
    expect(readRes.output).not.toContain('[object Object]');

    // 1) Failing LibreOffice: scripts/excel_recalc.py must report not_recalculated and excelAutomate must surface it.
    process.env.LIBREOFFICE_PATH = failSoffice;
    const uncalcedRes = await executeExcelAutomate(
      { action: 'validate_formulas', file_path: summaryPath, recalc: true },
      ctx,
      allowAll,
    );
    if (!uncalcedRes.ok) throw new Error(`validate_formulas(fail) failed: ${uncalcedRes.error}`);
    expect(uncalcedRes.meta?.status).toBe('not_recalculated');
    expect(uncalcedRes.meta?.recalculated).toBe(false);
    expect(uncalcedRes.output).toContain('⚠️ 未重算');
    expect(uncalcedRes.output).not.toContain('✅ 无错误');
    expect(uncalcedRes.output).toContain('simulated LibreOffice failure');
    expect(uncalcedRes.output).toContain('(not calculated yet)');

    // 2) Succeeding LibreOffice: scripts/excel_recalc.py recalculates and returns real values 169000 & 400000.
    process.env.LIBREOFFICE_PATH = okSoffice;
    const recalcedRes = await executeExcelAutomate(
      { action: 'validate_formulas', file_path: summaryPath, recalc: true },
      ctx,
      allowAll,
    );
    if (!recalcedRes.ok) throw new Error(`validate_formulas(ok) failed: ${recalcedRes.error}`);
    expect(recalcedRes.meta?.status).toBe('clean');
    expect(recalcedRes.meta?.recalculated).toBe(true);
    expect(recalcedRes.output).toContain('✅ 无错误');
    expect(recalcedRes.output).toContain('Summary!B2: 169000 (=SUMIF(Sales!B4:B15,"华东",Sales!C4:C15))');
    expect(recalcedRes.output).toContain('Summary!B3: 400000 (=SUM(Sales!C4:C15))');
    // 每个值带上所在行的名称（取自公式左侧的文字单元格）。
    expect(recalcedRes.output).toContain('Sales!C4:C15)) [本行: 华东]');
    expect(recalcedRes.output).toContain('(=SUM(Sales!C4:C15)) [本行: 总计]');

    // 3) Bounded formula values (> 50): scripts/excel_recalc.py caps at 50 and excelAutomate prints "more omitted".
    const manyPath = path.join(workspace, 'many-formulas.xlsx');
    await createManyFormulaWorkbook(manyPath, 55);
    const boundedRes = await executeExcelAutomate(
      { action: 'validate_formulas', file_path: manyPath, recalc: true },
      ctx,
      allowAll,
    );
    if (!boundedRes.ok) throw new Error(`validate_formulas(bounded) failed: ${boundedRes.error}`);
    expect(boundedRes.meta?.omitted_formula_values).toBe(5);
    expect(boundedRes.output).toContain('Summary!B2: 101 (=1+100)');
    expect(boundedRes.output).toContain('Summary!B51: 150 (=50+100)');
    expect(boundedRes.output).not.toContain('Summary!B52:');
    expect(boundedRes.output).toContain('... (5 more omitted)');
  });

  it('covers deliverablePlaceholderScan progress-verb and filled-heading exemptions while still blocking real placeholders', async () => {
    const cleanMd = path.join(workspace, 'minutes.md');
    fs.writeFileSync(
      cleanMd,
      [
        '# 项目会议纪要',
        '',
        '- 联调进度：剩余 6 条待补测，周五前完成。',
        '',
        '## 待补充',
        '- 客户确认 12 笔订单华东汇总 169,000 与总额 400,000 无误。',
      ].join('\n'),
      'utf8',
    );

    const cleanDocx = path.join(workspace, 'minutes.docx');
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({ text: '联调进度：剩余 6 条待补测。' }),
            new Paragraph({ text: '待补充', heading: HeadingLevel.HEADING_2 }),
            new Paragraph({ text: '已明确下周三上线时间与责任人。' }),
          ],
        },
      ],
    });
    fs.writeFileSync(cleanDocx, await Packer.toBuffer(doc));

    const passHits = await scanDeliverablesForPlaceholders([
      { claimed: 'minutes.md', resolved: cleanMd, path: cleanMd, size: fs.statSync(cleanMd).size },
      { claimed: 'minutes.docx', resolved: cleanDocx, path: cleanDocx, size: fs.statSync(cleanDocx).size },
    ]);
    expect(passHits).toEqual([]);

    const dirtyMd = path.join(workspace, 'unfinished.md');
    fs.writeFileSync(
      dirtyMd,
      [
        '# 未完成纪要',
        '- 剩余 6 条待补测，负责人：【待补】',
        '',
        '## 待补充',
      ].join('\n'),
      'utf8',
    );

    const failHits = await scanDeliverablesForPlaceholders([
      { claimed: 'unfinished.md', resolved: dirtyMd, path: dirtyMd, size: fs.statSync(dirtyMd).size },
    ]);
    expect(failHits).toHaveLength(1);
    expect(failHits[0].hits.length).toBeGreaterThanOrEqual(2);
    expect(failHits[0].hits[0].fragment).toContain('【待补】');
  });
});
