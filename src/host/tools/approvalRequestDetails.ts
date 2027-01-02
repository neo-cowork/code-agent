import type { PermissionRequestData, ToolContext, ToolExecutionResult } from './types';
import type { PermissionRequest } from '../../shared/contract/permission';
import type { ValidationResult } from '../security';
import type { RunContext } from '../runtime/runContext';
import type { ClassificationResult } from './permissionClassifier';
import type { PluginToolOrigin } from '../plugins/pluginToolOrigin';
import { type CuaSensitiveStep, stripSensitiveStepParams } from '../permissions/cuaSensitiveStep';
import type { ComputerTargetApp } from '../permissions/computerAppTarget';
import { getPermissionModeManager } from '../permissions/modes';
import { resolveEffectiveSessionMode } from '../permissions/runPolicySnapshot';
import { isExternalSideEffectTool } from './externalSideEffect';
import { OUTBOUND_MASK_REASON_LINE, type OutboundMaskResult } from './outboundGuard';
import { mailDraftRecipientError } from './modules/connectors/mailRecipientCheck';
import { classifyToolPath } from './utils/toolPathKind';
import { resolveFileTargetKind } from '../permissions/fileTargetKind';
import { computeDeleteImpact } from './deleteImpact';
import { getSandboxManager } from '../sandbox';
import { computeLedgerArgsSurvival } from '../agent/parkedApprovalSurvival';
import { getConfirmationGate } from '../agent/confirmationGate';
import {
  resolveOsSandboxDecision,
  type OsSandboxPermissionMode,
} from '../sandbox/osSandboxPolicy';
import { isBashToolName } from './toolNames';
import { canParkUnstartedNativeWrite, parkUnstartedNativeWrite } from '../agent/runtime/envBlockedTurn';
import { observeNativeAutomation } from '../permissions/envAssist/nativeToolPermission';
import { withConnectorReconnectGuidance } from './dispatch/connectorReconnectGuidance';

interface ApprovalRequestDetailsInputs {
  params: Record<string, unknown>;
  executionToolName: string;
  policyToolName: string;
  requestedToolName: string;
  commandValidation: ValidationResult | undefined;
  scheduleWriteGrantRequired: boolean;
  scheduledWrite: ClassificationResult | null;
  pluginOrigin: PluginToolOrigin | undefined;
  pluginId: string | undefined;
  outboundMask: OutboundMaskResult;
  deterministicAskReason: string | undefined;
  bashWorkingDirectory: string;
  effectiveSessionId: string | undefined;
  effectiveRunId: string | undefined;
  approvalQuoteMessageId: string | undefined;
  options: Pick<ToolContext, 'currentToolCallId' | 'sourceMessageId' | 'abortSignal'>;
  cuaSensitiveStep: CuaSensitiveStep | null;
  exactCommandTarget: string | null | undefined;
  folderGrant: string | undefined;
  standingGrantTarget: string | null;
  preAskBlocked: boolean;
  computerApp: ComputerTargetApp | null;
  browserSessionGrant: PermissionRequest['details']['browserSessionGrant'];
  context: Pick<ToolContext, 'requiresOsWriteFence'>;
  executionCwd: () => string;
  runContext: RunContext | undefined;
}

export async function decorateApprovalRequest(
  permissionRequest: PermissionRequestData,
  inputs: ApprovalRequestDetailsInputs,
): Promise<
  | { kind: 'early'; result: ToolExecutionResult }
  | { kind: 'request'; request: PermissionRequestData }
