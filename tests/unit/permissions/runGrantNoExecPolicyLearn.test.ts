// ============================================================================
// ADR-093 回归钉子：点「本次任务内允许」(allow_run) 不得写入持久化 exec-policy 前缀规则
// 通过生产入口（ToolExecutor + OrchestratorPermissionIsland + ExecPolicyStore）验证：
//   1. allow_run 放行 `curl -o a.html https://example.com` 后，getExecPolicyStore().getRules() 无新增规则；
//   2. 同一条用户消息作用域内同工具再次调用命中 tool_grant:run；
//   3. 同一会话下一条用户消息（新 sourceMessageId）运行同前缀 `curl -o` 重新弹窗询问；
//   4. 另一会话运行同前缀 `curl -o` 重新弹窗询问；
//   5. 普通 allow（一次性允许）沿用既有 exec-policy 学习行为不受影响。
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AppSettings, PermissionResponse } from '../../../src/shared/contract';

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { getExecPolicyStore, resetExecPolicyStore } from '../../../src/host/security/execPolicy';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

let tempRoot = '';
let workspace = '';

function freshDataDir(name: string): string {
  const dir = path.join(tempRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  resetExecPolicyStore();
  return dir;
}

function makeHarness(answerForCard: (index: number) => PermissionResponse) {
  let cardCount = 0;
  const island = new OrchestratorPermissionIsland({
    getSettings: () => ({
      permissions: {
        autoApprove: { read: false, write: false, execute: false, network: false },
        blockedCommands: [],
        devModeAutoApprove: false,
      },
    }) as unknown as AppSettings,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: (event: AgentEvent) => {
      if (event.type === 'permission_request' && !event.data.resolved) {
        const idx = cardCount++;
        const resp = answerForCard(idx);
        queueMicrotask(() => {
          island.handlePermissionResponse(event.data.id, resp);
        });
      }
    },
  } as never);

  const executor = new ToolExecutor({
    workingDirectory: workspace,
    requestPermission: (req) => island.requestPermission(req),
    forcePermissionHandler: false,
    ledgerOrigin: 'desktop',
    dispatchTool: async () => ({ success: true, output: 'stubbed' }),
  });
  executor.setAuditEnabled(false);
  return { executor, getCardCount: () => cardCount };
}

beforeAll(() => {
  getProtocolRegistry();
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'run-grant-no-execpolicy-'));
  workspace = path.join(tempRoot, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
});

beforeEach(() => {
  bindToolGrantDatabase(null, true);
});

afterEach(() => {
  resetExecPolicyStore();
  vi.unstubAllEnvs();
});

afterAll(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('ADR-093 allow_run 不得学出持久化 exec-policy 前缀规则', () => {
  it('allow_run 放行 curl -o 后 exec-policy 无新规则；同句命中 run 档，下一句与另一会话均重新询问', async () => {
    freshDataDir('allow-run-case');
    const { executor, getCardCount } = makeHarness((idx) => (idx === 0 ? 'allow_run' : 'allow'));

    const turn1Origin = [{ senderKind: 'user' as const, sessionId: 'sess-1', runId: 'run-fg-1', turnId: 'turn-1' }];
    const first = await executor.execute(
      'Bash',
      { command: 'curl -o a.html https://example.com' },
      {
        sessionId: 'sess-1',
        runId: 'run-fg-1',
        sourceMessageId: 'msg-1',
        turnOrigin: turn1Origin,
        currentToolCallId: 'tc-1',
      },
    );
    expect(first.success).toBe(true);
    expect(getCardCount()).toBe(1);
    expect(getExecPolicyStore().getRules()).toEqual([]);

    // 同一条用户指令作用域内再次执行同前缀 curl -o：命中 tool_grant:run，不再弹卡
    const sameSentence = await executor.execute(
      'Bash',
      { command: 'curl -o b.html https://example.org' },
      {
        sessionId: 'sess-1',
        runId: 'run-fg-1',
        sourceMessageId: 'msg-1',
        turnOrigin: turn1Origin,
        currentToolCallId: 'tc-2',
      },
    );
    expect(sameSentence.success).toBe(true);
    expect(getCardCount()).toBe(1);

    // 同一会话下一条用户消息（新 sourceMessageId + 新 runId）执行同前缀 curl -o：必须重新询问
    const turn2Origin = [{ senderKind: 'user' as const, sessionId: 'sess-1', runId: 'run-fg-2', turnId: 'turn-2' }];
    const nextSentence = await executor.execute(
      'Bash',
      { command: 'curl -o c.html https://example.net' },
      {
        sessionId: 'sess-1',
        runId: 'run-fg-2',
        sourceMessageId: 'msg-2',
        turnOrigin: turn2Origin,
        currentToolCallId: 'tc-3',
      },
    );
    expect(nextSentence.success).toBe(true);
    expect(getCardCount()).toBe(2);

    // 另一会话执行同前缀 curl -o：在 fresh exec-policy 下同样重新询问
    freshDataDir('allow-run-other-session');
    const { executor: exec2, getCardCount: getCardCount2 } = makeHarness((idx) => (idx === 0 ? 'allow_run' : 'allow'));
    const r1 = await exec2.execute(
      'Bash',
      { command: 'curl -o a.html https://example.com' },
      {
        sessionId: 'sess-a',
        runId: 'run-a-1',
        sourceMessageId: 'msg-a-1',
        turnOrigin: [{ senderKind: 'user' as const, sessionId: 'sess-a', runId: 'run-a-1', turnId: 't-a-1' }],
        currentToolCallId: 'tc-a-1',
      },
    );
    expect(r1.success).toBe(true);
    expect(getExecPolicyStore().getRules()).toEqual([]);

    const otherSession = await exec2.execute(
      'Bash',
      { command: 'curl -o d.html https://example.org' },
      {
        sessionId: 'sess-b',
        runId: 'run-b-1',
        sourceMessageId: 'msg-b-1',
        turnOrigin: [{ senderKind: 'user' as const, sessionId: 'sess-b', runId: 'run-b-1', turnId: 't-b-1' }],
        currentToolCallId: 'tc-b-1',
      },
    );
    expect(otherSession.success).toBe(true);
    expect(getCardCount2()).toBe(2);
  });

  it('普通 allow 应答仍按既有行为学习 exec-policy 前缀规则', async () => {
    freshDataDir('plain-allow-case');
    const { executor, getCardCount } = makeHarness(() => 'allow');
    const res = await executor.execute(
      'Bash',
      { command: 'curl -o a.html https://example.com' },
      {
        sessionId: 'sess-plain',
        runId: 'run-plain-1',
        sourceMessageId: 'msg-plain-1',
        turnOrigin: [{ senderKind: 'user' as const, sessionId: 'sess-plain', runId: 'run-plain-1', turnId: 't-p-1' }],
        currentToolCallId: 'tc-p-1',
      },
    );
    expect(res.success).toBe(true);
    expect(getCardCount()).toBe(1);
    expect(getExecPolicyStore().getRules().some((r) => r.pattern.join(' ') === 'curl -o')).toBe(true);
  });
});
