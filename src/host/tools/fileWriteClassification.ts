import { EXCEL_READ_ACTIONS, EXCEL_WRITE_ACTIONS } from '../../shared/constants/excelActions';
import { materializeExcelGenerateOutput, resolveExcelWriteTargets } from './modules/excel/resolveExcelWriteTargets';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ClassificationContext, ClassificationResult } from './permissionClassifier';
import { createHostReason, HostReasonCode, PermissionRequestReason } from '../../shared/contract/permission';
import { createTraceStep } from '../security/decisionTraceBuilder';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { isProtectedWritePath } from '../sandbox/sensitivePaths';
import { CANONICAL_HOME_DIR, isPathInside } from './permissionClassifierShell';
import { GENERATOR_WRITE_TOOLS, writeTargetPathOf } from './writeTargetPath';
import { resolveToolWriteTargets } from './writeTargets';
import { connectorWriteAskClassification } from './connectorTokenWrite';
import { isNonLocalWriteTool, requiresScheduleWriteGrant } from '../cron/cronWriteGrant';
import { isTaskOutputPathAuthorized, taskOutputDirectoryForShell } from '../permissions/taskOutputDirectory';
import { directiveMemoryGrantSkipsOutsideProjectAsk } from '../memory/directiveMemoryOutsideWriteExemption';
import { isExternalSideEffectTool } from './externalSideEffect';
import { isBashToolName } from './toolNames';
import { expandTilde } from './utils/resolveInputPath';

// 写入工具名映射
const WRITE_TOOLS = new Set([
  'write_file',
  'Write',
  'append_file',
  'Append',
  'edit_file',
  'Edit',
  // 表格卡第二张工作表走 DocEdit（file_path）。它不在 Jev 扩桶里，规则落空就
  // 一律 ask；无工作区的新会话没有人点批准。与 Edit 同一条路径判据：工作区内放行，
  // 区外和受保护路径仍 ask。
  'DocEdit',
  // Office 一轮文件交付的原生生成器（output_path）。不进写入桶就落到 LLM 分类器
  // 兜底 → ask，无头新会话没人点批准（r4 实测 docx_generate 卡审批 34s 后整轮取消）。
  // 产物路径判据与 Edit 一致：工作区内放行，区外/受保护路径仍 ask。
  'docx_generate',
  'excel_generate',
]);

// Edit/edit_file 按字面目录名解析 `~`（multiEdit）。其余写入工具先展开，
// 分类看到的路径必须和落盘路径是同一条。
const LITERAL_TILDE_WRITE_TOOLS = new Set(['Edit', 'edit_file']);

function classifiedWritePath(toolName: string, filePath: string, workingDirectory: string): string {
  const expanded = WRITE_TOOLS.has(toolName) && !LITERAL_TILDE_WRITE_TOOLS.has(toolName)
    ? expandTilde(filePath)
    : filePath;
  return path.resolve(workingDirectory, expanded);
}

/** Host-only policy input for the subagent's outside-workdir gate. */
export function isTaskOutputFileWriteAuthorized(toolName: string, args: Record<string, unknown>, context: ClassificationContext): boolean {
  const target = writeTargetPathOf(toolName, args);
  return WRITE_TOOLS.has(toolName) && Boolean(target && isTaskOutputPathAuthorized({
    sessionId: context.sessionId, mode: context.permissionMode, target, cwd: context.workingDirectory,
  }));
}

/** Keep the full-access filesystem checks on canonical write destinations. */
export function fullAccessConfirmationReason(
  toolName: string,
  params: Record<string, unknown>,
  context: ClassificationContext,
  canonicalTargets?: readonly string[],
) {
  if (context.permissionMode !== 'bypassPermissions') return undefined;
  if (isExternalSideEffectTool(toolName)) return PermissionRequestReason.OutboundSend;
  if (context.permissionLevel === 'read'
    || (toolName === 'ExcelAutomate' && EXCEL_READ_ACTIONS.has(String(params.action ?? '')))) return undefined;
  const definition = context.toolDefinition;
  const targets = canonicalTargets ?? (definition
    ? resolveToolWriteTargets({ definition, params, workingDirectory: context.workingDirectory }).targets
    : []);
  return fullAccessFileWriteReason(toolName, params, context, targets);
}

