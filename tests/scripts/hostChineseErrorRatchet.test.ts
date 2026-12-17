import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error -- 纯 JS 静态门脚本，无类型声明
import {
  BASELINE_MAX,
  assertChannelBridgeNoHanSendLiterals,
  assertHostChineseErrorBaseline,
  scanChannelBridgeHanSendLiterals,
  scanHostChineseErrorLiterals,
} from '../../scripts/host-chinese-error-ratchet.mjs';

type ScanReport = {
  fileCount: number;
  targetCount: number;
  findings: Array<{ file: string; line: number; column: number; preview: string }>;
};

const cliScript = resolve('scripts/host-chinese-error-ratchet.mjs');
const typescriptPackage = resolve('node_modules/typescript');

const cleanBridgeSource = `class Bridge {
  private async handleSyncMessage(responseCallback: { sendText(text: string): Promise<unknown> }) {
    const send = async (text: string) => responseCallback.sendText(text);
    await send('done');
  }
}
`;

function writeBridge(repoRoot: string, source = cleanBridgeSource): void {
  const dir = join(repoRoot, 'src/host/channels');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'channelAgentBridge.ts'), source);
}

describe('host 中文 error 字面量棘轮', () => {
  let repoRoot: string;
  let scanRoot: string;
  let cliRoots: string[];
  const cap = BASELINE_MAX as number;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'host-chinese-error-ratchet-'));
    scanRoot = join(repoRoot, 'src/host/tools');
    cliRoots = [];
    mkdirSync(scanRoot, { recursive: true });
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
    for (const root of cliRoots) rmSync(root, { recursive: true, force: true });
  });

  const scan = () => scanHostChineseErrorLiterals({
    repoRoot,
    roots: ['src/host/tools'],
  }) as ScanReport;

  // CLI 不接参数、按脚本自身位置推仓根：把生产脚本原样拷进临时仓，用可控的命中数驱动它的 stdout。
  // 夹具仓必须走 realpath：macOS 临时目录在 /var → /private/var 软链后面，而 import.meta.url 是真实路径，
  // 脚本的「我是入口」判断对软链路径不成立，CLI 会不输出直接退出 0。
  const makeCliRepo = (targetCount: number): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'host-chinese-error-ratchet-cli-')));
    cliRoots.push(root);
    mkdirSync(join(root, 'scripts'), { recursive: true });
    copyFileSync(cliScript, join(root, 'scripts/host-chinese-error-ratchet.mjs'));
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    symlinkSync(typescriptPackage, join(root, 'node_modules/typescript'), 'dir');
    // CLI 固定扫 SCAN_ROOTS 两个根：memory 留空目录，命中数只由 tools 决定
    mkdirSync(join(root, 'src/host/memory'), { recursive: true });
    mkdirSync(join(root, 'src/host/tools'), { recursive: true });
    writeBridge(root);
    writeFileSync(
      join(root, 'src/host/tools/targets.ts'),
      Array.from({ length: targetCount }, (_, index) => `export const t${index} = { error: '失败 ${index}' };\n`).join(''),
    );
    return root;
  };

  const runCli = (root: string) =>
    spawnSync(process.execPath, [join(root, 'scripts/host-chinese-error-ratchet.mjs')], { encoding: 'utf8' });

  it('识别 error 属性里的字符串、模板串、兜底表达式；每个属性只计一次', () => {
    writeFileSync(join(scanRoot, 'targets.ts'), [
      `const a = { error: '直接失败' };`,
      'const b = { error: `模板执行失败：${reason}` };',
      `const c = { 'error': upstream.error || '中文兜底失败' };`,
      `const d = { ['error']: flag ? '第一段失败' : '第二段失败' };`,
      `const ignored = { message: '不是 error 属性' };`,
      `const indirectMessage = '间接错误';`,
      `const indirect = { error: indirectMessage };`,
      `const english = { error: 'English only' };`,
      '',
    ].join('\n'));

    const report = scan();
    expect(report.fileCount).toBe(1);
    expect(report.targetCount).toBe(4);
    expect(report.findings.map((finding) => finding.line)).toEqual([1, 2, 3, 4]);
  });

  it('变异链：新增一个命中使计数 +1 并失败，移除后恢复绿色', () => {
    writeFileSync(join(scanRoot, 'baseline.ts'), `export const baseline = { error: '已有失败' };\n`);
    const baseline = scan();
    expect(baseline.targetCount).toBe(1);
    expect(() => assertHostChineseErrorBaseline(baseline, 1)).not.toThrow();

    const mutationPath = join(scanRoot, 'mutation.ts');
    writeFileSync(mutationPath, `export const mutation = { error: '新增失败文案' };\n`);
    const mutated = scan();
    expect(mutated.targetCount).toBe(2);
    expect(() => assertHostChineseErrorBaseline(mutated, 1)).toThrow(/超基线 1 个/);

    unlinkSync(mutationPath);
    const recovered = scan();
    expect(recovered.targetCount).toBe(1);
    expect(() => assertHostChineseErrorBaseline(recovered, 1)).not.toThrow();
  });

  it('扫描根配置损坏或扫描 0 文件时 fail loud', () => {
    expect(() => scanHostChineseErrorLiterals({ repoRoot, roots: [] })).toThrow(/扫描根配置/);
    expect(() => scanHostChineseErrorLiterals({ repoRoot, roots: ['src/host/missing'] })).toThrow(/扫描根不存在/);
    expect(() => scan()).toThrow(/扫描 0 个源文件/);
  });

  it('扫描到文件但 0 个目标时 fail loud', () => {
    writeFileSync(join(scanRoot, 'no-target.ts'), `export const result = { message: '只有普通中文' };\n`);
    expect(() => scan()).toThrow(/命中 0 个中文 error 字面量/);
  });

  it('任一 TypeScript 文件解析失败时 fail loud', () => {
    writeFileSync(join(scanRoot, 'broken.ts'), `export const broken = { error: '解析失败'\n`);
    expect(() => scan()).toThrow(/TypeScript 解析失败/);
  });


  it('识别同步通道桥出站 send 参数里的中文字符串与模板串', () => {
    writeBridge(repoRoot, `class Bridge {
  private async handleSyncMessage(responseCallback: { sendText(text: string): Promise<unknown> }, kind: string) {
    const send = async (text: string) => responseCallback.sendText(text);
    await send('处理完成，但没有生成响应。');
    await send(\`处理失败: \${kind}\`);
    await send(\`done \${kind}\`);
  }
}
`);

    const report = scanChannelBridgeHanSendLiterals({ repoRoot }) as {
      sendCallCount: number;
      findings: Array<{ file: string; line: number; preview: string }>;
    };
    expect(report.sendCallCount).toBe(4);
    expect(report.findings).toHaveLength(2);
    expect(report.findings.map((finding) => finding.line)).toEqual([4, 5]);
    expect(report.findings[0]?.preview).toContain('处理完成');
    expect(report.findings[1]?.preview).toContain('处理失败');
  });

  it('同步桥零容忍变异链：新增内联中文 send 即失败，还原后恢复绿色', () => {
    writeBridge(repoRoot);
    const clean = scanChannelBridgeHanSendLiterals({ repoRoot }) as { findings: unknown[] };
    expect(clean.findings).toHaveLength(0);
    expect(() => assertChannelBridgeNoHanSendLiterals(clean)).not.toThrow();

    writeBridge(repoRoot, cleanBridgeSource.replace("await send('done');", "await send('处理完成，但没有生成响应。');"));
    const mutated = scanChannelBridgeHanSendLiterals({ repoRoot }) as { findings: unknown[] };
    expect(mutated.findings).toHaveLength(1);
    expect(() => assertChannelBridgeNoHanSendLiterals(mutated)).toThrow(/baseline=0/);

    writeBridge(repoRoot);
    const recovered = scanChannelBridgeHanSendLiterals({ repoRoot }) as { findings: unknown[] };
    expect(recovered.findings).toHaveLength(0);
    expect(() => assertChannelBridgeNoHanSendLiterals(recovered)).not.toThrow();
  });

  it('同步桥结构缺失时 fail loud', () => {
    expect(() => scanChannelBridgeHanSendLiterals({ repoRoot })).toThrow(/不存在/);
    writeBridge(repoRoot, 'class Bridge { }\n');
    expect(() => scanChannelBridgeHanSendLiterals({ repoRoot })).toThrow(/handleSyncMessage/);
  });

  it('CLI：低于基线时退出 0，并提示由队列基线单处理而不是让本卡下调', () => {
    const below = runCli(makeCliRepo(cap - 1));
    expect(below.status, below.stderr).toBe(0);
    expect(below.stdout).toContain(`current=${cap - 1} baseline=${cap}`);
    expect(below.stdout).toContain(`低于基线 1 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线`);
    expect(below.stdout).not.toContain('下调');
  });

  it('CLI：等于基线时退出 0，对下调只字不提', () => {
    const equal = runCli(makeCliRepo(cap));
    expect(equal.status, equal.stderr).toBe(0);
    expect(equal.stdout).toContain(`current=${cap} baseline=${cap}`);
    expect(equal.stdout).toContain('✓ 等于基线，通过（未新增）');
    expect(equal.stdout).not.toMatch(/低于基线|下调|基线单/);
  });

  it('最新 origin/main 实测值不超棘轮基线', () => {
    const report = scanHostChineseErrorLiterals() as ScanReport;
    expect(report.fileCount).toBeGreaterThan(0);
    expect(report.targetCount).toBeGreaterThan(0);
    expect(report.targetCount).toBeLessThanOrEqual(BASELINE_MAX as number);
  });
});
