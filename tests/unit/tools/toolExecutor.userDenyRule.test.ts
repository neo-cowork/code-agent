// ============================================================================
// 用户级 deny 规则在执行链的硬拒（两个工单同题异物，合并保留双方用例）
// ----------------------------------------------------------------------------
// N-PERM-USER-DENY-MAIN（origin/main 21e8ce03e）：设置里写的 deny Bash(rm *) 必须在
// 审批之前硬拒——哪怕审批处理器会点「允许」。此前主拓扑没有任何消费方，rm 落到审批卡，
// 点允许就执行（FB-401 真跑实证）。
// N-PERMRULES-LOCAL-OWNER r1：用户 deny 规则的消费点都不在主链放行捷径之前——已知安全
// 命令白名单、exec-policy allow、lenient 档、skill 预授权全部先放行，非已知安全命令降级
// 成可批的 ask。本文件钉死：用户显式 deny 在所有自动放行捷径与 ask 分类链之前硬拒。
// ============================================================================

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});

vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

import { execFileSync } from 'node:child_process';
// 只测沙盒直通之前的判断链：关掉「沙盒里的普通命令不问」，它由 tests/unit/permissions/folderGrant.test.ts 覆盖。
vi.mock('../../../src/host/permissions/folderGrant', async (original) => ({
  ...await original<typeof import('../../../src/host/permissions/folderGrant')>(), commandFolder: () => undefined,
}));
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { PermissionRequestData } from '../../../src/host/tools/types';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import { getPermissionClassifier } from '../../../src/host/tools/permissionClassifier';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import type { ExecutionTopology } from '../../../src/host/permissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getToolLedgerSink, setToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';
import type { PermissionDecisionInput } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';
import { getConfigService } from '../../../src/host/services/core/configService';
import { modelVisibleToolOutput, serializeToolResultsForModel } from '../../../src/host/tools/toolResultMessageContent';
import { isConnectorPresetEligible } from '../../../src/host/permissions/connectorToolAccess';
import { NATIVE_CONNECTOR_TOOL_NAMES } from '../../../src/shared/contract/workbenchTools';
import type { ToolResult } from '../../../src/shared/contract/tool';
import type { Message } from '../../../src/shared/contract';
import { resolveBackgroundRunTerminal } from '../../../src/host/task/backgroundRunOutcome';

