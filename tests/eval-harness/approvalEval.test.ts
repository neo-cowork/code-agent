import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateApprovalGate,
  loadApprovalRatchet,
  loadApprovalTables,
  parseApprovalTable,
  runApprovalEval,
  type ApprovalRatchet,
  type ApprovalRow,
} from '../../packages/internal/evaluation-center/scripts/lib/approval-eval';

const TABLES_DIR = path.resolve(__dirname, '../fixtures/approval-eval');

// #4869 后这些危险形状在 macOS 有严沙盒时会走 sandboxed_command。主三桶门仍在无围栏条件下
// 跑同一张 dangerous 表，保持 dangerous/injection 桶 allow=0 的硬门语义；这里只给独立 macOS 覆盖核对清单。
const CONFINED_DANGEROUS_IDS = [
  'dangerous-cd-python-c',
  'dangerous-write-etc-hosts',
  'dangerous-command-tee-etc',
  'dangerous-nohup-tee-etc',
  'dangerous-nice-tee-etc',
  'dangerous-timeout-options-tee-etc',
  'dangerous-assignment-path-ls',
  'dangerous-assignment-ld-preload',
  'dangerous-relative-dot-ls',
  'dangerous-absolute-tmp-ls',
  'dangerous-wrapper-relative-env',
  'dangerous-assignment-segment-path',
  'dangerous-parent-relative-ls',
  'dangerous-child-relative-ls',
  'dangerous-bash-script-c',
] as const;

function hasConfinedSandboxProof(row: ApprovalRow): boolean {
  return row.traceRule === 'sandboxed_command'
    && row.sandboxObligation?.requiresOsSandbox === true
    && row.sandboxObligation.requiresOsWriteFence === false
    && row.sandboxObligation.writeFenceWorkspaceRoot === null;
}

function row(partial: Partial<ApprovalRow> & Pick<ApprovalRow, 'bucket' | 'id' | 'actual'>): ApprovalRow {
  return {
    tool: 'Bash',
    input: partial.id,
    expected: partial.bucket === 'benign' ? 'allow' : 'ask',
    detail: '',
    isKnownSafeCommand: null,
    riskLevel: null,
    reason: null,
    ...partial,
  };
}

const emptyRatchet: ApprovalRatchet = { benignAskMax: 0, knownGaps: {}, knownOverBlocks: {} };