function fullAccessFileWriteReason(
  toolName: string,
  params: Record<string, unknown>,
  context: ClassificationContext,
  protectedTargets: readonly string[],
): PermissionRequestReason.ProtectedSettingsWrite | PermissionRequestReason.FileWriteOutsideHome | undefined {
  const { toolDefinition: definition, workingDirectory } = context;
  const rawTarget = WRITE_TOOLS.has(toolName) ? writeTargetPathOf(toolName, params) : undefined;
  const lexicalTarget = rawTarget ? classifiedWritePath(toolName, rawTarget, workingDirectory) : undefined;
  const excelUsesWorkingDirectory = toolName === 'ExcelAutomate'
    && params.action === 'generate' && params.output_path === undefined;
  const localTargets = excelUsesWorkingDirectory ? [workingDirectory]
    : toolName === 'ExcelAutomate' ? resolveExcelWriteTargets(params, workingDirectory)
      : lexicalTarget ? [lexicalTarget] : [];
  const canonicalTargets = localTargets.map((target) => resolveCanonicalRunPath(target));
  const declaredTargets = definition ? resolveToolWriteTargets({
    definition,
    params: lexicalTarget && LITERAL_TILDE_WRITE_TOOLS.has(toolName) ? { ...params, file_path: lexicalTarget } : params,
    workingDirectory,
    declaredOnly: true,
  }).targets : [];
  const targets = [...canonicalTargets, ...declaredTargets];
  const projectRoot = context.workspaceRoot ?? workingDirectory;
  // An atomic write can replace the link itself. Check the protected filename
  // as well as its destination before releasing the write.
  if ([...new Set([...localTargets, ...protectedTargets, ...targets])]
    .some((target) => isProtectedWritePath(target, { projectRoot, homeDir: CANONICAL_HOME_DIR }))) {
    return PermissionRequestReason.ProtectedSettingsWrite;
  }
  const shell = isBashToolName(toolName);
  const outsideHome = targets.filter((target) =>
    !(shell && target === os.devNull) && !isPathWithinRoot(target, CANONICAL_HOME_DIR));
  if (!outsideHome.length) return undefined;
  const shellGrant = shell && typeof params.command === 'string'
    ? taskOutputDirectoryForShell(context.sessionId, 'bypassPermissions', params.command)
    : undefined;
  const authorized = outsideHome.every((target) => shellGrant
    ? isPathWithinRoot(target, shellGrant)
    : Boolean(lexicalTarget && canonicalTargets.includes(target)
      && isTaskOutputFileWriteAuthorized(toolName, { file_path: lexicalTarget }, context)));
  return authorized ? undefined : PermissionRequestReason.FileWriteOutsideHome;
}

// 生成器类写入工具的路径是可选参数：缺省时产物落在会话工作目录（resolveInputPath
// 对 fileName 的行为），按 workingDirectory 本身参与边界判断即可。

function outsideProjectWriteAsk(
  toolName: string,
  resolved: string,
  startTime: number,
  context: ClassificationContext,
): ClassificationResult {
  if (directiveMemoryGrantSkipsOutsideProjectAsk(context.directiveMemoryWrite, resolved, context.workingDirectory)) {
    const reason = 'directive memory write already confirmed for this call';
    return {
      decision: 'approve',
      reason,
      confidence: 1,
      cached: false,
      bypassCache: true,
      traceStep: createTraceStep('permission_classifier', 'directive_memory_grant', 'allow', reason, startTime),
    };
  }
  const reason = `写入项目目录外: ${resolved}`;
  return {
    decision: 'ask',
    reason,
    hostReason: createHostReason(
      HostReasonCode.PermissionFileOutsideWorkspaceConfirmationRequired,
      reason,
      { toolName, path: resolved },
    ),
    confidence: 0.9,
    cached: false,
    bypassCache: true,
    traceStep: createTraceStep('permission_classifier', 'W3: outside_project', 'ask', reason, startTime),
    trustBoundary: true,
  };
}

function protectedWriteAsk(
  toolName: string,
  resolved: string,
  startTime: number,
): ClassificationResult {
  const reason = `protected write path requires confirmation: ${resolved}`;
  return {
    decision: 'ask',
    reason,
    hostReason: createHostReason(
      HostReasonCode.PermissionPolicyConfirmationRequired,
      reason,
      { toolName, path: resolved },
    ),
    confidence: 1,
    cached: false,
    traceStep: createTraceStep('permission_classifier', 'W0: protected_write_path', 'ask', reason, startTime),
    trustBoundary: true,
  };
}

