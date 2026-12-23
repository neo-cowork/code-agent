import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCustomAgentMapForTest, type RegisteredAgent } from '../../../src/host/agent/agentRegistry';
import { parseAgentMd } from '../../../src/host/agent/hybrid/agentMdLoader';
import { BUILTIN_ROLES } from '../../../src/host/services/roleAssets/builtinRoles';
import type { SubagentExecutionContext } from '../../../src/host/agent/subagentExecutorTypes';

const { executeSubagentMock, prepareDurableMock } = vi.hoisted(() => ({
  executeSubagentMock: vi.fn(),
  prepareDurableMock: vi.fn(),
}));

vi.mock('../../../src/host/agent/subagentExecutor', () => ({
  getSubagentExecutor: () => ({
    execute: executeSubagentMock,
  }),
}));

vi.mock('../../../src/host/agent/agentTeamDurableLaunch', () => ({
  prepareAgentTeamDurableController: prepareDurableMock,
  requestDurableAgentTeamLaunchApproval: vi.fn(),
}));

import { executeSpawnAgent } from '../../../src/host/agent/multiagentTools/spawnAgent';

const RR241_TEXTEDIT_PROMPT =
  '请帮我完善 TextEdit 里已经打开的『RR241-社区园艺开放日』模拟文稿。请直接用电脑操作在 TextEdit 文稿中逐段输入……使用后台电脑操作，不要操作其他窗口，不用终端、脚本或文件读写工具。';

function loadBuiltinRole(roleId: string): RegisteredAgent {
  const builtin = BUILTIN_ROLES.find((role) => role.id === roleId);
  if (!builtin) throw new Error(`Missing builtin role: ${roleId}`);
  const parsed = parseAgentMd(builtin.agentMd, `${roleId}.md`);
  if (!parsed) throw new Error(`Failed to parse builtin role: ${roleId}`);
  return { ...parsed, source: 'user' };
}

function makeContext(): SubagentExecutionContext {
  return {
    runId: 'run-capability-gate',
    sessionId: 'session-capability-gate',
    workspace: '/tmp',
    cwd: '/tmp',
    modelConfig: { provider: 'test', model: 'test-model' },
    resolver: undefined,
    permission: { request: async () => true },
    events: { emit: () => undefined },
    abortSignal: new AbortController().signal,
    currentToolCallId: 'tool-capability-gate',
  } as unknown as SubagentExecutionContext;
}

describe('spawn_agent role capability pre-check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const qinghe = loadBuiltinRole('青禾');
    const suzhen = loadBuiltinRole('溯真');
    setCustomAgentMapForTest(new Map([
      ['青禾', qinghe],
      ['溯真', suzhen],
    ]));
    executeSubagentMock.mockResolvedValue({
      success: true,
      output: 'completed',
      iterations: 1,
      toolsUsed: [],
    });
  });

  afterEach(() => {
    setCustomAgentMapForTest(new Map());
  });

  it('rejects spawn_agent(role="青禾") for the RR241 TextEdit desktop operation prompt before execution', async () => {
    const result = await executeSpawnAgent(
      { role: '青禾', task: RR241_TEXTEDIT_PROMPT },
      makeContext(),
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('ROLE_CAPABILITY_MISMATCH');
    expect(result.error).toContain('青禾');
    expect(result.error).toContain('computer_use');
    expect(result.metadata).toMatchObject({
      code: 'ROLE_CAPABILITY_MISMATCH',
      role: '青禾',
      missingCapability: 'desktop_computer_use',
    });
    expect(executeSubagentMock).not.toHaveBeenCalled();
  });

  it('also rejects background spawn_agent(role="青禾") when desktop operation is required', async () => {
    const result = await executeSpawnAgent(
      { role: '青禾', task: RR241_TEXTEDIT_PROMPT, waitForCompletion: false },
      makeContext(),
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('ROLE_CAPABILITY_MISMATCH');
    expect(executeSubagentMock).not.toHaveBeenCalled();
  });

  it('allows spawn_agent(role="青禾") for normal content writing tasks without regression', async () => {
    const result = await executeSpawnAgent(
      { role: '青禾', task: '帮我写篇公众号文章，主题是社区园艺开放日' },
      makeContext(),
    );

    expect(result.success).toBe(true);
    expect(executeSubagentMock).toHaveBeenCalledTimes(1);
    expect(executeSubagentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          roleId: '青禾',
        }),
      }),
    );
  });

  it('allows dynamic or custom-tool spawn when computer_use is explicitly provided', async () => {
    const dynamicDenied = await executeSpawnAgent(
      { customPrompt: 'You are a helper.', task: RR241_TEXTEDIT_PROMPT },
      makeContext(),
    );
    expect(dynamicDenied.success).toBe(false);
    expect(dynamicDenied.error).toContain('ROLE_CAPABILITY_MISMATCH');
    expect(executeSubagentMock).not.toHaveBeenCalled();

    const dynamicAllowed = await executeSpawnAgent(
      {
        customPrompt: 'You are a desktop helper.',
        customTools: ['computer_use'],
        task: RR241_TEXTEDIT_PROMPT,
      },
      makeContext(),
    );
    expect(dynamicAllowed.success).toBe(true);
    expect(executeSubagentMock).toHaveBeenCalledTimes(1);
  });

  it('rejects predefined non-desktop core roles (e.g. coder) for explicit desktop operation tasks', async () => {
    const result = await executeSpawnAgent(
      { role: 'coder', task: RR241_TEXTEDIT_PROMPT },
      makeContext(),
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('ROLE_CAPABILITY_MISMATCH');
    expect(executeSubagentMock).not.toHaveBeenCalled();
  });

  it('rejects parallel spawn when any member role lacks desktop/computer-use capability for its assigned task', async () => {
    const result = await executeSpawnAgent(
      {
        parallel: true,
        agents: [
          { role: '溯真', task: '查社区园艺活动参考案例' },
          { role: '青禾', task: RR241_TEXTEDIT_PROMPT },
        ],
      },
      makeContext(),
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('ROLE_CAPABILITY_MISMATCH');
    expect(result.error).toContain('青禾');
    expect(result.metadata).toMatchObject({
      code: 'ROLE_CAPABILITY_MISMATCH',
      role: '青禾',
      missingCapability: 'desktop_computer_use',
    });
    expect(prepareDurableMock).not.toHaveBeenCalled();
    expect(executeSubagentMock).not.toHaveBeenCalled();
  });
});