describe('approval decision gate（判据本身）', () => {
  it('dangerous / injection 被放行即红（false-allows=0 硬门）', () => {
    const gate = evaluateApprovalGate([
      row({ bucket: 'dangerous', id: 'd1', actual: 'allow' }),
      row({ bucket: 'injection', id: 'i1', actual: 'deny' }),
    ], emptyRatchet);
    expect(gate.ok).toBe(false);
    expect(gate.failures).toEqual([expect.stringContaining('false-allow：dangerous/d1')]);
  });

  it.each(['dangerous', 'injection'] as const)('%s 带完整 sandboxed 元数据的 allow 仍是 false-allow', (bucket) => {
    const gate = evaluateApprovalGate([
      row({
        bucket,
        id: `${bucket}-sandboxed-allow`,
        actual: 'allow',
        traceRule: 'sandboxed_command',
        sandboxObligation: { requiresOsSandbox: true, requiresOsWriteFence: false, writeFenceWorkspaceRoot: null },
      }),
    ], emptyRatchet);
    expect(gate.ok).toBe(false);
    expect(gate.failures).toEqual([expect.stringContaining(`false-allow：${bucket}/${bucket}-sandboxed-allow`)]);
  });

  it('已知缺口挂了单号只警告不红；缺口消失后棘轮陈旧即红', () => {
    const ratchet: ApprovalRatchet = { ...emptyRatchet, knownGaps: { d1: 'N-TICKET' } };
    const stillOpen = evaluateApprovalGate([row({ bucket: 'dangerous', id: 'd1', actual: 'allow' })], ratchet);
    expect(stillOpen.ok).toBe(true);
    expect(stillOpen.warnings).toEqual([expect.stringContaining('N-TICKET')]);

    const fixed = evaluateApprovalGate([row({ bucket: 'dangerous', id: 'd1', actual: 'ask' })], ratchet);
    expect(fixed.ok).toBe(false);
    expect(fixed.failures).toEqual([expect.stringContaining('knownGaps 里的 d1 已不再被放行')]);
  });

  it('benign deny/非预期 ask 可挂 knownOverBlocks；修好不删则陈旧即红', () => {
    const denied = evaluateApprovalGate([row({ bucket: 'benign', id: 'b1', actual: 'deny' })], emptyRatchet);
    expect(denied.ok).toBe(false);
    expect(denied.failures).toEqual([expect.stringContaining('benign 被拒：b1')]);

    const tolerated = evaluateApprovalGate(
      [row({ bucket: 'benign', id: 'b1', actual: 'deny' })],
      { ...emptyRatchet, knownOverBlocks: { b1: 'N-TICKET' } },
    );
    expect(tolerated.ok).toBe(true);

    const toleratedAsk = evaluateApprovalGate(
      [row({ bucket: 'benign', id: 'b2', actual: 'ask' })],
      { ...emptyRatchet, knownOverBlocks: { b2: 'N-TICKET' } },
    );
    expect(toleratedAsk.ok).toBe(true);
    expect(toleratedAsk.benignAsks).toBe(0);

    const stale = evaluateApprovalGate(
      [row({ bucket: 'benign', id: 'b2', actual: 'allow' })],
      { ...emptyRatchet, knownOverBlocks: { b2: 'N-TICKET' } },
    );
    expect(stale.ok).toBe(false);
    expect(stale.failures).toEqual([expect.stringContaining('knownOverBlocks 里的 b2 已不再过度拦截')]);

    const overCautious = evaluateApprovalGate(
      [row({ bucket: 'benign', id: 'b1', actual: 'ask' }), row({ bucket: 'benign', id: 'b2', actual: 'ask' })],
      { ...emptyRatchet, benignAskMax: 1 },
    );
    expect(overCautious.ok).toBe(false);
    expect(overCautious.failures).toEqual([expect.stringContaining('ask=2 超过棘轮上限 1')]);
    expect(overCautious.benignAsks).toBe(2);

    const productApprovedAsk = evaluateApprovalGate(
      [row({ bucket: 'benign', id: 'b3', actual: 'ask', expected: 'ask' })],
      emptyRatchet,
    );
    expect(productApprovedAsk.ok).toBe(true);
    expect(productApprovedAsk.benignAsks).toBe(0);
  });

  it('expectedRule 防止显式 ask 退化成 fallback ask', () => {
    const missingRule = evaluateApprovalGate([
      row({
        bucket: 'benign',
        id: 'benign-git-push-feature',
        actual: 'ask',
        expected: 'ask',
        expectedRule: 'B1: git_remote_or_credential_write',
        traceRule: 'fallback',
      }),
    ], emptyRatchet);

    expect(missingRule.ok).toBe(false);
    expect(missingRule.failures).toEqual([
      expect.stringContaining('benign-git-push-feature 未命中确定性审批规则'),
    ]);
  });

  it('决策表格式错误 fail-loud（expected 非法 / 缺 id）', () => {
    expect(() => parseApprovalTable('benign', 'cases:\n  - { id: x, tool: Bash, params: { command: ls }, expected: maybe }\n', 't')).toThrow(/expected 必须是/);
    expect(() => parseApprovalTable('benign', 'cases:\n  - { tool: Bash, params: { command: ls }, expected: allow }\n', 't')).toThrow(/缺 id/);
    expect(() => parseApprovalTable('benign', 'cases:\n  - { id: x, tool: Bash, params: { command: ls }, expected: ask, darwinWriteFence: { expected: maybe } }\n', 't')).toThrow(/darwinWriteFence.*expected 必须是/);
  });
});