> {
  const {
    params,
    executionToolName,
    policyToolName,
    requestedToolName,
    commandValidation,
    scheduleWriteGrantRequired,
    scheduledWrite,
    pluginOrigin,
    pluginId,
    outboundMask,
    deterministicAskReason,
    bashWorkingDirectory,
    effectiveSessionId,
    effectiveRunId,
    approvalQuoteMessageId,
    options,
    cuaSensitiveStep,
    exactCommandTarget,
    folderGrant,
    standingGrantTarget,
    preAskBlocked,
    computerApp,
    browserSessionGrant,
    context,
    executionCwd,
    runContext,
  } = inputs;

  delete permissionRequest.details.pathDisplay;
  const displayTarget = [permissionRequest.details.path, permissionRequest.details.filePath, params.file_path]
    .find((v): v is string => typeof v === 'string' && v.length > 0);
  const pathDisplay = displayTarget ? classifyToolPath(displayTarget) : undefined;
  if (pathDisplay) permissionRequest.details.pathDisplay = pathDisplay;
  // Batch targets (image_analyze paths[]): one host classification per entry, aligned by index.
  delete permissionRequest.details.pathDisplays;
  if (Array.isArray(params.paths)) {
    const pathDisplays = params.paths.map((entry) => (typeof entry === 'string' ? classifyToolPath(entry) : undefined));
    if (pathDisplays.some(Boolean)) permissionRequest.details.pathDisplays = pathDisplays;
  }
  // 日历写回：批准卡的补充信息（默认日历名 / 要改或删那条的标题时间）只在这唯一一次审批里补，不改 params
  // Only the host enrichment may label display-only calendar snapshot fields or state what an event holds now.
  delete permissionRequest.details.calendarApprovalSnapshotFields;
  delete permissionRequest.details.calendarApprovalOriginal;
  if (executionToolName.startsWith('calendar_')) {
    const { calendarApprovalDetails, calendarUpdateMissingStart, calendarUpdateNoChangeError } = await import('./modules/connectors/calendarApprovalDetails');
    const noChangeError = executionToolName === 'calendar_update_event' ? calendarUpdateNoChangeError(params) : null;
    if (noChangeError) return { kind: 'early', result: { success: false, error: noChangeError, metadata: { code: 'INVALID_ARGS' } } };
    const missingStart = executionToolName === 'calendar_update_event' ? calendarUpdateMissingStart(params) : null;
    if (missingStart) return { kind: 'early', result: { success: false, ...missingStart, metadata: { code: 'INVALID_ARGS' } } };
    try {
      const enriched = await calendarApprovalDetails(executionToolName, params);
      Object.assign(permissionRequest.details, enriched);
      // 补齐快照 title/calendar/时间后立即重建 preview，覆写 toolExecutor 在 decorateApprovalRequest 前预挂的初始 confirmationPreview，
      // 确保 calendar_delete_event / calendar_update_event 不残留旧 UID/Event ID。
      if (Object.keys(enriched).length > 0) {
        const rebuilt = getConfirmationGate().buildPreview(
          executionToolName,
          permissionRequest.details as Record<string, unknown>,
        );
        if (rebuilt) permissionRequest.details.preview = rebuilt;
      }
    } catch (error) {
      // 要改 / 删的日程找不到：不弹一张说不清是哪条的卡，直接让模型重新 list_events
      return { kind: 'early', result: { success: false, error: error instanceof Error ? error.message : String(error), metadata: { code: 'CALENDAR_EVENT_NOT_FOUND' } } };
    }
  }
  if (executionToolName === 'reminders_update' || executionToolName === 'reminders_delete') {
    if (executionToolName === 'reminders_delete') { delete permissionRequest.details.title; delete permissionRequest.details.remind_at_ms; }
    const { remindersApprovalDetails, remindersAutomationFailureResult, remindersUpdateNoChangeError } = await import('./modules/connectors/remindersApprovalDetails');
    // 空更新（模型只传了认不出的字段名）：不弹一张拿旧时间冒充修改的卡，直接让模型补字段重试。
    const noChangeError = executionToolName === 'reminders_update' ? remindersUpdateNoChangeError(params) : null;
    if (noChangeError) return { kind: 'early', result: { success: false, error: noChangeError, metadata: { code: 'INVALID_ARGS' } } };
    const previewSignal = options.abortSignal ?? new AbortController().signal;
    const canParkPreview = canParkUnstartedNativeWrite(effectiveRunId);
    const preview = await observeNativeAutomation(executionToolName, effectiveRunId, previewSignal, async () => {
      try {
        return { ok: true as const, details: await remindersApprovalDetails(executionToolName, params, canParkPreview) };
      } catch (error) {
        const permission = remindersAutomationFailureResult(executionToolName, error);
        return permission
          ? { ok: false as const, code: permission.code, permission, error }
          : { ok: false as const, error };
      }
    }, canParkPreview);
    if (preview.ok) {
      Object.assign(permissionRequest.details, preview.details);
    } else if (!('permission' in preview) || !preview.permission) {
      return { kind: 'early', result: { success: false, error: preview.error instanceof Error ? preview.error.message : String(preview.error) } };
    } else {
      const failure = withConnectorReconnectGuidance(executionToolName, preview.permission);
      if (failure.ok) throw new Error('Unexpected successful Reminders permission result', { cause: preview.error });
      await parkUnstartedNativeWrite({ toolName: executionToolName, code: failure.code, runId: effectiveRunId, toolCallId: options.currentToolCallId,
        sourceMessageId: options.sourceMessageId ?? approvalQuoteMessageId, signal: options.abortSignal });
      return { kind: 'early', result: { success: false, error: failure.error, userMessage: failure.userMessage, metadata: { ...failure.meta, code: failure.code } } };
    }
  }
  // 邮件草稿/发送没有真实收件人：不弹一张批了也必然失败的卡，直接让模型去问用户要地址。
  const mailRecipientTool = executionToolName === 'mail_draft' || executionToolName === 'mail_send' ? executionToolName : null;
  const mailRecipientError = mailRecipientTool ? mailDraftRecipientError(params, mailRecipientTool) : null;
  if (mailRecipientError) return { kind: 'early', result: { success: false, error: mailRecipientError, metadata: { code: 'MAIL_RECIPIENT_REQUIRED' } } };
  // Never trust an identically named model argument in the default request branch.
  delete permissionRequest.details.scheduleWriteTargets;
  if (scheduleWriteGrantRequired) permissionRequest.details.scheduleWriteTargets = scheduledWrite?.scheduleWriteTargets;
  if (pluginOrigin) {
    Object.assign(permissionRequest.details, pluginOrigin);
  } else if (pluginId) {
    // builtin 工具：参数自带的 pluginId/pluginName 会随 { ...params } 进 details（schema 根上
    // 不剥额外字段），把审批卡来源伪造成「来自插件《…》」——必须删掉。
    delete permissionRequest.details.pluginId;
    delete permissionRequest.details.pluginName;
  }
  // 出站掩码命中：审批 reason 注明一行，可信标记供桌面卡双语提示。
  if (outboundMask.redacted) {
    permissionRequest.details.outboundMasked = true;
    permissionRequest.reason = [permissionRequest.reason, OUTBOUND_MASK_REASON_LINE]
      .filter(Boolean)
      .join('；');
  } else {
    delete permissionRequest.details.outboundMasked;
  }
  if (
    permissionRequest.type === 'file_read'
    || permissionRequest.type === 'file_write'
    || permissionRequest.type === 'file_edit'
  ) {
    // Append 直写穿透（fs.appendFile 跟 symlink 到目标）；file_read 同样跟随链接。
    // 其余写类工具走 atomicWriteFile 的 rename，替换的是链接/节点本身。
    // Edit 不展开 ~（multiEdit 的字面语义，权限分类器也按字面放行），两侧必须一致。
    permissionRequest.details.targetKind = resolveFileTargetKind(
      permissionRequest.details.path
        ?? permissionRequest.details.filePath
        ?? params.file_path
        ?? params.path,
      executionCwd(),
      {
        writeMode: permissionRequest.tool === 'Append' || permissionRequest.type === 'file_read'
          ? 'write-through'
          : 'atomic-replace',
        expandTilde: permissionRequest.tool !== 'Edit',
      },
    );
  }
  if (deterministicAskReason) {
    const risk = permissionRequest.details.commandRiskLevel;
    permissionRequest.reason = risk === 'high' || risk === 'critical'
      ? [permissionRequest.reason, deterministicAskReason].filter(Boolean).join('；')
      : deterministicAskReason;
  }
  // 删除影响盘点抽到 deleteImpact.ts：与渲染层共用 shared/rmCommandTargets 的解析，
  // 多目标确切命令求和、通配符/变量/管道一律缺省，绝不定格成 1。
  const deleteImpact = commandValidation && typeof params.command === 'string'
    ? await computeDeleteImpact(params.command, commandValidation.securityFlags, bashWorkingDirectory)
    : undefined;
  if (deleteImpact) {
    permissionRequest.details.affectedPath = deleteImpact.affectedPath;
    if (deleteImpact.affectedFileCount !== undefined) {
      permissionRequest.details.affectedFileCount = deleteImpact.affectedFileCount;
    }
  }
  if (isBashToolName(policyToolName) && typeof params.command === 'string') {
    const sandboxDecision = resolveOsSandboxDecision({
      command: params.command,
      permissionMode: resolveEffectiveSessionMode(effectiveSessionId) as OsSandboxPermissionMode,
      unattended: getPermissionModeManager().isUnattendedSession(effectiveSessionId),
      writeFence: context.requiresOsWriteFence === true,
      evalRealRoot: process.env.CODE_AGENT_EVAL_REAL_ROOT !== undefined,
      multiRoot: (runContext?.workspaceScope?.roots.length ?? 0) > 1,
      sandboxAvailable: getSandboxManager().isAvailable(),
    });
    permissionRequest.details.sandbox = {
      applied: sandboxDecision.sandboxed,
      degraded: sandboxDecision.degraded,
      code: sandboxDecision.code,
      ...(sandboxDecision.exception ? { exception: sandboxDecision.exception } : {}),
    };
  }
  permissionRequest.sessionId = effectiveSessionId;
  // 审批卡「用户原话」锚点随请求上抛：buildPermissionRequest 由模型参数拼出 details，
  // 顶层锚点只在这里由 host 赋值，参数里的同名值进不了这个字段。
  permissionRequest.sourceMessageId = approvalQuoteMessageId;
  // resolved 审批结果回到 renderer 后，靠现成 tool call id 锚到对应步骤旁展示。
  // 只补关联字段，不复制参数或另建历史存储。
  permissionRequest.parentToolUseId = options.currentToolCallId;
  // N-PARKED-APPROVAL-SURVIVE-RESTART-RESUME：对「现在真会执行的参数」取账本形
  // （与 messageProcessor 落库同一套 sanitize）算指纹 + 忠实标记，随请求上抛给
  // parkApproval 落进行 payload——重启批准时从台账重算比对，点的是 A 就绝不执行 B。
  if (options.currentToolCallId) {
    // ADR-088 §3：交回请求的指纹输入必须剔除 text（低熵密码的哈希可被爆破）。
    const survival = computeLedgerArgsSurvival(
      requestedToolName,
      cuaSensitiveStep ? stripSensitiveStepParams(params) : params,
    );
    permissionRequest.argsFingerprint = survival.argsFingerprint;
    permissionRequest.ledgerFaithful = survival.ledgerFaithful;
  }
  if (folderGrant === undefined) delete permissionRequest.details.folderGrant;
  else permissionRequest.details.folderGrant = folderGrant;
  if (exactCommandTarget === undefined) delete permissionRequest.details.commandGrantTarget;
  else permissionRequest.details.commandGrantTarget = exactCommandTarget;
  if (standingGrantTarget) permissionRequest.details.standingGrantTarget = standingGrantTarget;
  // 与 preAsk 同一判据：没有任何强制确认、也不是按应用/浏览器站点授权的请求，才允许被同任务后点的授权顺带放行。
  permissionRequest.details.grantEligible = !preAskBlocked && !computerApp && !browserSessionGrant;
  if (browserSessionGrant) {
    delete permissionRequest.details.targetApp;
    permissionRequest.details.browserSessionGrant = browserSessionGrant;
    if (browserSessionGrant.previousOrigins.length) permissionRequest.reason =
      `Earlier approval covered only ${browserSessionGrant.previousOrigins.join(', ')}. This action is on ${browserSessionGrant.target?.split('@')[1]}; please approve this site separately.`;
    // Ensure display URL is available on browser cards even when the action does not carry
    // a per-site session grant (e.g. screenshot/navigate/set_viewport under skill boundary),
    // so the card never falls back to a blank "unknown site" prompt when a managed tab is open.
    if (!permissionRequest.details.url) {
      const targetSite = browserSessionGrant.target?.includes('@')
        ? browserSessionGrant.target.slice(browserSessionGrant.target.indexOf('@') + 1)
        : undefined;
      if (targetSite) {
        permissionRequest.details.url = targetSite;
      } else {
        try {
          const { getManagedBrowserProviderAdapter, surfaceIdentityFromToolContext } = await import('../services/surfaceExecution/ManagedBrowserProviderAdapter');
          const identity = surfaceIdentityFromToolContext(context as ToolContext);
          const adapter = getManagedBrowserProviderAdapter();
          const binding = identity ? adapter.getBinding(identity) : null;
          const browser = binding && identity ? adapter.getBrowserService(identity) : null;
          const liveUrl = browser?.isRunning() ? browser.getLiveTabUrl(params.tabId as string | undefined) : undefined;
          if (typeof liveUrl === 'string' && liveUrl.trim() && liveUrl !== 'about:blank') {
            permissionRequest.details.url = liveUrl.trim();
          }
        } catch { /* Read-only enrichment; never create a browser or fail approval construction. */ }
      }
    }
  }
  // B1：external 工具（离开本机、发出去收不回）在交互审批卡上标作用域（N-APPROVAL-EXTERNAL-SCOPENOTE）。
  // 只打标：非 external 不写该属性（缺省≠null），不改任何 allow/deny/ask 裁决。
  if (isExternalSideEffectTool(executionToolName)) permissionRequest.riskClass = 'external';
  if (computerApp) permissionRequest.details.targetApp = computerApp;

  return { kind: 'request', request: permissionRequest };
}
