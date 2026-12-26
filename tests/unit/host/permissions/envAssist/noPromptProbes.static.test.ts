import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const forbidden = /osascript|runAppleScript|runMailScript|CGRequest|IOHIDRequestAccess|askUserIfNeeded\s*:\s*true|requestAccess|requestAccessibility/;
const probes = 'src/host/permissions/envAssist/probes/';
const grantFiles = new Set([
  'src/host/permissions/envAssist/grants/requestGrant.ts',
  'src/host/permissions/envAssist/grants/shellPromptingBridge.ts',
  'src/host/permissions/envAssist/grants/cuaHelperGrantBridge.ts',
]);

// Existing host exceptions are frozen by exact line, never blanket file exemptions.
// Each listed file is justified below; additions within these files still fail.
const legacyLines: Record<string, string[]> = {
  // Comments explain the existing forbidden shell bypass.
  "src/host/app/morningBriefSaveDraftTools.ts": ["// - delegate_task：后台任务自带完整工具面，会绕回 Bash/osascript 真发信；", "// - Bash：shell 执行工具，osascript 调 Mail 的直接旁路。"],
  // Comment enumerates trusted command consumers.
  "src/host/utils/safeShell.ts": ["// - cmd 必须是受信任的常量（'open', 'xdg-open', 'osascript', 'explorer.exe' 等）"],
  // Existing sandbox command classification and refusal explanation.
  "src/host/sandbox/osSandboxPolicy.ts": ["const MACOS_LAUNCH_PATTERN = COMMAND_TOKEN(['open', 'osascript']);", "'`open` and `osascript` need LaunchServices / Apple Events that sandbox-exec blocks. '"],
  // Existing consent guard recognizes automation commands.
  "src/host/task/macosAutomationPrompt.ts": ["const AUTOMATION_COMMAND_PATTERN = /osascript|tell application|system events/i;"],
  // Imports existing connector error classifier; not a probe.
  "src/host/ipc/cron.ipc.ts": ["import { isAppleEventsDenied } from '../connectors/native/osascript';"],
  // Existing explicit voice paste action executes keystrokes.
  "src/host/ipc/voicePaste.ipc.ts": ["execFile('osascript', ['-e', 'tell application \"System Events\" to keystroke \"v\" using command down'],"],
  // Comment describes existing mail connector polling.
  "src/host/cron/cronMailPoller.ts": ["// list_messages（osascript 秒级）的在飞轮询——那趟 settle 后若再 scheduleTick，"],
  // Model tool-description guidance mentions GUI osascript disclosure; never executes it.
  "src/host/mcp/cuaLadderGuidance.ts": ["// shell）→ browser_action（网页）→ 屏幕控制（最后手段；首次 GUI 操作含 osascript，动手前先说一句话）。", "'Prefer connectors/files/shell/browser_action. Before first GUI control (including osascript), say one sentence naming the app and why direct control is needed; pure Apple Events data access is exempt.';"],
  // System prompt capability-ladder guidance mentions Bash/osascript disclosure; never executes it.
  "src/host/prompts/base/tools.ts": ["- Capability ladder: connectors/native tools first; browser_action for web; screen last. Before a run's first GUI action (also Bash/osascript activation/clicks/keys/open-document edits), emit ONE sentence in content, not reasoning, in the user's language naming the app and why no connector/browser route works. Exclude pure connector/Apple Events data access. Unavailable connector: state it in content and call a tool under normal per-app approval"],
  // Comment describes existing notification delivery history.
  "src/host/services/infra/notificationService.ts": ["* 图标与身份，点击经 onAction 跳到对应会话。替代旧的 osascript（无图标、点击不回调）。"],
  // Existing desktop AX action/context execution.
  "src/host/services/desktop/backgroundAxBridge.ts": ["const stdout = getExecStdout(await execFileAsync('osascript', [", "const stdout = getExecStdout(await execFileAsync('osascript', ["],
  // Existing desktop application/window context execution.
  "src/host/services/desktop/computerSurfaceContext.ts": ["const stdout = getExecStdout(await execFileAsync('osascript', [", "const stdout = getExecStdout(await execFileAsync('osascript', [", "const stdout = getExecStdout(await execFileAsync('osascript', ["],
  // Comment describes existing coordinate units.
  "src/host/services/desktop/backgroundCgEventSurface.ts": ["/** 主显示器逻辑点尺寸（osascript/cliclick/CGEvent 都吃这个空间） */"],
  // Comment describes existing connector read timeout; no new execution.
  "src/host/services/roleAssets/nativeSourceProbe.ts": ["// 单次探测的耗时上限沿用 osascript 的 AppleScript 调用上限，不另设超时。"],
  // Comment describes existing screen context source.
  "src/host/services/voice/voiceScreenContext.ts": ["// 前台 app/窗口名走 computerSurfaceContext 既有的 osascript，附件与隐藏上下文形状"],
  // S1 comment classifies an existing failure, never executes it.
  "src/host/permissions/envAssist/screenshotFailureCause.ts": ["// osascript without Automation (Apple Events) permission reports"],
  // Comment describes existing connector tool preloading.
  "src/host/agent/runtime/contextAssembly/deferredToolPreload.ts": ["// 才拿得到，模型常直接绕 Bash osascript（FB-498）。命中意图才预载，避免每轮多挂"],
  // Detection regex matching tool/shell words inside user text; never executes them.
  "src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce.ts": ["const TOOL_OR_SHELL_WORD_PATTERN = /\\b(?:bash|zsh|shell|terminal|osascript|applescript|powershell|curl|sudo)\\b/i;"],
  // Photo archive plugin comments describe connector execution.
  "src/host/plugins/builtin/photoArchive/index.ts": ["// - src/host/connectors/native/photos.ts — Photos.app osascript connector", "// - 'shell' — 调用 photos connector 的 osascript 和 vision-tagger 子进程"],
  // Named-window lookup now passes a fixed Quartz query and a separate name argument.
  "src/host/tools/vision/windowCapture.ts": ["const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', lookup, '--', name]);"],
  // Comment describing existing coordinate consumers; no execution.
  "src/host/tools/vision/coordinateTransform.ts": ["// 而 osascript / cliclick / CGEvent 执行器吃的是\"逻辑屏幕点\"（pointWidth × pointHeight）。"],
  // Existing desktop platform action executes AppleScript.
  "src/host/tools/vision/computerUsePlatformActions.ts": ["await execFileAsync('osascript', ["],
  // Existing GUI tool executes click, key and scroll actions.
  // Existing reminders write tool failure handling and safety copy.
  "src/host/tools/modules/connectors/remindersCreate.ts": ["} from '../../../connectors/native/osascript';", "'Do not work around this by running osascript or AppleScript through Bash or any script; at most retry reminders_create once or tell the user.';", "'Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user.';", "ctx.logger.warn('reminders_create osascript failed', {"],
  // Only recognizes shell commands and programs that would script a refused app, so they are stopped; runs nothing itself.
  "src/host/tools/connectorScriptBypassGate.ts": ["const DECIDES = /^(?:osascript|bash|sh|zsh|dash|python[\\d.]*|node|tsx|ts-node|bun|deno|ruby|perl|swift|echo|printf|grep|cat|ssh)$/;", "const RAN_BY_NAME = /\\bosascript\\b/;", "if (name === 'osascript') {"],
  "src/host/tools/programReader.ts": ["{ calls: /^(?:sh|plumbum\\.cmd)\\.osascript$/, from: 0, to: Infinity, program: 'osascript' },", "const RUNS_SCRIPT = /(?:^|\\.)(?:NSAppleScript|OSAScript|initWithSource\\w*|runApple[sS]cript(?:Sync)?)$|^(?:applescript\\.(?:run|AppleScript|execString)|osascript\\.(?:run|osascript|execute))$/;", "const CALL_NAME = /^(?:run|call|check_\\w+|Popen|get\\w*output|system|popen\\w*|spawn\\w*|exec\\w*|posix_spawnp?|create_subprocess_\\w+|\\$shell|capture\\w*|pipeline\\w*|open[23]?|sync|launchedProcess|app|SBApplication|\\w*[wW]ithBundleIdentifier_?|NSAppleScript|OSAScript|initWithSource\\w*|(?:write|append|output)File(?:Sync)?|write\\w*|binwrite|puts|print|end|communicate|createFile|\\$|osascript|execute|execString|AppleScript|runApple[sS]cript(?:Sync)?|say|printf|log|info|copy\\w*|cp\\w*|mv|move\\w*|rename\\w*|replace|symlink(?:Sync)?)$/;"],
  // Existing connector failure logging and safety guidance.
  "src/host/tools/modules/connectors/appleScriptWriteFailure.ts": ["} from '../../../connectors/native/osascript';", "'Do not work around this by running osascript or AppleScript through Bash or any script; tell the user what failed.';", "logger.warn(`${toolName} osascript failed`, {"],
  // Reminders connector execution/failure translation (S4).
  "src/host/tools/modules/connectors/reminders.ts": ["} from '../../../connectors/native/osascript';", "const osascriptFailure = isAppleScriptFailure(error);", "code: osascriptFailure ? failure.code : 'connector_error',", "error: osascriptFailure", "code: osascriptFailure ? failure.code : 'CONNECTOR_FAILED',"],
  // Mail connector execution/failure translation (S4).
  "src/host/tools/modules/connectors/mail.ts": ["} from '../../../connectors/native/osascript';", "const osascriptFailure = isAppleScriptFailure(error);", "code: osascriptFailure ? failure.code : 'connector_error',", "error: osascriptFailure", "code: osascriptFailure ? failure.code : 'CONNECTOR_FAILED',"],
  // Photos connector executes user-requested Apple Events (S4).
  "src/host/connectors/native/photos.ts": ["runAppleScript as runAppleScriptForTarget,", "} from './osascript';", "function runAppleScript(lines: string[]): Promise<string> {", "return runAppleScriptForTarget(lines, { permissionTarget: AUTOMATION_BUNDLE_IDS.photos });", "const output = await runAppleScript([", "const output = await runAppleScript(lines);", "const output = await runAppleScript(lines);", "const output = await runAppleScript(scriptLines);"],
  // Reminders connector execution/failure translation (S4).
  "src/host/connectors/native/reminders.ts": ["runAppleScript as runAppleScriptForTarget,", "} from './osascript';", "async function runAppleScript(lines: string[]): Promise<string> {", "return await runAppleScriptForTarget(lines, { permissionTarget: AUTOMATION_BUNDLE_IDS.reminders });", "const output = await runAppleScript([", "const output = await runAppleScript(lines);", "const output = await runAppleScript([", "const output = await runAppleScript(lines);", "const output = await runAppleScript(lines);", "const output = await runAppleScript(["],
  // Shared existing AppleScript subprocess executor (S4).
  "src/host/connectors/native/osascript.ts": ["// TCC 拒绝 Apple Events 自动化时 osascript 以 errno -1743 退出（典型文案", "* 把 osascript 异常转成一句给用户/模型看的人话。execFile 的 error.message 以", "* \"Command failed: osascript -e <整段脚本>\" 开头，绝不能原样外露；这里只按错误码/信号分类，", "* 是否为 osascript/execFile 失败（而非连接器自己 throw 的参数/平台校验错误）。", "/** 写 host 日志用的排查详情：stderr 优先；否则去掉开头的 \"Command failed: osascript …\" 命令行，截断 300 字。 */", "// 脚本以多个 -e 参数内联，命令行之后的最后几行是 osascript 的 stderr（取末 3 行，避开脚本正文）", "export async function runAppleScript(", "const [command, commandArgs] = (target && devAutomationWaitCommand(target, timeoutMs)) || ['osascript', args];"],
  // Explicit ExcelAutomate request only. The contract below pins the sole caller and fixed script.
  "src/host/tools/modules/excel/numbers.ts": [
    "import { isAppleEventsDenied, runAppleScript } from '../../../connectors/native/osascript';",
    "const output = await runAppleScript([NUMBERS_SCRIPT], {",
  ],
  // Mail refresh before the mail tool lists messages (sync_before_read): builds the script with the shared helpers and
  // runs it through the Mail connector's queue (the sync_before_read line below); no runner of its own, no new prompt surface.
  // Exempt only while the "pre-read Mail refresh" contract below holds.
  "src/host/connectors/native/mailSync.ts": ["} from './osascript';"],
  // Mail connector execution/failure translation (S4).
  "src/host/connectors/native/mail.ts": ["runAppleScript,", "} from './osascript';", "function runMailScript(", "return runAppleScript(lines, {", "return await runMailScript(lines);", "const output = await runMailScript([", "const output = await runMailScript(lines);", "const output = await runMailScript(lines);", "const output = await runMailScript(lines);", "const output = await runMailScript(lines, {", "await runMailScript([", "runMailScript(lines, options).catch((error: unknown) => {"],
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.[cm]?[jt]sx?$/.test(path) ? [path] : [];
  });
}