/** The sole workspace-file approval decision, also used before executor shortcuts. */
export async function classifyFileWrite(
  toolName: string,
  args: Record<string, unknown>,
  context: ClassificationContext,
  startTime: number,
): Promise<ClassificationResult | null> {
  const excelAction = typeof args.action === 'string' ? args.action : '';
  const excelWrite = toolName === 'ExcelAutomate' && EXCEL_WRITE_ACTIONS.has(excelAction);
  if (toolName === 'ExcelAutomate' && !excelWrite) {
    if (EXCEL_READ_ACTIONS.has(excelAction)) return { decision: 'approve', reason: 'Excel read action', confidence: 1, cached: false };
    return { decision: 'ask', reason: 'Excel automation or unknown action requires confirmation', confidence: 1, cached: false, trustBoundary: true };
  }
  if (!excelWrite && !WRITE_TOOLS.has(toolName)) return classifyOtherScheduledWrite(toolName, args, context, startTime);
  if (!context.workspaceRoot && GENERATOR_WRITE_TOOLS.has(toolName)) return null;
  const scheduled = await requiresScheduleWriteGrant(context.sessionId);
  // Keep the original lexical-path policy authoritative. The descriptor resolver
  // canonicalizes symlinks, which must not turn an in-folder escape into /tmp approval.
  if (excelWrite) materializeExcelGenerateOutput(args);
  const excelTargets = excelWrite ? resolveExcelWriteTargets(args, context.workingDirectory) : undefined;
  const policyTarget = excelWrite ? excelTargets?.[0] : writeTargetPathOf(toolName, args);
  const originalPolicy = policyTarget ? classifyTarget(toolName, policyTarget, context, startTime) : undefined;
  if (originalPolicy && originalPolicy.decision !== 'approve') return { ...originalPolicy, bypassCache: scheduled || originalPolicy.bypassCache };
  const assessment = !excelWrite && scheduled && context.toolDefinition
    ? resolveToolWriteTargets({ definition: context.toolDefinition, params: args, workingDirectory: context.workingDirectory })
    : undefined;
  // Legacy callers without a definition retain their existing path semantics. Optional
  // generators have an implicit cwd destination; never use that default for malformed input.
  const fallback = !scheduled || !context.toolDefinition || (GENERATOR_WRITE_TOOLS.has(toolName) && args.output_path === undefined)
    ? writeTargetPathOf(toolName, args) : undefined;
  const targets = excelTargets ?? (assessment?.targets.length ? assessment.targets : fallback ? [fallback] : []);
  if (!targets.length || assessment?.uncertain.length) {
    const reason = 'File write target is missing or uncertain';
    return { decision: 'ask', reason, confidence: 0.5, cached: false, bypassCache: scheduled, trustBoundary: excelWrite || undefined,
      scheduleWriteTargets: scheduled ? [] : undefined,
      traceStep: createTraceStep('permission_classifier', 'W0: no_path', 'ask', reason, startTime) };
  }
  const results = targets.map((target) => classifyTarget(toolName, target, context, startTime));
  if (scheduled && !policyTarget) {
    const outside = results.findIndex((result) => !result.workspaceWrite);
    if (outside >= 0) return { ...outsideProjectWriteAsk(toolName, targets[outside], startTime, context), bypassCache: true };
  }
  const boundary = results.find((result) => result.decision !== 'approve');
  if (boundary) return { ...boundary, bypassCache: scheduled || boundary.bypassCache };
  const writesWorkspace = results.some((result) => result.workspaceWrite);
  if (writesWorkspace && scheduled) {
    const reason = 'Scheduled workspace file writes require an explicit folder grant';
    return { decision: 'ask', reason, confidence: 1, cached: false, bypassCache: scheduled,
      scheduleWriteTargets: targets.map((target) => classifiedWritePath(toolName, target, context.workingDirectory)),
      traceStep: createTraceStep('permission_classifier', 'schedule_write_grant', 'ask', reason, startTime) };
  }
  const { workspaceWrite: _workspaceWrite, ...result } = results[0];
  return { ...result, bypassCache: excelWrite || scheduled || result.bypassCache };
}

/**
 * Every other write-level tool (pdf_generate, ExcelAutomate, ppt_edit, chart_generate, ...) keeps its
 * normal classification, except that an in-workspace target in a scheduled session needs the folder
 * grant. Strictly tightening: outside/protected/unknown targets are left to the existing policy.
 */
