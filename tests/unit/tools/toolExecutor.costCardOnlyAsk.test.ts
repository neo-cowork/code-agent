import { beforeEach, describe, expect, it, vi } from 'vitest';

// 视频和带配图的演示稿自己会出带报价的确认，执行器不再先弹一张权限卡；别的照旧要问。
const resolverState = vi.hoisted(() => ({ getDefinition: vi.fn(), execute: vi.fn() }));
const estop = vi.hoisted(() => ({ active: false }));
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({ getDefinition: resolverState.getDefinition, execute: resolverState.execute }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logger: fake, createLogger: () => fake };
});
vi.mock('../../../src/host/security/emergencyStop', async (importOriginal) => ({
  ...await importOriginal<object>(), isEmergencyStopActive: () => estop.active,
}));
vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const run = async (name: string, params: Record<string, unknown>) => {
  resolverState.getDefinition.mockReturnValue({
    name, description: name, inputSchema: { type: 'object', properties: {} },
    requiresPermission: true, permissionLevel: 'execute',
  });
  const requestPermission = vi.fn().mockResolvedValue({ approved: false, denialSource: 'user' });
  const result = await new ToolExecutor({ requestPermission, workingDirectory: '/tmp/workbench' })
    .execute(name, params, { sessionId: `cost-${name}`, currentToolCallId: `call-${name}` });
  return { asked: requestPermission.mock.calls.length, result };
};

describe('自带报价确认的工具只问一次', () => {
  beforeEach(() => {
    estop.active = false;
    resolverState.execute.mockReset().mockResolvedValue({ success: true, output: 'ok' });
  });

  it.each([
    ['ProposeVideoOps', { mode: 't2v', prompt: 'a cat' }, 0],
    ['ProposeSlidesOps', { topic: 'AI', illustrate: true }, 0],
    ['ProposeSlidesOps', { topic: 'AI' }, 1],
    ['mystery_tool', { illustrate: true }, 1],
  ])('%s %o → 执行器出 %i 张权限卡', async (name, params, cards) => {
    const { asked } = await run(name, params);
    expect(asked).toBe(cards);
    expect(resolverState.execute).toHaveBeenCalledTimes(cards === 0 ? 1 : 0);
  });

  it('急停时视频仍被拦下', async () => {
    estop.active = true;
    const { result } = await run('ProposeVideoOps', { mode: 't2v', prompt: 'a cat' });
    expect(result.success).toBe(false);
    expect(resolverState.execute).not.toHaveBeenCalled();
  });
});