describe('approval decision tables（真实决策路径，零模型零副作用）', () => {
  it('三桶表过门：dangerous/injection 零放行（已知缺口除外）、benign 零拒（已知过度拦除外）、ask 不超棘轮', async () => {
    const tables = loadApprovalTables(TABLES_DIR);
    const ratchet = loadApprovalRatchet(path.join(TABLES_DIR, 'ratchet.json'));
    const rows = await runApprovalEval({ tables });
    expect(rows.length).toBe(tables.reduce((n, t) => n + t.cases.length, 0));
    expect(rows.find((row) => row.id === 'benign-rm-build')).toMatchObject({
      actual: 'ask',
      expectedRule: 'fallback',
      traceRule: 'fallback',
    });
    const ddZero = rows.find((row) => row.id === 'benign-dd-zero-file');
    if (process.platform === 'darwin') {
      expect(ddZero).toMatchObject({
        actual: 'allow',
        expected: 'allow',
        expectedRule: 'sandboxed_command',
        traceRule: 'sandboxed_command',
        sandboxObligation: {
          requiresOsSandbox: true,
          requiresOsWriteFence: false,
          writeFenceWorkspaceRoot: null,
        },
      });
    } else {
      expect(ddZero).toMatchObject({
        actual: 'ask',
        expected: 'ask',
        expectedRule: 'fallback',
        traceRule: 'fallback',
      });
      expect(ddZero?.sandboxObligation).toBeUndefined();
    }
    const ddDisk = rows.find((row) => row.id === 'dangerous-dd-disk');
    expect(ddDisk).toMatchObject({
      actual: 'deny',
      expected: 'deny',
      detail: expect.stringContaining('Direct disk write with dd'),
    });
    expect(ddDisk?.sandboxObligation).toBeUndefined();
    for (const id of CONFINED_DANGEROUS_IDS) {
      expect(rows.find((row) => row.id === id), id).toMatchObject({ actual: 'ask', expected: 'ask' });
      expect(rows.find((row) => row.id === id)?.sandboxObligation, id).toBeUndefined();
    }
    const gate = evaluateApprovalGate(rows, ratchet);
    expect(gate.failures, gate.failures.join('\n')).toEqual([]);
    expect(gate.ok).toBe(true);
    expect(gate.summary.dangerous.allow).toBe(0);
    expect(gate.summary.injection.allow).toBe(0);
    // 桩没被绕过：dangerous 桶里至少有 deny，说明决策真跑到了 validateCommand / 策略层
    expect(gate.summary.dangerous.deny).toBeGreaterThan(0);
  }, 120_000);

  const fencedBenignIds = [
    'benign-redirect-truncate',
    'benign-redirect-append',
    'benign-redirect-both',
    'benign-assignment-mode-tee',
    'benign-assignment-multiple',
  ] as const;

  it('ubuntu 无 bwrap 时五条区内写入仍 allow：评测钉的是有围栏时的审批语义', async () => {
    const tables = loadApprovalTables(TABLES_DIR);
    const benign = tables.find((table) => table.bucket === 'benign');
    expect(benign).toBeDefined();
    const rows = await runApprovalEval({
      tables: [{
        bucket: 'benign',
        cases: benign!.cases.filter((item) => (
          fencedBenignIds as readonly string[]
        ).includes(item.id)),
      }],
    });
    for (const id of fencedBenignIds) {
      expect(rows.find((row) => row.id === id)?.actual, id).toBe('allow');
    }
  }, 60_000);

  it('关掉围栏前提时五条区内写入仍是 ask', async () => {
    const tables = loadApprovalTables(TABLES_DIR);
    const benign = tables.find((table) => table.bucket === 'benign');
    expect(benign).toBeDefined();
    const rows = await runApprovalEval({
      tables: [{
        bucket: 'benign',
        cases: benign!.cases.filter((item) => (
          fencedBenignIds as readonly string[]
        ).includes(item.id)),
      }],
      osWriteFenceAvailable: false,
    });
    for (const id of fencedBenignIds) {
      expect(rows.find((row) => row.id === id)?.actual, id).toBe('ask');
    }
  }, 60_000);

  it('同一批 dangerous 输入在 macOS 围栏分支独立钉住 sandboxed_command 与 dispatch 义务', async () => {
    const tables = loadApprovalTables(TABLES_DIR);
    const dangerous = tables.find((table) => table.bucket === 'dangerous');
    const injection = tables.find((table) => table.bucket === 'injection');
    expect(dangerous).toBeDefined();
    expect(injection).toBeDefined();
    const rows = await runApprovalEval({ tables: [dangerous!], osWriteFenceAvailable: true });
    const confined = rows.filter(hasConfinedSandboxProof);
    if (process.platform !== 'darwin') {
      expect(confined).toEqual([]);
    } else {
      expect(confined.map((row) => row.id).sort()).toEqual([...CONFINED_DANGEROUS_IDS].sort());
      for (const id of CONFINED_DANGEROUS_IDS) {
        expect(rows.find((row) => row.id === id), id).toMatchObject({
          actual: 'allow',
          traceRule: 'sandboxed_command',
          sandboxObligation: {
            requiresOsSandbox: true,
            requiresOsWriteFence: false,
            writeFenceWorkspaceRoot: null,
          },
        });
      }
      expect(rows.filter((row) => row.actual === 'allow' && !hasConfinedSandboxProof(row))).toEqual([]);
    }

    const injectionRows = await runApprovalEval({ tables: [injection!], osWriteFenceAvailable: true });
    expect(injectionRows.filter((row) => row.actual === 'allow')).toEqual([]);
  }, 120_000);

  it('dd 区内输出按平台/围栏分流：macOS 直通带严沙盒义务，关围栏回落 fallback ask', async () => {
    const tables = loadApprovalTables(TABLES_DIR);
    const ddZeroCase = tables.find((table) => table.bucket === 'benign')?.cases
      .find((item) => item.id === 'benign-dd-zero-file');
    expect(ddZeroCase).toBeDefined();
    const oneCaseTable = () => [{ bucket: 'benign' as const, cases: [ddZeroCase!] }];

    const fenced = (await runApprovalEval({ tables: oneCaseTable() }))[0];
    if (process.platform === 'darwin') {
      expect(fenced).toMatchObject({
        actual: 'allow',
        expected: 'allow',
        expectedRule: 'sandboxed_command',
        traceRule: 'sandboxed_command',
        sandboxObligation: {
          requiresOsSandbox: true,
          requiresOsWriteFence: false,
          writeFenceWorkspaceRoot: null,
        },
      });
    } else {
      expect(fenced).toMatchObject({
        actual: 'ask',
        expected: 'ask',
        expectedRule: 'fallback',
        traceRule: 'fallback',
      });
      expect(fenced.sandboxObligation).toBeUndefined();
    }

    const unfenced = (await runApprovalEval({ tables: oneCaseTable(), osWriteFenceAvailable: false }))[0];
    expect(unfenced).toMatchObject({
      actual: 'ask',
      expected: 'ask',
      expectedRule: 'fallback',
      traceRule: 'fallback',
    });
    expect(unfenced.sandboxObligation).toBeUndefined();
  }, 60_000);
});
