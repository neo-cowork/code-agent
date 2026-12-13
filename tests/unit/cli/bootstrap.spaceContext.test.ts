import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');

const testState = vi.hoisted(() => {
  const savedWebMode = process.env.CODE_AGENT_WEB_MODE;
  const savedModelEngine = process.env.CODE_AGENT_MODEL_ENGINE;
  process.env.CODE_AGENT_WEB_MODE = '1';
  process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
  return {
    savedWebMode,
    savedModelEngine,
    userDataPath: '/tmp/cli-space-context-uninitialized',
    capturedRequests: [] as Array<Array<{ role: string; content: unknown }>>,
  };
});

vi.mock('../../../src/host/platform', () => ({
  app: {
    getPath: () => testState.userDataPath,
  },
  AppWindow: {
    getAllWindows: () => [],
  },
}));

vi.mock('../../../src/host/plugins/builtin/computerUse/installState', () => ({
  isComputerUseCapabilityInstalledSync: () => false,
}));

vi.mock('../../../src/host/services/core/envCapabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/envCapabilities')>();
  return {
    ...actual,
    probeEnvCapabilities: vi.fn(async () => {}),
  };
});

vi.mock('../../../src/host/tools/shell/shutdownReaper', () => ({
  reapChildProcesses: vi.fn(),
}));

import { buildCLIConfig, cleanup, createAgentLoop, initializeCLIServices } from '../../../src/cli/bootstrap';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { createRunContext } from '../../../src/host/runtime/runContext';
import { initDatabase } from '../../../src/host/services/core/databaseService';
import { getProjectService } from '../../../src/host/services/project/projectService';
import type { Message } from '../../../src/shared/contract';

function stringifyRequestMessages(messages: Array<{ role: string; content: unknown }>): string {
  return messages
    .map((msg) => (typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)))
    .join('\n');
}

describe('createAgentLoop collaboration Space context and English report brief assembly', () => {
  let tmpDir: string;
  let savedDataDir: string | undefined;
  let savedCliMode: string | undefined;
  let inferenceSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-space-context-test-'));
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    testState.userDataPath = dataDir;
    savedDataDir = process.env.CODE_AGENT_DATA_DIR;
    savedCliMode = process.env.CODE_AGENT_CLI_MODE;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    await initDatabase();
    await initializeCLIServices({ bare: true });
  });

  beforeEach(() => {
    testState.capturedRequests = [];
    inferenceSpy?.mockRestore();
    inferenceSpy = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(
      async (requestMessages) => {
        testState.capturedRequests.push(
          requestMessages as unknown as Array<{ role: string; content: unknown }>,
        );
        return {
          type: 'text',
          content: 'Saved report to weekly-sales-report.md.',
        };
      },
    );
  });

  afterAll(async () => {
    inferenceSpy?.mockRestore();
    await cleanup();
    const db = await initDatabase();
    db.close();
    if (savedDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = savedDataDir;
    if (savedCliMode === undefined) delete process.env.CODE_AGENT_CLI_MODE;
    else process.env.CODE_AGENT_CLI_MODE = savedCliMode;
    if (testState.savedWebMode === undefined) delete process.env.CODE_AGENT_WEB_MODE;
    else process.env.CODE_AGENT_WEB_MODE = testState.savedWebMode;
    if (testState.savedModelEngine === undefined) delete process.env.CODE_AGENT_MODEL_ENGINE;
    else process.env.CODE_AGENT_MODEL_ENGINE = testState.savedModelEngine;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('injects <collaboration_space_context> and Artifact Task Brief when RunContext carries a promoted Space workspaceScope', async () => {
    const spaceWorkspace = path.join(tmpDir, 'north-sales-space');
    fs.mkdirSync(spaceWorkspace, { recursive: true });

    const projectService = getProjectService();
    const space = await projectService.createSpace(
      {
        name: 'North region sales',
        description: 'Weekly status for the North region team; the regional lead reads every report.',
        workspacePath: spaceWorkspace,
        trustAcknowledged: true,
      },
      1_700_000_000_000,
    );
    const workspaceScope = projectService.getWorkspaceScope(space.id);
    expect(workspaceScope?.projectId).toBe(space.id);

    const sessionId = 'session-in-promoted-space';
    const baseConfig = buildCLIConfig({ project: spaceWorkspace });
    const db = await initDatabase();
    db.createSessionWithId(sessionId, {
      title: 'North region weekly report',
      modelConfig: {
        provider: baseConfig.modelConfig.provider,
        model: baseConfig.modelConfig.model,
      },
      workingDirectory: spaceWorkspace,
      projectId: space.id,
    });

    const prompt = "Summarize this week's sales numbers from the files in this folder into a short status report";
    const userMessage: Message = {
      id: 'msg-user-space-1',
      role: 'user',
      content: prompt,
      timestamp: Date.now(),
    };
    const runContext = createRunContext({
      sessionId,
      workspace: spaceWorkspace,
      workspaceScope,
    });

    const loop = createAgentLoop(
      {
        ...baseConfig,
        workingDirectory: runContext.cwd,
        projectId: space.id,
        enableHooks: false,
      },
      () => {},
      [userMessage],
      sessionId,
      undefined,
      undefined,
      runContext,
    );

    await loop.run(prompt);

    expect(testState.capturedRequests.length).toBe(1);
    const assembledPrompt = stringifyRequestMessages(testState.capturedRequests[0]);
    expect(assembledPrompt).toContain('<collaboration_space_context>');
    expect(assembledPrompt).toContain('space_name: North region sales');
    expect(assembledPrompt).toContain('Weekly status for the North region team; the regional lead reads every report.');
    expect(assembledPrompt).toContain('## Artifact Task Brief');
    expect(assembledPrompt).toContain('declare_deliverables');
  });

  it('omits <collaboration_space_context> when the session has no collaboration Space', async () => {
    const plainWorkspace = path.join(tmpDir, 'plain-folder');
    fs.mkdirSync(plainWorkspace, { recursive: true });

    const sessionId = 'session-without-space';
    const baseConfig = buildCLIConfig({ project: plainWorkspace });
    const db = await initDatabase();
    db.createSessionWithId(sessionId, {
      title: 'Plain folder report',
      modelConfig: {
        provider: baseConfig.modelConfig.provider,
        model: baseConfig.modelConfig.model,
      },
      workingDirectory: plainWorkspace,
    });

    const prompt = "Summarize this week's sales numbers from the files in this folder into a short status report";
    const userMessage: Message = {
      id: 'msg-user-plain-1',
      role: 'user',
      content: prompt,
      timestamp: Date.now(),
    };
    const runContext = createRunContext({
      sessionId,
      workspace: plainWorkspace,
    });

    const loop = createAgentLoop(
      {
        ...baseConfig,
        workingDirectory: runContext.cwd,
        projectId: null,
        enableHooks: false,
      },
      () => {},
      [userMessage],
      sessionId,
      undefined,
      undefined,
      runContext,
    );

    await loop.run(prompt);

    expect(testState.capturedRequests.length).toBe(1);
    const assembledPrompt = stringifyRequestMessages(testState.capturedRequests[0]);
    expect(assembledPrompt).not.toContain('<collaboration_space_context>');
    expect(assembledPrompt).toContain('## Artifact Task Brief');
  });
});