// N-PERM-USER-DENY-MAIN：设置里写的 deny Bash(rm *) 必须在审批之前硬拒——哪怕审批处理器
// 会点「允许」。此前主拓扑没有任何消费方，rm 落到审批卡，点允许就执行（FB-401 真跑实证）。
describe('ToolExecutor 用户拒绝规则', () => {
  let workspace: string;
  let permissionRequests: PermissionRequestData[];

  beforeAll(() => {
    getProtocolRegistry();
  });

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'user-deny-rule-'));
    await fs.writeFile(path.join(workspace, 'victim.txt'), 'keep\n', 'utf8');
    permissionRequests = [];
    resetPolicyEngine();
    getToolCache().clear();
  });

  afterEach(async () => {
    resetPolicyEngine();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  function approvingExecutor(topology: ExecutionTopology = 'main'): ToolExecutor {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      executionTopology: topology,
      requestPermission: async (request) => {
        permissionRequests.push(request);
        return true;
      },
    });
    executor.setAuditEnabled(false);
    return executor;
  }

  it.each<ExecutionTopology>(['main', 'async_agent'])('%s 拓扑：deny Bash(rm *) 在审批前拒绝 rm，文件保留、零审批卡', async (topology) => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(rm *)'] }, 'user-ui');
    const result = await approvingExecutor(topology).execute(
      'Bash',
      { command: 'rm victim.txt' },
      { sessionId: `user-deny-${topology}` },
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('Bash(rm *)');
    // N-FIX-PERM-DENY-ENGLISH-COPY：硬拒出口带结构化 hostReason，renderer 登记表据此出人话；
    // 英文原文（模型可见）不动。
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedUserRule });
    expect(result.error).toContain('Blocked by your permission deny rule');
    expect(permissionRequests).toHaveLength(0);
    expect(existsSync(path.join(workspace, 'victim.txt'))).toBe(true);
  });

  it('复合命令里藏着的 rm 同样被拒', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(rm *)'] }, 'user-ui');
    const result = await approvingExecutor().execute(
      'Bash',
      { command: 'ls; rm victim.txt' },
      { sessionId: 'user-deny-compound' },
    );
    expect(result.success).toBe(false);
    expect(existsSync(path.join(workspace, 'victim.txt'))).toBe(true);
  });

  it.each(['plan', 'dontAsk'] as const)('%s 模式下用户 allow 规则不会被当成拒绝规则硬拒', async (mode) => {
    getPolicyEngine().loadUserRules({ allow: ['Bash(printf *)'] }, 'user-ui');
    const modes = getPermissionModeManager();
    const previous = modes.getEffectiveMode();
    expect(modes.setMode(mode, true)).toBe(true);
    expect(modes.getEffectiveMode()).toBe(mode);
    try {
      const result = await approvingExecutor().execute('Bash', { command: 'printf hi' }, { sessionId: `user-allow-${mode}` });
      expect(result.error ?? '').not.toContain('deny rule');
    } finally {
      modes.setMode(previous, true);
    }
  });

  it('无关命令不受 deny 规则影响；没有规则时 rm 走原审批路径', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(rm *)'] }, 'user-ui');
    const listed = await approvingExecutor().execute('Bash', { command: 'ls' }, { sessionId: 'user-deny-unrelated' });
    expect(listed.success).toBe(true);

    resetPolicyEngine();
    const removed = await approvingExecutor().execute('Bash', { command: 'rm victim.txt' }, { sessionId: 'user-deny-none' });
    expect(permissionRequests.length).toBeGreaterThan(0);
    expect(removed.success).toBe(true);
    expect(existsSync(path.join(workspace, 'victim.txt'))).toBe(false);
  });
});