it('static-contract: diagnosis contains no prompting calls or grant imports', () => {
  const violations: string[] = [];
  for (const file of files('src/host')) {
    const path = relative('.', file).replaceAll('\\', '/');
    if (grantFiles.has(path)) continue;
    const source = readFileSync(file, 'utf8');
    if (/AEDeterminePermissionToAutomateTarget\([^;]*,\s*true\s*\)/.test(source)) violations.push(path);
    if (path !== 'src/host/ipc/envAssist.ipc.ts' && /from\s*['"][^'"]*grants\//.test(source)) violations.push(path);
    if (path.startsWith(probes)) {
      // Required bridge declarations describe both native interfaces. They execute
      // nothing; all imports and all executable statements are scanned unchanged.
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const executable = ast.statements.filter((node) => !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node))
        .map((node) => node.getFullText(ast)).join('\n');
      if (forbidden.test(executable) || /PromptingBridge|grants\//.test(executable)) violations.push(path);
    } else {
      const remaining = [...(legacyLines[path] ?? [])];
      for (const line of source.split('\n')) {
        if (!forbidden.test(line) && !/PromptingBridge/.test(line)) continue;
        const index = remaining.indexOf(line.trim());
        if (index < 0) violations.push(`${path}: ${line.trim()}`);
        else remaining.splice(index, 1);
      }
    }
  }
  expect(violations, 'prompting symbols outside the grant boundary').toEqual([]);
});

/** What a tracked name is doing where it sits. */
function roleOf(node: ts.Node, ast: ts.SourceFile): string {
  const { parent } = node;
  if (ts.isImportSpecifier(parent)) return 'import';
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return 'declaration';
  if (ts.isCaseClause(parent)) return 'case label';
  if (ts.isCallExpression(parent)) return parent.expression === node ? 'call' : `argument of ${parent.expression.getText(ast)}`;
  return ts.SyntaxKind[parent.kind];
}

/** Where a tracked name sits: enclosing functions, objects and case clauses, then its role. */
function siteOf(node: ts.Node, ast: ts.SourceFile): string {
  const scopes: string[] = [];
  for (let at = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name && at.name !== node) scopes.unshift(at.name.getText(ast));
    else if (ts.isVariableDeclaration(at) && at.initializer && ts.isObjectLiteralExpression(at.initializer)) scopes.unshift(at.name.getText(ast));
    else if (ts.isCaseClause(at) && at.expression !== node) scopes.unshift(`case ${at.expression.getText(ast)}`);
  }
  return `${scopes.length > 0 ? `${scopes.join(' > ')}: ` : ''}${roleOf(node, ast)} ${node.getText(ast)}`;
}

function trackedSites(tracked: RegExp): string[] {
  const exact = new RegExp(`^(?:${tracked.source})$`);
  const sites: string[] = [];
  for (const file of files('src')) {
    const source = readFileSync(file, 'utf8');
    if (!tracked.test(source)) continue;
    const path = relative('.', file).replaceAll('\\', '/');
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && exact.test(node.text)) sites.push(`${path}: ${siteOf(node, ast)}`);
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  return sites.sort();
}

it('static-contract: only the automate branch can request the Numbers script', () => {
  expect(trackedSites(/executeNumbers|NUMBERS_SCRIPT/)).toEqual([
    "src/host/tools/modules/excel/excelAutomate.ts: executeExcelAutomate > case 'automate': call executeNumbers",
    "src/host/tools/modules/excel/excelAutomate.ts: import executeNumbers",
    "src/host/tools/modules/excel/numbers.ts: declaration executeNumbers",
    "src/host/tools/modules/excel/numbers.ts: import NUMBERS_SCRIPT",
    "src/host/tools/modules/excel/numbers.ts: invoke: ArrayLiteralExpression NUMBERS_SCRIPT",
    "src/host/tools/modules/excel/numbersScript.ts: VariableDeclaration NUMBERS_SCRIPT",
  ]);
});

// The mailSync.ts and sync_before_read entries above are exempt only while the pre-read Mail refresh keeps one
// dispatcher (the Mail connector's sync_before_read case) and one requester (the mail tool, inside executeMail after
// the call's permission check, for list_messages only). The model cannot name the action, nothing else in src asks for
// it (no poller, index, IPC or cron path), and the refresh module has no way to run a script except the runner it is given.
it('static-contract: the pre-read Mail refresh runs only inside an approved mail tool call', () => {
  const tracked = /sync_before_read|syncMailAccountsBeforeRead|syncBeforeList/;
  expect(trackedSites(tracked), 'every place in src that names the pre-read Mail refresh').toEqual([
    "src/host/connectors/native/mail.ts: import syncMailAccountsBeforeRead",
    "src/host/connectors/native/mail.ts: mailConnector > execute > case 'sync_before_read': call syncMailAccountsBeforeRead",
    "src/host/connectors/native/mail.ts: mailConnector > execute: case label 'sync_before_read'",
    "src/host/connectors/native/mailSync.ts: declaration syncMailAccountsBeforeRead",
    "src/host/tools/modules/connectors/mail.ts: declaration syncBeforeList",
    "src/host/tools/modules/connectors/mail.ts: executeMail: call syncBeforeList",
    "src/host/tools/modules/connectors/mail.ts: syncBeforeList: argument of connector.execute 'sync_before_read'",
  ]);

  // The one request comes after a refused call has already returned, and only for list_messages.
  const toolPath = 'src/host/tools/modules/connectors/mail.ts';
  const tool = ts.createSourceFile(toolPath, readFileSync(toolPath, 'utf8'), ts.ScriptTarget.Latest, true);
  const executeMail = tool.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'executeMail');
  const body = executeMail?.body?.statements ?? [];
  const permit = body.findIndex((node) => node.getText(tool) === 'const permit = await canUseTool(schema.name, args);');
  const refused = body.findIndex((node) => ts.isIfStatement(node) && node.expression.getText(tool) === '!permit.allow'
    && ts.isBlock(node.thenStatement) && node.thenStatement.statements.length === 1 && ts.isReturnStatement(node.thenStatement.statements[0]));
  const request = body.findIndex((node) => node.getText(tool).includes('syncBeforeList('));
  expect(permit, 'executeMail asks canUseTool').toBeGreaterThanOrEqual(0);
  expect(refused, 'a refused call returns right after the permission check').toBe(permit + 1);
  expect(request, 'the refresh is requested after that return').toBeGreaterThan(refused);
  let guard: ts.Node = body[request];
  const findCall = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(tool) === 'syncBeforeList') guard = node;
    else ts.forEachChild(node, findCall);
  };
  findCall(body[request]);
  while (!ts.isConditionalExpression(guard) && !ts.isIfStatement(guard) && guard !== body[request]) guard = guard.parent;
  const condition = ts.isConditionalExpression(guard) ? guard.condition : ts.isIfStatement(guard) ? guard.expression : undefined;
  expect(condition?.getText(tool), 'only list_messages asks for the refresh').toBe("action === 'list_messages'");

  // The refresh module imports no AppleScript runner: only the shared constants, the logger, the reader of
  // Mail's sync log and the pure AppleScript helpers.
  const importsOf = (path: string) => {
    const module = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    return module.statements.filter(ts.isImportDeclaration).map((node) => {
      const names = node.importClause?.namedBindings;
      const list = names && ts.isNamedImports(names) ? names.elements.map((item) => item.getText(module)).join(', ') : names?.getText(module);
      return `${(node.moduleSpecifier as ts.StringLiteral).text}: ${node.importClause?.name?.text ?? ''}${list ?? ''}`;
    });
  };
  expect(importsOf('src/host/connectors/native/mailSync.ts'), 'what the refresh module imports').toEqual([
    '../../../shared/constants: MAIL_APP_SYNC',
    '../../services/infra/logger: createLogger',
    './mailSyncLog: readInboxSyncLog',
    './osascript: appleScriptFailureLogDetail, describeAppleScriptFailure, escapeAppleScriptString, parseAppleScriptDate, sharedAppleScriptHandlers',
  ]);
  // The sync-log reader sends nothing to Mail: it only starts the system `log` tool, which reads the log.
  const logPath = 'src/host/connectors/native/mailSyncLog.ts';
  expect(importsOf(logPath), 'what the sync-log reader imports').toEqual([
    'child_process: execFile',
    'util: promisify',
    '../../../shared/constants: MAIL_APP_SYNC',
  ]);
  const logModule = ts.createSourceFile(logPath, readFileSync(logPath, 'utf8'), ts.ScriptTarget.Latest, true);
  const started: string[] = [];
  const findRuns = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(logModule) === 'execFileAsync') started.push(node.arguments[0]?.getText(logModule) ?? '');
    ts.forEachChild(node, findRuns);
  };
  findRuns(logModule);
  expect(started, 'the only process the sync-log reader starts').toEqual(["'log'"]);
});

it('static-contract: probes never contain /grant strings and grants never contain /passive strings', () => {
  const violations: string[] = [];
  const scanDirForRouteStrings = (dir: string, forbiddenRouteFragment: string) => {
    for (const file of files(dir)) {
      const path = relative('.', file).replaceAll('\\', '/');
      const source = readFileSync(file, 'utf8');
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node): void => {
        if (ts.isStringLiteralLike(node) && node.text.includes(forbiddenRouteFragment)) {
          violations.push(`${path}: ${JSON.stringify(node.text)}`);
        } else if (ts.isTemplateExpression(node)) {
          if (node.head.text.includes(forbiddenRouteFragment)) {
            violations.push(`${path}: ${JSON.stringify(node.head.text)}`);
          }
          for (const span of node.templateSpans) {
            if (span.literal.text.includes(forbiddenRouteFragment)) {
              violations.push(`${path}: ${JSON.stringify(span.literal.text)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
  };
  scanDirForRouteStrings('src/host/permissions/envAssist/probes', '/grant');
  scanDirForRouteStrings('src/host/permissions/envAssist/grants', '/passive');
  expect(violations, 'cross-boundary /grant or /passive route strings').toEqual([]);
});
