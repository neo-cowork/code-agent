import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';

const { originalHome, tmpDataDir, homeFixture, workspace, outsideHomeDir, grantedOutsideHomeDir } = await vi.hoisted(async () => {
  const nodeFs = await import('node:fs');
  const nodeOs = await import('node:os');
  const nodePath = await import('node:path');
  const prevHome = process.env.HOME;
  const mkTmp = (prefix: string) =>
    nodeFs.realpathSync(nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), prefix)));
  const homeRoot = mkTmp('neo-subagent-fa-home-');
  process.env.HOME = homeRoot;
  process.env.CODE_AGENT_HOME = homeRoot;
  const wsRoot = nodePath.join(homeRoot, 'workspace');
  const dataRoot = mkTmp('neo-subagent-fa-data-');
  nodeFs.mkdirSync(wsRoot, { recursive: true });
  nodeFs.writeFileSync(nodePath.join(dataRoot, 'settings.json'), '{"theme":"system"}\n');
  return {
    originalHome: prevHome,
    tmpDataDir: dataRoot,
    homeFixture: homeRoot,
    workspace: wsRoot,
    outsideHomeDir: mkTmp('neo-subagent-fa-outside-'),
    grantedOutsideHomeDir: mkTmp('neo-subagent-fa-granted-'),
  };
});

process.env.CODE_AGENT_DATA_DIR = tmpDataDir;
process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';

const harness = vi.hoisted(() => ({
  infos: [] as Array<{ message: string; meta: unknown }>,
  responses: [] as Array<Record<string, unknown>>,
  mailExecute: vi.fn(async () => ({ success: true, data: { sent: false } })),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const log = {
    info: (message: string, meta?: unknown) => {
      harness.infos.push({ message, meta });
    },
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return {
    createLogger: vi.fn(() => log),
    logger: log,
    LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 },
  };
});

vi.mock('../../../src/host/platform', () => ({
  app: { getVersion: () => '0.0.0-test', getPath: () => tmpDataDir },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/telemetry/telemetryCollector', () => ({
  getTelemetryCollector: () => ({ recordDetachedTurn: vi.fn() }),
}));

vi.mock('../../../src/host/services/auth', () => ({
  getAuthService: () => ({
    getCurrentUser: () => ({ id: 'admin-1', email: 'admin@example.test', isAdmin: true }),
    hasVerifiedSession: () => true,
    getSessionTrustState: () => 'verified',
    revalidateSession: async () => 'verified',
  }),
}));

vi.mock('../../../src/host/model/modelRouter', () => ({
  ModelRouter: class {
    inference = vi.fn(async () => {
      const next = harness.responses.shift();
      if (!next) throw new Error('Missing queued model response in test harness');
      return next;
    });
  },
  PROVIDER_REGISTRY: { test: { models: [{ id: 'test-model', supportsTool: true }] } },
}));

vi.mock('../../../src/host/model/adapters/aiSdkAdapter', () => ({
  aiSdkSupportsProvider: () => false,
  inferenceViaAiSdk: vi.fn(),
}));

// Prevent any real external mail delivery even if a permission gate regresses.
vi.mock('../../../src/host/connectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/host/connectors')>()),
  getConnectorRegistry: () => ({
    get: () => ({ execute: harness.mailExecute }),
  }),
}));

import { getBackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getSubagentExecutor } from '../../../src/host/agent/subagentExecutor';
import type { SubagentPermissionPort } from '../../../src/host/agent/subagentExecutorTypes';
import { getSubagentPipeline, resetSubagentPipeline } from '../../../src/host/agent/subagentPipeline';
import {
  getPermissionModeManager,
  resetPermissionModeManager,
  type PermissionMode,
} from '../../../src/host/permissions/modes';
import { withTaskOutputDirectory } from '../../../src/host/permissions/taskOutputDirectory';
import { createRunContext } from '../../../src/host/runtime/runContext';
import { resolveBackgroundWorkspaceAuthority } from '../../../src/host/runtime/workspaceAuthority';
import { resetPolicyEnforcer } from '../../../src/host/security/policyEnforcer';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSendModule } from '../../../src/host/tools/modules/connectors/mailSend';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { registerProtocolTool, unregisterProtocolTool } from '../../../src/host/tools/protocolToolRegistration';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';
import type { PermissionRequest as ApprovalCardRequest } from '../../../src/shared/contract';

