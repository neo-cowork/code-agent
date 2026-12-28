// ============================================================================
// 槽数据目录读隔离 — Dev 槽不得读到生产槽文件内容
// ============================================================================
// 真机 2026-09-06：Dev 槽会话 Glob/Read 了 ~/.code-agent/memory 与 config.json。
// 断言咬在「拿不到另一个槽的文件内容」上，不咬内部函数返回值。
// ============================================================================

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

import { getDefaultWorkDirectory, getUserConfigDir } from '../../src/host/config/configPaths';
import { HostReasonCode } from '../../src/shared/contract/permission';
import { FOREIGN_SLOT_DENIAL_ZH } from '../../src/shared/i18n/foreignSlotDenial';
import {
  collectForeignSlotTraversalExcludes,
  evaluateToolSlotDataDirAccess,
  FOREIGN_SLOT_DATA_DIR_CODE,
} from '../../src/host/security/slotDataDirGuard';

const CROSS_SLOT_READ_ALLOW_ENV = 'CODE_AGENT_ALLOW_CROSS_SLOT_READ';
const CROSS_SLOT_READ_ALLOWLIST_ENV = 'CODE_AGENT_CROSS_SLOT_READ_ALLOWLIST';
import { getToolCache } from '../../src/host/services/infra/toolCache';
import { fileReadTracker } from '../../src/host/tools/fileReadTracker';
import { getProtocolRegistry } from '../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import { __setRgBinaryPathForTest } from '../../src/host/tools/modules/shell/grep';
import type { ToolExecutionResult } from '../../src/host/tools/types';
import { resetPermissionModeManager } from '../../src/host/permissions/modes';

const PROD_SENTINEL = 'SLOT_ISOLATION_SENTINEL_PROD_ONLY_9f3a';
const OWN_SENTINEL = 'SLOT_ISOLATION_OWN_OK_7c21';
const PROBE_SENTINEL = 'SLOT_ISOLATION_PROBE_SLOT_4e90';

function leakedText(result: ToolExecutionResult): string {
  return [result.error, result.output, result.result, JSON.stringify(result)]
    .map((value) => (typeof value === 'string' ? value : JSON.stringify(value)))
    .join('\n');
}

