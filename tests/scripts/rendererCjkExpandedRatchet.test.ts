import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const scriptPath = resolve('scripts/ci/renderer-cjk-expanded-ratchet.mjs');

describe('renderer-cjk-expanded-ratchet', () => {
  let repoRoot: string;
  let rendererRoot: string;
  let contractRoot: string;
  let baselinePath: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'renderer-cjk-expanded-ratchet-'));
    rendererRoot = join(repoRoot, 'src/renderer/components');
    contractRoot = join(repoRoot, 'src/shared/contract');
    baselinePath = join(repoRoot, 'scripts/ci/renderer-cjk-expanded-baseline.json');
    mkdirSync(rendererRoot, { recursive: true });
    mkdirSync(contractRoot, { recursive: true });
    mkdirSync(join(repoRoot, 'scripts/ci'), { recursive: true });
    // 口径 2 的其余扫描根：每个根至少要有一个源文件，否则脚本按「扫描 0 个源文件」失败
    mkdirSync(join(repoRoot, 'src/shared/constants'), { recursive: true });
    mkdirSync(join(repoRoot, 'src/host/diagnostics'), { recursive: true });
    writeFileSync(join(repoRoot, 'src/shared/constants/placeholder.ts'), 'export const PLACEHOLDER = "ok";\n', 'utf8');
    writeFileSync(join(repoRoot, 'src/shared/externalEngineManifest.ts'), 'export const MANIFESTS = [];\n', 'utf8');
    writeFileSync(join(repoRoot, 'src/host/diagnostics/placeholder.ts'), 'export const DOCTOR = "ok";\n', 'utf8');
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  function runCli(extraArgs: string[] = [], env: Record<string, string> = {}) {
    return spawnSync(process.execPath, [scriptPath, '--repo-root', repoRoot, ...extraArgs], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  }

  function git(...args: string[]) {
    const res = spawnSync(
      'git',
      ['-C', repoRoot, '-c', 'user.name=ratchet-test', '-c', 'user.email=ratchet-test@example.invalid', ...args],
      { encoding: 'utf8' },
    );
    expect(res.status, res.stderr).toBe(0);
  }

  function commitAll(message: string) {
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', message);
  }

  type Entry = { file: string; symbol: string; literal: string; status: 'todo' | 'exempt'; count?: number; reason?: string };

  function writeBaseline(entries: Entry[]) {
    writeFileSync(baselinePath, JSON.stringify({ schemaVersion: 2, scopeVersion: 4, entries }));
  }

  function initialize() {
    const result = runCli(['--init-baseline']);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(readFileSync(baselinePath, 'utf8')).entries as Entry[];
  }

  const boundary: Entry = {
    file: 'src/shared/contract/boundary.ts', symbol: 'BOUNDARY', literal: '"既有边界文案"', status: 'todo',
  };
  const okEntry: Entry = { file: 'src/shared/contract/ok.ts', symbol: 'OK', literal: '"契约存量"', status: 'todo' };

  it('scans renderer JSX text + JSX attribute strings (excluding i18n/tests/.d.ts) and contract strings/templates', () => {
    writeFileSync(
      join(rendererRoot, 'Sample.tsx'),
      [
        'import React from "react";',
        'const nonRenderedTable = "普通字符串也计入";',
        'export function Sample({ count, isZh }: { count: number; isZh: boolean }) {',
        '  return (',
        '    <div aria-label="中文属性" data-testid="en-only">',
        '      <span>中文文本</span>',
        '      <input placeholder="请输入内容" />',
        "      <input placeholder={'花括号包一层的属性'} title={`共 ${count} 行`} />",
        "      <p>{'花括号包一层的文本'}</p>",
        "      <p>{isZh ? '三元里的中文也计入' : 'English'}</p>",
        '      <p title={nonRenderedTable}>{nonRenderedTable}</p>',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
      'utf8',
    );
    mkdirSync(join(repoRoot, 'src/renderer/i18n'), { recursive: true });
    writeFileSync(
      join(repoRoot, 'src/renderer/i18n/zh.ts'),
      'export const zh = { greeting: "语言包中文应被排除" };\n',
      'utf8',
    );
    writeFileSync(
      join(rendererRoot, 'Sample.test.tsx'),
      'export const t = () => <div>测试中文应被排除</div>;\n',
      'utf8',
    );
    writeFileSync(
      join(rendererRoot, 'types.d.ts'),
      'export type T = "类型声明中文应被排除";\n',
      'utf8',
    );
    writeFileSync(
      join(contractRoot, 'privacy.ts'),
      [
        'export const TITLE = "隐私与数据边界";',
        'export const DESC = (n: number) => `共 ${n} 项说明`;',
        'export const EN_ONLY = "English contract string";',
      ].join('\n'),
      'utf8',
    );

    const entries = initialize();
    expect(entries.filter(e => e.file.endsWith('Sample.tsx'))).toHaveLength(8);
    expect(entries.filter(e => e.file.endsWith('privacy.ts'))).toHaveLength(2);
    expect(entries).toHaveLength(10);
    const res = runCli();
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('未做手工上调比对');

    writeBaseline(entries.filter(e => e.file.endsWith('privacy.ts')));
    const named = runCli();
    expect(named.status).toBe(1);
    for (const line of [2, 5, 6, 7, 8, 9, 10]) {
      expect(named.stderr).toContain(`src/renderer/components/Sample.tsx:${line}:`);
    }
    expect(named.stderr).not.toContain('src/renderer/components/Sample.tsx:11:');
    expect(named.stderr).toContain('[nonRenderedTable]');
  });

  it('ratchet-down check: fails on new file or raised count, refuses --update-baseline upward, allows lowering', () => {
    const samplePath = join(rendererRoot, 'Existing.tsx');
    const contractFile = join(contractRoot, 'boundary.ts');
    writeFileSync(
      samplePath,
      'export const Existing = () => <div title="标题一">正文二</div>;\n',
      'utf8',
    );
    writeFileSync(contractFile, 'export const BOUNDARY = "既有边界文案";\n', 'utf8');
    expect(initialize()).toHaveLength(3);
    expect(runCli().status).toBe(0);

    // 1) Adding a new renderer file with JSX text + placeholder fails with file:line
    const addedPath = join(rendererRoot, 'Added.tsx');
    writeFileSync(
      addedPath,
      'export const Added = () => <div><span>新增中文</span><input placeholder="输入提示" /></div>;\n',
      'utf8',
    );
    const failedNewFile = runCli();
    expect(failedNewFile.status).toBe(1);
    expect(failedNewFile.stderr).toContain('src/renderer/components/Added.tsx:1:');

    // 2) Running --update-baseline when count is higher than baseline refuses to raise
    const failedUpdateUp = runCli(['--update-baseline']);
    expect(failedUpdateUp.status).toBe(1);
    expect(failedUpdateUp.stderr).toContain('--update-baseline 拒绝上调基线或新增命中文件');

    unlinkSync(addedPath);
    expect(runCli().status).toBe(0);

    // 3) Adding a CJK literal to an existing contract file fails
    writeFileSync(
      contractFile,
      'export const BOUNDARY = "既有边界文案";\nexport const EXTRA = "新增契约中文";\n',
      'utf8',
    );
    const failedContract = runCli();
    expect(failedContract.status).toBe(1);
    expect(failedContract.stderr).toContain('src/shared/contract/boundary.ts:2:');
    expect(runCli(['--update-baseline']).status).toBe(1);

    // 4) Lowering count in Existing.tsx (2 -> 0) and running --update-baseline lowers/removes entry
    writeFileSync(contractFile, 'export const BOUNDARY = "既有边界文案";\n', 'utf8');
    writeFileSync(
      samplePath,
      'export const Existing = () => <div title={t.title}>{t.body}</div>;\nconst t = { title: "Title", body: "Body" };\n',
      'utf8',
    );
    const loweredCheck = runCli();
    expect(loweredCheck.status).toBe(1);
    expect(loweredCheck.stderr).toContain('基线过期');
    expect(loweredCheck.stderr.match(/Existing.tsx.*current=0 < baseline=1/g)).toHaveLength(2);

    const updated = runCli(['--update-baseline']);
    expect(updated.status, updated.stderr).toBe(0);
    expect(JSON.parse(readFileSync(baselinePath, 'utf8')).entries).toEqual([boundary]);
    expect(runCli().status).toBe(0);

    // 4b) Raising a count by hand (no new literal) leaves the baseline above reality and fails
    writeBaseline([{ ...boundary, count: 2 }]);
    const handRaised = runCli();
    expect(handRaised.status).toBe(1);
    expect(handRaised.stderr).toMatch(/boundary.ts.*current=1 < baseline=2/);
    writeBaseline([boundary]);

    // 5) Re-introducing Chinese after baseline lowered now fails against the tightened baseline
    writeFileSync(samplePath, 'export const Existing = () => <div>回归中文</div>;\n', 'utf8');
    const regressed = runCli();
    expect(regressed.status).toBe(1);
    expect(regressed.stderr).toContain('src/renderer/components/Existing.tsx:1:');
  });

  it('rejects a hand-raised baseline that hides a new literal, unless the entry carries a reason', () => {
    const baseEnv = { RENDERER_CJK_RATCHET_BASE_REF: 'HEAD' };
    const samplePath = join(rendererRoot, 'Existing.tsx');
    writeFileSync(samplePath, 'export const Existing = () => <div>正文一</div>;\n', 'utf8');
    writeFileSync(join(contractRoot, 'boundary.ts'), 'export const BOUNDARY = "既有边界文案";\n', 'utf8');
    const original = initialize();
    expect(original).toHaveLength(2);
    git('init', '-q');
    commitAll('base');

    const clean = runCli([], baseEnv);
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).not.toContain('未做手工上调比对');

    // Add a literal AND bump the number by hand so current == baseline: still red
    writeFileSync(
      samplePath,
      'export const Existing = () => <div title="新增标题">正文一</div>;\n',
      'utf8',
    );
    writeBaseline([...original, { file: 'src/renderer/components/Existing.tsx', symbol: 'Existing', literal: '"新增标题"', status: 'todo' }]);
    const raised = runCli([], baseEnv);
    expect(raised.status).toBe(1);
    expect(raised.stderr).toContain('基线被手工上调');
    expect(raised.stderr).toContain('新增标题');
    expect(runCli(['--update-baseline'], baseEnv).status).toBe(1);

    // A brand-new entry added by hand is the same violation
    writeFileSync(samplePath, 'export const Existing = () => <div>正文一</div>;\n', 'utf8');
    writeFileSync(join(rendererRoot, 'Added.tsx'), 'export const Added = () => <div>新增文件</div>;\n', 'utf8');
    const extra: Entry = { file: 'src/renderer/components/Added.tsx', symbol: 'Added', literal: '新增文件', status: 'todo' };
    writeBaseline([...original, extra]);
    const added = runCli([], baseEnv);
    expect(added.status).toBe(1);
    expect(added.stderr).toContain('src/renderer/components/Added.tsx');

    // The documented exception path: an object entry with a reason is accepted and printed
    writeBaseline([...original, { ...extra, status: 'exempt', reason: 'Existing.tsx 拆分出的存量' }]);
    const reasoned = runCli([], baseEnv);
    expect(reasoned.status, reasoned.stderr).toBe(0);
    expect(reasoned.stdout).toContain('例外上调');
    expect(reasoned.stdout).toContain('reason=Existing.tsx 拆分出的存量');

    // Inside a git repo an unresolvable comparison base fails loud instead of skipping the check
    const noBase = runCli([], { RENDERER_CJK_RATCHET_BASE_REF: 'refs/heads/no-such-branch' });
    expect(noBase.status).toBe(1);
    expect(noBase.stderr).toContain('无法解析比较基点');
  });

  it('supports baseline object entries with non-empty reason and rejects missing reason or escape comments', () => {
    writeFileSync(
      join(rendererRoot, 'CommentAttempt.tsx'),
      [
        '// cjk-allow: 试图用行内注释豁免',
        'export const CommentAttempt = () => <div>不被允许的行内豁免</div>;',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const OK = "契约存量";\n', 'utf8');

    // Escape comments do NOT exempt an unbaselined file
    writeBaseline([{ ...okEntry, status: 'exempt', reason: '合法例外示例' }]);
    const escapeAttempt = runCli();
    expect(escapeAttempt.status).toBe(1);
    expect(escapeAttempt.stderr).toContain('src/renderer/components/CommentAttempt.tsx:2:');

    // Empty reason on object entry fails loud
    writeBaseline([{ ...okEntry, status: 'exempt', reason: '   ' }]);
    const emptyReason = runCli();
    expect(emptyReason.status).toBe(1);
    expect(emptyReason.stderr).toContain('必须提供非空 reason');
  });

  it('fails loud on 0 scanned files, 0 targets, or TypeScript parse errors', () => {
    writeBaseline([]);
    // 0 files in rendererRoot / contractRoot
    expect(runCli().status).toBe(1);
    expect(runCli().stderr).toContain('扫描 0 个源文件');

    // Files present, 0 CJK targets
    writeFileSync(join(rendererRoot, 'Clean.tsx'), 'export const Clean = () => <div>Hello</div>;\n', 'utf8');
    writeFileSync(join(contractRoot, 'clean.ts'), 'export const CLEAN = "Hello";\n', 'utf8');
    const zeroTargets = runCli();
    expect(zeroTargets.status).toBe(1);
    expect(zeroTargets.stderr).toContain('命中 0 个 CJK 字面量');

    // TS parse error
    writeFileSync(join(rendererRoot, 'Broken.tsx'), 'export const Broken = () => <div>未闭合;\n', 'utf8');
    const parseErr = runCli();
    expect(parseErr.status).toBe(1);
    expect(parseErr.stderr).toContain('TypeScript 解析失败');
  });

  it('scope 2: counts call arguments in renderer and any literal in shared constants / engine manifest / host diagnostics', () => {
    writeFileSync(
      join(rendererRoot, 'Calls.tsx'),
      [
        'declare function createSession(title: string): void;',
        'declare const toast: { error(message: string): void };',
        'const table = { label: "对象字段里的中文也计入" };',
        'export function Calls({ reason }: { reason: string }) {',
        "  createSession('新建角色');",
        '  toast.error(`保存失败：${reason}`);',
        "  const picked = reason ? '三元里的中文也计入' : table.label;",
        '  return <div data-x={picked}>ok</div>;',
        '}',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(repoRoot, 'src/shared/constants/catalog.ts'), 'export const CATALOG = [{ id: "a", label: "目录里的中文" }];\n', 'utf8');
    writeFileSync(join(repoRoot, 'src/shared/externalEngineManifest.ts'), 'export const MANIFESTS = [{ id: "x", summary: "引擎简介" }];\n', 'utf8');
    writeFileSync(join(repoRoot, 'src/host/diagnostics/check.ts'), 'export const check = () => ({ message: "已跳过" });\n', 'utf8');
    // 语言包目录不扫：宿主诊断的双语文案就放在这里
    mkdirSync(join(repoRoot, 'src/host/diagnostics/i18n'), { recursive: true });
    writeFileSync(join(repoRoot, 'src/host/diagnostics/i18n/copy.ts'), 'export const COPY = { zh: "语言包里的中文应被排除" };\n', 'utf8');
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const OK = "契约存量";\n', 'utf8');

    writeBaseline([okEntry]);
    const res = runCli();
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("src/renderer/components/Calls.tsx:5:17 [Calls] '新建角色'");
    expect(res.stderr).toContain('src/renderer/components/Calls.tsx:6:15 [Calls]');
    expect(res.stderr).toContain('src/renderer/components/Calls.tsx:3:');
    expect(res.stderr).toContain('src/renderer/components/Calls.tsx:7:');
    expect(res.stderr).toContain('src/shared/constants/catalog.ts:1:');
    expect(res.stderr).toContain('src/shared/externalEngineManifest.ts:1:');
    expect(res.stderr).toContain('src/host/diagnostics/check.ts:1:');
    expect(res.stderr).not.toContain('src/host/diagnostics/i18n/copy.ts');

    unlinkSync(baselinePath);
    expect(initialize()).toHaveLength(8);
    const ok = runCli();
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('口径 4');
    expect(ok.stdout).toContain('src/shared/constants=2');
    expect(ok.stdout).toContain('src/host/diagnostics=2');
  });

  it('scope 3: Chinese punctuation counts like Han, and src/renderer/utils is an any-literal root', () => {
    writeFileSync(
      join(rendererRoot, 'Punct.tsx'),
      [
        'export function Punct({ label, n }: { label: string; n: number }) {',
        '  return (',
        '    <p title="Status：ready">',
        '      {`Needs your approval：${label}`}',
        '      <span>Done。</span>',
        '      <span>{n} items · ok</span>',
        "      <span>{label ? `：${label}` : ''}{label || '（无）'}</span>",
        '    </p>',
        '  );',
        '}',
      ].join('\n'),
      'utf8',
    );
    mkdirSync(join(repoRoot, 'src/renderer/utils'), { recursive: true });
    writeFileSync(
      join(repoRoot, 'src/renderer/utils/formatThing.ts'),
      [
        'export function formatThing(value?: string): string {',
        "  if (value == null) return '未设置';",
        "  const table = { empty: '（空）', ok: 'fine' };",
        '  return value || table.empty;',
        '}',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const OK = "契约存量";\n', 'utf8');

    writeBaseline([okEntry]);
    const res = runCli();
    expect(res.status).toBe(1);
    // 只有中文标点、没有汉字的三处渲染位置
    expect(res.stderr).toContain('src/renderer/components/Punct.tsx:3:14 [Punct]');
    expect(res.stderr).toContain('src/renderer/components/Punct.tsx:4:8 [Punct]');
    expect(res.stderr).toContain('src/renderer/components/Punct.tsx:5:13 [Punct]');
    expect(res.stderr).not.toContain('src/renderer/components/Punct.tsx:6:');
    // 三元分支和 || 兜底里的标点（FB-1497 的原样形状）
    expect(res.stderr).toContain('src/renderer/components/Punct.tsx:7:22 [Punct] `：${label}`');
    expect(res.stderr).toContain("src/renderer/components/Punct.tsx:7:49 [Punct] '（无）'");
    // utils 下：return 的字面量和对象字段里的字面量都计（渲染位置口径数不到这两种）
    expect(res.stderr).toContain("src/renderer/utils/formatThing.ts:2:29 [formatThing] '未设置'");
    expect(res.stderr).toContain("src/renderer/utils/formatThing.ts:3:26 [empty] '（空）'");

    unlinkSync(baselinePath);
    expect(initialize()).toHaveLength(8);
    expect(runCli().status).toBe(0);
  });

  it('uses the upgraded HEAD baseline when main still records an older scope', () => {
    const file = 'src/renderer/components/Existing.tsx';
    const samplePath = join(repoRoot, file);
    writeFileSync(samplePath, 'export const Existing = () => <div>存量中文</div>;\n');
    writeFileSync(join(contractRoot, 'boundary.ts'), 'export const BOUNDARY = "ok";\n');
    writeFileSync(baselinePath, JSON.stringify({ schemaVersion: 1, files: { [file]: 1 } }));
    git('init', '-q');
    commitAll('old scope');
    git('branch', 'scope-base');
    const original = initialize();
    commitAll('upgrade scope');
    const env = { RENDERER_CJK_RATCHET_BASE_REF: 'scope-base' };
    const clean = runCli([], env);
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).not.toContain('未做手工上调比对');

    writeFileSync(samplePath, 'export const Existing = () => <div title="新增标题">存量中文</div>;\n');
    writeBaseline([...original, { file, symbol: 'Existing', literal: '"新增标题"', status: 'todo' }]);
    const raised = runCli([], env);
    expect(raised.status).toBe(1);
    expect(raised.stderr).toContain('基线被手工上调（对比 HEAD）');
    expect(runCli(['--update-baseline'], env).status).toBe(1);
  });

  it('scope version: a baseline recorded under the old scope is rejected and can be re-recorded only then', () => {
    writeFileSync(join(rendererRoot, 'Clean.tsx'), 'export const Clean = () => <div>Hello</div>;\n', 'utf8');
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const OK = "契约存量";\n', 'utf8');
    writeFileSync(baselinePath, JSON.stringify({ schemaVersion: 1, files: { 'src/shared/contract/ok.ts': 1 } }), 'utf8');

    const stale = runCli();
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain('基线按口径 1 录制，脚本当前口径 4');

    const rerecorded = runCli(['--init-baseline']);
    expect(rerecorded.status, rerecorded.stderr).toBe(0);
    const saved = JSON.parse(readFileSync(baselinePath, 'utf8')) as { scopeVersion: number; entries: Entry[] };
    expect(saved.scopeVersion).toBe(4);
    expect(saved.entries).toEqual([okEntry]);
    expect(runCli().status).toBe(0);

    // 口径一致时 --init-baseline 仍然拒绝覆盖（不能拿它当「重置基线」的后门）
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const OK = "契约存量";\nexport const MORE = "新增";\n', 'utf8');
    const refused = runCli(['--init-baseline']);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('禁止 --init-baseline 覆盖');
  });

  it('follows value imports through language modules, barrels and cycles, excluding language data and type imports', () => {
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const OK = "契约存量";');
    mkdirSync(join(repoRoot, 'src/renderer/i18n'));
    mkdirSync(join(repoRoot, 'src/shared/i18n'));
    writeFileSync(join(rendererRoot, 'Card.tsx'), [
      'import "../i18n";',
      'import type { T } from "@shared/types";',
      'const lazy = () => import("@/shared/lazy");',
      'const card = { title: "卡片" };',
    ].join('\n'));
    writeFileSync(join(repoRoot, 'src/renderer/i18n/index.ts'), 'export * from "@shared/ui"; const zh = "语言包";');
    writeFileSync(join(repoRoot, 'src/shared/ui.ts'), 'export * from "./nlRuleRestate.js";');
    writeFileSync(join(repoRoot, 'src/shared/nlRuleRestate.ts'),
      'import "./ui"; import "./i18n"; export function describeNlRule() { return "“"; }');
    writeFileSync(join(repoRoot, 'src/shared/i18n/index.ts'), 'export const text = "翻译";');
    writeFileSync(join(repoRoot, 'src/shared/types.ts'), 'export type T = "仅类型";');
    writeFileSync(join(repoRoot, 'src/shared/lazy.ts'), 'export const text = "懒加载";');
    writeFileSync(join(repoRoot, 'src/shared/unrelated.ts'), 'export const unused = "未引用";');
    const entries = initialize();
    expect(entries).toHaveLength(4);
    expect(entries).toContainEqual({ file: 'src/shared/nlRuleRestate.ts', symbol: 'describeNlRule', literal: '"“"', status: 'todo' });
    expect(entries.map(e => e.symbol).sort()).toEqual(['OK', 'describeNlRule', 'text', 'title']);
  });

  it('exempts only Chinese dictionaries, diagnostics and input patterns while scanning hooks, services and stores', () => {
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const a = 0;');
    for (const dir of ['hooks', 'services', 'stores']) {
      mkdirSync(join(repoRoot, 'src/renderer', dir));
      writeFileSync(join(repoRoot, 'src/renderer', dir, 'a.ts'), [
        'const dict = { "zh": { text: "翻译" }, en: "泄漏" };',
        'logger.warn("警告"); console.log({ label: "日志" }); this.logger.info(`诊断`);',
        'const pattern = /中文/; new RegExp("匹配", "标记");',
        'function useModel() { return `执行中：${phase}`; }',
        'const variable = "提示"; toast.info("通知");',
      ].join('\n'));
    }
    const entries = initialize();
    expect(entries).toHaveLength(15);
    for (const dir of ['hooks', 'services', 'stores']) {
      expect(entries.filter(e => e.file.includes('/' + dir + '/')).map(e => e.literal).sort())
        .toEqual(['"泄漏"', '"标记"', '`执行中：${phase}`', '"提示"', '"通知"'].sort());
    }
  });

  it('tracks repeated entries without lines and refuses same-file swaps, status changes and committed count inflation', () => {
    const file = 'src/renderer/components/Pair.ts';
    const sample = join(repoRoot, file);
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const a = 0;');
    writeFileSync(sample, 'const pair = ["原文", "原文"];');
    const entries = initialize();
    const one: Entry = { file, symbol: 'pair', literal: '"原文"', status: 'todo' };
    expect(entries).toEqual([{ ...one, count: 2 }]);
    git('init', '-q');
    commitAll('base');
    git('branch', 'before');
    const env = { RENDERER_CJK_RATCHET_BASE_REF: 'before' };
    writeFileSync(sample, '\nconst pair = ["原文", "原文"];');
    expect(runCli([], env).status).toBe(0);
    writeBaseline([{ ...one, count: 2, status: 'exempt', reason: 'attempt' }]);
    expect(runCli([], env).stderr).toContain('更改状态');
    writeBaseline(entries);
    writeFileSync(sample, 'const pair = ["原文", "新文"];');
    const swap = runCli([], env);
    expect(swap.status).toBe(1);
    expect(swap.stderr).toContain('[pair]');
    expect(swap.stderr).toContain('新文');
    expect(swap.stderr).toContain('src/renderer/i18n/');
    expect(swap.stderr).toContain('基线过期');
    expect(runCli(['--update-baseline'], env).status).toBe(1);
    writeBaseline([one, { ...one, literal: '"新文"' }]);
    commitAll('attempt to replace todo');
    expect(runCli([], env).stderr).toContain('基线被手工上调');
    writeFileSync(sample, 'const pair = ["原文", "原文", "原文"];');
    writeBaseline([{ ...one, count: 3 }]);
    expect(runCli([], env).stderr).toContain('基线被手工上调');
    writeBaseline(entries);
    writeFileSync(sample, 'const pair = ["原文"];');
    expect(runCli(['--update-baseline'], env).status).toBe(0);
    expect(JSON.parse(readFileSync(baselinePath, 'utf8')).entries).toEqual([one]);
    expect(runCli([], env).status).toBe(0);
  });

  it('reports removed occurrences by status and preserves the surviving exemption', () => {
    const file = 'src/renderer/components/Pair.ts';
    const sample = join(repoRoot, file);
    writeFileSync(join(contractRoot, 'ok.ts'), 'export const a = 0;');
    writeFileSync(sample, 'const pair = ["待办", "待办", "例外", "例外"];');
    const entries = initialize().map((entry): Entry => entry.literal === '"例外"'
      ? { ...entry, status: 'exempt', reason: 'Reviewed exception' }
      : entry);
    writeBaseline(entries);
    git('init', '-q');
    commitAll('base');
    const env = { RENDERER_CJK_RATCHET_BASE_REF: 'HEAD' };

    writeFileSync(sample, 'const pair = ["例外"];');
    const stale = runCli([], env);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toMatch(/status=todo current=0 < baseline=2/);
    expect(stale.stderr).toMatch(/status=exempt current=1 < baseline=2/);

    const updated = runCli(['--update-baseline'], env);
    expect(updated.status, updated.stderr).toBe(0);
    expect(updated.stdout).toContain('Removed baseline occurrences: todo=2, exempt=1');
    expect(JSON.parse(readFileSync(baselinePath, 'utf8')).entries).toEqual([
      { file, symbol: 'pair', literal: '"例外"', status: 'exempt', reason: 'Reviewed exception' },
    ]);
    expect(runCli([], env).status).toBe(0);
  });

  it('passes on the live repository baseline', () => {
    // HEAD 作比较基点：浅克隆的 CI job 里没有 origin/main，但 HEAD 一定在
    const live = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      env: { ...process.env, RENDERER_CJK_RATCHET_BASE_REF: 'HEAD' },
    });
    expect(live.status, live.stderr).toBe(0);
    expect(live.stdout).toContain('[renderer-cjk-expanded-ratchet] ✓');
  });
});
