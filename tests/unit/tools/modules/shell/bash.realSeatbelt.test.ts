import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../../../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: () => Promise.resolve(null),
}));

import { getPermissionModeManager, resetPermissionModeManager } from '../../../../../src/host/permissions/modes';
import { withTaskOutputDirectory } from '../../../../../src/host/permissions/taskOutputDirectory';
import { getPolicyEngine, resetPolicyEngine } from '../../../../../src/host/permissions/policyEngine';
import { getSandboxManager } from '../../../../../src/host/sandbox';
import { getToolCache } from '../../../../../src/host/services/infra/toolCache';
import { getProtocolRegistry } from '../../../../../src/host/tools/protocolRegistry';
import * as approvedRmGrantModule from '../../../../../src/host/tools/shell/approvedRmGrant';
import { getTaskOutput } from '../../../../../src/host/tools/shell/backgroundTasks';
import { SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE } from '../../../../../src/shared/constants';
import { bashModule } from '../../../../../src/host/tools/modules/shell/bash';
import { listLostFiles, restoreLostFiles } from '../../../../../src/host/services/checkpoint/lostFileService';
import { ToolExecutor } from '../../../../../src/host/tools/toolExecutor';
import { createProtocolSubagentExecutionContext } from '../../../../../src/host/agent/subagentExecutionContext';
import {
  buildCanUseToolFromLegacy,
  buildProtocolContext,
} from '../../../../../src/host/tools/dispatch/shadowAdapter';
import { getToolResolver } from '../../../../../src/host/tools/dispatch/toolResolver';
import { getToolLedgerSink } from '../../../../../src/host/tools/toolLedgerSink';
import type { PermissionRequestData } from '../../../../../src/host/tools/types';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';
import { buildRuleString } from '../../../../../src/shared/permissionRuleTranslate';

const sandboxReady = process.platform === 'darwin' && getSandboxManager().isAvailable();
const suite = sandboxReady ? describe : describe.skip;
const ASK_RULE = buildRuleString({ tool: 'Bash', pattern: 'rm *' });

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function rawLs(target: string): string {
  const listed = spawnSync('/bin/ls', ['-ln', target], { encoding: 'utf8' });
  return `${listed.stdout}${listed.stderr}`.trim();
}

suite('按文件夹授权的命令关在真沙盒里', () => {
  it('脚本能写当前文件夹，写不到外面', async () => {
    getProtocolRegistry();
    resetPermissionModeManager();
    getPermissionModeManager().setMode('default', true);
    const folder = mkdtempSync(join(tmpdir(), 'neo-folder-grant-'));
    const outside = mkdtempSync(join(homedir(), '.neo-folder-grant-outside-'));
    try {
      const run = async (target: string) => (await bashModule.createHandler()).execute(
        { command: `python3 -c ${shellQuote(`open(${JSON.stringify(target)}, "w").write("x")`)}` },
        {
          sessionId: 'folder-grant-seatbelt', workingDir: folder, workspace: folder, requiresOsSandbox: true,
          abortSignal: new AbortController().signal, policyEnforcer: null, emit: () => undefined,
          logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
        } as unknown as ToolContext,
        (async (_tool, _args, reason) => (reason ? { allow: false, reason: 'no escalation in this test' } : { allow: true })) as CanUseToolFn,
      );
      await run(join(folder, 'inside.txt'));
      await run(join(outside, 'outside.txt'));
      // 严沙盒：没单独问过的脚本连当前文件夹里的 .git 也写不了
      mkdirSync(join(folder, '.git'));
      await run(join(folder, '.git', 'config'));
      expect(existsSync(join(folder, '.git', 'config'))).toBe(false);
      expect(existsSync(join(folder, 'inside.txt'))).toBe(true);
      expect(existsSync(join(outside, 'outside.txt'))).toBe(false);
    } finally {
      for (const directory of [folder, outside]) rmSync(directory, { recursive: true, force: true });
      resetPermissionModeManager();
    }
  });
});

