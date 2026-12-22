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
import { createTask, clearTasks } from '../../src/host/services/planning/taskStore';
import { isHiddenParamEntry, getToolParamLabel } from '../../src/shared/i18n/toolParamLabels';
import {
  executeValidateHtmlInApp,
  resetValidateHtmlLoopGuardForTests,
} from '../../src/host/plugins/builtin/browserControl/validateHtmlInApp';
import { OrchestratorPermissionIsland } from '../../src/host/agent/orchestratorPermissions';
import { notificationService } from '../../src/host/services/infra/notificationService';
import type { AppSettings, PermissionRequest, ToolDefinition } from '../../src/shared/contract';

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

      // Approving once mints run-scoped grant for that exact file (never permanent)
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
      expect(scopeKey).toBe('run:run-1');
      expect(matchToolGrant('html-session', 'validate_html_in_app', target!, undefined, undefined, scopeKey)).toBe('run');
      expect(matchToolGrant('html-session', 'validate_html_in_app', path.join(workspaceDir, 'other.html'), undefined, undefined, scopeKey)).toBeNull();
      expect(listToolGrants().every((g) => g.tier === 'run')).toBe(true);

      // Consecutive identical repeat on unmodified file is short-circuited
      const ctx = {
        sessionId: 'html-session',
        runId: 'run-1',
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
      expect(second.code).toBe('DUPLICATE_VALIDATION');
      expect(canUseTool).toHaveBeenCalledTimes(1); // Did NOT prompt again!

      // Once file changes on disk, validation is permitted again
      fs.writeFileSync(htmlFile, '<html><body><h1>Updated</h1></body></html>');
      const third = await executeValidateHtmlInApp({ htmlPath: htmlFile, steps }, ctx, canUseTool);
      expect(third.ok).toBe(true);
      expect(canUseTool).toHaveBeenCalledTimes(2);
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
    it('refuses permanent folderGrant for /tmp paths when workspace is outside /tmp, while keeping outside-workspace ask', async () => {
      const homeWorkspace = path.join(os.homedir(), '.neo-test-workspace-nonexistent');
      expect(saveFolder('/tmp/tide-archive-work/render_tide.py', homeWorkspace)).toBeUndefined();
      expect(saveFolder(path.join(os.tmpdir(), 'tide-archive-work', 'render_tide.py'), homeWorkspace)).toBeUndefined();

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