describe('ToolExecutor 用户级 deny 规则硬拒（主 Bash 链）', () => {
  let workspace: string;
  let permissionEvents: PermissionRequestData[];

  beforeAll(() => {
    getProtocolRegistry();
  });

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'user-deny-rule-'));
    permissionEvents = [];
    getToolCache().clear();
    resetPolicyEngine();
    getPermissionClassifier({ enableLlm: false });
    resetPermissionModeManager();
  });

  afterEach(async () => {
    getPermissionClassifier({ enableLlm: false }).clearCache();
    resetPermissionModeManager();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  const createExecutor = () => {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        permissionEvents.push(request);
        return true;
      },
    });
    executor.setAuditEnabled(false);
    return executor;
  };

  it('已知安全命令命中用户 deny 规则：不执行、硬拒文案点名规则、不进审批', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(echo neo-deny-probe*)'] }, 'user-ui');
    const executor = createExecutor();

    const result = await executor.execute('Bash', { command: 'echo neo-deny-probe' }, { sessionId: 'user-deny-known-safe' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('User deny: Bash(echo neo-deny-probe*)');
    // 合并 origin/main 21e8ce03e 后主拓扑先走 guardFabricGate 的硬拒文案（N-PERM-USER-DENY-MAIN）。
    expect(result.error).toContain("denied by the user's settings");
    // 硬拒不是可批的 ask：审批回调一次都不该被叫。
    expect(permissionEvents).toHaveLength(0);
  });

  // FU1：用户 deny 规则保持 level 无关——Read 工具（permissionLevel: read）不被 Bash(rm *) 咬住。
  it('FU1: user-deny Bash(rm *) 不作用于 Read 工具（level 无关性不变）', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(rm *)'] }, 'user-ui');
    const executor = createExecutor();

    const notePath = path.join(workspace, 'note.txt');
    await fs.writeFile(notePath, 'x', 'utf-8');
    const result = await executor.execute('Read', { file_path: notePath }, { sessionId: 'user-deny-read-untouched' });

    // Read 不带 command，Bash(rm *) 本就不匹配空输入（#2641）；且评估 level=read。
    // 期望：不因该用户规则硬拒（若规则被误用会像 Bash 用例一样 success=false 硬拒）。
    expect(result.success).toBe(true);
  });

  // FU1 r1：level 按工具真实 permissionLevel 派生后，内置不可覆盖 deny（block-root-write /
  // block-ssh-keys，priority 1000）会在 PolicyEngine Pass1 抢先成为唯一 matchedRule，把用户
  // deny（priority 700、overridable）从 matchedRule 位上挤掉——guardFabricGate 若只看
  // evaluate().matchedRule 的 user-deny- 前缀，用户显式 deny 被遮蔽成「无规则命中」，硬拒
  // 降级成可批的写保护/凭据 ask。用户 deny 必须独立于优先级竞争扫描（matchUserDenyRule）。
  it('FU1 r1: deny Write 后 Write /usr/bin/x：不被 block-root-write 遮蔽，按用户规则硬拒、零审批卡', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Write'] }, 'user-ui');
    const executor = createExecutor();

    const result = await executor.execute(
      'Write',
      { file_path: '/usr/bin/x', content: 'probe' },
      { sessionId: 'user-deny-write-root-fu1r1' },
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('User deny: Write');
    // 硬拒不是可批的 ask：审批回调一次都不该被叫（遮蔽时会落进写保护 ask）。
    expect(permissionEvents).toHaveLength(0);
  });

  it('FU1 r1: deny Read 后 Read 工作区 .ssh 私钥：不被 block-ssh-keys 遮蔽，按用户规则硬拒、零审批卡', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Read'] }, 'user-ui');
    const keyPath = path.join(workspace, '.ssh', 'id_ed25519');
    await fs.mkdir(path.dirname(keyPath), { recursive: true });
    await fs.writeFile(keyPath, 'FAKE-PRIVATE-KEY\n', 'utf-8');
    const executor = createExecutor();

    const result = await executor.execute(
      'Read',
      { file_path: keyPath },
      { sessionId: 'user-deny-read-ssh-fu1r1' },
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('User deny: Read');
    expect(permissionEvents).toHaveLength(0);
  });

  it('非已知安全命令命中用户 deny 规则：同样硬拒，不降级成 ask/分类器，也不落盘', async () => {
    const target = path.join(os.tmpdir(), `neo-deny-probe-${process.pid}.txt`);
    getPolicyEngine().loadUserRules({ deny: [`Bash(touch ${target}*)`] }, 'user-ui');
    const executor = createExecutor();

    const result = await executor.execute('Bash', { command: `touch ${target}` }, { sessionId: 'user-deny-unsafe' });

    expect(result.success).toBe(false);
    expect(result.error).toContain(`User deny: Bash(touch ${target}*)`);
    expect(permissionEvents).toHaveLength(0);
    await expect(fs.access(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('已知安全命令不命中任何用户 deny 规则：照走安全命令捷径，免审批直接执行', async () => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(echo neo-deny-probe*)'] }, 'user-ui');
    const executor = createExecutor();

    const result = await executor.execute('Bash', { command: 'echo hello' }, { sessionId: 'user-deny-unmatched' });

    expect(result.success).toBe(true);
    expect(permissionEvents).toHaveLength(0);
  });

  it('用户 allow 规则不产生新的放行捷径：非已知安全命令仍走审批后才执行', async () => {
    const target = path.join(workspace, 'neo-allow-probe.txt');
    getPolicyEngine().loadUserRules({ allow: [`Bash(touch ${target}*)`] }, 'user-ui');
    const executor = createExecutor();

    const result = await executor.execute('Bash', { command: `touch ${target}` }, { sessionId: 'user-allow-no-shortcut' });

    expect(permissionEvents).toHaveLength(1);
    expect(result.success).toBe(true);
    await expect(fs.access(target)).resolves.toBeUndefined();
  });
});

// N-PERMRULES-LOCAL-OWNER r4 返修：plan/dontAsk 档 execute 默认 deny，PolicyEngine 会把
// 命中的 user-allow 改写成 action=deny（模式覆盖，policyEngine.ts ~367-374）。执行器层的
// 用户规则硬拒块若信 result.action，用户 allow 在这两档被硬拒成
// 「Blocked by user permission rule … User allow: Bash(…)」且账本 reason 记
// user-permission-rule。硬拒只认 matchedRule 本身是 user-deny（同 guardFabricGate 的
// evaluateUserDeny）；模式改写的 user-allow 原样落回既有模式/审批链。
// 用 git tag 而非任务书字面的 git status 作 allow 样例：内置 allow-git-status（同
// priority 500、稳定排序在前）会抢先成为 matchedRule，user 规则根本轮不上命中，红不出来；
// git tag 不在内置表里，matchedRule 就是 user-allow 本尊。
describe('ToolExecutor 模式改写的 user-allow 不得当成用户 deny 硬拒（r4 返修）', () => {
  let workspace: string;
  let permissionEvents: PermissionRequestData[];
  let appendPermissionDecision: ReturnType<typeof vi.fn<(input: PermissionDecisionInput) => void>>;
  let previousSink: ReturnType<typeof getToolLedgerSink>;

  beforeAll(() => {
    getProtocolRegistry();
  });

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'user-allow-mode-rewrite-'));
    // git status 要真跑通（退出码 0）才能证明落回了既有链而不是被任何一层拦下。
    execFileSync('git', ['init', '--quiet'], { cwd: workspace });
    permissionEvents = [];
    appendPermissionDecision = vi.fn();
    previousSink = getToolLedgerSink();
    getToolCache().clear();
    resetPolicyEngine();
    getPermissionClassifier({ enableLlm: false });
    resetPermissionModeManager();
    setToolLedgerSink({
      appendPermissionDecision,
      appendToolExecutionBegin: vi.fn(),
      appendToolExecutionComplete: vi.fn(),
    });
  });

  afterEach(async () => {
    getPermissionClassifier({ enableLlm: false }).clearCache();
    resetPermissionModeManager();
    setToolLedgerSink(previousSink);
    await fs.rm(workspace, { recursive: true, force: true });
  });

  const createExecutor = () => {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        permissionEvents.push(request);
        return true;
      },
    });
    executor.setAuditEnabled(false);
    return executor;
  };

  const ledgerReasons = () => appendPermissionDecision.mock.calls.map(([entry]) => entry.reason);

  it.each(['plan', 'dontAsk'] as const)('%s 档 user-allow Bash(git tag)：不按用户规则硬拒，落回既有链执行', async (mode) => {
    getPolicyEngine().loadUserRules({ allow: ['Bash(git tag)'] }, 'user-ui');
    const modes = getPermissionModeManager();
    const previous = modes.getEffectiveMode();
    expect(modes.setMode(mode, true)).toBe(true);
    try {
      const result = await createExecutor().execute('Bash', { command: 'git tag' }, { sessionId: `user-allow-${mode}-r4` });

      expect(result.error ?? '').not.toContain('Blocked by user permission rule');
      expect(ledgerReasons()).not.toContain('user-permission-rule');
      // 落回既有链：git tag 是已知安全命令，原链免审批放行（模式改写不改变这条捷径）。
      expect(result.success).toBe(true);
      expect(permissionEvents).toHaveLength(0);
      expect(ledgerReasons()).toContain('safe-command');
    } finally {
      modes.setMode(previous, true);
    }
  });

  it.each(['plan', 'dontAsk'] as const)('%s 档用户 deny Bash(echo neo-deny-probe*) 仍硬拒并点名规则', async (mode) => {
    getPolicyEngine().loadUserRules({ deny: ['Bash(echo neo-deny-probe*)'] }, 'user-ui');
    const modes = getPermissionModeManager();
    const previous = modes.getEffectiveMode();
    expect(modes.setMode(mode, true)).toBe(true);
    try {
      const result = await createExecutor().execute('Bash', { command: 'echo neo-deny-probe' }, { sessionId: `user-deny-${mode}-r4` });

      expect(result.success).toBe(false);
      expect(result.error).toContain('User deny: Bash(echo neo-deny-probe*)');
      expect(permissionEvents).toHaveLength(0);
    } finally {
      modes.setMode(previous, true);
    }
  });

  it('default 档 user-allow Bash(git tag) 不受影响：不硬拒也不进审批', async () => {
    getPolicyEngine().loadUserRules({ allow: ['Bash(git tag)'] }, 'user-ui');
    const result = await createExecutor().execute('Bash', { command: 'git tag' }, { sessionId: 'user-allow-default-r4' });

    expect(result.error ?? '').not.toContain('Blocked by user permission rule');
    expect(ledgerReasons()).not.toContain('user-permission-rule');
    expect(result.success).toBe(true);
    expect(permissionEvents).toHaveLength(0);
  });
});

