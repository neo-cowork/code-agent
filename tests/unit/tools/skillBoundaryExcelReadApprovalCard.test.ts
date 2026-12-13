// ============================================================================
// Skill allowed-tools 边界 × ExcelAutomate 读动作审批请求形态：
// explain 等只读 skill 触发边界升档时，仍然走 skill.allowed-tools-boundary 询问（不放松权限），
// 但审批请求按读文件归类（type: 'file_read'、file.project_read / file.external_read），
// 而写动作保持 file_write 边界。
// ============================================================================

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { PermissionRequestData } from '../../../src/host/tools/types';
import { BUILTIN_SKILLS } from '../../../src/host/services/skills/builtinSkillsData';
import { resetPolicyEnforcer } from '../../../src/host/security/policyEnforcer';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import type { SkillToolBoundary } from '../../../src/shared/contract/agentSkill';

vi.mock('../../../src/host/tools/dispatch/toolResolver', async () => {
  const { excelAutomateSchema } = await import('../../../src/host/tools/modules/excel/excelAutomate.schema');
  const excelDef = {
    name: excelAutomateSchema.name,
    description: excelAutomateSchema.description,
    inputSchema: excelAutomateSchema.inputSchema,
    requiresPermission: true,
    permissionLevel: excelAutomateSchema.permissionLevel,
    pathAuthority: excelAutomateSchema.pathAuthority,
  };
  const defs: Record<string, unknown> = {
    ExcelAutomate: excelDef,
  };
  const fakeResolver = {
    list: () => Object.keys(defs),
    getDefinition: (name: string) => defs[name],
    listDefinitions: () => Object.values(defs),
    has: (name: string) => name in defs,
    execute: vi.fn().mockResolvedValue({ success: true, output: 'ok' }),
  };
  return {
    getToolResolver: () => fakeResolver,
    resetToolResolver: () => {},
  };
});

vi.mock('../../../src/host/security', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/host/security')>();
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

vi.mock('../../../src/host/services', () => ({
  getToolCache: () => ({
    isCacheable: () => false,
    get: () => null,
    set: vi.fn(),
  }),
}));

vi.mock('../../../src/host/agent/confirmationGate', () => ({
  getConfirmationGate: () => ({
    buildPreview: () => null,
    assessRiskLevel: () => 'low',
  }),
}));

vi.mock('../../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

function explainSkillBoundary(): SkillToolBoundary {
  const explain = BUILTIN_SKILLS.find((skill) => skill.name === 'explain');
  if (!explain?.allowedTools) {
    throw new Error('Expected builtin explain skill with allowedTools');
  }
  return {
    skillName: explain.name,
    allowedTools: [...explain.allowedTools],
    source: explain.source,
  };
}

describe('skill.allowed-tools-boundary × ExcelAutomate read approval request', () => {
  let workspace: string;
  let outsideDir: string;
  let dataDir: string;
  let previousDataDir: string | undefined;
  let requests: PermissionRequestData[];

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-boundary-excel-ws-'));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-boundary-excel-out-'));
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-boundary-excel-data-'));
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
    await fs.rm(outsideDir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  });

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

  it.each(['list_sheets', 'read', 'get_range', 'validate_formulas'] as const)(
    'explain skill boundary still asks for ExcelAutomate %s inside workspace and emits file_read + file.project_read',
    async (action) => {
      const executor = makeExecutor();
      const workbook = path.join(workspace, '13-装修工程合同.xlsx');
      const result = await executor.execute(
        'ExcelAutomate',
        { action, file_path: workbook, ...(action === 'read' ? { format: 'table' } : {}) },
        { sessionId: `session-in-${action}`, skillToolBoundary: explainSkillBoundary() },
      );

      expect(result.success).toBe(true);
      expect(requests).toHaveLength(1);
      const req = requests[0]!;
      expect(req.tool).toBe('ExcelAutomate');
      expect(req.type).toBe('file_read');
      expect(req.forceConfirm).toBe(true);
      expect(req.boundary?.id).toBe('file.project_read');
      expect(req.details.action).toBe(action);
      expect(req.details.file_path).toBe(workbook);
      const rules = req.decisionTrace?.steps.map((step) => step.rule) ?? [];
      expect(rules).toContain('skill.allowed-tools-boundary');
    },
  );

  it('explain skill boundary emits file_read + file.external_read for a workbook outside workspace', async () => {
    const executor = makeExecutor();
    const workbook = path.join(outsideDir, '13-装修工程合同.xlsx');
    const result = await executor.execute(
      'ExcelAutomate',
      { action: 'list_sheets', file_path: workbook },
      { sessionId: 'session-outside-read', skillToolBoundary: explainSkillBoundary() },
    );

    expect(result.success).toBe(true);
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.type).toBe('file_read');
    expect(req.forceConfirm).toBe(true);
    expect(req.boundary?.id).toBe('file.external_read');
    const rules = req.decisionTrace?.steps.map((step) => step.rule) ?? [];
    expect(rules).toContain('skill.allowed-tools-boundary');
  });

  it.each([
    ['inside', 'list_sheets', 'file_read', 'file.project_read'],
    ['inside', 'read', 'file_read', 'file.project_read'],
    ['outside', 'list_sheets', 'file_read', 'file.external_read'],
    ['outside', 'read', 'file_read', 'file.external_read'],
    ['inside', 'edit', 'file_write', 'file.project_write'],
  ] as const)('explain asks once for a current attachment %s workspace (%s)', async (location, action, type, boundaryId) => {
    const name = '13-装修工程合同.xlsx';
    const workbook = path.join(location === 'inside' ? workspace : outsideDir, name);
    await fs.writeFile(workbook, '');
    const result = await makeExecutor().execute(
      'ExcelAutomate',
      { action, file_path: workbook, ...(action === 'read' ? { format: 'table' } : {}) },
      {
        sessionId: `session-attached-${location}-${action}`,
        skillToolBoundary: explainSkillBoundary(),
        currentAttachments: [{ type: 'file', name, path: workbook }],
      },
    );

    expect(result.success).toBe(true);
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.type).toBe(type);
    expect(req.boundary?.id).toBe(boundaryId);
    expect(req.details).toMatchObject({ action, file_path: workbook });
    if (type === 'file_read') {
      expect(req.forceConfirm).toBe(true);
      expect(req.decisionTrace?.steps.map((step) => step.rule)).toContain('skill.allowed-tools-boundary');
    }
  });

  it('ExcelAutomate write action keeps file_write and file.project_write under explain skill boundary', async () => {
    const executor = makeExecutor();
    const workbook = path.join(workspace, 'budget.xlsx');
    const result = await executor.execute(
      'ExcelAutomate',
      { action: 'edit', file_path: workbook },
      { sessionId: 'session-in-edit', skillToolBoundary: explainSkillBoundary() },
    );

    expect(result.success).toBe(true);
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.type).toBe('file_write');
    expect(req.boundary?.id).toBe('file.project_write');
  });
});
