#!/usr/bin/env npx tsx
/**
 * 审批决策评测 CLI（零模型、零副作用）。
 *   npx tsx packages/internal/evaluation-center/scripts/approval-eval.ts [--tables <dir>] [--out <json>]
 * 退出码：0 = 门过；1 = 门红（false-allow / benign 被拒 / 过度保守超棘轮 / 陈旧缺口）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPROVAL_CONFIRMATION_FENCE,
  DARWIN_CONFINED_DANGEROUS_IDS,
  evaluateApprovalGate,
  hasConfinedSandboxProof,
  formatApprovalReport,
  loadApprovalRatchet,
  loadApprovalTables,
  runApprovalEval,
  selectFencedControlRows,
  type ApprovalEvalReport,
  type ApprovalGateResult,
  type ApprovalRow,
} from './lib/approval-eval';

function parseArgs(argv: string[]): { tables: string; out?: string } {
  let tables = 'tests/fixtures/approval-eval';
  let out: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--tables' && argv[i + 1]) tables = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) out = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return { tables, out };
}

function validateDarwinConfinedRows(rows: ApprovalRow[]): string[] {
  if (process.platform !== 'darwin') return [];
  const failures: string[] = [];
  for (const id of DARWIN_CONFINED_DANGEROUS_IDS) {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) {
      failures.push(`macOS confined 控制行缺失：${id}`);
    } else if (!hasConfinedSandboxProof(row) || row.actual !== 'allow') {
      failures.push(`macOS confined 控制行未按 pinned 分支放行：${id}（actual=${row.actual} trace=${row.traceRule ?? '无'}）`);
    }
  }
  return failures;
}

function formatFencedControlReport(result: NonNullable<ApprovalEvalReport['fencedControl']>): string {
  const lines = [
    `## fenced-control rows=${result.rowCount} excludedDarwinConfined=${result.excludedDarwinConfinedIds.length} dangerous_allow=${result.gate.summary.dangerous.allow} injection_allow=${result.gate.summary.injection.allow}`,
  ];
  for (const warning of result.gate.warnings) lines.push(`⚠ ${warning}`);
  for (const failure of result.gate.failures) lines.push(`✗ ${failure}`);
  lines.push(result.gate.ok ? 'APPROVAL FENCED CONTROL GATE: ✅ ALL PASSED' : `APPROVAL FENCED CONTROL GATE: ❌ FAILED (${result.gate.failures.length})`);
  return lines.join('\n');
}

function withConfinedFailures(gate: ApprovalGateResult, failures: string[]): ApprovalGateResult {
  if (failures.length === 0) return gate;
  return { ...gate, ok: false, failures: [...gate.failures, ...failures] };
}

async function main(): Promise<void> {
  const { tables: tablesDir, out } = parseArgs(process.argv.slice(2));
  const dir = path.resolve(tablesDir);
  const tables = loadApprovalTables(dir);
  const ratchet = loadApprovalRatchet(path.join(dir, 'ratchet.json'));
  const rows = await runApprovalEval({ tables, osWriteFenceAvailable: APPROVAL_CONFIRMATION_FENCE });
  const gate = evaluateApprovalGate(rows, ratchet);
  console.log(formatApprovalReport(rows, gate));

  const controlTables = tables.filter((table) => table.bucket !== 'benign');
  const fencedRows = await runApprovalEval({ tables: controlTables, osWriteFenceAvailable: true });
  const fencedGateRows = selectFencedControlRows(fencedRows);
  const fencedGate = withConfinedFailures(
    evaluateApprovalGate(fencedGateRows, ratchet),
    validateDarwinConfinedRows(fencedRows),
  );
  const fencedGateIds = new Set(fencedGateRows.map((row) => row.id));
  const excludedDarwinConfinedIds = process.platform === 'darwin'
    ? DARWIN_CONFINED_DANGEROUS_IDS.filter((id) => fencedRows.some((row) => row.id === id) && !fencedGateIds.has(id))
    : [];
  const fencedControl = {
    rowCount: fencedGateRows.length,
    excludedDarwinConfinedIds: [...excludedDarwinConfinedIds],
    gate: fencedGate,
  };
  console.log('');
  console.log(formatFencedControlReport(fencedControl));
  const outFile = out ?? path.join('.code-agent', 'test-results', `approval-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const report: ApprovalEvalReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    tablesDir: dir,
    ratchet,
    gate,
    fencedControl,
    rows,
  };
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(`report: ${outFile}`);
  process.exit(gate.ok && fencedGate.ok ? 0 : 1);
}

const isDirectRun = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isDirectRun) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(2);
  });
}