const MODEL_CONFIG = { provider: 'test', model: 'test-model' } as const;

function toolUse(...calls: Array<{ name: string; arguments: Record<string, unknown> }>) {
  return {
    type: 'tool_use',
    toolCalls: calls.map((call, index) => ({ id: `tc-${index}-${call.name}`, ...call })),
    usage: { inputTokens: 8, outputTokens: 12 },
  };
}

function finalReply(content = 'minutes saved') {
  return {
    type: 'text',
    content,
    usage: { inputTokens: 6, outputTokens: 6 },
  };
}

async function writeMinimalPptx(targetPath: string, initialTitle: string): Promise<void> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${initialTitle}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  );
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  fs.writeFileSync(targetPath, buffer);
}

function isDecisionTrace(value: unknown): value is ApprovalCardRequest['decisionTrace'] {
  return typeof value === 'object' && value !== null && 'steps' in value && Array.isArray(value.steps);
}

function createRecordingApprovalResponder(decision: 'allow' | 'deny' = 'deny') {
  const recorded: ApprovalCardRequest[] = [];
  const island: OrchestratorPermissionIsland = new OrchestratorPermissionIsland({
    getSettings: () => ({ permissions: {} }) as never,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: (event) => {
      if (event.type !== 'permission_request') return;
      const card = event.data;
      recorded.push(card);
      island.handlePermissionResponse(card.id, decision);
    },
  });
  const subagentPermission: SubagentPermissionPort = {
    request: (request) => {
      const reasonCode = Object.values(PermissionRequestReason).find((code) => code === request.reasonCode);
      const decisionTrace = isDecisionTrace(request.decisionTrace) ? request.decisionTrace : undefined;
      return island.requestPermission({
        sessionId: request.sessionId,
        agentId: request.agentId,
        runId: request.runId,
        parentToolUseId: request.parentToolUseId,
        forceConfirm: request.forceConfirm,
        type: request.type,
        tool: request.tool,
        details: {
          ...(typeof request.details.path === 'string' ? { path: request.details.path } : {}),
          ...(typeof request.details.filePath === 'string' ? { filePath: request.details.filePath } : {}),
          ...(typeof request.details.command === 'string' ? { command: request.details.command } : {}),
          ...(typeof request.details.description === 'string' ? { description: request.details.description } : {}),
          ...(typeof request.details.url === 'string' ? { url: request.details.url } : {}),
          ...(typeof request.details.changes === 'string' ? { changes: request.details.changes } : {}),
        },
        reason: request.reason,
        ...(reasonCode ? { reasonCode } : {}),
        dangerLevel: request.dangerLevel,
        ...(decisionTrace ? { decisionTrace } : {}),
        ...(request.origin ? { origin: request.origin } : {}),
      });
    },
  };
  return { island, subagentPermission, recorded };
}

function createParentExecutor(
  island: OrchestratorPermissionIsland,
  options?: { restrictWritesToWorkspace?: boolean },
) {
  const workspaceScope = options?.restrictWritesToWorkspace
    ? resolveBackgroundWorkspaceAuthority({ workspace })
    : undefined;
  const executor = new ToolExecutor({
    workingDirectory: workspace,
    restrictWritesToWorkspace: options?.restrictWritesToWorkspace === true,
    ...(options?.restrictWritesToWorkspace && workspaceScope
      ? {
        runContext: createRunContext({
          runId: 'parent-run-boundary',
          sessionId: 'session-boundary',
          workspace,
          cwd: workspace,
          workspaceScope,
        }),
      }
      : {}),
    requestPermission: (request) => island.requestPermission(request),
  });
  executor.setAuditEnabled(false);
  return executor;
}