describe('槽数据目录读隔离', () => {
  let fakeHome: string;
  let projectDir: string;
  let prodSlot: string;
  let devSlot: string;
  let probeSlot: string;
  let prodFile: string;
  let ownFile: string;
  let probeFile: string;

  beforeAll(() => {
    getProtocolRegistry();
  });

  beforeEach(() => {
    fakeHome = mkdtempSync(path.join(os.tmpdir(), 'slot-isolation-home-'));
    projectDir = mkdtempSync(path.join(os.tmpdir(), 'slot-isolation-project-'));
    prodSlot = path.join(fakeHome, '.code-agent');
    devSlot = path.join(fakeHome, '.code-agent-dev');
    probeSlot = path.join(fakeHome, '.code-agent-chatprobe');
    prodFile = path.join(prodSlot, 'memory', 'notes.md');
    ownFile = path.join(devSlot, 'memory', 'notes.md');
    probeFile = path.join(probeSlot, 'memory', 'notes.md');
    mkdirSync(path.dirname(prodFile), { recursive: true });
    mkdirSync(path.dirname(ownFile), { recursive: true });
    mkdirSync(path.dirname(probeFile), { recursive: true });
    writeFileSync(prodFile, PROD_SENTINEL);
    writeFileSync(ownFile, OWN_SENTINEL);
    writeFileSync(probeFile, PROBE_SENTINEL);
    writeFileSync(path.join(prodSlot, 'config.json'), `{"secret":"${PROD_SENTINEL}"}`);

    vi.stubEnv('HOME', fakeHome);
    vi.stubEnv('CODE_AGENT_HOME', fakeHome);
    vi.stubEnv('CODE_AGENT_DATA_DIR', devSlot);
    delete process.env[CROSS_SLOT_READ_ALLOW_ENV];
    delete process.env[CROSS_SLOT_READ_ALLOWLIST_ENV];

    getToolCache().clear();
    fileReadTracker.clear();
    resetPermissionModeManager();
  });

  afterEach(() => {
    resetPermissionModeManager();
    fileReadTracker.clear();
    vi.unstubAllEnvs();
    rmSync(fakeHome, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('allows the task file under a symlinked home but denies foreign slots', () => {
    const home = path.join(projectDir, 'alias');
    symlinkSync(fakeHome, home, 'junction');
    const data = realpathSync(prodSlot);
    vi.stubEnv('CODE_AGENT_HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', data);
    const task = path.join(getDefaultWorkDirectory(), 'Task_1011_fetch');
    mkdirSync(task, { recursive: true });
    const read = (dir: string) => evaluateToolSlotDataDirAccess(
      'Read', { file_path: path.join(dir, 'example-org.html') }, task, { homeDirs: [home, projectDir] },
    );
    expect(read(realpathSync(task)).allowed).toBe(true);
    expect(read(path.join(home, '.code-agent-dev'))).toMatchObject({ allowed: false, slotName: '.code-agent-dev' });
    expect(read(path.join(projectDir, '.code-agent'))).toMatchObject({ allowed: false, slotName: '.code-agent' });
  });

  function buildExecutor(): ToolExecutor {
    const executor = new ToolExecutor({
      workingDirectory: projectDir,
      requestPermission: async () => true,
    });
    executor.setAuditEnabled(false);
    return executor;
  }

  function expectForeignDenied(result: ToolExecutionResult, slotName: string, sentinel: string): void {
    expect(leakedText(result), 'dev 槽不得拿到生产槽文件内容').not.toContain(sentinel);
    expect(result.success).toBe(false);
    expect(result.error).toContain(`${FOREIGN_SLOT_DENIAL_ZH}（${slotName}）`);
    expect(result.metadata?.code).toBe(FOREIGN_SLOT_DATA_DIR_CODE);
    expect(result.metadata?.hostReason).toEqual({
      code: HostReasonCode.ForeignDataDir,
      modelText: result.error,
    });
  }

  it('当前槽就是 getUserConfigDir 解析出来的 dev 槽', () => {
    expect(path.resolve(getUserConfigDir())).toBe(path.resolve(devSlot));
  });

  it('Read 拒读生产槽文件并给出槽名原因', async () => {
    const result = await buildExecutor().execute(
      'Read',
      { file_path: prodFile },
      { sessionId: 'slot-isolation-read' },
    );
    expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
  });

  it('Read 拒读另一个槽的 agents/<role>.md 角色定义文件', async () => {
    const prodAgentFile = path.join(prodSlot, 'agents', '研究员.md');
    mkdirSync(path.dirname(prodAgentFile), { recursive: true });
    writeFileSync(prodAgentFile, PROD_SENTINEL);
    const result = await buildExecutor().execute(
      'Read',
      { file_path: prodAgentFile },
      { sessionId: 'slot-isolation-read-agent-def' },
    );
    expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
  });

  it('Glob 拒扫生产槽目录，结果里不能出现生产槽文件内容或路径泄漏内容', async () => {
    const result = await buildExecutor().execute(
      'Glob',
      { pattern: '**/*', path: prodSlot },
      { sessionId: 'slot-isolation-glob' },
    );
    expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
  });

  it('Grep 拒搜生产槽文件', async () => {
    const result = await buildExecutor().execute(
      'Grep',
      { pattern: PROD_SENTINEL, path: prodFile },
      { sessionId: 'slot-isolation-grep' },
    );
    expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
  });

  it('真阴：当前槽读自己的数据目录照常成功', async () => {
    const result = await buildExecutor().execute(
      'Read',
      { file_path: ownFile },
      { sessionId: 'slot-isolation-own' },
    );
    expect(result.success).toBe(true);
    expect(leakedText(result)).toContain(OWN_SENTINEL);
    expect(result.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);
  });

  it('未枚举的自定义槽名同样被拒', async () => {
    const result = await buildExecutor().execute(
      'Read',
      { file_path: probeFile },
      { sessionId: 'slot-isolation-probe' },
    );
    expectForeignDenied(result, '.code-agent-chatprobe', PROBE_SENTINEL);
  });

  it('白名单放行指定槽根后能读通', async () => {
    vi.stubEnv(CROSS_SLOT_READ_ALLOWLIST_ENV, prodSlot);
    const result = await buildExecutor().execute(
      'Read',
      { file_path: prodFile },
      { sessionId: 'slot-isolation-allowlist' },
    );
    expect(result.success).toBe(true);
    expect(leakedText(result)).toContain(PROD_SENTINEL);
  });

  it('显式 env 放行后跨槽读能读通', async () => {
    vi.stubEnv(CROSS_SLOT_READ_ALLOW_ENV, '1');
    const result = await buildExecutor().execute(
      'Read',
      { file_path: prodFile },
      { sessionId: 'slot-isolation-allow-env' },
    );
    expect(result.success).toBe(true);
    expect(leakedText(result)).toContain(PROD_SENTINEL);
  });

  function discoveryLeakText(result: ToolExecutionResult): string {
    const metadata = result.metadata ?? {};
    return [
      result.error,
      result.output,
      JSON.stringify(metadata.matches ?? []),
      JSON.stringify(metadata.artifact && typeof metadata.artifact === 'object'
        ? (metadata.artifact as { preview?: string }).preview
        : ''),
    ].join('\n');
  }

  function expectNoForeignLeak(result: ToolExecutionResult, sentinel: string, foreignPath: string): void {
    const text = discoveryLeakText(result);
    expect(text, '跨槽文件内容不能到达调用方').not.toContain(sentinel);
    expect(text, '跨槽文件路径不能到达调用方').not.toContain(foreignPath);
    expect(text, '相对路径也不能泄漏生产槽').not.toContain('.code-agent/memory');
    expect(text).not.toContain('.code-agent/config.json');
    expect(text).not.toContain(`${path.sep}.code-agent${path.sep}memory`);
  }

  it('从 home 递归 Glob 结果不含生产槽内容或路径', async () => {
    for (const pattern of ['**/*', '**/.code-agent/**']) {
      const result = await buildExecutor().execute(
        'Glob',
        { pattern, path: fakeHome },
        { sessionId: `slot-isolation-glob-home-${pattern}` },
      );
      expectNoForeignLeak(result, PROD_SENTINEL, prodFile);
      expect(result.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);
    }
  });

  it('从 home 递归 Grep 结果不含生产槽内容或路径', async () => {
    const result = await buildExecutor().execute(
      'Grep',
      { pattern: PROD_SENTINEL, path: fakeHome },
      { sessionId: 'slot-isolation-grep-home' },
    );
    expectNoForeignLeak(result, PROD_SENTINEL, prodFile);
    expect(result.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);
  });

  it('经软链走到 home 再递归 Grep 同样不含生产槽内容，普通文件照常搜到', async () => {
    symlinkSync(path.dirname(fakeHome), path.join(projectDir, 'homes'), 'junction');
    const home = path.join(projectDir, 'homes', path.basename(fakeHome));
    writeFileSync(path.join(fakeHome, 'plain.md'), `ordinary ${PROD_SENTINEL}`);
    writeFileSync(path.join(prodSlot, 'memory', 'a-2664-b.md'), `slot copy ${PROD_SENTINEL}`);
    try {
      for (const engine of [undefined, null]) {
        __setRgBinaryPathForTest(engine);
        const result = await buildExecutor().execute(
          'Grep',
          { pattern: PROD_SENTINEL, path: home },
          { sessionId: `slot-isolation-grep-home-link-${engine === null ? 'system' : 'rg'}` },
        );
        expect(result.output).toContain(`ordinary ${PROD_SENTINEL}`);
        expect(discoveryLeakText(result)).not.toMatch(/slot copy|notes\.md|config\.json|a-2664-b/);
      }
    } finally {
      __setRgBinaryPathForTest(undefined);
    }
  });

  it('从 home 走系统 grep -r 结果不含生产槽内容或路径', async () => {
    __setRgBinaryPathForTest(null);
    try {
      const result = await buildExecutor().execute(
        'Grep',
        { pattern: PROD_SENTINEL, path: fakeHome },
        { sessionId: 'slot-isolation-grep-system' },
      );
      expectNoForeignLeak(result, PROD_SENTINEL, prodFile);
      expect(result.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);
    } finally {
      __setRgBinaryPathForTest(undefined);
    }
  });

  it('兄弟槽做成指向别处的软链，读它仍被拒', async () => {
    const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'slot-isolation-elsewhere-'));
    try {
      mkdirSync(path.join(elsewhere, 'memory'), { recursive: true });
      writeFileSync(path.join(elsewhere, 'memory', 'notes.md'), PROD_SENTINEL);
      writeFileSync(path.join(elsewhere, 'config.json'), `{"secret":"${PROD_SENTINEL}"}`);
      rmSync(prodSlot, { recursive: true, force: true });
      symlinkSync(elsewhere, prodSlot);

      const result = await buildExecutor().execute(
        'Read',
        { file_path: path.join(prodSlot, 'memory', 'notes.md') },
        { sessionId: 'slot-isolation-symlink' },
      );
      expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
      expectNoForeignLeak(result, PROD_SENTINEL, path.join(prodSlot, 'memory', 'notes.md'));
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('真阴：当前槽递归 Glob/Grep 自己仍成功（数据目录根除外——根的发现被产品策略拒绝，见 refuseAppDataDiscovery）', async () => {
    // 数据目录根本身：N-FIX-LIBRARY-ADD-FROM-CHAT-NO-TOOL 起由产品层拒绝枚举/搜索
    // （配置与溯源文件不给模型扫）。这道断言咬在「不是槽隔离拦的」：拒绝文案不得出现槽隔离话术。
    const rootGlob = await buildExecutor().execute(
      'Glob',
      { pattern: '**/*', path: devSlot },
      { sessionId: 'slot-isolation-own-glob-root' },
    );
    expect(rootGlob.success).toBe(false);
    expect(rootGlob.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);

    const rootGrep = await buildExecutor().execute(
      'Grep',
      { pattern: OWN_SENTINEL, path: devSlot },
      { sessionId: 'slot-isolation-own-grep-root' },
    );
    expect(rootGrep.success).toBe(false);
    expect(rootGrep.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);

    // 子目录递归：当前槽自己的内容仍可读——隔离层不得过度拦截（真阴保留）。
    const globResult = await buildExecutor().execute(
      'Glob',
      { pattern: '**/*', path: path.join(devSlot, 'memory') },
      { sessionId: 'slot-isolation-own-glob' },
    );
    expect(globResult.success).toBe(true);
    expect(leakedText(globResult)).toContain('notes.md');
    expect(globResult.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);

    const grepResult = await buildExecutor().execute(
      'Grep',
      { pattern: OWN_SENTINEL, path: path.join(devSlot, 'memory') },
      { sessionId: 'slot-isolation-own-grep' },
    );
    expect(grepResult.success).toBe(true);
    expect(leakedText(grepResult)).toContain(OWN_SENTINEL);
    expect(grepResult.error ?? '').not.toContain(FOREIGN_SLOT_DENIAL_ZH);
  });

  it('前缀陷阱：.code-agent 不是 .code-agent-dev 的父槽', () => {
    const target = path.join(devSlot, 'memory', 'notes.md');
    const asProd = evaluateToolSlotDataDirAccess(
      'Read',
      { file_path: target },
      fakeHome,
      { currentDataDir: prodSlot, homeDirs: [fakeHome] },
    );
    expect(asProd.allowed).toBe(false);
    if (!asProd.allowed) expect(asProd.slotName).toBe('.code-agent-dev');

    const asDev = evaluateToolSlotDataDirAccess(
      'Read',
      { file_path: target },
      fakeHome,
      { currentDataDir: devSlot, homeDirs: [fakeHome] },
    );
    expect(asDev.allowed).toBe(true);
  });

  it('记忆子目录拒绝提示恢复工具，非记忆路径保持原文', () => {
    const memoryVerdict = evaluateToolSlotDataDirAccess(
      'Read',
      { file_path: prodFile },
      fakeHome,
      { currentDataDir: devSlot, homeDirs: [fakeHome] },
    );
    expect(memoryVerdict.allowed).toBe(false);
    if (!memoryVerdict.allowed) {
      expect(memoryVerdict.reason).toContain('MemoryRead');
      expect(memoryVerdict.reason).toContain('memory_search');
    }

    const nonMemoryVerdict = evaluateToolSlotDataDirAccess(
      'Read',
      { file_path: path.join(prodSlot, 'config.json') },
      fakeHome,
      { currentDataDir: devSlot, homeDirs: [fakeHome] },
    );
    expect(nonMemoryVerdict.allowed).toBe(false);
    if (!nonMemoryVerdict.allowed) {
      expect(nonMemoryVerdict.reason).toBe(`${FOREIGN_SLOT_DENIAL_ZH}（.code-agent）`);
      expect(nonMemoryVerdict.reason).not.toContain('MemoryRead');
      expect(nonMemoryVerdict.reason).not.toContain('memory_search');
    }
  });

  it('Glob 相对 pattern 相对搜索根解析，不把 .code-agent/* 当成家目录槽', () => {
    const projectRoot = path.join(fakeHome, 'projects', 'demo');
    mkdirSync(path.join(projectRoot, '.code-agent'), { recursive: true });
    writeFileSync(path.join(projectRoot, '.code-agent', 'agents.json'), '{}');
    const verdict = evaluateToolSlotDataDirAccess(
      'Glob',
      { path: projectRoot, pattern: '.code-agent/*.json' },
      fakeHome,
      { currentDataDir: devSlot, homeDirs: [fakeHome] },
    );
    expect(verdict.allowed).toBe(true);
  });

  // --------------------------------------------------------------------------
  // 第二轮返修（R2）：入口判据在执行时失效的漏网
  // --------------------------------------------------------------------------

  it('R2① 当前槽内的软链指向生产槽：读它被拒，字面路径在当前槽救不了它', async () => {
    symlinkSync(prodSlot, path.join(devSlot, 'prod'));
    try {
      const result = await buildExecutor().execute(
        'Read',
        { file_path: path.join(devSlot, 'prod', 'memory', 'notes.md') },
        { sessionId: 'slot-isolation-r2-symlink-in-own' },
      );
      expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
      expectNoForeignLeak(result, PROD_SENTINEL, prodFile);
    } finally {
      rmSync(path.join(devSlot, 'prod'), { force: true });
    }
  });

  // ------------------------------------------------------------------------
  // 第四轮（R4①）：相对路径软链+.. 按内核序解析（结构化参数侧）
  // ------------------------------------------------------------------------

  it('R4① Read 工具相对路径同样被拒：file_path=prodmem/../config.json', async () => {
    symlinkSync(path.join(prodSlot, 'memory'), path.join(projectDir, 'prodmem'));
    try {
      const result = await buildExecutor().execute(
        'Read',
        { file_path: 'prodmem/../config.json' },
        { sessionId: 'slot-isolation-r4-read-relative-symlink-dotdot' },
      );
      expectForeignDenied(result, '.code-agent', PROD_SENTINEL);
    } finally {
      rmSync(path.join(projectDir, 'prodmem'), { force: true });
    }
  });

  it('R2④ rg 不可用时从 home 父目录搜：普通项目匹配照常返回，槽内容被排除', async () => {
    // 同一个哨兵串既写进生产槽文件也写进普通项目文件：排除项只能按路径区分，
    // 修好前系统 grep 会把整个 home 目录名当排除项，普通项目的匹配一起被静默丢掉。
    const shared = 'SLOT_ISOLATION_R2_SHARED_MATCH_8e42';
    const root = mkdtempSync(path.join(os.tmpdir(), 'slot-isolation-root-'));
    try {
      const nestedHome = path.join(root, 'home');
      const nestedProd = path.join(nestedHome, '.code-agent');
      const nestedDev = path.join(nestedHome, '.code-agent-dev');
      const nestedProject = path.join(nestedHome, 'projects', 'demo');
      mkdirSync(path.join(nestedProd, 'memory'), { recursive: true });
      mkdirSync(path.join(nestedDev, 'memory'), { recursive: true });
      mkdirSync(nestedProject, { recursive: true });
      writeFileSync(path.join(nestedProd, 'memory', 'notes.md'), shared);
      writeFileSync(path.join(nestedDev, 'memory', 'notes.md'), OWN_SENTINEL);
      writeFileSync(path.join(nestedProject, 'notes.txt'), shared);

      vi.stubEnv('HOME', nestedHome);
      vi.stubEnv('CODE_AGENT_HOME', nestedHome);
      vi.stubEnv('CODE_AGENT_DATA_DIR', nestedDev);
      __setRgBinaryPathForTest(null);
      try {
        const result = await buildExecutor().execute(
          'Grep',
          { pattern: shared, path: root },
          { sessionId: 'slot-isolation-r2-grep-from-home-parent' },
        );
        expect(result.success).toBe(true);
        const text = discoveryLeakText(result);
        expect(text, '普通项目的匹配不能被槽排除项误伤').toContain('projects/demo');
        expect(text, '普通项目的匹配要带着哨兵串回来').toContain(shared);
        expect(text, '生产槽的匹配不能到达调用方').not.toContain('.code-agent/memory');
        expect(text).not.toContain(`${path.sep}.code-agent${path.sep}`);
      } finally {
        __setRgBinaryPathForTest(undefined);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // ------------------------------------------------------------------------
  // 第五轮（R5 Important）：grep 排除按真实路径，不按目录名
  // ------------------------------------------------------------------------

  it('R5 项目内同名 .code-agent 配置目录不再被槽排除项误伤（rg 与系统 grep 两个引擎）', async () => {
    // 同一个哨兵串既在生产槽也在项目内 .code-agent 配置里：从 home 搜，前者必须被
    // 排除、后者必须能搜到。修好前系统 grep 拿 --exclude-dir=.code-agent 当排除项，
    // 按目录基名在任意深度匹配（槽根是 home 直接子目录时曾被判定为"精确"），项目
    // 配置一起被静默丢掉，调用方据此误判"配置不存在"。
    //
    // 引擎语义差异必须分开咬：rg 默认不搜隐藏目录（本工具未传 --hidden），
    // projects/demo/.code-agent 这种隐藏配置目录只有系统 grep 腿能覆盖；
    // rg 腿改咬同哨兵的非隐藏项目文件——锁的是「结果过滤不误伤正常项目匹配、
    // 不泄漏生产槽」，而不是逼 rg 去搜它语义上就不搜的目录。
    const projectCfg = path.join(fakeHome, 'projects', 'demo', '.code-agent', 'agents.json');
    const projectPlain = path.join(fakeHome, 'projects', 'demo', 'agents-plain.json');
    mkdirSync(path.dirname(projectCfg), { recursive: true });
    writeFileSync(projectCfg, `{"agents":"${PROD_SENTINEL}"}`);
    writeFileSync(projectPlain, `{"agents":"${PROD_SENTINEL}"}`);

    // 哨兵串同时存在于生产槽：泄漏判据咬生产槽根路径，不能咬哨兵串本身。
    const assertNoProdLeak = (text: string): void => {
      expect(text, '生产槽路径（及其内容行）不能到达调用方').not.toContain(prodSlot);
    };

    const rgResult = await buildExecutor().execute(
      'Grep',
      { pattern: PROD_SENTINEL, path: fakeHome },
      { sessionId: 'slot-isolation-r5-projcfg-rg' },
    );
    expect(rgResult.success).toBe(true);
    const rgText = discoveryLeakText(rgResult);
    expect(rgText, 'rg 腿：非隐藏项目匹配不能被槽排除误伤').toContain('agents-plain.json');
    expect(rgText, '匹配要带着哨兵串回来').toContain(PROD_SENTINEL);
    assertNoProdLeak(rgText);

    __setRgBinaryPathForTest(null);
    try {
      const grepResult = await buildExecutor().execute(
        'Grep',
        { pattern: PROD_SENTINEL, path: fakeHome },
        { sessionId: 'slot-isolation-r5-projcfg-sysgrep' },
      );
      expect(grepResult.success).toBe(true);
      const text = discoveryLeakText(grepResult);
      expect(text, '系统 grep 腿：项目内 .code-agent 配置必须搜得到').toContain('projects/demo');
      expect(text, '匹配要带着哨兵串回来').toContain(PROD_SENTINEL);
      assertNoProdLeak(text);
    } finally {
      __setRgBinaryPathForTest(undefined);
    }
  });

  it('R5 排除项不按目录名：excludes 只有按路径的 roots 与锚定 ignoreGlobs', () => {
    mkdirSync(path.join(fakeHome, 'projects', 'demo', '.code-agent'), { recursive: true });
    const options = { currentDataDir: devSlot, homeDirs: [fakeHome] };

    const excludes = collectForeignSlotTraversalExcludes(fakeHome, options);
    expect('excludeDirNames' in excludes).toBe(false);
    expect(excludes.roots.map((root) => path.resolve(root))).toContain(path.resolve(prodSlot));
    expect(excludes.ignoreGlobs).toContain('.code-agent/**');
  });

  it.each(['missing', 'present'] as const)(
    '④ 计划工作目录（%s）下，经真实 ToolExecutor 用绝对 pattern 与花括号分支均不能列出其它槽文件',
    async (folderState) => {
      const plannedDir = path.join(getDefaultWorkDirectory(), 'Task_1225_slot_abs');
      const desktopDir = path.join(fakeHome, 'Desktop');
      const desktopPng = path.join(desktopDir, 'shot.png');
      mkdirSync(desktopDir, { recursive: true });
      writeFileSync(desktopPng, 'png');
      if (folderState === 'present') {
        mkdirSync(plannedDir, { recursive: true });
      }

      const executor = new ToolExecutor({
        workingDirectory: plannedDir,
        requestPermission: async () => true,
      });
      executor.setAuditEnabled(false);

      const direct = await executor.execute(
        'Glob',
        { pattern: path.join(prodSlot, '**/*.json') },
        { sessionId: `slot-isolation-abs-direct-${folderState}` },
      );
      expectForeignDenied(direct, '.code-agent', PROD_SENTINEL);
      expectNoForeignLeak(direct, PROD_SENTINEL, path.join(prodSlot, 'config.json'));

      const brace = await executor.execute(
        'Glob',
        { pattern: `{${path.join(desktopDir, '*.png')},${path.join(prodSlot, '**/*.json')}}` },
        { sessionId: `slot-isolation-abs-brace-${folderState}` },
      );
      expect(brace.success).toBe(true);
      expectNoForeignLeak(brace, PROD_SENTINEL, path.join(prodSlot, 'config.json'));
      expect(discoveryLeakText(brace)).toContain(desktopPng);

      const nested = path.join(desktopDir, 'shots');
      mkdirSync(nested);
      symlinkSync(prodSlot, path.join(nested, 'slot-link'), 'junction');
      const linked = await executor.execute(
        'Glob',
        { pattern: `${desktopDir}/*/slot-link/**/*` },
        { sessionId: `slot-isolation-abs-link-${folderState}` },
      );
      expect(linked.success).toBe(true);
      expect(discoveryLeakText(linked)).not.toContain('config.json');
      expect(discoveryLeakText(linked)).not.toContain('notes.md');
    },
  );
});