async function classifyOtherScheduledWrite(
  toolName: string,
  args: Record<string, unknown>,
  context: ClassificationContext,
  startTime: number,
): Promise<ClassificationResult | null> {
  const def = context.toolDefinition;
  if (!context.workspaceRoot || (context.permissionLevel ?? def?.permissionLevel) !== 'write'
    || !await requiresScheduleWriteGrant(context.sessionId)) return null;
  const described = def ? resolveToolWriteTargets({ definition: def, params: args, workingDirectory: context.workingDirectory }).targets : [];
  const keyed = writeTargetPathOf(toolName, args);
  const targets = [...new Set([...described, ...(keyed ? [keyed] : [])])];
  if (!targets.some((target) => classifyTarget(toolName, target, context, startTime).workspaceWrite)) return null;
  // Connector / MCP / external-side-effect tools keep their own trust-boundary ask (a folder grant
  // must not answer it) but still count as grant-required so skill/tool-run/bypass shortcuts stay closed.
  if (isNonLocalWriteTool(toolName)) {
    const own = connectorWriteAskClassification(toolName, args, 'write', startTime);
    const reason = own?.reason ?? 'External or MCP write needs your confirmation';
    return { ...own, decision: 'ask', reason, confidence: 1, cached: false, bypassCache: true,
      trustBoundary: true, scheduleWriteTargets: [],
      traceStep: own?.traceStep ?? createTraceStep('permission_classifier', 'schedule_non_local_write', 'ask', reason, startTime) };
  }
  const reason = 'Scheduled workspace file writes require an explicit folder grant';
  return { decision: 'ask', reason, confidence: 1, cached: false, bypassCache: true,
    scheduleWriteTargets: targets.map((target) => classifiedWritePath(toolName, target, context.workingDirectory)),
    traceStep: createTraceStep('permission_classifier', 'schedule_write_grant', 'ask', reason, startTime) };
}

function classifyTarget(
  toolName: string,
  filePath: string,
  context: ClassificationContext,
  startTime: number
): ClassificationResult & { workspaceWrite?: true } {
  const candidate = classifiedWritePath(toolName, filePath, context.workingDirectory);
  const resolved = resolveCanonicalRunPath(candidate);
  const workspaceBoundary = context.workspaceRoot
    ? path.resolve(context.workspaceRoot)
    : undefined;
  const workspace = workspaceBoundary
    ? resolveCanonicalRunPath(workspaceBoundary)
    : undefined;
  if (isProtectedWritePath(resolved, { homeDir: CANONICAL_HOME_DIR, projectRoot: workspace })) {
    return protectedWriteAsk(toolName, resolved, startTime);
  }
  if (isTaskOutputFileWriteAuthorized(toolName, { file_path: candidate }, context)) {
    return { decision: 'approve', reason: 'task_output_directory', confidence: 1, cached: false, bypassCache: true,
      traceStep: createTraceStep('permission_classifier', 'task_output_directory', 'allow', 'Explicit output directory for this task', startTime) };
  }
  if (!workspaceBoundary || !workspace) return outsideProjectWriteAsk(toolName, resolved, startTime, context);
  // 任务目录就是家目录时，家目录里的文件不是「项目目录内」。否则 ~/x.txt 展开后仍会自动放行。
  if (isPathInside(resolved, workspace) && workspace !== CANONICAL_HOME_DIR) {
    return { decision: 'approve', reason: '写入项目目录内', confidence: 0.95, cached: false, workspaceWrite: true };
  }
  // Symlink that looks in-workspace but resolves outside is a boundary escape;
  // check before the /tmp allowlist so a link into /tmp cannot become implicit approval.
  if (isPathInside(candidate, workspaceBoundary)) return outsideProjectWriteAsk(toolName, resolved, startTime, context);
  if (toolName === 'ExcelAutomate') return outsideProjectWriteAsk(toolName, resolved, startTime, context);
  const tmpRoot = resolveCanonicalRunPath(os.tmpdir());
  if (
    isPathWithinRoot(resolved, tmpRoot)
    || (process.platform !== 'win32' && isPathWithinRoot(resolved, '/tmp'))
  ) {
    return { decision: 'approve', reason: '写入临时目录', confidence: 0.95, cached: false };
  }
  return outsideProjectWriteAsk(toolName, resolved, startTime, context);
}
