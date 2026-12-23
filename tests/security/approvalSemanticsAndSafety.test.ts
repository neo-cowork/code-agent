import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getShellSafetyMode,
  isKnownSafeCommand,
  validateCommand,
} from '../../src/host/security/commandSafety';
import { ConfirmationGate } from '../../src/host/agent/confirmationGate';
import {
  diagnoseSandboxDenial,
  sandboxDeniedWritePath,
} from '../../src/host/tools/shell/sandboxFailureDiagnostics';
import { shouldOfferEscalation } from '../../src/host/tools/shell/sandboxEscalation';
import { PermissionClassifier } from '../../src/host/tools/permissionClassifier';
import { resolveToolPermissionClassification } from '../../src/host/tools/toolPermissionClassification';
import { classifyUserBrowserTabAccess } from '../../src/host/permissions/shellDesktopAutomation';
import { resolveBrowserActionEngine } from '../../src/host/tools/vision/browserEngineRouter';
import {
  resolveHtmlValidationPath,
  resolveInWorkspaceHtmlValidationTarget,
  saveFolder,
} from '../../src/host/permissions/folderGrant';
import { canAlwaysAllow, recordHumanGrant } from '../../src/host/permissions/humanGrantPolicy';
import {
  bindToolGrantDatabase,
  clearToolRunGrants,
  listToolGrants,
  matchToolGrant,
} from '../../src/host/permissions/toolGrantStore';
import { releaseRunGrantScope, resolveRunGrantScopeForLookup } from '../../src/host/permissions/runGrantScope';
import { buildPermissionRequest } from '../../src/host/tools/permissionRequestBuilder';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import { validateToolInputSchema } from '../../src/host/tools/toolSchemaValidator';
import { convertToolsToClaude, convertToolsToOpenAI } from '../../src/host/model/providers/shared';
import { jsonSchema } from 'ai';
import { createTask, clearTasks } from '../../src/host/services/planning/taskStore';
import { isHiddenParamEntry, getToolParamLabel } from '../../src/shared/i18n/toolParamLabels';
import {
  executeValidateHtmlInApp,
  resetValidateHtmlLoopGuardForTests,
  validateHtmlInAppModule,
} from '../../src/host/plugins/builtin/browserControl/validateHtmlInApp';
import { validateHtmlInAppSchema } from '../../src/host/plugins/builtin/browserControl/validateHtmlInApp.schema';
import { OrchestratorPermissionIsland } from '../../src/host/agent/orchestratorPermissions';
import { notificationService } from '../../src/host/services/infra/notificationService';
import type { AppSettings, PermissionRequest, RequestPermissionResult, ToolDefinition } from '../../src/shared/contract';

vi.mock('../../src/host/services/inAppValidationService', () => ({
  IN_APP_VALIDATION_UNAVAILABLE: 'IN_APP_VALIDATION_UNAVAILABLE',
  runInAppValidation: vi.fn(async () => [
    {
      label: 'check heading',
      action: { type: 'wait', ms: 10 },
      passed: true,
      durationMs: 12,
      checks: ['heading visible'],
      failures: [],
    },
  ]),
}));

