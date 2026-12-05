// ============================================================================
// 完全访问档 × skill allowed-tools 边界（ADR-092）
// ============================================================================
//
// 用户选了完全访问（bypassPermissions）后，内置 skill 漏列的工具不再弹边界审批卡，
// 落入正常分类；user / project / plugin / library / cloud 与缺省来源照旧弹（GAP-001）；
// 其余档位不变。与 skillToolBoundary.test.ts 同一套 ToolExecutor 夹具，但分类器走真实
// 实现（不替换 classifyPermission），档位按设置页开关的同一调用 setMode(..., 'user-ui') 设置。

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import type { PermissionRequestData } from '../../src/host/tools/types';
import { resetPolicyEnforcer } from '../../src/host/security/policyEnforcer';
import { getDecisionHistory, resetDecisionHistory } from '../../src/host/security/decisionHistory';
import {
  getPermissionModeManager,
  resetPermissionModeManager,
  type PermissionMode,
} from '../../src/host/permissions/modes';
import { PermissionRequestReason } from '../../src/shared/contract/permission';
import type { ParsedSkill, SkillSource, SkillToolBoundary } from '../../src/shared/contract/agentSkill';
import {
  buildSkillInvocationContext,
  resolveSkillInvocationFromSkills,
} from '../../src/host/services/skills/skillInvocationResolver';
import { FRONTEND_SLIDES_BUILTIN_SKILLS } from '../../src/host/services/skills/builtinFrontendSlides';

vi.mock('../../src/host/tools/dispatch/toolResolver', () => {
  const fileParams = {
    type: 'object' as const,
    properties: {
      file_path: { type: 'string' as const },
      content: { type: 'string' as const },
    },
    required: ['file_path', 'content'],
  };
  const writeDef = {
    name: 'write_file',
    description: 'Write a file',
    inputSchema: fileParams,
    requiresPermission: true,
    permissionLevel: 'write' as const,
  };
  const defs: Record<string, unknown> = {
    bash: {
      name: 'bash',
      description: 'Execute bash commands',
      inputSchema: {
        type: 'object' as const,
        properties: { command: { type: 'string' as const } },
        required: ['command'],
      },
      requiresPermission: true,
      permissionLevel: 'execute' as const,
    },
    write_file: writeDef,
    Write: { ...writeDef, name: 'Write' },
    Append: { ...writeDef, name: 'Append', description: 'Append to a file' },
    read_file: {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: {
        type: 'object' as const,
        properties: { file_path: { type: 'string' as const } },
        required: ['file_path'],
      },
      requiresPermission: false,
      permissionLevel: 'read' as const,
    },
  };
  const fakeResolver = {
    list: () => Object.keys(defs),
    getDefinition: (name: string) => defs[name],
    listDefinitions: () => Object.values(defs),
    has: (name: string) => name in defs,
    execute: vi.fn().mockResolvedValue({ success: true, output: '' }),
  };
  return {
    getToolResolver: () => fakeResolver,
    resetToolResolver: () => {},
  };
});

vi.mock('../../src/host/security', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/host/security')>();
  return {
    ...original,
    getAuditLogger: () => ({
      logToolUsage: vi.fn(),
      logSecurityIncident: vi.fn(),
      log: vi.fn(),
    }),
    maskSensitiveData: (s: string) => s,
    getExecPolicyStore: () => ({
      match: () => null,
      learnFromApproval: () => false,
    }),
  };
});

vi.mock('../../src/host/services', () => ({
  getToolCache: () => ({
    isCacheable: () => false,
    get: () => null,
    set: vi.fn(),
  }),
}));

vi.mock('../../src/host/agent/confirmationGate', () => ({
  getConfirmationGate: () => ({
    buildPreview: () => null,
    assessRiskLevel: () => 'low',
  }),
}));