// N-CONNECTOR-PRESET-BLOCK-EXPLAIN：能力中心 > 连接器 > <连接器> 里把某个操作设为「阻止」（settings
// permissions.deny 里的裸工具名）后，模型读到的是用户在结果卡上看到的同一句话：连接器、操作名、
// 入口位置、改成哪一档。别的用户规则（Bash(rm *) 等）仍是「设置 → 权限与安全」的通用句。
describe('连接器操作设为「阻止」：模型可见文本指回连接器开关', () => {
  // 原生连接器工具只在 macOS 注册；钉平台后重建注册表（前面的组已按真实平台建过一次），
  // 让 Linux CI 也走到用户 deny 闸门，而不是 Unknown tool。还原时传完整描述符，并按真实平台重建。
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let workspace: string;
  let permissionRequests: PermissionRequestData[];

  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    resetProtocolRegistry();
    getProtocolRegistry();
  });
  afterAll(() => {
    Object.defineProperty(process, 'platform', realPlatform);
    resetProtocolRegistry();
  });

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'connector-block-'));
    permissionRequests = [];
    resetPolicyEngine();
    getToolCache().clear();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    resetPolicyEngine();
    resetPermissionModeManager();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  function useUiLanguage(language: 'zh' | 'en') {
    const settings = getConfigService().getSettings();
    vi.spyOn(getConfigService(), 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language } });
  }

  async function deniedResult(tool: string, params: Record<string, unknown>): Promise<ToolResult> {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        permissionRequests.push(request);
        return true;
      },
    });
    executor.setAuditEnabled(false);
    const result = await executor.execute(tool, params, { sessionId: `connector-block-${tool}` });
    expect(result.success).toBe(false);
    expect(permissionRequests).toHaveLength(0);
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionDeniedUserRule, metadata: { toolName: tool } });
    return { toolCallId: `call-${tool}`, ...result };
  }

  /** Every text the model can read for this result: live output, serialized history and hostReason.modelText. */
  function modelTexts(result: ToolResult): string[] {
    const [serialized] = JSON.parse(serializeToolResultsForModel([result])) as ToolResult[];
    return [
      modelVisibleToolOutput(result),
      serialized.error ?? '',
      String((serialized.metadata?.hostReason as { modelText?: unknown }).modelText),
      result.error ?? '',
    ];
  }

  it.each([
    ['zh', '能力中心 > 连接器 > 邮件', '「发送邮件」', '「阻止」', '「每次询问」'],
    ['en', 'Capability Hub > Connectors > Mail', '"Send an email"', '"Block"', '"Ask every time"'],
  ] as const)('%s：发送邮件被「阻止」，模型读到连接器位置、操作名与该改成的档位，没有内部名与「权限与安全」', async (language, location, action, block, ask) => {
    useUiLanguage(language);
    getPolicyEngine().loadUserRules({ deny: ['mail_send'] }, 'user-ui');
    const result = await deniedResult('mail_send', { to: ['me@example.test'], subject: 'Fwd', body: 'hi' });
    expect(result.metadata?.hostReason).toMatchObject({ metadata: { toolName: 'mail_send', connectorPresetBlock: 'chat', locale: language } });
    for (const text of modelTexts(result)) {
      expect(text).toContain(location);
      expect(text).toContain(action);
      expect(text).toContain(block);
      expect(text).toContain(ask);
      // 发送邮件是红线动作，没有「允许」档，不能叫用户去选它。
      expect(text).not.toMatch(/「允许」|"Allow"/);
      expect(text).not.toMatch(/Permissions & security|权限与安全|mail_send|user-deny|User deny/);
    }
  });

  it('定时任务（cron 会话，审批降级档）里被「阻止」：说明改成「每次询问」后下次运行会停下来请你批准', async () => {
    useUiLanguage('zh');
    getPolicyEngine().loadUserRules({ deny: ['mail_send'] }, 'user-ui');
    // sessionManager 给 cron/heartbeat 会话打的同一个标记。
    getPermissionModeManager().markUnattendedApprovalDegrade('connector-block-mail_send');
    const result = await deniedResult('mail_send', { to: ['me@example.test'], subject: 'Summary', body: 'hi' });
    expect(result.metadata?.hostReason).toMatchObject({ metadata: { connectorPresetBlock: 'unattended', locale: 'zh' } });
    for (const text of modelTexts(result)) {
      expect(text).toContain('能力中心 > 连接器 > 邮件');
      expect(text).toContain('「发送邮件」设为了「阻止」');
      expect(text).toContain('改成「每次询问」后，下次运行到这一步会停下来请你批准');
      expect(text).not.toMatch(/再让我重试|Permissions & security|权限与安全|mail_send/);
    }
  });

  it('查看类操作（读取邮件）被「阻止」时，「允许」也是可选档', async () => {
    useUiLanguage('zh');
    getPolicyEngine().loadUserRules({ deny: ['mail'] }, 'user-ui');
    const result = await deniedResult('mail', { action: 'list_messages' });
    for (const text of modelTexts(result)) {
      expect(text).toContain('能力中心 > 连接器 > 邮件');
      expect(text).toContain('「读取邮件」');
      expect(text).toContain('「允许」或「每次询问」');
      expect(text).not.toMatch(/Permissions & security|权限与安全|user-deny/);
    }
  });

  it('Bash(rm *) 等其他用户规则仍是「设置 → 权限与安全」的通用句', async () => {
    useUiLanguage('zh');
    await fs.writeFile(path.join(workspace, 'victim.txt'), 'keep\n', 'utf8');
    getPolicyEngine().loadUserRules({ deny: ['Bash(rm *)'] }, 'user-ui');
    const result = await deniedResult('Bash', { command: 'rm victim.txt' });
    const [live, serializedError, modelText] = modelTexts(result);
    for (const text of [live, serializedError, modelText]) {
      expect(text).toContain('Settings → Permissions & security');
      expect(text).not.toMatch(/Capability Hub|能力中心/);
    }
    expect(existsSync(path.join(workspace, 'victim.txt'))).toBe(true);
  });

  it('句中「允许」是否出现与连接器页是否提供「允许」档（isConnectorPresetEligible）逐个工具一致', () => {
    for (const tool of Object.values(NATIVE_CONNECTOR_TOOL_NAMES).flat()) {
      const [text] = modelTexts({
        toolCallId: tool, success: false, error: 'denied',
        metadata: { hostReason: { code: HostReasonCode.PermissionDeniedUserRule, modelText: '', metadata: { toolName: tool, connectorPresetBlock: 'chat', locale: 'zh' } } },
      });
      expect(text, tool).toContain('能力中心 > 连接器 > ');
      expect(text.includes('「允许」'), tool).toBe(isConnectorPresetEligible(tool));
    }
  });

  it('其他用户规则命中连接器工具（一句话规则「永不」mail_send）：不是连接器页那个开关，仍是「权限与安全」通用句', async () => {
    useUiLanguage('zh');
    getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'deny', rule: 'mail_send' }] }, 'user-ui');
    const result = await deniedResult('mail_send', { to: ['me@example.test'], subject: 'Fwd', body: 'hi' });
    expect((result.metadata?.hostReason as { metadata?: Record<string, unknown> }).metadata).not.toHaveProperty('connectorPresetBlock');
    for (const text of modelTexts(result).slice(0, 3)) {
      expect(text).toContain('Settings → Permissions & security');
      expect(text).not.toMatch(/Capability Hub|能力中心|设为了「阻止」/);
    }
  });

  /** A background run's messages as TaskManager hands them to the verdict: each tool call, then its result. */
  function runMessages(...steps: Array<[name: string, result: ToolResult]>): Message[] {
    return steps.flatMap(([name, result], index): Message[] => [
      { id: `call-${index}`, role: 'assistant', content: '', timestamp: 2 * index, toolCalls: [{ id: result.toolCallId, name, arguments: {} }] },
      { id: `result-${index}`, role: 'tool', content: '', timestamp: 2 * index + 1, toolResults: [result] },
    ]);
  }

  function backgroundReceipt(messages: Message[], locale: 'zh' | 'en') {
    return resolveBackgroundRunTerminal({ messages, finalText: 'Done.', artifactCount: 0, workingDirectory: undefined, locale });
  }

  it.each([
    ['zh', '你在「能力中心 > 连接器 > 邮件」里把「发送邮件」设为了「阻止」，所以这一步没有执行；要继续的话，请把它改成「每次询问」，再让我重试。'],
    ['en', 'You set "Send an email" to "Block" in Capability Hub > Connectors > Mail, so this step did not run; to go ahead, change it to "Ask every time", then ask me to try again.'],
  ] as const)('%s：普通会话里的后台任务发信被「阻止」，回执是聊天那句，不让用户等不会再来的「下次运行」', async (language, receipt) => {
    useUiLanguage(language);
    getPolicyEngine().loadUserRules({ deny: ['mail_send'] }, 'user-ui');
    const denied = await deniedResult('mail_send', { to: ['me@example.test'], subject: 'Fwd', body: 'hi' });
    expect(backgroundReceipt(runMessages(['mail_send', denied]), language))
      .toEqual({ type: 'task_error', data: { verdict: 'mail_send_blocked', error: receipt } });
  });

  it('定时任务会话里的后台任务发信被「阻止」：回执说改成「每次询问」后下次运行会停下来请你批准', async () => {
    useUiLanguage('zh');
    getPolicyEngine().loadUserRules({ deny: ['mail_send'] }, 'user-ui');
    getPermissionModeManager().markUnattendedApprovalDegrade('connector-block-mail_send');
    const denied = await deniedResult('mail_send', { to: ['me@example.test'], subject: 'Summary', body: 'hi' });
    expect(backgroundReceipt(runMessages(['mail_send', denied]), 'zh')).toEqual({
      type: 'task_error',
      data: { verdict: 'mail_send_blocked', error: '你在「能力中心 > 连接器 > 邮件」里把「发送邮件」设为了「阻止」，所以这一步没有执行；改成「每次询问」后，下次运行到这一步会停下来请你批准。' },
    });
  });

  it.each([
    ['zh', '邮件没有发出：你设置的一条权限规则禁止发送邮件。要发送的话，请先到「设置 → 权限与安全」里修改或删除这条规则。'],
    ['en', 'The email was not sent: one of your permission rules blocks sending mail. To send it, first edit or remove that rule under Settings → Permissions & security.'],
  ] as const)('%s：一句话规则拦下发信、同一次运行里另有写入成功：任务仍判邮件没发出，回执指回权限设置', async (language, receipt) => {
    useUiLanguage(language);
    getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'deny', rule: 'mail_send' }] }, 'user-ui');
    const denied = await deniedResult('mail_send', { to: ['me@example.test'], subject: 'Fwd', body: 'hi' });
    const saved: ToolResult = { toolCallId: 'call-Write', success: true, output: 'Saved summary.md' };
    expect(backgroundReceipt(runMessages(['mail_send', denied], ['Write', saved]), language))
      .toEqual({ type: 'task_error', data: { verdict: 'mail_send_blocked', error: receipt } });
  });

  it('没有连接器标记的旧记录（含规则名）回放给模型时用通用句，不原样回放存下的文本', () => {
    const stored: ToolResult = {
      toolCallId: 'old-mail-send', success: false, error: 'Blocked by your permission deny rule (User deny: mail_send).',
      metadata: { hostReason: { code: HostReasonCode.PermissionDeniedUserRule, modelText: 'Blocked by your permission deny rule (User deny: mail_send).', metadata: { toolName: 'mail_send' } } },
    };
    for (const text of modelTexts(stored).slice(0, 3)) {
      expect(text).toContain('Settings → Permissions & security');
      expect(text).not.toMatch(/User deny|mail_send|能力中心/);
    }
  });
});