suite('没问过的命令误删可恢复', () => {
  it.each([false, true])('脚本删掉原有文件后能找回来（后台=%s）', async (background) => {
    getProtocolRegistry();
    resetPermissionModeManager();
    getPermissionModeManager().setMode('default', true);
    const folder = mkdtempSync(join(homedir(), '.neo-lost-files-'));
    const sessionId = `lost-files-${background}`;
    const target = join(folder, '合同.txt');
    writeFileSync(target, '原件');
    const execute = async (requiresOsSandbox: boolean) => (await bashModule.createHandler()).execute(
      { command: `python3 -c ${shellQuote(`import os; os.unlink("${target}")`)}`, ...(background ? { run_in_background: true } : {}) },
      {
        sessionId, workingDir: folder, workspace: folder, requiresOsSandbox,
        abortSignal: new AbortController().signal, policyEnforcer: null, emit: () => undefined,
        logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
      } as unknown as ToolContext,
      (async (_tool, _args, reason) => (reason ? { allow: false, reason: 'no escalation in this test' } : { allow: true })) as CanUseToolFn,
    );
    try {
      await execute(true);
      await vi.waitFor(async () => expect(await listLostFiles(sessionId)).toHaveLength(1), { timeout: 10_000 });
      expect(existsSync(target)).toBe(false);
      const [record] = await listLostFiles(sessionId);
      await restoreLostFiles(sessionId, record.id);
      expect(readFileSync(target, 'utf8')).toBe('原件');
      // 逐条问过用户的命令是用户自己点的，不留底
      if (!background) {
        await execute(false);
        expect(existsSync(target)).toBe(false);
        expect(await listLostFiles(sessionId)).toHaveLength(1);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
      resetPermissionModeManager();
    }
  });
});

suite('沙盒并发', () => {
  it('30 条命令同时启动都能跑，互相不删对方的沙盒配置', () => {
    const folder = mkdtempSync(join(tmpdir(), 'neo-sandbox-parallel-'));
    const wrapped = Array.from({ length: 30 }, () => getSandboxManager().wrapCommand('echo ok', { workingDirectory: folder }));
    try {
      const outputs = wrapped.map(({ command }) => spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' }).stdout.trim());
      expect(outputs).toEqual(wrapped.map(() => 'ok'));
    } finally {
      for (const { cleanup } of wrapped) cleanup();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

suite('approved rm uses a real seatbelt literal grant', () => {
  let workspace: string;
  let slashTmpRoot: string;
  let osTmpRoot: string;
  let outsideRoot: string;
  const originalSandboxEnv = process.env.OS_SANDBOX_ENABLED;

  beforeAll(() => {
    getProtocolRegistry();
    process.env.OS_SANDBOX_ENABLED = 'true';
    workspace = mkdtempSync(join(tmpdir(), 'neo-rm-seatbelt-workspace-'));
    slashTmpRoot = mkdtempSync('/tmp/neo-rm-seatbelt-slash-tmp-');
    osTmpRoot = mkdtempSync(join(tmpdir(), 'neo-rm-seatbelt-os-tmp-'));
    outsideRoot = mkdtempSync(join(homedir(), '.neo-rm-seatbelt-outside-'));
  });

  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    getPermissionModeManager().setMode('default', true);
    getPolicyEngine().loadUserRules({ ask: [ASK_RULE] }, 'user-ui');
    getToolCache().clear();
  });

  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    if (originalSandboxEnv === undefined) delete process.env.OS_SANDBOX_ENABLED;
    else process.env.OS_SANDBOX_ENABLED = originalSandboxEnv;
    for (const directory of [workspace, slashTmpRoot, osTmpRoot, outsideRoot]) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function executorFor(
    shape: 'main-agent' | 'sub-agent',
    requests: PermissionRequestData[],
    approved: boolean,
  ): ToolExecutor {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      executionTopology: shape === 'sub-agent' ? 'async_agent' : 'main',
      ledgerOrigin: 'eval',
      requestPermission: async (request) => {
        requests.push(request);
        return approved
          ? { approved: true, approvalSource: 'user' as const }
          : { approved: false, denialSource: 'user' as const };
      },
    });
    executor.setAuditEnabled(false);
    return executor;
  }

  it.each([
    ['main-agent', 'slash-tmp', () => slashTmpRoot],
    ['main-agent', 'second-non-workspace', () => outsideRoot],
    ['sub-agent', 'second-non-workspace', () => outsideRoot],
  ] as const)('approve -> %s deletes one file in %s', async (shape, location, root) => {
    const target = join(root(), `${shape}-${location}.txt`);
    writeFileSync(target, 'remove me');
    const requests: PermissionRequestData[] = [];
    const result = await executorFor(shape, requests, true).execute(
      'Bash',
      { command: `rm ${shellQuote(target)}` },
      {
        sessionId: `real-seatbelt-approved-${shape}-${location}`,
        ...(shape === 'sub-agent'
          ? { agentId: 'coder-real-seatbelt', spawnDepth: 1, spawnTreeId: 'tree-real-seatbelt' }
          : {}),
      },
    );

    console.log(`REAL_SEATBELT_AFTER_APPROVE ${shape}/${location}: ${rawLs(target)}`);
    expect(result.success, result.error).toBe(true);
    expect(requests).toHaveLength(1);
    expect(existsSync(target)).toBe(false);
  });

  it('real parent protocol bridge -> child approval grants the first sandboxed rm and one ledger row', async () => {
    const target = join(slashTmpRoot, 'protocol-subagent.txt');
    traceApprovalGrants('parent-bridge-child');
    const parentProbe = join(workspace, 'parent-protocol-probe.txt');
    writeFileSync(target, 'remove me');
    writeFileSync(parentProbe, 'parent probe');
    const requests: PermissionRequestData[] = [];
    const appendPermissionDecision = vi.spyOn(getToolLedgerSink(), 'appendPermissionDecision');

    const parentExecutor = new ToolExecutor({
      workingDirectory: workspace,
      ledgerOrigin: 'eval',
      requestPermission: async (request) => {
        requests.push(request);
        return { approved: true, approvalSource: 'user' as const };
      },
      dispatchTool: async (_toolName, _params, legacyContext) => {
        const parentContext = legacyContext;
        parentContext.modelConfig = { provider: 'mock', model: 'mock-model' };
        parentContext.resolver = getToolResolver();
        const protocolContext = buildProtocolContext({
          sessionId: 'real-seatbelt-parent-session',
          workingDirectory: workspace,
          legacyCtx: parentContext,
          resolver: getToolResolver(),
        });
        const subagentContext = createProtocolSubagentExecutionContext(
          protocolContext,
          buildCanUseToolFromLegacy(parentContext, 'spawn_agent'),
        );
        const childExecutor = new ToolExecutor({
          workingDirectory: workspace,
          ledgerOrigin: 'subagent',
          executionTopology: 'async_agent',
          forcePermissionHandler: true,
          requestPermission: (request) => subagentContext.permission.request(request),
        });
        childExecutor.setAuditEnabled(false);
        return childExecutor.execute('Bash', { command: `rm ${shellQuote(target)}` }, {
          sessionId: 'real-seatbelt-child-session',
          agentId: 'coder-real-seatbelt',
          spawnDepth: 1,
          spawnTreeId: 'tree-real-seatbelt-protocol',
        });
      },
    });
    parentExecutor.setAuditEnabled(false);

    try {
      const result = await parentExecutor.execute(
        'ListDirectory',
        { path: workspace },
        { sessionId: 'real-seatbelt-parent-session', currentToolCallId: 'real-seatbelt-parent-call' },
      );

      console.log(`REAL_SEATBELT_PROTOCOL_SUBAGENT_AFTER_APPROVE: ${rawLs(target)}`);
      expect(result.success, result.error).toBe(true);
      expect(requests.filter((request) => request.tool.toLowerCase() === 'bash')).toHaveLength(1);
      expect(existsSync(target)).toBe(false);
      expect(appendPermissionDecision.mock.calls.filter(([row]) => (
        row as { historyOutcome?: string }
      ).historyOutcome === 'ask-approved' && (row as { toolName?: string }).toolName?.toLowerCase() === 'bash')).toHaveLength(1);
    } finally {
      appendPermissionDecision.mockRestore();
    }
  });

  function traceApprovalGrants(label: string): void {
    const original = approvedRmGrantModule.approvedSingleFileRmGrantForToolApproval;
    vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval').mockImplementation((input) => {
      const grant = original(input);
      console.log(`TOOL_APPROVAL_GRANT ${label} source=${input.approvalSource} command=${input.params.command} grant=${String(grant)}`);
      return grant;
    });
  }

  it.each(['main-agent', 'sub-agent'] as const)(
    'approved two-file rm deletes both files with real seatbelt via %s', async (shape) => {
      const targets = [join(slashTmpRoot, `${shape}-two-cache.tmp`), join(outsideRoot, `${shape}-two-cache.tmp`)];
      const neighbors = [join(slashTmpRoot, `${shape}-keep.tmp`), join(outsideRoot, `${shape}-keep.tmp`)];
      [...targets, ...neighbors].forEach(file => writeFileSync(file, 'cache'));
      const requests: PermissionRequestData[] = [];
      const grant = vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval');
      const result = await executorFor(shape, requests, true).execute(
        'Bash', { command: `rm -f -- ${targets.map(shellQuote).join(' ')}; echo "rm_exit=$?"` },
        { sessionId: `real-seatbelt-two-${shape}` },
      );
      console.log(`TWO_FILE_SEATBELT ${shape} output=${JSON.stringify(result.result)} sandbox=${JSON.stringify(result.metadata?.sandbox)} ls=${targets.map(rawLs).join('; ')}`);
      expect(grant).toHaveBeenCalledOnce();
      expect(grant.mock.results[0].value).toHaveLength(2);
      expect(requests).toHaveLength(1);
      expect(result.success, result.error).toBe(true);
      expect(result.result).toContain('rm_exit=0');
      expect(result.metadata?.sandbox).toMatchObject({ applied: true, code: 'OS_SANDBOX_APPLIED' });
      expect(targets.map(existsSync)).toEqual([false, false]);
      expect(neighbors.map(existsSync)).toEqual([true, true]);
    },
  );

  it('approved static assignment and probe script deletes both files with real seatbelt', async () => {
    const targets = [join(slashTmpRoot, 'assigned cache.tmp'), join(outsideRoot, 'assigned cache.tmp')];
    const neighbor = join(outsideRoot, 'assigned-keep.tmp');
    [...targets, neighbor].forEach(file => writeFileSync(file, 'cache'));
    const command = `F1=${shellQuote(targets[0])}; F2=${shellQuote(targets[1])}
      test -f "$F1" && echo "before $F1"; [ -f "$F2" ] && ls -l "$F2"
      stat "$F1"; rm -f -- "$F1" "$F2"; printf "rm_exit=%s" "$?"
      test ! -e "$F1" && test ! -e "$F2" && echo removed`;
    const requests: PermissionRequestData[] = [];
    const grant = vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval');
    const result = await executorFor('main-agent', requests, true).execute(
      'Bash', { command }, { sessionId: 'real-seatbelt-assigned-probes' },
    );
    console.log(`ASSIGNMENT_PROBE_SEATBELT output=${JSON.stringify(result.result)} sandbox=${JSON.stringify(result.metadata?.sandbox)} ls=${targets.map(rawLs).join('; ')}`);
    expect(result.success, result.error).toBe(true);
    expect(grant).toHaveBeenCalledOnce();
    expect(grant.mock.results[0].value).toHaveLength(2);
    expect(requests).toHaveLength(1);
    expect(result.result).toContain('rm_exit=0');
    expect(result.result).toContain('removed');
    expect(result.metadata?.sandbox).toMatchObject({ applied: true, code: 'OS_SANDBOX_APPLIED' });
    expect(targets.map(existsSync)).toEqual([false, false]);
    expect(existsSync(neighbor)).toBe(true);
  });

  it('approved natural-1 descriptor duplication deletes its absolute file under real seatbelt', async () => {
    const target = join(slashTmpRoot, 'natural-one.tmp'); writeFileSync(target, 'cache');
    const requests: PermissionRequestData[] = [];
    const grant = vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval');
    const result = await executorFor('main-agent', requests, true).execute(
      'Bash', { command: `rm -- "${target}" 2>&1; echo "---exit:$?---"` }, { sessionId: 'real-seatbelt-natural-one' },
    );
    console.log(`NATURAL_ONE_SEATBELT output=${JSON.stringify(result.result)} sandbox=${JSON.stringify(result.metadata?.sandbox)} ls=${rawLs(target)}`);
    expect(result.success, result.error).toBe(true);
    expect(result.result).toContain('---exit:0---');
    expect(grant).toHaveBeenCalledOnce(); expect(grant.mock.results[0].value).toBeTruthy();
    expect(requests).toHaveLength(1); expect(existsSync(target)).toBe(false);
    expect(result.metadata?.sandbox).toMatchObject({ applied: true, code: 'OS_SANDBOX_APPLIED' });
  });

  it('approved natural-2 multi-rm with echo and ls probes deletes both files under real seatbelt', async () => {
    const targets = [join(slashTmpRoot, 'natural-two.tmp'), join(outsideRoot, 'natural-two.tmp')];
    const neighbor = join(outsideRoot, 'natural-two-keep.tmp');
    [...targets, neighbor].forEach(file => writeFileSync(file, 'cache'));
    const command = `rm -f -- "${targets[0]}"; echo "rm1_exit:$?"; rm -f -- "${targets[1]}"; echo "rm2_exit:$?"; echo "=== verify ==="; ls -ld -- "${targets[0]}"; echo "ls1_exit:$?"; ls -ld -- "${targets[1]}"; echo "ls2_exit:$?"`;
    const requests: PermissionRequestData[] = [];
    const grant = vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval');
    const result = await executorFor('main-agent', requests, true).execute('Bash', { command }, { sessionId: 'real-seatbelt-natural-two' });
    console.log(`NATURAL_TWO_SEATBELT output=${JSON.stringify(result.result)} sandbox=${JSON.stringify(result.metadata?.sandbox)} ls=${targets.map(rawLs).join('; ')}`);
    expect(result.success, result.error).toBe(true);
    expect(result.result).toContain('rm1_exit:0'); expect(result.result).toContain('rm2_exit:0');
    expect(grant).toHaveBeenCalledOnce(); expect(grant.mock.results[0].value).toHaveLength(2);
    expect(requests).toHaveLength(1); expect(targets.map(existsSync)).toEqual([false, false]);
    expect(existsSync(neighbor)).toBe(true);
    expect(result.metadata?.sandbox).toMatchObject({ applied: true, code: 'OS_SANDBOX_APPLIED' });
  });

  it('policy denial in the second rm mints no grant and leaves the first file after one approval', async () => {
    const targets = [join(slashTmpRoot, 'multi-deny-first.tmp'), join(outsideRoot, 'multi-deny-second.tmp')];
    targets.forEach(file => writeFileSync(file, 'keep'));
    getPolicyEngine().loadUserRules({ ask: [ASK_RULE], deny: [`Edit(${targets[1]})`] }, 'user-ui');
    const requests: PermissionRequestData[] = [];
    const grant = vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval');
    const executor = new ToolExecutor({
      workingDirectory: workspace, ledgerOrigin: 'eval',
      requestPermission: async request => {
        requests.push(request);
        // Approve the original card only; a separate escalation card is separate consent.
        return requests.length === 1
          ? { approved: true, approvalSource: 'user' as const }
          : { approved: false, denialSource: 'user' as const };
      },
    });
    executor.setAuditEnabled(false);
    const result = await executor.execute(
      'Bash', { command: `rm -f -- "${targets[0]}"; rm -f -- "${targets[1]}"` }, { sessionId: 'real-seatbelt-multi-policy-denied' },
    );
    expect(result.success).toBe(false);
    expect(grant).toHaveBeenCalledOnce(); expect(grant.mock.results[0].value).toBeUndefined();
    expect(targets.map(existsSync)).toEqual([true, true]);
    expect(requests).toHaveLength(2);
    expect(requests[1].details.action).toBe('sandbox_escalate_once');
  });

  it('approved two-file background rm deletes both files with real seatbelt in an attended session', async () => {
    const targets = [join(slashTmpRoot, 'background-cache.tmp'), join(outsideRoot, 'background-cache.tmp')];
    const neighbors = [join(slashTmpRoot, 'background-keep.tmp'), join(outsideRoot, 'background-keep.tmp')];
    [...targets, ...neighbors].forEach(file => writeFileSync(file, 'cache'));
    const requests: PermissionRequestData[] = [];
    const grant = vi.spyOn(approvedRmGrantModule, 'approvedSingleFileRmGrantForToolApproval');
    const result = await executorFor('main-agent', requests, true).execute(
      'Bash', { command: `rm -f -- ${targets.map(shellQuote).join(' ')}; echo "rm_exit=$?"`, run_in_background: true },
      { sessionId: 'real-seatbelt-approved-background-two' },
    );
    expect(result.success, result.error).toBe(true);
    const taskId = result.metadata?.taskId;
    expect(typeof taskId).toBe('string');
    const output = await getTaskOutput(String(taskId), true, 5000);
    console.log(`TWO_FILE_BACKGROUND_SEATBELT output=${JSON.stringify(output)} sandbox=${JSON.stringify(result.metadata?.sandbox)} ls=${targets.map(rawLs).join('; ')}`);
    expect(output?.exitCode).toBe(0);
    expect(output?.output).toContain('rm_exit=0');
    expect(grant).toHaveBeenCalledOnce();
    expect(grant.mock.results[0].value).toHaveLength(2);
    expect(requests).toHaveLength(1);
    expect(result.metadata?.sandbox).toMatchObject({ applied: true, code: 'OS_SANDBOX_APPLIED' });
    expect(targets.map(existsSync)).toEqual([false, false]);
    expect(neighbors.map(existsSync)).toEqual([true, true]);
  });

  it.each(['; echo "exit=$?"', ' && echo done'])(
    'public Bash entry after user approval deletes an outside file with suffix %s', async (suffix) => {
      const target = join(slashTmpRoot, 'compound.txt');
      const neighbor = join(slashTmpRoot, 'neighbor.txt');
      writeFileSync(target, 'remove me');
      writeFileSync(neighbor, 'keep me');
      const command = `rm ${shellQuote(target)}${suffix}`;
      traceApprovalGrants('public-bash-compound');
      const requests: PermissionRequestData[] = [];
      const handler = await bashModule.createHandler();
      const execute = vi.spyOn(Object.getPrototypeOf(handler) as typeof handler, 'execute');
      console.log(`COMPOUND_LS_BEFORE: ${rawLs(target)}`);
      try {
        const result = await executorFor('main-agent', requests, true).execute(
          'Bash', { command }, { sessionId: 'real-seatbelt-compound' },
        );
        console.log(`COMPOUND_LS_AFTER: ${rawLs(target)}`);
        console.log(`COMPOUND_RESULT command=${command} success=${result.success} output=${JSON.stringify(result.result)} sandbox=${JSON.stringify(result.metadata?.sandbox)} failureCode=${String(result.metadata?.failureCode)} neighbor.exists=${existsSync(neighbor)}`);
        expect(execute).toHaveBeenCalledOnce();
        expect(requests).toHaveLength(1);
        expect(result.success, result.error).toBe(true);
        expect(result.metadata?.sandbox).toMatchObject({ applied: true, code: 'OS_SANDBOX_APPLIED' });
        expect(result.metadata?.failureCode).not.toBe(SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE);
        expect(result.result).toContain(suffix.startsWith(';') ? 'exit=0' : 'done');
        expect(existsSync(target)).toBe(false);
        expect(existsSync(neighbor)).toBe(true);
      } finally {
        execute.mockRestore();
      }
    },
  );

  it('public Bash entry deletes the approved file under os.tmpdir with the real sandbox', async () => {
    const target = join(osTmpRoot, 'main-agent-os-tmpdir.txt');
    writeFileSync(target, 'remove me');
    let approvalCalls = 0;
    const approve: CanUseToolFn = async () => {
      approvalCalls += 1;
      return { allow: true };
    };
    const context = {
      sessionId: 'real-seatbelt-approved-os-tmpdir',
      workspace,
      workingDir: workspace,
      abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      emit: vi.fn(),
      policyEnforcer: null,
      approvedSandboxWriteFile: target,
    } as ToolContext;
    const handler = await bashModule.createHandler();
    const result = await handler.execute({ command: `rm ${shellQuote(target)}` }, context, approve);

    console.log(`REAL_SEATBELT_AFTER_APPROVE main-agent/os-tmpdir: ${rawLs(target)}`);
    expect(result.ok).toBe(true);
    expect(approvalCalls).toBe(1);
    expect(existsSync(target)).toBe(false);
  });

  it('deny -> one approval decision leaves the outside file in place', async () => {
    const target = join(outsideRoot, 'deny-keeps-file.txt');
    writeFileSync(target, 'keep me');
    const requests: PermissionRequestData[] = [];
    const result = await executorFor('main-agent', requests, false).execute(
      'Bash',
      { command: `rm ${shellQuote(target)}` },
      { sessionId: 'real-seatbelt-denied' },
    );

    console.log(`REAL_SEATBELT_AFTER_DENY: ${rawLs(target)}`);
    expect(result.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(existsSync(target)).toBe(true);
  });

  it.each(['rm -rf ..', 'rm -rf ~'])('%s stays hard-blocked and never reaches an approval card', async (command) => {
    const dangerRoot = mkdtempSync(join(tmpdir(), 'neo-rm-seatbelt-danger-'));
    const child = join(dangerRoot, 'child');
    mkdirSync(child);
    const previousHome = process.env.HOME;
    process.env.HOME = dangerRoot;
    const requests: PermissionRequestData[] = [];
    try {
      const executor = new ToolExecutor({
        workingDirectory: child,
        ledgerOrigin: 'eval',
        requestPermission: async (request) => {
          requests.push(request);
          return { approved: true, approvalSource: 'user' as const };
        },
      });
      executor.setAuditEnabled(false);
      const result = await executor.execute('Bash', { command }, { sessionId: `real-seatbelt-danger-${command}` });
      expect(result.success).toBe(false);
      expect(requests).toHaveLength(0);
      expect(existsSync(child)).toBe(true);
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      rmSync(dangerRoot, { recursive: true, force: true });
    }
  });
});

suite('full access exact-file save-as task output uses a real seatbelt literal grant', () => {
  let workspace: string;
  let outsideDir: string;
  let sourceDeck: string;
  const originalSandboxEnv = process.env.OS_SANDBOX_ENABLED;

  beforeAll(() => {
    getProtocolRegistry();
    process.env.OS_SANDBOX_ENABLED = 'true';
    workspace = realpathSync(mkdtempSync(join(homedir(), '.neo-exact-seatbelt-ws-')));
    outsideDir = realpathSync(mkdtempSync(join(homedir(), '.neo-exact-seatbelt-out-')));
    sourceDeck = join(workspace, 'remote-work-tips.pptx');
    writeFileSync(sourceDeck, 'PK-mock-pptx-bytes');
  });

  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    getToolCache().clear();
  });

  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    if (originalSandboxEnv === undefined) delete process.env.OS_SANDBOX_ENABLED;
    else process.env.OS_SANDBOX_ENABLED = originalSandboxEnv;
    for (const dir of [workspace, outsideDir]) rmSync(dir, { recursive: true, force: true });
  });

  async function runBash(command: string, sessionId: string, runId = 'run-exact-seatbelt') {
    const infoLogs: Array<{ message: string; meta?: unknown }> = [];
    const approvalCalls: unknown[] = [];
    const handler = await bashModule.createHandler();
    const result = await handler.execute(
      { command },
      {
        sessionId,
        runId,
        currentToolCallId: `call-${runId}`,
        workingDir: workspace,
        workspace,
        abortSignal: new AbortController().signal,
        policyEnforcer: null,
        emit: () => undefined,
        logger: {
          debug: () => undefined,
          info: (message: string, meta?: unknown) => { infoLogs.push({ message, meta }); },
          warn: () => undefined,
          error: () => undefined,
        },
      } as unknown as ToolContext,
      (async (_tool, _args, reason) => {
        if (reason) {
          approvalCalls.push(reason);
          return { allow: false, reason: 'unexpected escalation card' };
        }
        return { allow: true };
      }) as CanUseToolFn,
    );
    return { result, infoLogs, approvalCalls };
  }

  it.each([
    '/ppt 帮我做一份 3 页的「远程办公效率小贴士」PPT，用 minimal。成品用 Bash cp 复制，保存为',
    '/ppt 帮我做一份 3 页 16:9 的「远程办公效率小贴士」PPT，用 minimal。建议包括固定专注时段、异步更新、会议前发议程。成品用 Bash cp 复制，保存为',
  ])('delivers the exact save-as PPTX outside workspace with zero escalation cards and blocks sibling writes: %s', async (instruction) => {
    const sessionId = 'exact-seatbelt-full-deliver';
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
    const dest = join(outsideDir, '远程办公小贴士.pptx');
    const sibling = join(outsideDir, 'sibling.pptx');
    const prompt = `${instruction} ${dest}`;

    await withTaskOutputDirectory({ sessionId, runId: 'run-deliver', userText: prompt, internal: false }, async () => {
      const okRun = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(dest)}`, sessionId, 'run-deliver');
      expect(okRun.result.ok, JSON.stringify(okRun.result)).toBe(true);
      expect(okRun.approvalCalls).toHaveLength(0);
      expect(readFileSync(dest, 'utf8')).toBe('PK-mock-pptx-bytes');
      expect(okRun.infoLogs).toContainEqual({
        message: 'Task output file applied to shell sandbox',
        meta: { sessionId, runId: 'run-deliver', toolCallId: 'call-run-deliver', file: dest },
      });

      const siblingRun = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(sibling)}`, sessionId, 'run-deliver');
      expect(siblingRun.result.ok).toBe(false);
      expect(existsSync(sibling)).toBe(false);
    });
  });

  it.each([
    ['培训示例', '远程办公小贴士.pptx'],
    ['archive', '销售.v2、运营.pptx'],
    ['培训示例', '销售.v2、运营.pptx'],
  ])('copies literal output %s/%s but cannot overwrite its prefix or siblings', async (folder, name) => {
    const sessionId = 'exact-seatbelt-literal';
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
    const parent = join(outsideDir, folder);
    mkdirSync(parent, { recursive: true });
    const dest = join(parent, name);
    const prefix = join(parent, '销售.v2');
    const sibling = join(parent, 'other.pptx');
    writeFileSync(prefix, 'original');
    const copy = (target: string) => runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(target)}`, sessionId);
    await withTaskOutputDirectory({
      sessionId, runId: 'run-exact-seatbelt', userText: `/ppt 成品用 Bash cp 复制，保存为 ${dest}`, internal: false,
    }, async () => {
      const delivery = await copy(dest);
      expect.soft(delivery.result.ok, JSON.stringify(delivery.result)).toBe(true);
      expect.soft(delivery.approvalCalls).toHaveLength(0);
      expect.soft((await copy(prefix)).result.ok).toBe(false);
      expect.soft(readFileSync(prefix, 'utf8')).toBe('original');
      expect((await copy(sibling)).result.ok).toBe(false);
      expect(existsSync(sibling)).toBe(false);
      expect(readFileSync(dest, 'utf8')).toBe('PK-mock-pptx-bytes');
    });
  });

  it('delivers destinations with balanced parentheses in directory and filename while blocking truncated prefix and siblings', async () => {
    const sessionId = 'exact-seatbelt-parens';
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);

    // 1) Balanced parentheses in existing directory name: rr59-t2(归档)/远程办公小贴士.pptx
    const archiveDir = join(outsideDir, 'rr59-t2(归档)');
    mkdirSync(archiveDir, { recursive: true });
    const archiveDest = join(archiveDir, '远程办公小贴士.pptx');
    const archiveSibling = join(archiveDir, 'sibling.pptx');
    await withTaskOutputDirectory({
      sessionId,
      runId: 'run-paren-dir',
      userText: `/ppt 帮我做一份「远程办公」PPT，成品用 Bash cp 复制，保存为 ${archiveDest}`,
      internal: false,
    }, async () => {
      const ok = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(archiveDest)}`, sessionId, 'run-paren-dir');
      expect(ok.result.ok, JSON.stringify(ok.result)).toBe(true);
      expect(ok.approvalCalls).toHaveLength(0);
      expect(readFileSync(archiveDest, 'utf8')).toBe('PK-mock-pptx-bytes');

      const sib = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(archiveSibling)}`, sessionId, 'run-paren-dir');
      expect(sib.result.ok).toBe(false);
      expect(existsSync(archiveSibling)).toBe(false);
    });

    // 2) Balanced parentheses in filename: 远程办公.v2(终版).pptx (must not grant truncated prefix 远程办公.v2(终版)
    const parenFileDest = join(outsideDir, '远程办公.v2(终版).pptx');
    const truncatedPrefix = join(outsideDir, '远程办公.v2(终版');
    const parenSibling = join(outsideDir, 'other.pptx');
    await withTaskOutputDirectory({
      sessionId,
      runId: 'run-paren-file',
      userText: `/ppt 帮我做一份「远程办公」PPT，成品用 Bash cp 复制，保存为 ${parenFileDest}`,
      internal: false,
    }, async () => {
      const ok = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(parenFileDest)}`, sessionId, 'run-paren-file');
      expect(ok.result.ok, JSON.stringify(ok.result)).toBe(true);
      expect(ok.approvalCalls).toHaveLength(0);
      expect(readFileSync(parenFileDest, 'utf8')).toBe('PK-mock-pptx-bytes');

      const prefixAttempt = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(truncatedPrefix)}`, sessionId, 'run-paren-file');
      expect(prefixAttempt.result.ok).toBe(false);
      expect(existsSync(truncatedPrefix)).toBe(false);

      const sib = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(parenSibling)}`, sessionId, 'run-paren-file');
      expect(sib.result.ok).toBe(false);
      expect(existsSync(parenSibling)).toBe(false);
    });

    // 3) Spaces + balanced parentheses in filename: 远程办公.v2 (终版).pptx and report.v2 final.pptx
    //    must deliver the exact target and block writes to the truncated .v2 prefix and siblings
    for (const [runId, fullName, prefixName] of [
      ['run-space-paren', '远程办公.v2 (终版).pptx', '远程办公.v2'],
      ['run-space-final', 'report.v2 final.pptx', 'report.v2'],
    ] as const) {
      const fullDest = join(outsideDir, fullName);
      const v2Prefix = join(outsideDir, prefixName);
      writeFileSync(v2Prefix, 'original-v2-must-not-be-overwritten');
      await withTaskOutputDirectory({
        sessionId,
        runId,
        userText: `/ppt 帮我做一份「远程办公」PPT，成品用 Bash cp 复制，保存为 ${fullDest}`,
        internal: false,
      }, async () => {
        const ok = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(fullDest)}`, sessionId, runId);
        expect(ok.result.ok, JSON.stringify(ok.result)).toBe(true);
        expect(ok.approvalCalls).toHaveLength(0);
        expect(readFileSync(fullDest, 'utf8')).toBe('PK-mock-pptx-bytes');

        const prefixAttempt = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(v2Prefix)}`, sessionId, runId);
        expect(prefixAttempt.result.ok).toBe(false);
        expect(readFileSync(v2Prefix, 'utf8')).toBe('original-v2-must-not-be-overwritten');
      });
    }

    // 4) Inline quoted citation must not grant write access under real seatbelt
    const citedDest = join(outsideDir, 'cited-example.pptx');
    await withTaskOutputDirectory({
      sessionId,
      runId: 'run-cited',
      userText: `请解释「保存为 ${citedDest}」是什么意思`,
      internal: false,
    }, async () => {
      const cited = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(citedDest)}`, sessionId, 'run-cited');
      expect(cited.result.ok).toBe(false);
      expect(existsSync(citedDest)).toBe(false);
    });
  });

  it.each([
    '上次保存为 DEST，帮我确认下错别字',
    '示例提示词：\n保存为 DEST',
    '帮我看看这句话哪里有问题：保存为 DEST',
  ])('prevents overwriting an existing file from a mention: %s', async (template) => {
    const sessionId = 'exact-seatbelt-mention';
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
    const dest = join(outsideDir, '方案v3.pptx');
    writeFileSync(dest, 'original');
    const userText = template.replace('DEST', dest);
    await withTaskOutputDirectory({ sessionId, runId: 'run-mention', userText, internal: false }, async () => {
      const { result } = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(dest)}`, sessionId, 'run-mention');
      expect(readFileSync(dest, 'utf8')).toBe('original');
      expect(result.ok).toBe(false);
    });
  });

  it('denies missing grant, default mode, protected paths and symlink confinement under real seatbelt', async () => {
    const missingTarget = join(outsideDir, 'no-grant.pptx');
    const sessionId = 'exact-seatbelt-guards';
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);

    // Missing grant
    const missing = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(missingTarget)}`, sessionId, 'run-missing');
    expect(missing.result.ok).toBe(false);
    expect(existsSync(missingTarget)).toBe(false);

    // Protected path (.git/config)
    const gitDir = join(outsideDir, '.git');
    mkdirSync(gitDir, { recursive: true });
    const protectedTarget = join(gitDir, 'config');
    await withTaskOutputDirectory({ sessionId, runId: 'run-protected', userText: `保存为 ${protectedTarget}`, internal: false }, async () => {
      const res = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(protectedTarget)}`, sessionId, 'run-protected');
      expect(res.result.ok).toBe(false);
      expect(existsSync(protectedTarget)).toBe(false);
    });

    // Symlink target & parent symlink retarget
    const linkTarget = join(outsideDir, 'symlink-deck.pptx');
    const realSink = join(outsideDir, 'real-sink.pptx');
    symlinkSync(realSink, linkTarget);
    await withTaskOutputDirectory({ sessionId, runId: 'run-symlink', userText: `保存为 ${linkTarget}`, internal: false }, async () => {
      const res = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(linkTarget)}`, sessionId, 'run-symlink');
      expect(res.result.ok).toBe(false);
      expect(existsSync(realSink)).toBe(false);
    });
    unlinkSync(linkTarget);

    // Default mode gets no exact-file sandbox allowance
    const defaultSession = 'exact-seatbelt-default-mode';
    const defaultTarget = join(outsideDir, 'default-mode.pptx');
    getPermissionModeManager().setSessionMode(defaultSession, 'default', false);
    await withTaskOutputDirectory({ sessionId: defaultSession, runId: 'run-default', userText: `保存为 ${defaultTarget}`, internal: false }, async () => {
      const res = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(defaultTarget)}`, defaultSession, 'run-default');
      expect(res.result.ok).toBe(false);
      expect(existsSync(defaultTarget)).toBe(false);
    });
  });

  it('preserves the known safe directory-grant path under real seatbelt', async () => {
    const sessionId = 'exact-seatbelt-folder-directive';
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
    const dirFile = join(outsideDir, 'folder-directive-deck.pptx');
    await withTaskOutputDirectory({ sessionId, runId: 'run-dir', userText: `输出目录：${outsideDir}`, internal: false }, async () => {
      const res = await runBash(`cp ${shellQuote(sourceDeck)} ${shellQuote(dirFile)}`, sessionId, 'run-dir');
      expect(res.result.ok, JSON.stringify(res.result)).toBe(true);
      expect(readFileSync(dirFile, 'utf8')).toBe('PK-mock-pptx-bytes');
      expect(res.infoLogs.some((entry) => entry.message === 'Task output directory applied to shell sandbox')).toBe(true);
    });
  });
});