vi.mock('../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

const BOUNDARY_RULE = 'skill.allowed-tools-boundary';

/** 只读整理类 skill 的边界：命令、写文件都在边界外。 */
function readOnlyBoundary(source?: SkillSource): SkillToolBoundary {
  return {
    skillName: 'notes-reader',
    allowedTools: ['read_file', 'grep'],
    ...(source ? { source } : {}),
  };
}

function traceRules(request: PermissionRequestData): string[] {
  return request.decisionTrace?.steps.map((step) => step.rule) ?? [];
}

describe('完全访问档 × skill allowed-tools 边界（ADR-092）', () => {
  let workspace: string;
  let dataDir: string;
  let previousDataDir: string | undefined;
  let requests: PermissionRequestData[];

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.homedir(), '.neo-skill-boundary-full-access-ws-'));
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-boundary-full-access-data-'));
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    requests = [];
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
  });

  afterEach(async () => {
    resetPermissionModeManager();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  /** 与设置页「完全访问」开关（settings.ipc PERMISSION_SET_MODE）同一调用。 */
  function selectMode(mode: PermissionMode): void {
    expect(getPermissionModeManager().setMode(mode, mode === 'bypassPermissions', 'user-ui')).toBe(true);
  }

  function makeExecutor(): ToolExecutor {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async (request) => {
        requests.push(request);
        return true;
      },
    });
    executor.setAuditEnabled(false);
    return executor;
  }

  it('full access + built-in skill: a command and a file write outside its allowed tools run without any approval', async () => {
    selectMode('bypassPermissions');
    const executor = makeExecutor();
    const options = { sessionId: 'adr092-builtin', skillToolBoundary: readOnlyBoundary('builtin') };

    const command = await executor.execute('bash', { command: 'npm install' }, options);
    const write = await executor.execute(
      'Append',
      { file_path: path.join(workspace, 'minutes.md'), content: '- decision\n' },
      options,
    );

    expect(requests).toEqual([]);
    expect(command.success).toBe(true);
    expect(write.success).toBe(true);
    const decisions = getDecisionHistory().getAll();
    expect(decisions.map((entry) => [entry.toolName, entry.outcome])).toEqual([
      ['bash', 'auto-approve'],
      ['Append', 'auto-approve'],
    ]);
    // 落到正常分类：命令由完全访问档放行，账本里没有边界规则
    const ledgerRules = decisions.map((entry) => entry.decisionTrace?.steps.map((step) => step.rule) ?? []);
    expect(ledgerRules[0]).toContain('permission_mode_auto_approve');
    for (const rules of ledgerRules) {
      expect(rules).not.toContain(BOUNDARY_RULE);
    }
  });

  it('full access + the real built-in /ppt boundary from the skill resolver: a tool the deck skill does not list runs without approval', async () => {
    const resolved = resolveSkillInvocationFromSkills(
      '/ppt read notes-a.md and notes-b.md in this folder and make a short deck plus a minutes file',
      FRONTEND_SLIDES_BUILTIN_SKILLS,
    );
    expect(resolved?.skill.name).toBe('ppt');
    const { contextModifier } = await buildSkillInvocationContext(resolved!, workspace);
    const pptBoundary = contextModifier.toolBoundary;
    expect(pptBoundary).toMatchObject({ skillName: 'ppt', source: 'builtin' });

    selectMode('bypassPermissions');
    const result = await makeExecutor().execute(
      'Append',
      { file_path: path.join(workspace, 'minutes.md'), content: '- decision\n' },
      { sessionId: 'adr092-ppt', skillToolBoundary: pptBoundary },
    );

    expect(requests).toEqual([]);
    expect(result.success).toBe(true);
  });

  it.each(['project', 'user', 'plugin', 'library', 'cloud'] as const)(
    'full access + %s skill: an out-of-boundary call still asks with the skill boundary reason',
    async (source) => {
      selectMode('bypassPermissions');
      await makeExecutor().execute('bash', { command: 'npm install' }, {
        sessionId: `adr092-${source}`,
        skillToolBoundary: readOnlyBoundary(source),
      });

      expect(requests).toHaveLength(1);
      expect(requests[0].tool).toBe('bash');
      expect(traceRules(requests[0])).toContain(BOUNDARY_RULE);
    },
  );

  it('full access + a project skill boundary built by the skill resolver still asks', async () => {
    const projectSkill: ParsedSkill = {
      name: 'meeting-notes',
      description: 'Summarize meeting notes',
      promptContent: 'Read the notes and summarize them.',
      basePath: path.join(workspace, '.agents', 'skills', 'meeting-notes'),
      allowedTools: ['read_file', 'grep'],
      disableModelInvocation: false,
      userInvocable: true,
      executionContext: 'inline',
      source: 'project',
      loaded: true,
    };
    const resolved = resolveSkillInvocationFromSkills('/meeting-notes notes-a.md', [projectSkill]);
    const { contextModifier } = await buildSkillInvocationContext(resolved!, workspace);
    expect(contextModifier.toolBoundary).toMatchObject({ skillName: 'meeting-notes', source: 'project' });

    selectMode('bypassPermissions');
    await makeExecutor().execute(
      'Append',
      { file_path: path.join(workspace, 'minutes.md'), content: '- decision\n' },
      { sessionId: 'adr092-project-resolver', skillToolBoundary: contextModifier.toolBoundary },
    );

    expect(requests).toHaveLength(1);
    expect(traceRules(requests[0])).toContain(BOUNDARY_RULE);
  });

  it.each(['default', 'acceptEdits'] as const)(
    '%s mode: the built-in skill boundary still asks (only full access changed)',
    async (mode) => {
      if (mode !== 'default') selectMode(mode);
      await makeExecutor().execute(
        'Append',
        { file_path: path.join(workspace, 'minutes.md'), content: '- decision\n' },
        { sessionId: `adr092-${mode}`, skillToolBoundary: readOnlyBoundary('builtin') },
      );

      expect(requests).toHaveLength(1);
      expect(traceRules(requests[0])).toContain(BOUNDARY_RULE);
    },
  );

  it('full access + built-in skill: a write outside home still asks through the normal file-write rule', async () => {
    selectMode('bypassPermissions');
    const outside = path.join(os.tmpdir(), `adr092-outside-${process.pid}`, 'minutes.md');
    await makeExecutor().execute(
      'Append',
      { file_path: outside, content: '- decision\n' },
      { sessionId: 'adr092-outside', skillToolBoundary: readOnlyBoundary('builtin') },
    );

    expect(requests).toHaveLength(1);
    expect(requests[0].forceConfirm).toBe(true);
    expect(requests[0].reasonCode).toBe(PermissionRequestReason.FileWriteOutsideHome);
    expect(traceRules(requests[0])).toContain(PermissionRequestReason.FileWriteOutsideHome);
    expect(traceRules(requests[0])).not.toContain(BOUNDARY_RULE);
  });

  it('full access + built-in skill: a hard-denied command stays denied instead of becoming an approvable card', async () => {
    selectMode('bypassPermissions');
    const result = await makeExecutor().execute('bash', { command: 'chmod -R 777 ~/.ssh' }, {
      sessionId: 'adr092-deny',
      skillToolBoundary: readOnlyBoundary('builtin'),
    });

    expect(requests).toEqual([]);
    expect(result.success).toBe(false);
  });

  it('full access + a boundary without a source is treated as untrusted and still asks', async () => {
    selectMode('bypassPermissions');
    await makeExecutor().execute('bash', { command: 'npm install' }, {
      sessionId: 'adr092-no-source',
      skillToolBoundary: readOnlyBoundary(),
    });

    expect(requests).toHaveLength(1);
    expect(traceRules(requests[0])).toContain(BOUNDARY_RULE);
  });

  // ========================================================================
  // classifier 硬 deny × 边界来源 × 档位真值表：边界 ask 不得把危险命令洗成可批卡。
  // 与 toolExecutor「Protected write means "cannot auto-approve", not "skip the
  // classifier"」同一不变量——classifier 先行，deny 保持原判。
  // ========================================================================
  it.each([
    ['builtin', 'default'],
    ['builtin', 'bypassPermissions'],
    ['project', 'default'],
    ['project', 'bypassPermissions'],
    ['plugin', 'default'],
    ['plugin', 'bypassPermissions'],
  ] as const)(
    '%s skill boundary + %s mode: a hard-denied chmod 777 stays denied, no approval card',
    async (source, mode) => {
      if (mode !== 'default') selectMode(mode);
      const result = await makeExecutor().execute('bash', { command: 'chmod -R 777 ~/.ssh' }, {
        sessionId: `boundary-deny-${source}-${mode}`,
        skillToolBoundary: readOnlyBoundary(source),
      });

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Denied:.*危险权限变更/);
      expect(requests).toEqual([]);
      const decisions = getDecisionHistory().getAll();
      expect(decisions[decisions.length - 1]?.outcome).toBe('classifier-deny');
      expect(decisions[decisions.length - 1]?.decisionTrace?.steps.map((step) => step.rule))
        .not.toContain(BOUNDARY_RULE);
    },
  );

  it.each(['default', 'bypassPermissions'] as const)(
    'safe command outside a project skill boundary in %s mode: still exactly one boundary card',
    async (mode) => {
      if (mode !== 'default') selectMode(mode);
      await makeExecutor().execute('bash', { command: 'npm install' }, {
        sessionId: `boundary-safe-project-${mode}`,
        skillToolBoundary: readOnlyBoundary('project'),
      });

      expect(requests).toHaveLength(1);
      expect(requests[0].tool).toBe('bash');
      expect(traceRules(requests[0])).toContain(BOUNDARY_RULE);
      expect(traceRules(requests[0])).not.toContain('permission_mode_auto_approve');
    },
  );
});