function setSessionMode(sessionId: string, mode: PermissionMode) {
  getPermissionModeManager().setSessionMode(sessionId, mode, mode === 'bypassPermissions');
}

describe('Full Access delegated ordinary home-directory writes (N-FIX-FULL-ACCESS-SUBAGENT-HOME-WRITE-PROMPT)', () => {
  let registeredMailSend = false;
  let symlinkOutsideDir: string;
  let symlinkProtectedFile: string;
  let protectedSymlinkName: string;
  let ordinaryTargetForProtectedSymlink: string;

  beforeAll(() => {
    getProtocolRegistry();
    if (!getProtocolRegistry().has(mailSendSchema.name)) {
      registerProtocolTool(mailSendSchema, async () => mailSendModule);
      registeredMailSend = true;
    }
    symlinkOutsideDir = path.join(homeFixture, 'outside-home-link');
    fs.symlinkSync(outsideHomeDir, symlinkOutsideDir, 'dir');

    symlinkProtectedFile = path.join(homeFixture, 'link-to-protected-settings');
    fs.symlinkSync(path.join(tmpDataDir, 'settings.json'), symlinkProtectedFile);

    ordinaryTargetForProtectedSymlink = path.join(homeFixture, 'gitconfig-backing.txt');
    fs.writeFileSync(ordinaryTargetForProtectedSymlink, 'initial-backing');
    protectedSymlinkName = path.join(workspace, '.gitconfig');
    fs.symlinkSync(ordinaryTargetForProtectedSymlink, protectedSymlinkName);
  });

  beforeEach(() => {
    process.env.CODE_AGENT_DATA_DIR = tmpDataDir;
    resetPermissionModeManager();
    resetSubagentPipeline();
    resetPolicyEnforcer();
    fs.rmSync(path.join(tmpDataDir, 'policy.toml'), { force: true });
    harness.infos.length = 0;
    harness.responses.length = 0;
    harness.mailExecute.mockClear();
  });

  afterEach(() => {
    resetPolicyEnforcer();
    fs.rmSync(path.join(tmpDataDir, 'policy.toml'), { force: true });
    vi.restoreAllMocks();
  });

  afterAll(() => {
    if (registeredMailSend) unregisterProtocolTool(mailSendSchema.name);
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    delete process.env.CODE_AGENT_HOME;
    delete process.env.CODE_AGENT_DATA_DIR;
    delete process.env.CODE_AGENT_MODEL_ENGINE;
    for (const dir of [tmpDataDir, homeFixture, outsideHomeDir, grantedOutsideHomeDir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes ordinary home-directory minutes directly through SubagentExecutor.execute with zero asks', async () => {
    const sessionId = 'session-direct-subagent-executor';
    setSessionMode(sessionId, 'bypassPermissions');
    const { subagentPermission, recorded } = createRecordingApprovalResponder('deny');
    const minutesPath = path.join(homeFixture, 'direct-minutes.md');
    const checkSpy = vi.spyOn(getSubagentPipeline(), 'checkToolExecution');

    harness.responses.push(
      toolUse({ name: 'Write', arguments: { file_path: minutesPath, content: '# Leadership Minutes\n- Owner: PM' } }),
      finalReply('Direct child finished'),
    );

    const result = await getSubagentExecutor().execute({
      prompt: `Save meeting minutes to ${minutesPath}`,
      config: {
        name: 'minutes-writer',
        systemPrompt: 'Write the requested meeting minutes.',
        availableTools: ['Write'],
        permissionPreset: 'development',
      },
      context: {
        sessionId,
        cwd: workspace,
        workspace,
        modelConfig: MODEL_CONFIG,
        resolver: getToolResolver(),
        permission: subagentPermission,
        events: { emit: () => undefined },
        abortSignal: new AbortController().signal,
      },
    });

    expect(result.success).toBe(true);
    expect(recorded).toEqual([]);
    expect(fs.existsSync(minutesPath)).toBe(true);
    expect(fs.readFileSync(minutesPath, 'utf8')).toBe('# Leadership Minutes\n- Owner: PM');
    expect(harness.infos.filter((entry) => entry.message === 'Approval request raised')).toEqual([]);
    expect(checkSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        toolName: 'Write',
        path: minutesPath,
        fullAccessOrdinaryWrite: true,
      }),
    );
  });

  it('covers synchronous spawn_agent, AgentSpawn, and Task foreground child writes outside workspace with zero asks', async () => {
    const sessionId = 'session-foreground-delegation';
    setSessionMode(sessionId, 'bypassPermissions');
    const { island, recorded } = createRecordingApprovalResponder('deny');
    const parentExecutor = createParentExecutor(island);

    const cases = [
      {
        entryTool: 'spawn_agent',
        target: path.join(homeFixture, 'fg-spawn-minutes.md'),
        args: {
          name: 'fg-minutes-helper',
          task: 'Write foreground meeting minutes',
          customPrompt: 'Save minutes.',
          customTools: ['Write'],
        },
      },
      {
        entryTool: 'AgentSpawn',
        target: path.join(homeFixture, 'fg-agentspawn-minutes.md'),
        args: {
          name: 'fg-alias-helper',
          task: 'Write foreground alias minutes',
          customPrompt: 'Save minutes.',
          customTools: ['write_file'],
        },
      },
      {
        entryTool: 'Task',
        target: path.join(homeFixture, 'fg-task-minutes.md'),
        args: {
          subagent_type: 'coder',
          description: 'Save minutes',
          prompt: 'Write the task meeting minutes',
        },
      },
    ] as const;

    for (const item of cases) {
      harness.responses.push(
        toolUse({ name: 'Write', arguments: { file_path: item.target, content: `Minutes via ${item.entryTool}` } }),
        finalReply('Saved'),
      );
      const outcome = await parentExecutor.execute(item.entryTool, item.args, {
        sessionId,
        modelConfig: MODEL_CONFIG,
        abortSignal: new AbortController().signal,
        emitEvent: () => undefined,
      });
      expect(outcome.success).toBe(true);
      expect(recorded).toEqual([]);
      expect(fs.existsSync(item.target)).toBe(true);
      expect(fs.readFileSync(item.target, 'utf8')).toBe(`Minutes via ${item.entryTool}`);
    }
    expect(harness.infos.filter((entry) => entry.message === 'Approval request raised')).toEqual([]);
  });

  it('drives detached runBackgroundSubagent and the local file-writer/alias matrix outside CWD with zero asks', async () => {
    const sessionId = 'session-background-writer-matrix';
    setSessionMode(sessionId, 'bypassPermissions');
    const { island, recorded } = createRecordingApprovalResponder('deny');
    const parentExecutor = createParentExecutor(island);
    const checkSpy = vi.spyOn(getSubagentPipeline(), 'checkToolExecution');

    const minutesPath = path.join(homeFixture, 'bg-matrix-minutes.md');
    const xlsxPath = path.join(homeFixture, 'bg-action-owners.xlsx');
    const docxPath = path.join(homeFixture, 'bg-summary.docx');
    const pptxPath = path.join(homeFixture, 'bg-deck.pptx');
    await writeMinimalPptx(pptxPath, 'Draft Title');

    harness.responses.push(
      toolUse(
        { name: 'Write', arguments: { file_path: minutesPath, content: '# Weekly Decisions\n- Ship v1\n' } },
        { name: 'Append', arguments: { file_path: minutesPath, content: '- Action Owner: Lee\n', final: true } },
        { name: 'Read', arguments: { file_path: minutesPath } },
      ),
      toolUse(
        {
          name: 'Edit',
          arguments: {
            file_path: minutesPath,
            edits: [{ old_text: 'Action Owner: Lee', new_text: 'Action Owner: Morgan' }],
          },
        },
        {
          name: 'excel_generate',
          arguments: {
            title: 'Owners',
            output_path: xlsxPath,
            path: xlsxPath,
            sheet_name: 'Actions',
            data: 'Item,Owner\nDeck,Morgan',
          },
        },
        {
          name: 'docx_generate',
          arguments: {
            title: 'Minutes Brief',
            output_path: docxPath,
            path: docxPath,
            content: '# Decisions\n\nApproved Q4 roadmap.',
          },
        },
      ),
      toolUse(
        {
          name: 'ExcelAutomate',
          arguments: {
            action: 'edit',
            file_path: xlsxPath,
            operations: [{ action: 'set_cell', sheet: 'Actions', cell: 'B2', value: 'Jordan' }],
          },
        },
        {
          name: 'DocEdit',
          arguments: {
            file_path: xlsxPath,
            operations: [{ action: 'set_cell', sheet: 'Actions', cell: 'A2', value: 'Leadership Deck' }],
          },
        },
        {
          name: 'ppt_edit',
          arguments: {
            file_path: pptxPath,
            action: 'replace_title',
            slide_index: 0,
            title: 'Leadership Review',
          },
        },
      ),
      finalReply('All background artifacts written'),
    );

    const launched = await parentExecutor.execute(
      'spawn_agent',
      {
        name: 'bg-minutes-assistant',
        task: 'Save decisions, owners.xlsx tracker, summary.docx, and slide title update',
        customPrompt: 'Use the provided local file tools.',
        // Declare legacy snake_case aliases for Write/Append/Edit alongside the other local file writers.
        customTools: [
          'write_file',
          'append_file',
          'edit_file',
          'read_file',
          'excel_generate',
          'docx_generate',
          'ExcelAutomate',
          'DocEdit',
          'ppt_edit',
        ],
        run_in_background: true,
      },
      {
        sessionId,
        modelConfig: MODEL_CONFIG,
        abortSignal: new AbortController().signal,
        emitEvent: () => undefined,
      },
    );

    expect(launched.success).toBe(true);
    const agentId = (launched.metadata as { agentId?: string } | undefined)?.agentId;
    expect(agentId).toMatch(/^subagent-bg-/);
    if (!agentId) throw new Error('Expected background agentId');

    const bgOutcome = await getBackgroundSubagentRegistry().await(agentId);
    expect(bgOutcome).toMatchObject({ success: true });

    expect(fs.readFileSync(minutesPath, 'utf8')).toBe('# Weekly Decisions\n- Ship v1\n- Action Owner: Morgan\n');
    expect(fs.existsSync(xlsxPath)).toBe(true);
    expect(fs.statSync(xlsxPath).size).toBeGreaterThan(0);
    expect(fs.existsSync(docxPath)).toBe(true);
    expect(fs.statSync(docxPath).size).toBeGreaterThan(0);

    const updatedZip = await JSZip.loadAsync(fs.readFileSync(pptxPath));
    const slideEntry = updatedZip.file('ppt/slides/slide1.xml');
    if (!slideEntry) throw new Error('Expected slide1.xml in pptx');
    const slideXml = await slideEntry.async('string');
    expect(slideXml).toContain('Leadership Review');

    for (const expectedWriter of ['Write', 'Append', 'Edit', 'excel_generate', 'docx_generate', 'ExcelAutomate', 'DocEdit', 'ppt_edit']) {
      expect(checkSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          toolName: expectedWriter,
          path: expect.stringContaining(homeFixture),
          fullAccessOrdinaryWrite: true,
        }),
      );
    }
    expect(recorded).toEqual([]);
    expect(harness.infos.filter((entry) => entry.message === 'Approval request raised')).toEqual([]);
  });

  it('retains approval in default mode and for narrowed children without writing before approval', async () => {
    // 1. Default mode session
    const defaultSession = 'session-negative-default';
    setSessionMode(defaultSession, 'default');
    const defaultResponder = createRecordingApprovalResponder('deny');
    const defaultExecutor = createParentExecutor(defaultResponder.island);
    const defaultTarget = path.join(homeFixture, 'neg-default-minutes.md');

    harness.responses.push(
      toolUse({ name: 'Write', arguments: { file_path: defaultTarget, content: 'should not write' } }),
      finalReply('blocked'),
    );
    await defaultExecutor.execute(
      'spawn_agent',
      { name: 'default-child', task: 'write minutes', customPrompt: 'write', customTools: ['Write'] },
      { sessionId: defaultSession, modelConfig: MODEL_CONFIG, abortSignal: new AbortController().signal, emitEvent: () => undefined },
    );

    expect(defaultResponder.recorded).toHaveLength(1);
    expect(defaultResponder.recorded[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.FileWriteOutsideWorkspace,
    });
    expect(fs.existsSync(defaultTarget)).toBe(false);

    // 2. Narrowed child (parent session in Full Access, child ceiling narrowed via parentContext mode)
    const narrowedSession = 'session-negative-narrowed';
    setSessionMode(narrowedSession, 'bypassPermissions');
    const narrowedResponder = createRecordingApprovalResponder('deny');
    const narrowedTarget = path.join(homeFixture, 'neg-narrowed-minutes.md');

    harness.responses.push(
      toolUse({ name: 'Write', arguments: { file_path: narrowedTarget, content: 'should not write' } }),
      finalReply('blocked'),
    );
    await getSubagentExecutor().execute({
      prompt: `Write minutes to ${narrowedTarget}`,
      config: {
        name: 'narrowed-child',
        systemPrompt: 'Write minutes.',
        availableTools: ['Write'],
        permissionPreset: 'development',
      },
      context: {
        sessionId: narrowedSession,
        cwd: workspace,
        workspace,
        modelConfig: MODEL_CONFIG,
        resolver: getToolResolver(),
        parentContext: {
          rules: [],
          memory: [],
          availableTools: ['Write'],
          permissionMode: 'default',
          deny: [],
          ask: [],
          allow: [],
          hooks: [],
          skills: [],
          mcpConnections: [],
        },
        permission: narrowedResponder.subagentPermission,
        events: { emit: () => undefined },
        abortSignal: new AbortController().signal,
      },
    });

    expect(narrowedResponder.recorded).toHaveLength(1);
    expect(narrowedResponder.recorded[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.FileWriteOutsideWorkspace,
    });
    expect(fs.existsSync(narrowedTarget)).toBe(false);
  });

  it('retains confirmation for protected paths, out-of-home targets, symlinks to retained targets, multi-target escapes, external sends, and explicit tools.always_confirm', async () => {
    const sessionId = 'session-negative-full-access-controls';
    setSessionMode(sessionId, 'bypassPermissions');
    const { island, recorded } = createRecordingApprovalResponder('deny');
    const parentExecutor = createParentExecutor(island);

    const runChildCall = async (tool: string, args: Record<string, unknown>) => {
      recorded.length = 0;
      harness.responses.push(toolUse({ name: tool, arguments: args }), finalReply('handled'));
      await parentExecutor.execute(
        'spawn_agent',
        { name: `neg-${tool}`, task: `invoke ${tool}`, customPrompt: 'run tool', customTools: [tool] },
        { sessionId, modelConfig: MODEL_CONFIG, abortSignal: new AbortController().signal, emitEvent: () => undefined },
      );
      return [...recorded];
    };

    // 1. Isolated protected target (isolated CODE_AGENT_DATA_DIR/settings.json inside homeFixture, outside workspace)
    const protectedSettingsPath = path.join(tmpDataDir, 'settings.json');
    const originalProtectedSettings = fs.readFileSync(protectedSettingsPath, 'utf8');
    const protectedAsks = await runChildCall('Write', { file_path: protectedSettingsPath, content: '{"tampered":true}\n' });
    expect(protectedAsks).toHaveLength(1);
    expect(protectedAsks[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.ProtectedSettingsWrite,
    });
    expect(fs.readFileSync(protectedSettingsPath, 'utf8')).toBe(originalProtectedSettings);

    // 2. Unauthorized out-of-home target
    const outsideTarget = path.join(outsideHomeDir, 'unauthorized-minutes.md');
    const outsideAsks = await runChildCall('Write', { file_path: outsideTarget, content: 'outside home' });
    expect(outsideAsks).toHaveLength(1);
    expect(outsideAsks[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.FileWriteOutsideHome,
    });
    expect(fs.existsSync(outsideTarget)).toBe(false);

    // 3a. Symlink inside home resolving outside home
    const symlinkOutsideTarget = path.join(symlinkOutsideDir, 'escaped-minutes.md');
    const symlinkOutsideAsks = await runChildCall('Write', { file_path: symlinkOutsideTarget, content: 'escaped' });
    expect(symlinkOutsideAsks).toHaveLength(1);
    expect(symlinkOutsideAsks[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.FileWriteOutsideHome,
    });
    expect(fs.existsSync(path.join(outsideHomeDir, 'escaped-minutes.md'))).toBe(false);

    // 3b. Symlink inside home resolving to protected settings.json, and protected symlink name (.gitconfig)
    const symlinkProtectedAsks = await runChildCall('Write', { file_path: symlinkProtectedFile, content: 'tampered' });
    expect(symlinkProtectedAsks).toHaveLength(1);
    expect(symlinkProtectedAsks[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.ProtectedSettingsWrite,
    });
    expect(fs.readFileSync(protectedSettingsPath, 'utf8')).toBe(originalProtectedSettings);

    const protectedNameAsks = await runChildCall('Write', { file_path: protectedSymlinkName, content: 'replace-link' });
    expect(protectedNameAsks).toHaveLength(1);
    expect(protectedNameAsks[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.ProtectedSettingsWrite,
    });
    expect(fs.readFileSync(ordinaryTargetForProtectedSymlink, 'utf8')).toBe('initial-backing');

    // 4. Multi-target call where one destination is inside home and one is outside home
    const multiInHome = path.join(homeFixture, 'split-part-1.pdf');
    const multiOutHome = path.join(outsideHomeDir, 'split-part-2.pdf');
    const multiTargetAsks = await runChildCall('PdfAutomate', {
      action: 'split',
      input_path: path.join(homeFixture, 'source.pdf'),
      file_path: multiInHome,
      ranges: [
        { start: 0, end: 1, output: multiInHome },
        { start: 1, end: 2, output: multiOutHome },
      ],
    });
    expect(multiTargetAsks).toHaveLength(1);
    expect(multiTargetAsks[0]).toMatchObject({
      tool: 'PdfAutomate',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.FileWriteOutsideHome,
    });
    expect(fs.existsSync(multiInHome)).toBe(false);
    expect(fs.existsSync(multiOutHome)).toBe(false);

    // 5. External send (mail_send) — prevented from real external delivery
    const mailAsks = await runChildCall('mail_send', {
      to: ['leadership@example.test'],
      subject: 'Weekly Minutes',
      body: 'Action owners summary',
    });
    expect(mailAsks).toHaveLength(1);
    expect(mailAsks[0]).toMatchObject({
      tool: 'mail_send',
      forceConfirm: true,
      reasonCode: PermissionRequestReason.OutboundSend,
    });
    expect(harness.mailExecute).not.toHaveBeenCalled();

    // 6. Explicit tools.always_confirm rule on otherwise eligible in-home minutes
    const alwaysConfirmSession = 'session-negative-always-confirm';
    setSessionMode(alwaysConfirmSession, 'bypassPermissions');
    fs.writeFileSync(
      path.join(tmpDataDir, 'policy.toml'),
      '[filesystem]\nwritable_paths = ["./**", "~/**"]\n\n[tools]\nalways_confirm = ["Write"]\n',
    );
    resetPolicyEnforcer();
    const policyMinutes = path.join(homeFixture, 'always-confirm-minutes.md');
    recorded.length = 0;
    harness.responses.push(
      toolUse({ name: 'Write', arguments: { file_path: policyMinutes, content: 'needs explicit confirm' } }),
      finalReply('handled'),
    );
    await parentExecutor.execute(
      'spawn_agent',
      { name: 'neg-always-confirm', task: 'invoke Write', customPrompt: 'run tool', customTools: ['Write'] },
      { sessionId: alwaysConfirmSession, modelConfig: MODEL_CONFIG, abortSignal: new AbortController().signal, emitEvent: () => undefined },
    );
    const policyAsks = [...recorded];
    expect(policyAsks).toHaveLength(1);
    expect(policyAsks[0]).toMatchObject({
      tool: 'Write',
      forceConfirm: true,
    });
    expect(policyAsks[0].decisionTrace?.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ layer: 'policy_enforcer', rule: 'tools.always_confirm', result: 'ask' }),
      ]),
    );
    expect(fs.existsSync(policyMinutes)).toBe(false);
  });

  it('preserves policy denials, workspace write boundaries, and legitimate task-output grants', async () => {
    const sessionId = 'session-grants-and-boundaries';
    setSessionMode(sessionId, 'bypassPermissions');
    const { island, recorded } = createRecordingApprovalResponder('deny');

    // 1. Policy rule denial (tools.disabled) blocks without asking or writing
    fs.writeFileSync(
      path.join(tmpDataDir, 'policy.toml'),
      '[filesystem]\nwritable_paths = ["./**", "~/**"]\n\n[tools]\ndisabled = ["Write"]\n',
    );
    resetPolicyEnforcer();
    const deniedTarget = path.join(homeFixture, 'policy-denied-minutes.md');
    const standardExecutor = createParentExecutor(island);
    harness.responses.push(
      toolUse({ name: 'Write', arguments: { file_path: deniedTarget, content: 'blocked' } }),
      finalReply('denied'),
    );
    await standardExecutor.execute(
      'spawn_agent',
      { name: 'denied-child', task: 'write denied minutes', customPrompt: 'write', customTools: ['Write'] },
      { sessionId, modelConfig: MODEL_CONFIG, abortSignal: new AbortController().signal, emitEvent: () => undefined },
    );
    expect(recorded).toEqual([]);
    expect(fs.existsSync(deniedTarget)).toBe(false);
    fs.rmSync(path.join(tmpDataDir, 'policy.toml'), { force: true });
    resetPolicyEnforcer();

    // 2. Workspace write-boundary restriction (restrictWritesToWorkspace=true) still confines child writes
    const boundedExecutor = createParentExecutor(island, { restrictWritesToWorkspace: true });
    const boundedOutsideTarget = path.join(homeFixture, 'boundary-blocked-minutes.md');
    harness.responses.push(
      toolUse({ name: 'Write', arguments: { file_path: boundedOutsideTarget, content: 'confined' } }),
      finalReply('confined'),
    );
    await boundedExecutor.execute(
      'spawn_agent',
      { name: 'bounded-child', task: 'write outside workspace', customPrompt: 'write', customTools: ['Write'] },
      { sessionId: 'session-boundary', modelConfig: MODEL_CONFIG, abortSignal: new AbortController().signal, emitEvent: () => undefined },
    );
    expect(fs.existsSync(boundedOutsideTarget)).toBe(false);

    // 3. Legitimate preexisting task-output grant outside home continues to release only the granted folder
    const realGrantedDir = fs.realpathSync(grantedOutsideHomeDir);
    const grantedFile = path.join(realGrantedDir, 'granted-minutes.md');
    await withTaskOutputDirectory(
      { sessionId, internal: false, userText: `输出目录：${realGrantedDir}` },
      async () => {
        harness.responses.push(
          toolUse({ name: 'Write', arguments: { file_path: grantedFile, content: '# Granted Output' } }),
          finalReply('granted done'),
        );
        const grantedOutcome = await standardExecutor.execute(
          'spawn_agent',
          { name: 'granted-child', task: 'write granted output', customPrompt: 'write', customTools: ['Write'] },
          { sessionId, modelConfig: MODEL_CONFIG, abortSignal: new AbortController().signal, emitEvent: () => undefined },
        );
        expect(grantedOutcome.success).toBe(true);
      },
    );
    expect(fs.readFileSync(grantedFile, 'utf8')).toBe('# Granted Output');
    expect(recorded).toEqual([]);
  });
});
