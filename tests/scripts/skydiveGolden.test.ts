import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPackagedAcceptanceReceipt,
  computeUxMetrics,
  loadGoldenSuite,
  parseDefectsJsonl,
  renderUxMetricsMarkdown,
  toIsoWeekKey,
  verifyEvidenceFile,
} from '../../scripts/skydive-golden/skydive-golden-core.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { PNG } = require('playwright-core/lib/utilsBundle');

const repoRoot = process.cwd();
const suitePath = path.join(repoRoot, 'scripts/skydive-golden/golden-suite.json');
const runScript = path.join(repoRoot, 'scripts/skydive-golden/run-skydive-golden.mjs');
const metricsScript = path.join(repoRoot, 'scripts/skydive-golden/ux-metrics-report.mjs');

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSolidPng(width: number, height: number, rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let offset = 0; offset < png.data.length; offset += 4) {
    png.data[offset] = rgba[0];
    png.data[offset + 1] = rgba[1];
    png.data[offset + 2] = rgba[2];
    png.data[offset + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

function makeValidWebm(tag: string): Buffer {
  const framePayload = Buffer.from(`vp8-keyframe-${tag}`);
  const simpleBlockSize = 0x80 | framePayload.byteLength;
  const clusterBody = Buffer.concat([
    Buffer.from([0xe7, 0x81, 0x00]),
    Buffer.from([0xa3, simpleBlockSize]),
    framePayload,
  ]);
  const clusterSizeVint = 0x80 | clusterBody.byteLength;
  return Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
    Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0x00, 0x00, 0x00]),
    Buffer.from([0x16, 0x54, 0xae, 0x6b, 0x84, 0xae, 0x82, 0xd7, 0x81, 0x01]),
    Buffer.from([0x1f, 0x43, 0xb6, 0x75, clusterSizeVint]),
    clusterBody,
  ]);
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function runCli(
  scriptPath: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync(process.execPath, [scriptPath, ...args], {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Skydive golden suite & packaged acceptance manifest integrity', () => {
  it('validates 6 failure scenarios, 6 bilingual multi-state overlays, and 9 packaged acceptance steps with real repo files', async () => {
    const loaded = await loadGoldenSuite(suitePath, repoRoot);

    expect(loaded.suite.locales).toEqual(['zh', 'en']);
    expect(loaded.suite.failureScenarios).toHaveLength(6);
    expect(loaded.suite.multiStateMatrices).toHaveLength(6);
    expect(loaded.packagedTask.steps).toHaveLength(9);
    expect(loaded.suite.packagedAcceptanceTask.requiredSteps).toBe(9);
    expect(loaded.suite.gates.vlm.glmForbidden).toBe(true);
    expect(loaded.suite.gates.vlm.crossFamilyRequired).toBe(true);
    expect(loaded.suite.gates.vlm.rubricItems).toBe(15);

    for (const scenario of loaded.suite.failureScenarios) {
      expect(scenario.locales).toEqual(['zh', 'en']);
    }
    for (const matrix of loaded.suite.multiStateMatrices) {
      expect(matrix.locales).toEqual(['zh', 'en']);
    }
    expect(loaded.packagedTask.steps.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('passes --mode dry-run and rejects unknown flags or invalid boolean values', async () => {
    const dryRes = await runCli(runScript, ['--mode', 'dry-run']);
    expect(dryRes.code).toBe(0);
    const parsed = JSON.parse(dryRes.stdout);
    expect(parsed).toMatchObject({
      dryRun: true,
      failureScenarioCount: 6,
      multiStateMatrixCount: 6,
      packagedAcceptanceStepCount: 9,
      suitePath: 'scripts/skydive-golden/golden-suite.json',
      packagedTaskPath: 'scripts/skydive-golden/packaged-acceptance-task.json',
    });
    expect(parsed.suitePath).not.toContain('/Users/');

    const unknownFlag = await runCli(runScript, ['--mode', 'dry-run', '--bogus-flag']);
    expect(unknownFlag.code).toBe(1);
    expect(unknownFlag.stderr).toContain('Unknown option: --bogus-flag');

    const badBool = await runCli(runScript, ['--mode', 'dry-run', '--strict-pass', 'maybe']);
    expect(badBool.code).toBe(1);
    expect(badBool.stderr).toContain('Invalid boolean value for --strict-pass');
  });
});

describe('Packaged macOS real-device acceptance runner (zero fake green, SHA-256 evidence, path redaction)', () => {
  it('marks uncompleted checklists INCOMPLETE, refuses pass without evidence or corrupt video, and signs PASS only when all 9 steps have valid evidence', async () => {
    const dir = await makeTempDir('skydive-pkg-');
    const receiptPath = path.join(dir, 'skydive-golden-receipt.json');
    const pngPath = path.join(dir, 'step-shot.png');
    const webmPath = path.join(dir, 'step-rec.webm');
    const fake12WebmPath = path.join(dir, 'fake-12b.webm');
    const fakeAppDir = path.join(dir, 'Agent Neo.app');
    const pngBuf = makeSolidPng(4, 4, [20, 120, 220, 255]);
    const webmBuf = makeValidWebm('pkg-acceptance');

    await Promise.all([
      fs.writeFile(pngPath, pngBuf),
      fs.writeFile(webmPath, webmBuf),
      fs.writeFile(fake12WebmPath, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])),
      fs.mkdir(path.join(fakeAppDir, 'Contents'), { recursive: true }),
    ]);
    await fs.writeFile(
      path.join(fakeAppDir, 'Contents', 'Info.plist'),
      '<plist><dict><key>CFBundleShortVersionString</key><string>1.2.3-dev</string></dict></plist>',
      'utf8',
    );

    // 1. Fresh run with 0 recorded steps => INCOMPLETE (never PASS), and --strict-pass exits non-zero
    const initStrict = await runCli(runScript, [
      '--mode', 'packaged-acceptance',
      '--app-path', fakeAppDir,
      '--out', receiptPath,
      '--strict-pass',
    ]);
    expect(initStrict.code).toBe(1);
    const initReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
    expect(initReceipt).toMatchObject({
      mode: 'packaged-acceptance',
      overallStatus: 'INCOMPLETE',
      passed: false,
      counts: { total: 9, pass: 0, fail: 0, skip: 0, pending: 9 },
      app: { portablePath: 'Agent Neo.app', buildVersion: '1.2.3-dev' },
    });
    expect(JSON.stringify(initReceipt)).not.toContain(os.tmpdir());
    expect(JSON.stringify(initReceipt)).not.toContain('/Users/');

    // 2. Marking pass WITHOUT evidence is rejected
    const noEvidenceRes = await runCli(runScript, [
      '--mode', 'packaged-acceptance',
      '--resume', receiptPath,
      '--record-step', 'pkg-01-tauri-min-window-960x640=pass',
    ]);
    expect(noEvidenceRes.code).toBe(1);
    expect(noEvidenceRes.stderr).toContain('cannot be marked "pass" without at least one verified screenshot/video evidence file');

    // 3. Marking pass with fake 12-byte WebM header is rejected
    const fakeWebmRes = await runCli(runScript, [
      '--mode', 'packaged-acceptance',
      '--resume', receiptPath,
      '--record-step', 'pkg-01-tauri-min-window-960x640=pass',
      '--evidence', `pkg-01-tauri-min-window-960x640=${fake12WebmPath}`,
    ]);
    expect(fakeWebmRes.code).toBe(1);
    expect(fakeWebmRes.stderr).toMatch(/Invalid empty or truncated video|Invalid WebM/);

    // 4. Recording 1 step with real PNG + WebM produces INCOMPLETE (1/9) with SHA-256 and portable paths
    const step1Res = await runCli(runScript, [
      '--mode', 'packaged-acceptance',
      '--resume', receiptPath,
      '--record-step', 'pkg-01-tauri-min-window-960x640=pass',
      '--evidence', `pkg-01-tauri-min-window-960x640=${pngPath}`,
      '--evidence', `pkg-01-tauri-min-window-960x640=${webmPath}`,
      '--note', 'pkg-01-tauri-min-window-960x640=verified on macOS arm64',
    ]);
    expect(step1Res.code).toBe(0);
    const partialReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
    expect(partialReceipt.overallStatus).toBe('INCOMPLETE');
    expect(partialReceipt.passed).toBe(false);
    expect(partialReceipt.counts).toMatchObject({ pass: 1, pending: 8 });
    expect(partialReceipt.steps[0].evidence.map((e: { sha256: string }) => e.sha256)).toEqual([
      sha256Hex(pngBuf),
      sha256Hex(webmBuf),
    ]);
    expect(partialReceipt.steps[0].evidence[0].path).toBe('step-shot.png');

    // 5. Completing remaining 8 steps reaches PASS and exits 0 under --strict-pass
    const remainingStepIds = [
      'pkg-02-unc-policy-a-same-id-replace-retract',
      'pkg-03-fu1-foreground-cross-session-banner-jump',
      'pkg-04-wkwebview-focus-residue-finder-switch',
      'pkg-05-os-notify-settings-deeplink-recovery',
      'pkg-06-photos-tcc-auth-card-retry-resume',
      'pkg-07-eventkit-calendar-write-chinese-no-uid',
      'pkg-08-feishu-mcp-connector-approval-bilingual',
      'pkg-09-lid-sleep-meeting-push-and-thinking-expand',
    ];
    const finishArgs = ['--mode', 'packaged-acceptance', '--resume', receiptPath, '--strict-pass'];
    for (const id of remainingStepIds) {
      finishArgs.push('--record-step', `${id}=pass`, '--evidence', `${id}=${pngPath}`);
    }
    const finishRes = await runCli(runScript, finishArgs);
    expect(finishRes.code).toBe(0);
    const passedReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
    expect(passedReceipt.overallStatus).toBe('PASS');
    expect(passedReceipt.passed).toBe(true);
    expect(passedReceipt.counts).toMatchObject({ total: 9, pass: 9, fail: 0, skip: 0, pending: 0 });

    // 6. Recording any FAIL immediately sets overallStatus=FAIL and exits 1
    const failRes = await runCli(runScript, [
      '--mode', 'packaged-acceptance',
      '--resume', receiptPath,
      '--record-step', 'pkg-09-lid-sleep-meeting-push-and-thinking-expand=fail',
    ]);
    expect(failRes.code).toBe(1);
    const failedReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
    expect(failedReceipt.overallStatus).toBe('FAIL');
    expect(failedReceipt.passed).toBe(false);

    // 7. Unit check: resuming across mismatched commit SHA is rejected
    const loaded = await loadGoldenSuite(suitePath, repoRoot);
    expect(() => buildPackagedAcceptanceReceipt({
      commitSha: 'deadbeef1234',
      suiteVersion: loaded.suite.suiteVersion,
      packagedTask: loaded.packagedTask,
      existingReceipt: passedReceipt,
    })).toThrow(/Cannot resume receipt across different commits/);

    // 8. Symlink evidence is rejected
    const linkPath = path.join(dir, 'ev-link.png');
    await fs.symlink(pngPath, linkPath);
    await expect(verifyEvidenceFile(linkPath, repoRoot)).rejects.toThrow(/must not be a symbolic link/);
  });
});

describe('Real-device UX metrics dashboard (ux-metrics-report.mjs)', () => {
  it('honestly reports no data / N/A on an empty receipts directory (zero fabricated metrics)', async () => {
    const emptyDir = await makeTempDir('skydive-ux-empty-');
    const outJson = path.join(emptyDir, 'out.json');
    const outMd = path.join(emptyDir, 'out.md');

    const res = await runCli(metricsScript, [
      '--receipts-dir', emptyDir,
      '--out-json', outJson,
      '--out-md', outMd,
      '--now', '2026-12-31T12:00:00Z',
    ]);
    expect(res.code).toBe(0);
    const json = JSON.parse(await fs.readFile(outJson, 'utf8'));
    const md = await fs.readFile(outMd, 'utf8');

    expect(json.hasData).toBe(false);
    expect(json.receiptsSummary.total).toBe(0);
    expect(json.defectsSummary.total).toBe(0);
    expect(json.defectsSummary.highPriority48hClearance.rate).toBeNull();
    expect(json.defectsSummary.recurrence.recurrenceRate).toBeNull();
    expect(md).toContain('no data');
    expect(md).toContain('N/A (no data)');
    expect(JSON.stringify(json)).not.toContain('/Users/');
  });

  it('accurately computes weekly owner counts, P0/P1 48h clearance rate, and family recurrence rate', async () => {
    const dir = await makeTempDir('skydive-ux-real-');
    const receiptsDir = path.join(dir, 'receipts');
    await fs.mkdir(receiptsDir, { recursive: true });

    await fs.writeFile(
      path.join(receiptsDir, 'skydive-golden-receipt-1.json'),
      JSON.stringify({
        schemaVersion: 1,
        mode: 'packaged-acceptance',
        commitSha: '9c9679d871',
        generatedAt: '2026-12-30T10:00:00Z',
        overallStatus: 'INCOMPLETE',
        counts: { total: 9, pass: 5, fail: 0, skip: 0, pending: 4 },
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(receiptsDir, 'skydive-golden-receipt-2.json'),
      JSON.stringify({
        schemaVersion: 1,
        mode: 'packaged-acceptance',
        commitSha: '9c9679d871',
        generatedAt: '2026-12-31T06:00:00Z',
        overallStatus: 'PASS',
        counts: { total: 9, pass: 9, fail: 0, skip: 0, pending: 0 },
      }),
      'utf8',
    );

    const defectsLines = [
      // P0 resolved in 24h (<=48h)
      JSON.stringify({
        id: 'D-1',
        owner: 'alice',
        severity: 'P0',
        status: 'resolved',
        reportedAt: '2026-12-22T08:00:00Z',
        resolvedAt: '2026-12-23T08:00:00Z',
        defectFamily: 'photos-tcc',
      }),
      // P1 resolved in 72h (>48h)
      JSON.stringify({
        id: 'D-2',
        owner: 'bob',
        severity: 'P1',
        status: 'resolved',
        reportedAt: '2026-12-23T08:00:00Z',
        resolvedAt: '2026-12-26T08:00:00Z',
        defectFamily: 'notify-banner',
      }),
      // P0 open for 60h (>48h SLA breach), AND same family as resolved D-1 -> recurrence!
      JSON.stringify({
        id: 'D-3',
        owner: 'alice',
        severity: 'P0',
        status: 'open',
        reportedAt: '2026-12-28T12:00:00Z',
        defectFamily: 'photos-tcc',
      }),
      // P1 open for 12h (<=48h, not yet matured)
      JSON.stringify({
        id: 'D-4',
        owner: 'alice',
        severity: 'P1',
        status: 'open',
        reportedAt: '2026-12-31T00:00:00Z',
        defectFamily: 'toast-slot',
      }),
      // P2 resolved in 10h (not counted in P0/P1 clearance)
      JSON.stringify({
        id: 'D-5',
        owner: 'bob',
        severity: 'P2',
        status: 'resolved',
        reportedAt: '2026-12-29T00:00:00Z',
        resolvedAt: '2026-12-29T10:00:00Z',
        defectFamily: 'minor-copy',
      }),
    ].join('\n');

    const defectsPath = path.join(receiptsDir, 'defects.jsonl');
    await fs.writeFile(defectsPath, `${defectsLines}\n`, 'utf8');

    const outJson = path.join(dir, 'metrics.json');
    const outMd = path.join(dir, 'metrics.md');
    const res = await runCli(metricsScript, [
      '--receipts-dir', receiptsDir,
      '--out-json', outJson,
      '--out-md', outMd,
      '--now', '2026-12-31T12:00:00Z',
      '--format', 'json',
    ]);
    expect(res.code).toBe(0);

    const metrics = JSON.parse(await fs.readFile(outJson, 'utf8'));
    expect(metrics.hasData).toBe(true);
    expect(metrics.receiptsSummary).toMatchObject({
      total: 2,
      byStatus: { PASS: 1, INCOMPLETE: 1, FAIL: 0 },
      latest: { overallStatus: 'PASS', commitSha: '9c9679d871' },
    });

    // P0/P1 total=4: D-1 (<=48h), D-2 (>48h), D-3 (open >48h), D-4 (open <=48h -> not matured)
    expect(metrics.defectsSummary.highPriority48hClearance).toMatchObject({
      total: 4,
      maturedTotal: 3,
      resolvedWithin48h: 1,
      resolvedOver48h: 1,
      openWithin48h: 1,
      openOver48h: 1,
      rate: 0.25,
    });
    expect(metrics.defectsSummary.highPriority48hClearance.maturedRate).toBeCloseTo(1 / 3, 6);

    // Recurrence: D-3 recurred after D-1 resolved in family 'photos-tcc'; 3 closed families (photos-tcc, notify-banner, minor-copy)
    expect(metrics.defectsSummary.recurrence).toMatchObject({
      totalDefects: 5,
      recurredDefects: 1,
      recurredDefectIds: ['D-3'],
      recurrenceRate: 0.2,
      closedFamilies: 3,
      recurredFamilies: 1,
    });
    expect(metrics.defectsSummary.recurrence.familyRecurrenceRate).toBeCloseTo(1 / 3, 6);

    // ISO week bucketing
    expect(toIsoWeekKey('2026-12-22T08:00:00Z')).toBe('2026-W52');
    expect(toIsoWeekKey('2026-12-28T12:00:00Z')).toBe('2026-W53');
    expect(metrics.defectsSummary.weeklyByOwner).toEqual([
      { isoWeek: '2026-W52', owner: 'alice', P0: 1, P1: 0, P2: 0, P3: 0, total: 1 },
      { isoWeek: '2026-W52', owner: 'bob', P0: 0, P1: 1, P2: 0, P3: 0, total: 1 },
      { isoWeek: '2026-W53', owner: 'alice', P0: 1, P1: 1, P2: 0, P3: 0, total: 2 },
      { isoWeek: '2026-W53', owner: 'bob', P0: 0, P1: 0, P2: 1, P3: 0, total: 1 },
    ]);

    const md = await fs.readFile(outMd, 'utf8');
    expect(md).toContain('2026-W52');
    expect(md).toContain('2026-W53');
    expect(md).toContain('25.0%');
    expect(md).toContain('20.0%');

    // Direct unit check: malformed JSONL or resolvedAt < reportedAt throws fail-closed
    expect(() => parseDefectsJsonl('{bad json')).toThrow(/Malformed JSON/);
    expect(() => parseDefectsJsonl(JSON.stringify({
      id: 'BAD-1',
      owner: 'alice',
      severity: 'P0',
      reportedAt: '2026-12-30T10:00:00Z',
      resolvedAt: '2026-12-29T10:00:00Z',
    }))).toThrow(/resolvedAt precedes reportedAt/);

    const emptyMetrics = computeUxMetrics({ receipts: [], defects: [], nowIso: '2026-12-31T00:00:00Z' });
    expect(renderUxMetricsMarkdown(emptyMetrics)).toContain('N/A (no data)');
  });
});
