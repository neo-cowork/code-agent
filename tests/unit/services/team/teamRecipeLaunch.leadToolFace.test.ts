import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  addMessageToSession: vi.fn().mockResolvedValue(undefined),
  patchSessionMetadata: vi.fn().mockResolvedValue(true),
  sendMessage: vi.fn(),
  getOrCreateCurrentOrchestrator: vi.fn(),
  buildRoleContextBlock: vi.fn(),
  archiveText: vi.fn(),
  listRuns: vi.fn(),
  launchAgentTeam: vi.fn(),
  spawnGuardList: vi.fn(),
}));

vi.mock('../../../../src/host/agent/spawnGuard', () => ({
  getSpawnGuard: () => ({ list: mocks.spawnGuardList }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: mocks.getSession,
    addMessageToSession: mocks.addMessageToSession,
    patchSessionMetadata: mocks.patchSessionMetadata,
  }),
}));
vi.mock('../../../../src/host/services/team/teamRecipeService', () => ({
  getTeamRecipeService: () => ({ get: () => undefined }),
}));
vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({ getOrCreateCurrentOrchestrator: mocks.getOrCreateCurrentOrchestrator }),
}));
vi.mock('../../../../src/host/services/roleAssets/roleAssetService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/host/services/roleAssets/roleAssetService')>()),
  buildRoleContextBlock: mocks.buildRoleContextBlock,
}));
vi.mock('../../../../src/host/services/library/libraryService', () => ({
  getLibraryService: () => ({ archiveText: mocks.archiveText }),
}));
vi.mock('../../../../src/host/services/core', () => ({
  getDatabase: () => ({ getSwarmTraceRepo: () => ({ listRuns: mocks.listRuns }) }),
}));
vi.mock('../../../../src/host/agent/multiagentTools/spawnAgent', () => ({
  launchAgentTeam: mocks.launchAgentTeam,
}));

import { resetApplicationRunRegistryForTests, getApplicationRunRegistry } from '../../../../src/host/app/applicationRunRegistry';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { launchTeamRecipe } from '../../../../src/host/services/team/teamRecipeLaunchService';
import { BUILTIN_ROLES } from '../../../../src/host/services/roleAssets/builtinRoles';
import { parseAgentMd } from '../../../../src/host/agent/hybrid/agentMdLoader';
import { initAgentRegistry, disposeAgentRegistry } from '../../../../src/host/agent/agentRegistry';
import { resolveRoleChatToolFace } from '../../../../src/host/app/morningBriefSaveDraftTools';

async function eventually(assertion: () => void | Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (attempt === 99) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

describe('team recipe lead tool face contract', () => {
  let db: Database.Database;
  let dataDir = '';
  let previousDataDir: string | undefined;

  beforeEach(async () => {
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-lead-face-'));
    process.env.CODE_AGENT_DATA_DIR = dataDir;

    // 用出厂 agentMd 真写进隔离的用户 agents 目录，再走生产 agentRegistry 扫描。
    // product-spec 的成员与主理人都必须能按真实 id 解析。
    const agentsDir = path.join(dataDir, 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    for (const roleId of ['牧之', '溯真', '青禾']) {
      const role = BUILTIN_ROLES.find((candidate) => candidate.id === roleId);
      if (!role) throw new Error(`missing built-in role ${roleId}`);
      fs.writeFileSync(path.join(agentsDir, `${roleId}.md`), role.agentMd, 'utf8');
      fs.mkdirSync(path.join(dataDir, 'roles', roleId), { recursive: true });
    }
    await initAgentRegistry();

    resetApplicationRunRegistryForTests();
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    const repository = new DurableRunRepository(db);
    repository.migrate();
    getApplicationRunRegistry().configureDurableKernel(new DurableRunKernel({
      stores: repository,
      ownerId: 'test-host',
      processInstanceId: 'test-process',
      leaseDurationMs: 10_000,
    }));
    mocks.getSession.mockResolvedValue({
      id: 'session-lead-face',
      workingDirectory: '/repo',
      projectId: 'project-1',
      modelConfig: { provider: 'test', model: 'test-model' },
      messages: [{ role: 'assistant', content: '成员汇报后的主理人定稿' }],
    });
    mocks.getOrCreateCurrentOrchestrator.mockReturnValue({ sendMessage: mocks.sendMessage });
    mocks.sendMessage.mockResolvedValue(undefined);
    mocks.buildRoleContextBlock.mockResolvedValue('角色上下文');
    mocks.listRuns.mockReturnValue([{ sessionId: 'session-lead-face', startedAt: Date.now() + 10_000, completedCount: 1 }]);
    mocks.spawnGuardList.mockReturnValue([]);
    mocks.launchAgentTeam.mockResolvedValue({ success: true, output: '确定性聚合稿' });
  });

  afterEach(async () => {
    await disposeAgentRegistry();
    resetApplicationRunRegistryForTests();
    db.close();
    vi.clearAllMocks();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('launchTeamRecipe 的 product-spec 主理人轮给真实牧之 face 加入 spawn_agent，同时保留 Write', async () => {
    await expect(launchTeamRecipe({ sessionId: 'session-lead-face', recipeId: 'product-spec', topic: '通勤者雨伞提醒' }))
      .resolves.toEqual({ ok: true, sessionId: 'session-lead-face' });

    await eventually(() => expect(mocks.sendMessage).toHaveBeenCalled());
    const [brief, , options] = mocks.sendMessage.mock.calls[0] as [
      string,
      unknown,
      { allowedToolNames?: string[]; turnExtraToolNames?: string[]; agentOverrideId?: string },
    ];
    expect(options).toMatchObject({
      agentOverrideId: '牧之',
      turnExtraToolNames: ['spawn_agent'],
    });

    const builtIn = BUILTIN_ROLES.find((candidate) => candidate.id === '牧之');
    expect(builtIn).toBeDefined();
    const leadRole = parseAgentMd(builtIn!.agentMd, '牧之.md');
    expect(leadRole).not.toBeNull();
    expect(leadRole!.tools).toContain('Write');
    expect(leadRole!.tools).not.toContain('spawn_agent');

    const face = resolveRoleChatToolFace(
      brief,
      options.allowedToolNames,
      leadRole!.tools,
      leadRole!.id,
      false,
      options.turnExtraToolNames,
    );
    expect(face).toContain('spawn_agent');
    expect(face).toContain('Write');
    expect(mocks.launchAgentTeam).not.toHaveBeenCalled();
  });
});