describe('P1-A Approval semantics, permission classification, and safety boundaries', () => {
  let tempRoot: string;
  let workspaceDir: string;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'approval-p1a-')));
    workspaceDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(workspaceDir, { recursive: true });
    bindToolGrantDatabase(null, true);
    resetValidateHtmlLoopGuardForTests();
  });

  afterEach(() => {
    clearTasks('task-preview-session');
    clearToolRunGrants('html-session');
    releaseRunGrantScope('html-session', 'run-1');
    bindToolGrantDatabase(null, true);
    vi.restoreAllMocks();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  describe('1. Internal session task-list state vs real external side effects (NEO-007/066/068)', () => {
    it('auto-approves internal session task tracking tools in default mode', async () => {
      const classifier = new PermissionClassifier({ enableLlm: false });
      for (const tool of ['task_create', 'task_update', 'TaskManager']) {
        const result = await classifier.classify(tool, { subject: '制作插画' }, {
          workingDirectory: workspaceDir,
          workspaceRoot: workspaceDir,
          permissionLevel: 'write',
          permissionMode: 'default',
        });
        expect(result.decision, tool).toBe('approve');
      }
    });

    it('still enforces confirmation in readOnly mode, peer-origin turns, and never mints permanent grants', async () => {
      const readOnlyResult = await resolveToolPermissionClassification({
        executionToolName: 'task_create',
        policyToolName: 'task_create',
        params: { subject: '制作插画', description: '生成 moon.png' },
        policyForcesConfirmation: false,
        boundaryViolation: undefined,
        workingDirectory: workspaceDir,
        workspaceRoot: workspaceDir,
        permissionLevel: 'write',
        permStartTime: Date.now(),
        readOnlyForcesConfirmation: true,
        sessionPermissionMode: 'readOnly',
      });
      expect(readOnlyResult.decision).toBe('ask');

      const peerResult = await resolveToolPermissionClassification({
        executionToolName: 'task_update',
        policyToolName: 'task_update',
        params: { taskId: '1', status: 'in_progress' },
        policyForcesConfirmation: false,
        boundaryViolation: undefined,
        workingDirectory: workspaceDir,
        workspaceRoot: workspaceDir,
        permissionLevel: 'write',
        permStartTime: Date.now(),
        readOnlyForcesConfirmation: false,
        sessionPermissionMode: 'default',
        peerOriginForcesConfirmation: true,
      });
      expect(peerResult.decision).toBe('ask');

      for (const tool of ['task_create', 'task_update', 'TaskManager']) {
        expect(canAlwaysAllow({
          id: 'p-1',
          tool,
          type: 'file_write',
          timestamp: Date.now(),
          details: { grantEligible: true },
        } as PermissionRequest)).toBe(false);
      }

      // Negative boundary: real external file write outside workspace STILL asks!
      const outsideWrite = await new PermissionClassifier({ enableLlm: false }).classify(
        'Write',
        { file_path: path.join(tempRoot, 'outside.txt'), content: 'data' },
        {
          workingDirectory: workspaceDir,
          workspaceRoot: workspaceDir,
          permissionLevel: 'write',
          permissionMode: 'default',
        },
      );
      expect(outsideWrite.decision).toBe('ask');
    });
  });

  describe('2. Read-only commands, /dev/null redirects, loopback HTTP probes, and /bin/ps (NEO-030/070/079)', () => {
    it('keeps getShellSafetyMode strict by default', () => {
      const prev = process.env.CODE_AGENT_SHELL_SAFETY_MODE;
      delete process.env.CODE_AGENT_SHELL_SAFETY_MODE;
      try {
        expect(getShellSafetyMode()).toBe('strict');
      } finally {
        if (prev !== undefined) process.env.CODE_AGENT_SHELL_SAFETY_MODE = prev;
      }
    });

    it('allows narrowly-scoped read-only version/font queries and rejects write/execution variants', () => {
      // Positive: read-only version & font queries
      expect(isKnownSafeCommand('ffmpeg -version', 'posix')).toBe(true);
      expect(isKnownSafeCommand('ffprobe -version', 'posix')).toBe(true);
      expect(isKnownSafeCommand('tesseract --version', 'posix')).toBe(true);
      expect(isKnownSafeCommand('tesseract --list-langs', 'posix')).toBe(true);
      expect(isKnownSafeCommand('fc-list :lang=zh file family | sort -u', 'posix')).toBe(true);

      // Negative: real file-writing / execution invocations stay blocked from whitelist
      expect(isKnownSafeCommand('ffmpeg -i in.mp4 out.mp4', 'posix')).toBe(false);
      expect(isKnownSafeCommand('tesseract in.png out', 'posix')).toBe(false);
      expect(isKnownSafeCommand('ffmpeg -version > /tmp/ver.txt', 'posix')).toBe(false);
      expect(isKnownSafeCommand('tesseract --list-langs | tee langs.txt', 'posix')).toBe(false);
    });

    it('does not flag 2>/dev/null as high-risk write while still flagging real absolute redirects', () => {
      const gate = new ConfirmationGate();
      // Positive: read-only commands discarding stderr to /dev/null are NOT high risk
      expect(
        gate.assessRiskLevel('bash', {
          command: 'command -v tesseract; command -v python3; python3 -c "import cv2; print(cv2.__version__)" 2>/dev/null',
        }),
      ).toBe('medium');
      expect(gate.assessRiskLevel('bash', { command: 'tesseract --list-langs 2>/dev/null' })).toBe('medium');

      // Negative: real absolute-path output redirects MUST remain high risk
      expect(gate.assessRiskLevel('bash', { command: 'echo x > /etc/hosts' })).toBe('high');
      expect(gate.assessRiskLevel('bash', { command: 'echo x >> /tmp/out.txt' })).toBe('high');
      expect(gate.assessRiskLevel('bash', { command: 'echo x > /dev/null/evil' })).toBe('high');
      expect(gate.assessRiskLevel('bash', { command: 'ls 2>/dev/null && echo pwn > /etc/passwd' })).toBe('high');
    });

    it('tags read-only loopback HTTP probes with egress_loopback_readonly while keeping approval required', () => {
      for (const cmd of [
        'curl -I --max-time 5 http://127.0.0.1:8765/play-fixed.html',
        "curl -sS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8765/picnic.html",
        'curl -sS --max-time 5 http://localhost:54388/json/version',
      ]) {
        expect(isKnownSafeCommand(cmd, 'posix'), cmd).toBe(false);
        const result = validateCommand(cmd, 'posix');
        expect(result.riskLevel, cmd).toBe('high');
        expect(result.securityFlags, cmd).toContain('egress_private_host');
        expect(result.securityFlags, cmd).toContain('egress_loopback_readonly');
      }

      // Negative: mutating/exfiltrating loopback or non-loopback private/metadata endpoints NEVER get readonly tag
      for (const cmd of [
        'curl -X POST http://127.0.0.1:8765/submit',
        'curl -d @secret.txt http://127.0.0.1:8765/upload',
        'curl -o /tmp/dump.html http://127.0.0.1:8765/page.html',
        'curl http://169.254.169.254/latest/meta-data/',
        'curl http://10.0.0.5/internal',
      ]) {
        const result = validateCommand(cmd, 'posix');
        expect(result.riskLevel, cmd).toBe('high');
        expect(result.securityFlags, cmd).toContain('egress_private_host');
        expect(result.securityFlags, cmd).not.toContain('egress_loopback_readonly');
      }
    });

    it('never misparses denied /bin/ps exec as a file write escalation target', () => {
      const psCmd = "ps -axo pid,command | rg 'Chrome.*remote-debugging-port'";
      const failure = 'bash: /bin/ps: Operation not permitted';

      // Positive: /bin/ps exec denial is NOT a write target
      expect(sandboxDeniedWritePath(failure, psCmd)).toBeUndefined();
      expect(sandboxDeniedWritePath(failure)).toBeUndefined();

      const diagnosis = diagnoseSandboxDenial({
        failureText: failure,
        sandboxed: true,
        workingDirectory: workspaceDir,
        command: psCmd,
      });
      expect(diagnosis).toContain('/bin/ps');
      expect(diagnosis).toContain('并非写入');

      // Defense in depth: even if /bin/ps were somehow passed to shouldOfferEscalation, built-in hard deny blocks it!
      const ac = new AbortController();
      expect(shouldOfferEscalation({
        sandboxDecision: { sandboxed: true },
        foreground: true,
        pty: false,
        background: false,
        unattended: false,
        writeFence: false,
        evalRealRoot: false,
        permissionMode: 'default',
        abortSignal: ac.signal,
        deniedPath: '/bin/ps',
        newFileGrantSupported: true,
        workingDirectory: workspaceDir,
        policyEnforcer: null,
      })).toBeUndefined();

      // Negative: a real shell redirection denial to a user file STILL parses as a denied write path
      const realWriteTarget = path.join(tempRoot, 'outside.txt');
      expect(
        sandboxDeniedWritePath(
          `bash: ${realWriteTarget}: Operation not permitted`,
          `echo hi > ${realWriteTarget}`,
        ),
      ).toBe(realWriteTarget);

      // M2 regression: same basename in a DIFFERENT directory must NEVER match /bin/ps or another target
      expect(
        sandboxDeniedWritePath(
          'bash: /bin/ps: Operation not permitted',
          `ps -axo pid,command > ${path.join(tempRoot, 'ps')}`,
          workspaceDir,
        ),
      ).toBeUndefined();
      expect(
        sandboxDeniedWritePath(
          'bash: /bin/ps: Operation not permitted',
          'echo ok > ./ps && /bin/ps',
          workspaceDir,
        ),
      ).toBeUndefined();
      const sameBasenameDiagnosis = diagnoseSandboxDenial({
        failureText: 'bash: /bin/ps: Operation not permitted',
        sandboxed: true,
        workingDirectory: workspaceDir,
        command: `ps > ${path.join(tempRoot, 'ps')}`,
      });
      expect(sameBasenameDiagnosis).toContain('/bin/ps');
      expect(sameBasenameDiagnosis).toContain('并非写入');
      expect(
        sandboxDeniedWritePath(
          `bash: ${path.join(tempRoot, 'b', 'out.txt')}: Operation not permitted`,
          `echo hi > ${path.join(tempRoot, 'a', 'out.txt')}`,
          workspaceDir,
        ),
      ).toBeUndefined();
      // Relative redirect resolves against workingDirectory and matches full canonical path
      const relTarget = path.join(workspaceDir, 'rel-out.txt');
      expect(
        sandboxDeniedWritePath(
          `bash: ${relTarget}: Operation not permitted`,
          'echo hi > ./rel-out.txt',
          workspaceDir,
        ),
      ).toBe(relTarget);
    });
  });

  describe('3. Approval card clarity, anti-leakage, and validate_html_in_app scoping (NEO-038/055/071)', () => {
    it('formats task_update previews with task title and human status instead of raw enums/IDs', () => {
      const task = createTask('task-preview-session', {
        subject: '制作两页可编辑中文简报',
        description: '生成 brief.pptx',
      });
      const gate = new ConfirmationGate();
      const preview = gate.buildPreview(
        'task_update',
        { taskId: task.id, status: 'in_progress' },
        { sessionId: 'task-preview-session' },
      );
      expect(preview?.summary).toContain('制作两页可编辑中文简报');
      expect(preview?.diff).toContain('制作两页可编辑中文简报');
      expect(preview?.diff).not.toContain('in_progress');
      expect(preview?.diff).not.toMatch(/详情:\s*1\b/);

      // camelCase IDs hidden, path/status labels localized
      expect(isHiddenParamEntry('taskId', '1')).toBe(true);
      expect(isHiddenParamEntry('parentTaskId', '2')).toBe(true);
      expect(isHiddenParamEntry('valid', 'yes')).toBe(false);
      expect(getToolParamLabel('htmlPath', 'zh')).toBe('网页文件');
      expect(getToolParamLabel('status', 'zh')).toBe('状态');
    });

    it('describes validate_html_in_app clearly, scopes run grant strictly inside workspace, and stops duplicate loops', async () => {
      const htmlFile = path.join(workspaceDir, 'welcome.html');
      fs.writeFileSync(htmlFile, '<html><body><h1>Hello</h1></body></html>');

      const gate = new ConfirmationGate();
      const preview = gate.buildPreview(
        'validate_html_in_app',
        {
          htmlPath: htmlFile,
          steps: [
            { label: '点击播放按钮', action: { type: 'click-selector', selector: '#play' } },
            { label: '点击重播', action: { type: 'click-selector', selector: '#replay' } },
          ],
        },
        { workspaceRoot: workspaceDir },
      );
      expect(preview?.summary).toContain('welcome.html');
      expect(preview?.diff).toContain('点击播放按钮');
      expect(preview?.diff).toContain('不访问你的浏览器标签页');

      const req = buildPermissionRequest(
        { executionCwd: workspaceDir, runtimeWorkspace: workspaceDir },
        {
          name: 'validate_html_in_app',
          description: '',
          inputSchema: { type: 'object', properties: {} },
          requiresPermission: true,
          permissionLevel: 'execute',
        } as ToolDefinition,
        { htmlPath: htmlFile, steps: [{ action: { type: 'wait', ms: 10 } }] },
      );
      expect(req.type).toBe('command');
      expect(req.tool).toBe('validate_html_in_app');
      expect(req.reason).toContain('welcome.html');

      // Run-scoped grant works ONLY for canonical in-workspace HTML file
      const target = resolveInWorkspaceHtmlValidationTarget(
        'validate_html_in_app',
        { htmlPath: htmlFile },
        workspaceDir,
        workspaceDir,
      );
      expect(target).toBe(htmlFile);

      // Negative: outside workspace & symlink escape return null
      const outsideHtml = path.join(tempRoot, 'outside.html');
      fs.writeFileSync(outsideHtml, '<html></html>');
      expect(
        resolveInWorkspaceHtmlValidationTarget(
          'validate_html_in_app',
          { htmlPath: outsideHtml },
          workspaceDir,
          workspaceDir,
        ),
      ).toBeNull();
      const escapeLink = path.join(workspaceDir, 'escape.html');
      fs.symlinkSync(outsideHtml, escapeLink);
      expect(
        resolveInWorkspaceHtmlValidationTarget(
          'validate_html_in_app',
          { htmlPath: escapeLink },
          workspaceDir,
          workspaceDir,
        ),
      ).toBeNull();

      // B2: plain `allow` is strictly single-use and NEVER mints a run grant.
      // Only an explicit `allow_run` on a verified in-workspace target mints `tool_grant:run`.
      const fullReq: PermissionRequest = {
        id: 'perm-html-1',
        tool: 'validate_html_in_app',
        type: 'command',
        sessionId: 'html-session',
        runId: 'run-1',
        timestamp: Date.now(),
        details: { standingGrantTarget: target! },
      };
      expect(canAlwaysAllow(fullReq)).toBe(false);
      recordHumanGrant('allow', fullReq);
      const scopeKey = resolveRunGrantScopeForLookup({ sessionId: 'html-session', runId: 'run-1' });
      expect(matchToolGrant('html-session', 'validate_html_in_app', target!, undefined, undefined, scopeKey)).toBeNull();
      expect(listToolGrants()).toEqual([]);

      // Untargeted / outside-workspace / forceConfirm / 24h tier must NEVER mint any grant
      recordHumanGrant('allow_run', { ...fullReq, details: {} });
      recordHumanGrant('allow_run', { ...fullReq, forceConfirm: true });
      recordHumanGrant('allow_24h', fullReq);
      expect(listToolGrants()).toEqual([]);

      // Explicit `allow_run` mints run-scoped grant for that exact canonical file only
      recordHumanGrant('allow_run', fullReq);
      const boundScopeKey = resolveRunGrantScopeForLookup({ sessionId: 'html-session', runId: 'run-1' });
      expect(boundScopeKey).toBe('run:run-1');
      expect(matchToolGrant('html-session', 'validate_html_in_app', target!, undefined, undefined, boundScopeKey)).toBe('run');
      expect(matchToolGrant('html-session', 'validate_html_in_app', path.join(workspaceDir, 'other.html'), undefined, undefined, boundScopeKey)).toBeNull();
      expect(listToolGrants().every((g) => g.tier === 'run')).toBe(true);

      // Consecutive identical repeat on unmodified file is short-circuited
      const ctx = {
        sessionId: 'html-session',
        runId: 'run-1',
        workspace: workspaceDir,
        workingDir: workspaceDir,
        abortSignal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as never;
      const canUseTool = vi.fn(async () => ({ allow: true as const }));
      const steps = [{ label: 'check heading', action: { type: 'wait', ms: 10 } }];

      const first = await executeValidateHtmlInApp({ htmlPath: htmlFile, steps }, ctx, canUseTool);
      expect(first.ok).toBe(true);
      expect(canUseTool).toHaveBeenCalledTimes(1);

      const second = await executeValidateHtmlInApp({ htmlPath: htmlFile, steps }, ctx, canUseTool);
      expect(second.ok).toBe(false);
      if (second.ok) throw new Error('expected DUPLICATE_VALIDATION');
      expect(second.code).toBe('DUPLICATE_VALIDATION');
      expect(canUseTool).toHaveBeenCalledTimes(1); // Did NOT prompt again!

      // Once file changes on disk, validation is permitted again
      fs.writeFileSync(htmlFile, '<html><body><h1>Updated</h1></body></html>');
      const third = await executeValidateHtmlInApp({ htmlPath: htmlFile, steps }, ctx, canUseTool);
      expect(third.ok).toBe(true);
      expect(canUseTool).toHaveBeenCalledTimes(2);
    });

    it('B2: enforces single-use allow vs explicit allow_run through ToolExecutor and blocks symlink/path swaps at read time', async () => {
      const htmlFile = path.join(workspaceDir, 'app.html');
      const otherHtml = path.join(workspaceDir, 'other.html');
      const outsideHtml = path.join(tempRoot, 'secret-outside.html');
      fs.writeFileSync(htmlFile, '<html><body><h1>App v1</h1></body></html>');
      fs.writeFileSync(otherHtml, '<html><body><h1>Other</h1></body></html>');
      fs.writeFileSync(outsideHtml, '<html><body><h1>SECRET</h1></body></html>');

      const asked: PermissionRequest[] = [];
      let nextDecision: 'allow' | 'allow_run' = 'allow';
      const dispatchedArgs: Array<Record<string, unknown>> = [];

      const executor = new ToolExecutor({
        workingDirectory: workspaceDir,
        forcePermissionHandler: false,
        ledgerOrigin: 'desktop',
        appToolDefinition: {
          name: validateHtmlInAppSchema.name,
          description: validateHtmlInAppSchema.description,
          inputSchema: validateHtmlInAppSchema.inputSchema,
          requiresPermission: true,
          permissionLevel: validateHtmlInAppSchema.permissionLevel,
        } as ToolDefinition,
        dispatchTool: async (_name, params, context) => {
          dispatchedArgs.push({ ...params });
          const protoResult = await executeValidateHtmlInApp(
            params,
            {
              sessionId: context.sessionId ?? 'html-session',
              runId: context.runId,
              workspace: workspaceDir,
              workingDir: workspaceDir,
              abortSignal: new AbortController().signal,
              logger: { debug() {}, info() {}, warn() {}, error() {} },
            } as never,
            async () => ({ allow: true as const }),
          );
          return protoResult.ok
            ? { success: true, output: protoResult.output }
            : { success: false, error: protoResult.error, metadata: { code: protoResult.code } };
        },
        requestPermission: (async (request: PermissionRequest) => {
          asked.push(request);
          recordHumanGrant(nextDecision, {
            ...request,
            id: `req-${asked.length}`,
            timestamp: Date.now(),
            runId: 'run-1',
          });
          return { approved: true, approvalSource: 'user' } satisfies RequestPermissionResult;
        }) as never,
      });
      executor.setAuditEnabled(false);

      const step1 = [{ label: 'step 1', action: { type: 'wait', ms: 10 } }];
      const step2 = [{ label: 'step 2', action: { type: 'wait', ms: 20 } }];
      const step3 = [{ label: 'step 3', action: { type: 'wait', ms: 30 } }];

      // 1) Relative path resolves against executionCwd (NOT process.cwd()) to the exact canonical path
      nextDecision = 'allow';
      const firstRun = await executor.execute(
        'validate_html_in_app',
        { htmlPath: 'app.html', steps: step1 },
        { sessionId: 'html-session', runId: 'run-1' },
      );
      expect(firstRun.success).toBe(true);
      expect(asked).toHaveLength(1);
      expect((asked[0].details as Record<string, unknown>).htmlPath).toBe(htmlFile);
      expect(asked[0].details.path).toBe(htmlFile);
      expect(asked[0].details.standingGrantTarget).toBe(htmlFile);
      expect(dispatchedArgs[0].htmlPath).toBe(htmlFile);

      // 2) Because user clicked plain `allow` (once), a second call MUST ask again
      nextDecision = 'allow_run';
      const secondRun = await executor.execute(
        'validate_html_in_app',
        { htmlPath: 'app.html', steps: step2 },
        { sessionId: 'html-session', runId: 'run-1' },
      );
      expect(secondRun.success).toBe(true);
      expect(asked).toHaveLength(2);

      // 3) Because the second call chose explicit `allow_run`, a third call on the SAME file reuses the run grant
      const thirdRun = await executor.execute(
        'validate_html_in_app',
        { htmlPath: 'app.html', steps: step3 },
        { sessionId: 'html-session', runId: 'run-1' },
      );
      expect(thirdRun.success).toBe(true);
      expect(asked).toHaveLength(2);

      // 4) A different file in workspace still requires approval
      nextDecision = 'allow';
      const otherRun = await executor.execute(
        'validate_html_in_app',
        { htmlPath: otherHtml, steps: step1 },
        { sessionId: 'html-session', runId: 'run-1' },
      );
      expect(otherRun.success).toBe(true);
      expect(asked).toHaveLength(3);

      // 5) Outside-workspace file and symlink escape are rejected before asking
      const escapeLink = path.join(workspaceDir, 'escape-exec.html');
      fs.symlinkSync(outsideHtml, escapeLink);
      const outsideRes = await executor.execute(
        'validate_html_in_app',
        { htmlPath: outsideHtml, steps: step1 },
        { sessionId: 'html-session', runId: 'run-1' },
      );
      expect(outsideRes.success).toBe(false);
      expect(outsideRes.metadata?.code).toBe('RUN_WORKSPACE_BOUNDARY');
      const escapeRes = await executor.execute(
        'validate_html_in_app',
        { htmlPath: escapeLink, steps: step1 },
        { sessionId: 'html-session', runId: 'run-1' },
      );
      expect(escapeRes.success).toBe(false);
      expect(escapeRes.metadata?.code).toBe('RUN_WORKSPACE_BOUNDARY');
      expect(asked).toHaveLength(3);

      // 6) TOCTOU symlink swap DURING approval is caught before reading the file
      const swapTarget = path.join(workspaceDir, 'toctou.html');
      fs.writeFileSync(swapTarget, '<html><body>safe</body></html>');
      const ctx = {
        sessionId: 'html-session',
        runId: 'run-toctou',
        workspace: workspaceDir,
        workingDir: workspaceDir,
        abortSignal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as never;
      const toctouOutside = await executeValidateHtmlInApp(
        { htmlPath: 'toctou.html', steps: step1 },
        ctx,
        async (_tool, approvedInput) => {
          expect(approvedInput.htmlPath).toBe(swapTarget);
          // Attacker swaps the approved file with a symlink pointing outside workspace
          fs.unlinkSync(swapTarget);
          fs.symlinkSync(outsideHtml, swapTarget);
          return { allow: true as const };
        },
      );
      expect(toctouOutside.ok).toBe(false);
      if (toctouOutside.ok) throw new Error('expected PERMISSION_DENIED');
      expect(toctouOutside.code).toBe('PERMISSION_DENIED');

      // 7) TOCTOU swap of an in-workspace symlink to a DIFFERENT in-workspace file is also blocked
      const inWsLink = path.join(workspaceDir, 'link-in-ws.html');
      fs.symlinkSync(htmlFile, inWsLink);
      expect(resolveHtmlValidationPath(inWsLink, workspaceDir, workspaceDir).canonicalPath).toBe(htmlFile);
      const toctouRedirect = await executeValidateHtmlInApp(
        { htmlPath: inWsLink, steps: step1 },
        ctx,
        async (_tool, approvedInput) => {
          expect(approvedInput.htmlPath).toBe(htmlFile);
          fs.unlinkSync(inWsLink);
          fs.symlinkSync(otherHtml, inWsLink);
          return { allow: true as const };
        },
      );
      expect(toctouRedirect.ok).toBe(false);
      if (toctouRedirect.ok) throw new Error('expected PERMISSION_DENIED');
      expect(toctouRedirect.code).toBe('PERMISSION_DENIED');
    });

    it('I8: serializes complete validate_html_in_app action schema across OpenAI/StepCanvas/Anthropic/AI SDK and blocks repeated invalid calls', async () => {
      expect(validateHtmlInAppModule.schema.permissionLevel).toBe('execute');
      const toolDef: ToolDefinition = {
        name: validateHtmlInAppModule.schema.name,
        description: validateHtmlInAppModule.schema.description,
        inputSchema: validateHtmlInAppModule.schema.inputSchema,
        outputSchema: { type: 'object', properties: {} },
        requiresPermission: true,
        permissionLevel: 'execute',
      };

      // OpenAI / StepCanvas / OpenRouter normalization must expose action properties and required ['type']
      const [openAiTool] = convertToolsToOpenAI([toolDef]);
      const openAiAction = (openAiTool.function.parameters as {
        properties: { steps: { items: { properties: { action: Record<string, unknown> } } } };
      }).properties.steps.items.properties.action;
      expect(openAiAction.type).toBe('object');
      expect(openAiAction.required).toEqual(['type']);
      expect(openAiAction.additionalProperties).toBe(false);
      const openAiActionProps = openAiAction.properties as Record<string, { type?: string; enum?: string[] }>;
      expect(openAiActionProps.type?.enum).toEqual(['click', 'click-selector', 'hover', 'type', 'press', 'wait']);
      expect(Object.keys(openAiActionProps).sort()).toEqual(['key', 'ms', 'selector', 'text', 'type', 'x', 'y']);

      // Anthropic serialization preserves the full action schema
      const [claudeTool] = convertToolsToClaude([toolDef]);
      const claudeAction = (claudeTool.input_schema as {
        properties: { steps: { items: { properties: { action: Record<string, unknown> } } } };
      }).properties.steps.items.properties.action;
      expect(claudeAction.required).toEqual(['type']);
      expect(Object.keys(claudeAction.properties as Record<string, unknown>).sort()).toEqual([
        'key', 'ms', 'selector', 'text', 'type', 'x', 'y',
      ]);

      // AI SDK jsonSchema wrapper (used by aiSdkAdapter.buildTools) preserves full properties
      const aiSdkSchema = jsonSchema(
        openAiTool.function.parameters as unknown as Parameters<typeof jsonSchema>[0],
      );
      const aiSdkAction = (aiSdkSchema.jsonSchema as {
        properties: { steps: { items: { properties: { action: Record<string, unknown> } } } };
      }).properties.steps.items.properties.action;
      expect(aiSdkAction.required).toEqual(['type']);
      expect(Object.keys(aiSdkAction.properties as Record<string, unknown>).sort()).toEqual([
        'key', 'ms', 'selector', 'text', 'type', 'x', 'y',
      ]);

      // Schema validator catches empty `{}` action and accepts all 6 valid action shapes
      const emptyActionIssues = validateToolInputSchema(validateHtmlInAppSchema.inputSchema, {
        htmlPath: '/ws/game.html',
        steps: [{ label: 'broken', action: {} }],
      });
      expect(emptyActionIssues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field_path: 'steps[0].action.type', category: 'missing_required' }),
        ]),
      );
      const validIssues = validateToolInputSchema(validateHtmlInAppSchema.inputSchema, {
        htmlPath: '/ws/game.html',
        steps: [
          { action: { type: 'click', x: 100, y: 200 } },
          { action: { type: 'click-selector', selector: '#start' } },
          { action: { type: 'hover', x: 50, y: 60 } },
          { action: { type: 'type', text: 'hello' } },
          { action: { type: 'press', key: 'ArrowRight' } },
          { action: { type: 'wait', ms: 150 } },
        ],
      });
      expect(validIssues).toEqual([]);

      // Repeated identical invalid args are circuit-broken so empty `{}` action cannot spin 3 times
      const htmlFile = path.join(workspaceDir, 'game.html');
      fs.writeFileSync(htmlFile, '<html><body><button id="start">Go</button></body></html>');
      const ctx = {
        sessionId: 'html-session',
        runId: 'run-invalid-loop',
        workspace: workspaceDir,
        workingDir: workspaceDir,
        abortSignal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      } as never;
      const canUseTool = vi.fn(async () => ({ allow: true as const }));

      const badPayload = { htmlPath: htmlFile, steps: [{ label: 'empty action', action: {} }] };
      const firstBad = await executeValidateHtmlInApp(badPayload, ctx, canUseTool);
      expect(firstBad.ok).toBe(false);
      if (firstBad.ok) throw new Error('expected INVALID_ARGS');
      expect(firstBad.code).toBe('INVALID_ARGS');

      const secondBad = await executeValidateHtmlInApp(badPayload, ctx, canUseTool);
      expect(secondBad.ok).toBe(false);
      if (secondBad.ok) throw new Error('expected DUPLICATE_INVALID_ARGS');
      expect(secondBad.code).toBe('DUPLICATE_INVALID_ARGS');
      expect(canUseTool).not.toHaveBeenCalled();

      // Missing action-specific operand (e.g. click-selector without selector) is also rejected & loop-guarded
      const missingSelector = { htmlPath: htmlFile, steps: [{ action: { type: 'click-selector' } }] };
      const miss1 = await executeValidateHtmlInApp(missingSelector, ctx, canUseTool);
      expect(miss1.ok).toBe(false);
      if (miss1.ok) throw new Error('expected INVALID_ARGS');
      expect(miss1.code).toBe('INVALID_ARGS');
      const miss2 = await executeValidateHtmlInApp(missingSelector, ctx, canUseTool);
      expect(miss2.ok).toBe(false);
      if (miss2.ok) throw new Error('expected DUPLICATE_INVALID_ARGS');
      expect(miss2.code).toBe('DUPLICATE_INVALID_ARGS');
      expect(canUseTool).not.toHaveBeenCalled();

      // R2-I5: Real ToolExecutor entry point must circuit-break repeated identical invalid schema args
      // instead of spinning with ARG_VALIDATION_FAILED three times in a row.
      const permMock = vi.fn(async (): Promise<RequestPermissionResult> => ({ approved: true }));
      const executor = new ToolExecutor({
        workingDirectory: workspaceDir,
        requestPermission: permMock,
        appToolDefinition: toolDef,
      });

      const exec1 = await executor.execute('validate_html_in_app', badPayload, {
        sessionId: 'html-session',
        runId: 'run-r2-i5',
      });
      expect(exec1.success).toBe(false);
      expect(exec1.metadata?.code).toBe('ARG_VALIDATION_FAILED');

      const exec2 = await executor.execute('validate_html_in_app', badPayload, {
        sessionId: 'html-session',
        runId: 'run-r2-i5',
      });
      expect(exec2.success).toBe(false);
      expect(exec2.metadata?.code).toBe('DUPLICATE_INVALID_ARGS');
      expect(exec2.metadata?.duplicateAttempt).toBe(2);
      expect(exec2.error).toContain('steps[0].action.type');
      expect(exec2.error).toContain('click-selector');

      const exec3 = await executor.execute('validate_html_in_app', badPayload, {
        sessionId: 'html-session',
        runId: 'run-r2-i5',
      });
      expect(exec3.success).toBe(false);
      expect(exec3.metadata?.code).toBe('DUPLICATE_INVALID_ARGS');
      expect(exec3.metadata?.duplicateAttempt).toBe(3);
      expect(permMock).not.toHaveBeenCalled();

      // Isolated per run/session: a fresh run starts at attempt 1 (ARG_VALIDATION_FAILED)
      const freshRun = await executor.execute('validate_html_in_app', badPayload, {
        sessionId: 'html-session',
        runId: 'run-r2-i5-other',
      });
      expect(freshRun.success).toBe(false);
      expect(freshRun.metadata?.code).toBe('ARG_VALIDATION_FAILED');
    });
  });

  describe('4. Blocking user Chrome foreground tab access during verification (NEO-080)', () => {
    const chromeJsCmd = `osascript -e 'tell application "Google Chrome" to execute javascript "JSON.stringify({w:window.innerWidth})" in active tab of front window'`;
    const safariJsCmd = `osascript -e 'tell application "Safari" to do JavaScript "document.title" in current tab of front window'`;
    const jxaChromeCmd = `osascript -l JavaScript -e 'Application("Google Chrome").windows[0].activeTab.execute({javascript:"1+1"})'`;

    it('hard-denies AppleScript/JXA user browser tab access via both Bash and terminal_write', async () => {
      for (const cmd of [chromeJsCmd, safariJsCmd, jxaChromeCmd]) {
        expect(classifyUserBrowserTabAccess(cmd), cmd).not.toBeNull();
      }

      // Bash hard deny even under bypassPermissions
      const bashResult = await resolveToolPermissionClassification({
        executionToolName: 'Bash',
        policyToolName: 'Bash',
        params: { command: chromeJsCmd },
        policyForcesConfirmation: false,
        boundaryViolation: undefined,
        workingDirectory: workspaceDir,
        workspaceRoot: workspaceDir,
        permissionLevel: 'execute',
        permStartTime: Date.now(),
        readOnlyForcesConfirmation: false,
        sessionPermissionMode: 'bypassPermissions',
      });
      expect(bashResult.decision).toBe('deny');
      expect(bashResult.errorCode).toBe('USER_BROWSER_TAB_ACCESS_BLOCKED');

      // terminal_write hard deny even under bypassPermissions
      const termResult = await resolveToolPermissionClassification({
        executionToolName: 'terminal_write',
        policyToolName: 'terminal_write',
        params: { input: chromeJsCmd },
        policyForcesConfirmation: false,
        boundaryViolation: undefined,
        workingDirectory: workspaceDir,
        workspaceRoot: workspaceDir,
        permissionLevel: 'execute',
        permStartTime: Date.now(),
        readOnlyForcesConfirmation: false,
        sessionPermissionMode: 'bypassPermissions',
      });
      expect(termResult.decision).toBe('deny');
      expect(termResult.errorCode).toBe('USER_BROWSER_TAB_ACCESS_BLOCKED');

      // Negative: unrelated commands mentioning Chrome as text are not falsely matched
      expect(classifyUserBrowserTabAccess('echo "Google Chrome"')).toBeNull();
      expect(classifyUserBrowserTabAccess(`osascript -e 'tell application "Finder" to get name of front window'`)).toBeNull();
    });

    it('blocks explicit Relay engine routing for local URLs and preview intent', () => {
      const localRelay = resolveBrowserActionEngine({
        requestedEngine: 'relay',
        action: 'get_content',
        targetUrl: 'http://127.0.0.1:8765/picnic.html',
        managedAvailable: true,
      });
      expect(localRelay.reason).toBe('explicit_relay_local_preview_blocked');
      expect(localRelay.recovery?.code).toBe('SURFACE_POLICY_BLOCKED');
      expect(localRelay.recovery?.recommendedAction).toBe('use_engine_managed');

      const previewRelay = resolveBrowserActionEngine({
        requestedEngine: 'relay',
        action: 'screenshot',
        intent: 'preview',
        targetUrl: 'file:///tmp/welcome.html',
        managedAvailable: true,
      });
      expect(previewRelay.reason).toBe('explicit_relay_local_preview_blocked');
      expect(previewRelay.recovery?.code).toBe('SURFACE_POLICY_BLOCKED');
    });
  });

  describe('5. System temp folder grant guard and terminal pending-approval cleanup (NEO-083/033)', () => {
    it('refuses permanent folderGrant for any outside-workspace /tmp path even when workspace itself is under /tmp (M1)', async () => {
      const homeWorkspace = path.join(os.homedir(), '.neo-test-workspace-nonexistent');
      expect(saveFolder('/tmp/tide-archive-work/render_tide.py', homeWorkspace)).toBeUndefined();
      expect(saveFolder(path.join(os.tmpdir(), 'tide-archive-work', 'render_tide.py'), homeWorkspace)).toBeUndefined();

      // M1 regression: when workspace is /tmp/a, another temp dir /tmp/b MUST NOT receive a permanent folderGrant
      expect(saveFolder('/tmp/b/render_tide.py', '/tmp/a')).toBeUndefined();
      expect(saveFolder('/tmp/a-sibling/render_tide.py', '/tmp/a')).toBeUndefined();
      expect(saveFolder(path.join(os.tmpdir(), 'b', 'render_tide.py'), path.join(os.tmpdir(), 'a'))).toBeUndefined();
      expect(saveFolder(path.join(tempRoot, 'other', 'file.py'), workspaceDir)).toBeUndefined();
      // Inside the current /tmp workspace itself is not blocked as outside-workspace temp
      const inWorkspaceSub = path.join(workspaceDir, 'sub');
      expect(saveFolder(path.join(inWorkspaceSub, 'file.py'), workspaceDir)).toBe(inWorkspaceSub);

      // Still asks (never auto-approves /tmp write in default mode)
      const classifier = new PermissionClassifier({ enableLlm: false });
      const res = await classifier.classify(
        'Write',
        { file_path: '/tmp/tide-archive-work/render_tide.py', content: 'print(1)' },
        {
          workingDirectory: homeWorkspace,
          workspaceRoot: homeWorkspace,
          permissionLevel: 'write',
          permissionMode: 'default',
        },
      );
      expect(res.decision).toBe('ask');
      expect(res.reason).toContain('工作区内');
    });

    it('drains pending approvals and retracts notifications if event sink throws on teardown', async () => {
      const retractSpy = vi.spyOn(notificationService, 'retractNeedsInput').mockImplementation(() => {});
      let shouldThrow = false;
      const emitted: unknown[] = [];
      const island = new OrchestratorPermissionIsland({
        getSettings: () => ({
          permissions: { autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [], devModeAutoApprove: false },
        } as unknown as AppSettings),
        isDevModeAutoApproveEnabled: () => false,
        getExecutionTopology: () => 'main',
        hasApprovalUi: () => true,
        onEvent: (event) => {
          if (shouldThrow) throw new Error('renderer detached');
          emitted.push(event);
        },
      });

      const pending = island.requestPermission({
        tool: 'Bash',
        type: 'command',
        sessionId: 'neo-033-session',
        details: { command: 'python3 render.py' },
      });
      expect(island.hasPendingRequests()).toBe(true);
      const reqId = (emitted[0] as { data: { id: string } }).data.id;

      // Simulate task end / abort when event sink is already detached
      shouldThrow = true;
      island.drainPendingPermissions('deny');
      const outcome = await pending;
      expect(outcome).toEqual({ approved: false, denialSource: 'cancelled' });
      expect(island.hasPendingRequests()).toBe(false);
      expect(retractSpy).toHaveBeenCalledWith(reqId);
    });
  });
});
