// ============================================================================
// PermissionCard - DecisionSlot 当前待决权限的卡片
// 固定在 ChatInput 上方；裁决后由对应工具步骤展示一行结果，不生成时间线历史卡
//
// 2026-07-29 拍板：视觉骨架统一迁移到 DecisionCard（与 AskUserQuestion 提问卡
// 同形）——审批级别变成选项行，底部 ghost 取消 + primary 确认（选中后才可点）。
// 数据流/store/IPC 不变；y/n/s/a 字母快捷键保留直发（点了就执行，不经确认键），
// Shift+N=永不允许 作为隐藏直发保留；授权记忆命中仍 100ms 自动执行、不弹卡。
// ============================================================================

import { catalogConnectorDisplayName } from '@shared/utils/catalogConnectorToolLabel';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarPlus, ListTodo, Mail } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { usePermissionStore, type PermissionRequestForMemory } from '../../stores/permissionStore';
import { DecisionCard, isEditableTarget, type DecisionCardViewMode, type DecisionOption } from '../DecisionCard';
import { Button } from '../primitives/Button';
import { RequestDetails } from './RequestDetails';
import { OutboundMaskNotice } from './OutboundMaskNotice';
import { UserRequestQuote, scheduledTaskOriginName } from './UserRequestQuote';
import type { PermissionRequest, ApprovalLevel, PermissionType } from './types';
import type { PermissionRequest as ContractPermissionRequest, PermissionResponse } from '@shared/contract';
import { isEditableTool, PermissionRequestReason, permissionReasonText } from '@shared/contract';
import { IPC_CHANNELS } from '@shared/ipc';
import { NL_RULE_K2_TEXT } from '@shared/nlRuleRestate';
import { describeApproval } from './describeApproval';
import { useI18n } from '../../hooks/useI18n';
import { useActivationClickGuard } from '../../hooks/useActivationClickGuard';
import ipcService from '../../services/ipcService';
import { toast } from '../../hooks/useToast';
import { claimApprovalResponse, releaseApprovalResponse } from '../../utils/approvalResponseGuard';
import {
  WritebackEditForm,
  draftFromArgs,
  draftToArgs,
  validateWritebackDraft,
  type WritebackDraft,
} from './WritebackFields';
import { defaultPermissionViewMode, isDangerousRequestShape, isHighRiskCommandRequest, isSafeDefaultDeny, permissionSummary, singleFileDeleteName } from './permissionPresentation';
import { isSandboxEscalation, sandboxEscalationDeniedPath, sandboxEscalationQuestion } from './sandboxEscalationPresentation';
import { resolveApprovalWorkspaceRoot, type ApprovalPathContext } from './utils';
import { browserSessionGrantEn, browserSessionGrantZh } from '../../i18n/browserSessionGrant';
import { SensitiveStepHandbackCard } from './SensitiveStepHandbackCard';
import { classifyPermissionDelivery } from './permissionDelivery';
import { useAgentTreeSnapshot } from '../../hooks/useAgentTreeSnapshot';
import { agentNodeLabel } from '../../utils/agentRoleLabel';
import { logPermissionClickExit } from '../../services/permissionClickLog';

function stringField(source: object, key: string): string | undefined {
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function unknownField(source: object, key: string): unknown {
  return (source as Record<string, unknown>)[key];
}

// 将共享类型的 PermissionRequest 转换为本地类型
function normalizeRequest(
  request: import('@shared/contract').PermissionRequest
): PermissionRequest {
  return {
    id: request.id,
    sessionId: request.sessionId,
    agentId: request.agentId,
    backgroundTask: request.backgroundTask,
    backgroundLane: request.backgroundLane,
    forceConfirm: request.forceConfirm,
    tool: request.tool,
    type: request.type as PermissionType,
    reason: request.reason,
    reasonCode: request.reasonCode,
    argsPreview: request.argsPreview,
    dangerLevel: request.dangerLevel,
    riskClass: request.riskClass,
    handback: request.handback,
    boundary: request.boundary,
    details: {
      pluginId: request.details.pluginId,
      pluginName: request.details.pluginName,
      outboundMasked: request.details.outboundMasked,
      filePath: request.details.path,
      command: request.details.command,
      url: request.details.url,
      changes: request.details.changes,
      server: request.details.server,
      toolName: request.details.toolName,
      connectorAccess: request.details.connectorAccess,
      purpose: request.details.purpose,
      userRequest: request.outsideAgentTurn ? undefined : request.details.userRequest,
      startedByAutomation: request.details.startedByAutomation,
      startedByFirstWake: request.details.startedByFirstWake,
      scheduledTaskName: request.details.scheduledTaskName,
      commandRiskLevel: request.details.commandRiskLevel,
      commandSecurityFlags: request.details.commandSecurityFlags,
      affectedPath: request.details.affectedPath,
      affectedFileCount: request.details.affectedFileCount,
      pathDisplay: request.details.pathDisplay,
      targetKind: request.details.targetKind,
      standingGrantTarget: request.details.standingGrantTarget,
      browserSessionGrant: request.details.browserSessionGrant,
      targetApp: request.details.targetApp,
      triggeredByAgentMessage: request.details.triggeredByAgentMessage,
      method: request.details.method,
      body: request.details.body,
      connectorTokenAttached: request.details.connectorTokenAttached,
      path: request.details.path,
      file: request.details.file,
      requestedAccess: request.details.requestedAccess,
      access: stringField(request.details, 'access'),
      preview: request.details.preview,
      roleId: stringField(request.details, 'roleId'),
      before: unknownField(request.details, 'before'),
      after: unknownField(request.details, 'after'),
      sandbox: request.details.sandbox,
      deniedPath: request.details.deniedPath,
      action: request.details.action,
      from_ms: unknownField(request.details, 'from_ms'),
      to_ms: unknownField(request.details, 'to_ms'),
      calendar: unknownField(request.details, 'calendar'),
      sensitiveStep: request.details.sensitiveStep,
      title: stringField(request.details, 'title'),
      subject: stringField(request.details, 'subject'),
      to: unknownField(request.details, 'to'),
      name: stringField(request.details, 'name'),
      operation: stringField(request.details, 'operation'),
      macro_name: stringField(request.details, 'macro_name'),
      file_path: stringField(request.details, 'file_path'),
      output_path: stringField(request.details, 'output_path'),
    },
    // 可编辑工具才带原参数（host 默认分支 details = {...params} + 透传字段）；其余不背这份
    rawArgs: isEditableTool(request.tool) ? (request.details as Record<string, unknown>) : undefined,
    timestamp: request.timestamp,
    decisionTrace: request.decisionTrace,
    resolved: request.resolved,
    decision: request.decision,
  };
}

// 转换为权限记忆 store 使用的格式
function toMemoryRequest(request: PermissionRequest): PermissionRequestForMemory {
  return {
    id: request.id,
    tool: request.tool,
    type: request.type,
    details: {
      filePath: request.details.filePath || request.details.path,
      command: request.details.command,
      url: request.details.url,
      server: request.details.server,
      toolName: request.details.toolName,
    },
  };
}

interface PermissionCardProps {
  requestOverride?: ContractPermissionRequest;
  sessionIdOverride?: string | null;
  remainingCount?: number;
  onCollapse?: () => void;
}

const FACE_CONSEQUENCE_KINDS: ReadonlySet<string> = new Set([
  'shell', 'file_read', 'file_write', 'file_edit', 'file_delete', 'network',
  'web_action', 'web_upload', 'web_clipboard', 'folder_access',
  // 跑宏 / 经 Excel 写工作簿会改动用户的文件，卡面说一句。
  'excel_workbook',
]);

export function PermissionCard({
  requestOverride,
  sessionIdOverride,
  remainingCount = 0,
  onCollapse,
}: PermissionCardProps = {}) {
  const { t, language } = useI18n();
  const {
    pendingPermissionRequest,
    pendingPermissionSessionId,
    setPendingPermissionRequest,
    dismissPermissionRequest,
    recordPermissionDecision,
    workingDirectory,
    hostHomeDir,
  } = useAppStore();
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const sessions = useSessionStore((state) => state?.sessions);
  const { checkMemory, saveMemory } = usePermissionStore();
  const processedRequestRef = useRef<string | null>(null);
  // 选中的审批级别（DecisionCard 选项行）；字母快捷键直发时不经过它。handback 卡多一档
  // 'user_did_it'（我做完了）——裁决真源在 host，这里只是选中态。
  const [selectedLevel, setSelectedLevel] = useState<ApprovalLevel | 'user_did_it' | null>('once');
  // N-WRITEBACK-EDIT 编辑态：draft 非 null = 正在改；只有点「按修改后发送」才会送出，Esc/放弃 = 什么都不发
  const [draft, setDraft] = useState<WritebackDraft | null>(null);
  const [viewState, setViewState] = useState<{ requestId: string; mode: DecisionCardViewMode } | null>(null);
  const [activationHintRequestId, setActivationHintRequestId] = useState<string | null>(null);
  const isActivationClick = useActivationClickGuard();

  const sourceRequest = requestOverride ?? pendingPermissionRequest;
  const sourceSessionId = requestOverride ? sessionIdOverride : pendingPermissionSessionId;
  const request = sourceRequest && !(
    sourceSessionId &&
    currentSessionId &&
    sourceSessionId !== currentSessionId
  )
    ? normalizeRequest(sourceRequest)
    : null;
  const agentId = request?.agentId;
  const requestingSessionId = request?.sessionId ?? sourceSessionId ?? currentSessionId;
  const { snapshot } = useAgentTreeSnapshot(requestingSessionId, Boolean(agentId && requestingSessionId));
  const role = agentId
    ? snapshot?.nodes.find((node) => node.id === agentId || node.backgroundAgentId === agentId)?.role
    : undefined;
  const requesterCopy = t.decisionCard.permission;
  const backgroundTitle = request?.backgroundTask?.title;
  const requesterLine = role && role !== 'background'
    ? requesterCopy.requestedBy.replace('{name}', agentNodeLabel({ role }, t.agentRoleLabels))
    : backgroundTitle
      ? requesterCopy.requestedByBackgroundTask.replace('{title}', () => backgroundTitle)
      : request?.backgroundLane
        ? requesterCopy.requestedByBackgroundTaskGeneric
        : agentId ? requesterCopy.requestedBy.replace('{name}', t.agentRoleLabels.assistant) : undefined;
  const sandboxEscalation = request !== null && isSandboxEscalation(request);
  // ADR-088 敏感步骤交回卡：reasonCode 与 details.sensitiveStep 双判据（与 host 收口同口径）
  const sensitiveHandback = request !== null
    && (request.reasonCode === PermissionRequestReason.SensitiveStepHandback
      || request.details.sensitiveStep !== undefined);
  const settled = request?.resolved === true && request.decision !== undefined;
  // 删一条日程或提醒走中性写回卡：主按钮「删除」，不默认突出「取消」、不给红框。
  // 红色只留给删整个系列 / 一次删多条这类收不回的操作。
  const safeDefaultDeny = request !== null
    && request.tool !== 'calendar_delete_event'
    && request.tool !== 'reminders_delete'
    && isSafeDefaultDeny(request);
  const dangerActionId = safeDefaultDeny ? 'once' : undefined;
  // N-PERM-NL-RULES-K2：handback（交回我亲手做）卡——两键（我做完了 / 让 Neo 做这一次），
  // 不出会话/始终常驻授权，不走记忆直发（host 侧已 forceConfirm）。
  const handback = request !== null && request.handback === true && !settled;
  const appGrantCard = Boolean(request?.details.targetApp?.name) && request?.forceConfirm !== true;

  // 新请求进来时清空选中态（ processedRequestRef 之外的生命周期，独立于记忆直发 ）
  const requestId = request?.id ?? null;
  useEffect(() => {
    setSelectedLevel(appGrantCard ? 'session' : 'once');
    setDraft(null);
  }, [requestId, appGrantCard]);

  // 可编辑写回工具：三选一（原样写回 / 修改后写回 / 取消），永远一次性放行
  const editable = request?.rawArgs !== undefined && isEditableTool(request.tool);
  const isMeetingCreate = request?.tool === 'tmeetMeetingCreate';
  const isCalendarWrite = request?.tool === 'calendar_create_event' || request?.tool === 'calendar_update_event'
    || request?.tool === 'calendar_delete_event';
  // 单条日程 / 提醒删除：中性写回卡 +「删除 / 取消」，没有「改一改」
  const isNativeDelete = request?.tool === 'calendar_delete_event' || request?.tool === 'reminders_delete';
  const isRemindersWrite = request?.tool === 'reminders_create' || request?.tool === 'reminders_update'
    || request?.tool === 'reminders_delete';
  const isNativeCreate = request?.tool === 'calendar_create_event' || request?.tool === 'reminders_create';
  const isNativeUpdate = request?.tool === 'calendar_update_event' || request?.tool === 'reminders_update';

  // 保留原有风险形状对常驻授权的限制；视觉语义单独消费 safeDefaultDeny。
  //
  // host 侧的 forceConfirm 同时被两个来源置位：confirmationGate 的真风险评估
  // （它另外还给出 dangerLevel），和 readOnly / 通话抬严这类**流程性**要求
  // （档位规定逐次确认，与内容危险度无关）。此前这里把 forceConfirm 直接当危险，
  // 于是往工作目录写个 hello 也会顶着红框和「这是一个危险命令」——
  // 红卡成了常态，真危险那次反而淹在里面。
  // 可编辑写回工具不走「危险命令」红卡：它的风险是「发出去收不回」，用黄色不可撤回提示表达，
  // host 侧 risk=high 判定不动（它还管停车/账本）。
  const isDangerous =
    request !== null &&
    !editable &&
    isDangerousRequestShape(request);

  // forceConfirm 该有的职责一点没松：不许走「会话/始终」这类常驻授权，必须逐次点。
  const browserOnceOnly = Boolean(request?.details.browserSessionGrant
    && (!request.details.browserSessionGrant.target || !['open', 'wait_for_download'].includes(String(request.details.action))));
  const hideStandingGrants = isDangerous || editable || request?.forceConfirm === true || sandboxEscalation || browserOnceOnly;

  const memoryRequest = request ? toMemoryRequest(request) : null;
  const isNewRequest = request !== null && !settled && processedRequestRef.current !== request.id;
  const memoryResult = memoryRequest && isNewRequest && request?.forceConfirm !== true && !appGrantCard && !request?.details.connectorAccess && !request?.details.browserSessionGrant
    ? checkMemory(memoryRequest)
    : null;

  const toPermissionResponse = (level: ApprovalLevel): PermissionResponse => {
    if (appGrantCard && !isDangerous) {
      if (level === 'always') return 'allow_standing';
      if (level === 'session') return 'allow_session';
      return 'deny';
    }
    switch (level) {
      case 'run':
        return 'allow_run';
      case '24h':
        return 'allow_24h';
      case 'once':
      case 'always':
        return 'allow';
      case 'session':
        return 'allow_session';
      case 'deny':
      case 'never':
      default:
        return 'deny';
    }
  };

  const handleApproval = useCallback(
    async (level: ApprovalLevel | 'user_did_it', updatedArgs?: Record<string, unknown>) => {
      if (!request || settled) {
        logPermissionClickExit({ requestId: request?.id, stage: 'swallowed:no-request-or-settled', sessionId: request?.sessionId });
        return;
      }

      const requestSnapshot = requestOverride ?? pendingPermissionRequest;
      const requestSessionId = requestOverride ? sessionIdOverride ?? null : pendingPermissionSessionId;
      if (processedRequestRef.current === request.id) {
        logPermissionClickExit({ requestId: request.id, stage: 'swallowed:already-processed', sessionId: request.sessionId });
        return;
      }
      if (!claimApprovalResponse(request.id)) {
        logPermissionClickExit({ requestId: request.id, stage: 'swallowed:claim-rejected', sessionId: request.sessionId });
        return;
      }
      processedRequestRef.current = request.id;

      try {
        if (!appGrantCard && !request.details.connectorAccess && !request.details.browserSessionGrant && (level === 'session' || level === 'always' || level === 'never') && request.forceConfirm !== true) {
          const memoryReq: PermissionRequestForMemory = {
            id: request.id,
            tool: request.tool,
            type: request.type as import('../../stores/permissionStore').PermissionType,
            details: {
              filePath: request.details.filePath || request.details.path,
              command: request.details.command,
              url: request.details.url,
              server: request.details.server,
              toolName: request.details.toolName,
            },
          };
          try {
            saveMemory(memoryReq, level);
          } catch (error) {
            console.error('[PermissionCard] Failed to save approval memory', error);
          }
        }

        const response: PermissionResponse = level === 'user_did_it' ? 'user_did_it' : toPermissionResponse(level);
        if (!ipcService.isAvailable()) throw new Error('IPC unavailable');
        // 改过的参数只随 'allow' 一次性放行送出（host 侧同样只认这个组合）
        const outcome = await ipcService.invoke(
          IPC_CHANNELS.AGENT_PERMISSION_RESPONSE,
          request.id,
          response,
          request.sessionId,
          ...(updatedArgs && response === 'allow' ? [updatedArgs] : []),
        );
        // 未送达（手机先答 / 已超时删除 / 台账写不进）：不记成本机决定、不留卡，
        // 明说「已在其他设备处理」——静默吞掉等于让用户对着一张已失效的卡反复点。
        if (classifyPermissionDelivery(outcome) !== 'ok') {
          logPermissionClickExit({ requestId: request.id, stage: 'undelivered', sessionId: request.sessionId, error: outcome });
          releaseApprovalResponse(request.id);
          // 不进已决存证：stale 也包括手机先答（工具真的跑了）、宿主取消等，不能把别处的结局记成本机的「已超时」。
          dismissPermissionRequest(request.id);
          toast.error(t.decisionCard.permission.settledElsewhere);
          return;
        }
        if (requestSnapshot && recordPermissionDecision && level !== 'user_did_it') {
          recordPermissionDecision(
            updatedArgs
              ? { ...requestSnapshot, details: { ...requestSnapshot.details, ...updatedArgs } }
              : requestSnapshot,
            level,
            requestSessionId,
          );
        } else if (!requestOverride) {
          setPendingPermissionRequest(null);
        }
      } catch (error) {
        logPermissionClickExit({ requestId: request.id, stage: 'card-catch', sessionId: request.sessionId, error });
        processedRequestRef.current = null;
        releaseApprovalResponse(request.id);
        if (!requestOverride) {
          setPendingPermissionRequest(requestSnapshot, requestSessionId);
        }
        toast.error('审批响应发送失败，请重试');
      }
    },
    [
      pendingPermissionRequest,
      pendingPermissionSessionId,
      requestOverride,
      sessionIdOverride,
      request?.id,
      request?.sessionId,
      request?.forceConfirm,
      request?.tool,
      request?.type,
      request?.details,
      appGrantCard,
      saveMemory,
      settled,
      recordPermissionDecision,
      setPendingPermissionRequest,
      dismissPermissionRequest,
      t,
    ]
  );

  // 自动应用记忆的决定
  useEffect(() => {
    if (!request || !memoryResult || !isNewRequest) return;

    const timer = setTimeout(() => {
      handleApproval(memoryResult);
    }, 100);
    return () => clearTimeout(timer);
  }, [request, memoryResult, handleApproval, isNewRequest]);

  // 字母直发快捷键（点了就执行，不经确认键）— stopPropagation 防止触发 ChatView 的 Esc+Esc。
  // 数字键 1-N / Enter / Esc 由 DecisionCard 统一处理。交回卡不参与字母直发：它的
  // 「完成后继续」要求用户真的做完这一步，一次误触 y 不该等价于已完成。
  useEffect(() => {
    if (!request || settled || sensitiveHandback) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // 含 contentEditable（neo composer）：输入时不吃字母快捷键
      if (isEditableTarget(e.target)) {
        return;
      }
      // 编辑态里字母直发一律停掉：改到一半按个 y 把原稿发出去 = 与编辑态的承诺相反
      if (draft !== null) return;

      const key = e.key.toLowerCase();

      switch (key) {
        case 'e':
          if (editable && request.rawArgs) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(draftFromArgs(request.tool, request.rawArgs));
          }
          break;
        case 'y':
          e.preventDefault();
          e.stopPropagation();
          handleApproval(handback ? 'user_did_it' : appGrantCard && !isDangerous ? 'session' : 'once');
          break;
        case 'n':
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) {
            handleApproval('never');
          } else {
            handleApproval('deny');
          }
          break;
        case 's':
          if (!hideStandingGrants) {
            e.preventDefault();
            e.stopPropagation();
            handleApproval(appGrantCard ? 'session' : 'run');
          }
          break;
        case 'a':
          if (!hideStandingGrants) {
            e.preventDefault();
            e.stopPropagation();
            handleApproval(appGrantCard ? 'always' : '24h');
          }
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [request, settled, handleApproval, hideStandingGrants, draft, editable, appGrantCard, isDangerous, handback, sensitiveHandback]);

  // 如果没有当前会话可见的待处理权限请求，不渲染
  if (!request) return null;

  const pathContext: ApprovalPathContext = {
    workspaceRoot: resolveApprovalWorkspaceRoot({
      requestSessionId: request.sessionId,
      sourceSessionId,
      currentSessionId,
      sessions,
      appWorkingDirectory: workingDirectory,
    }),
    homeDir: hostHomeDir ?? null,
  };
  const sandboxPath = sandboxEscalation ? sandboxEscalationDeniedPath(request, pathContext) : undefined;
  const described = describeApproval(request, t, language, pathContext);

  const p = t.decisionCard.permission;
  const w = p.writeback;
  const connector = request.details.connectorAccess;
  const connectorName = connector ? catalogConnectorDisplayName(connector.connectorId, language, connector.connectorName) : '';
  const connectorQuestion = connector
    ? (connector.access === 'read' ? p.connectorRead : p.connectorWrite).replace('{connector}', connectorName)
    : undefined;
  const connectorScope = connector
    ? (connector.access === 'read' ? p.connectorReadScope : p.connectorWriteScope).replace('{connector}', connectorName)
    : undefined;
  const pendingHeaderEnd = remainingCount > 0
    ? <span className="text-xs text-zinc-500">{p.remainingCount.replace('{count}', String(remainingCount))}</span>
    : undefined;
  const browserCopy = language === 'en' ? browserSessionGrantEn : browserSessionGrantZh;
  const options: DecisionOption[] = editable && isNativeDelete ? [
    { id: 'once', label: w.optionDelete, description: w.optionDeleteDesc, shortcut: 'y' },
    { id: 'deny', label: w.optionDenyDelete, description: w.optionDenyDeleteDesc, shortcut: 'n' },
  ] : editable ? [
    {
      id: 'once',
      label: isMeetingCreate ? w.optionCreate : isNativeCreate ? w.optionCreateItem : isNativeUpdate ? w.optionUpdate : w.optionSend,
      description: isMeetingCreate ? w.optionCreateDesc : isNativeCreate ? w.optionCreateItemDesc : isNativeUpdate ? w.optionUpdateDesc : w.optionSendDesc,
      shortcut: 'y',
    },
    {
      id: 'edit',
      label: isMeetingCreate ? w.optionEditMeeting : isNativeCreate ? w.optionEditCreate : isNativeUpdate ? w.optionEditUpdate : w.optionEdit,
      description: isMeetingCreate ? w.optionEditMeetingDesc : isNativeCreate ? w.optionEditCreateDesc : isNativeUpdate ? w.optionEditUpdateDesc : w.optionEditDesc,
      shortcut: 'e',
    },
    {
      id: 'deny',
      label: isMeetingCreate ? w.optionDenyMeeting : isNativeCreate ? w.optionDenyCreate : isNativeUpdate ? w.optionDenyUpdate : w.optionDeny,
      description: isMeetingCreate ? w.optionDenyMeetingDesc : isNativeCreate ? w.optionDenyCreateDesc : isNativeUpdate ? w.optionDenyUpdateDesc : w.optionDenyDesc,
      shortcut: 'n',
    },
  ] : [
    { id: 'once', label: p.optionOnce, description: p.optionOnceDesc, shortcut: 'y' },
    ...(!hideStandingGrants
      ? [
          { id: 'run', label: request.details.browserSessionGrant ? browserCopy.session : p.optionRun, description: request.details.browserSessionGrant ? browserCopy.sessionDesc : [connectorScope, p.optionRunDesc].filter(Boolean).join(' · '), shortcut: 's' },
          ...(!request.details.browserSessionGrant ? [{ id: '24h', label: p.option24h, description: [connectorScope, sourceRequest?.details.commandGrantTarget === null ? p.option24hUnavailableDesc : sourceRequest?.details.commandGrantTarget ? p.option24hExactCommandDesc : p.option24hDesc].filter(Boolean).join(' · '), shortcut: 'a' }] : []),
        ]
      : []),
    { id: 'deny', label: p.optionDeny, description: p.optionDenyDesc, shortcut: 'n' },
  ];
  const appOptions: DecisionOption[] = [
    { id: 'always', label: p.computerApp.always, description: p.computerApp.alwaysDesc, shortcut: 'a' },
    { id: 'session', label: p.computerApp.session, description: p.computerApp.sessionDesc, shortcut: 's' },
    { id: 'deny', label: p.computerApp.deny, description: p.computerApp.denyDesc, shortcut: 'n' },
  ];


  // 可编辑写回工具的专属呈现：标题 / 图标 / 问句点题（不再是「创建文件」+「允许这次操作？」）
  const firstRecipient = editable && Array.isArray(request.rawArgs?.to) ? String(request.rawArgs.to[0] ?? '') : '';
  const meetingSubject = isMeetingCreate && typeof request.rawArgs?.subject === 'string'
    ? request.rawArgs.subject.trim()
    : '';
  const contentTitle = editable && typeof request.rawArgs?.title === 'string'
    ? request.rawArgs.title.trim()
    : '';
  const hasDetailFields = Boolean(
    request.details.command ||
    request.details.path ||
    request.details.filePath ||
    request.details.url ||
    request.details.changes
  );
  const deleteName = singleFileDeleteName(request);
  const shellTitle = deleteName ? p.titleDeleteFile.replace('{name}', () => deleteName) : p.titleCommand;
  const title = handback
    ? NL_RULE_K2_TEXT.card.title
    : connector ? p.titleExternal : (sandboxEscalation
    ? p.sandboxEscalationTitle
    : described.dedicatedBrowserCard
    ? browserCopy.title
    : appGrantCard
    ? p.computerApp.title.replace('{app}', request.details.targetApp?.name ?? '')
    : isMeetingCreate
    ? w.tmeetCreateTitle
    : request.tool === 'calendar_create_event'
      ? w.calendarCreateTitle
      : request.tool === 'calendar_update_event'
        ? w.calendarUpdateTitle
        : request.tool === 'calendar_delete_event'
        ? w.calendarDeleteTitle
        : request.tool === 'reminders_create'
          ? w.remindersCreateTitle
          : request.tool === 'reminders_update'
            ? w.remindersUpdateTitle
            : request.tool === 'reminders_delete'
              ? w.remindersDeleteTitle
              : editable
              ? w.mailSendTitle
              : described.kind === 'shell' ? shellTitle : described.title);
  const icon = isMeetingCreate || isCalendarWrite
    ? <CalendarPlus size={20} />
    : isRemindersWrite
      ? <ListTodo size={20} />
      : editable ? <Mail size={20} /> : described.icon;
  const question = handback
    ? NL_RULE_K2_TEXT.card.question
    : connectorQuestion ?? (sandboxEscalation
    ? sandboxEscalationQuestion(request.reason, permissionSummary(request, t))
    : appGrantCard && !isDangerous
    ? p.computerApp.question.replace('{app}', request.details.targetApp?.name ?? '')
    : isMeetingCreate
    ? (meetingSubject ? w.tmeetCreateQuestion.replace('{subject}', meetingSubject) : w.tmeetCreateQuestionFallback)
    : request.tool === 'calendar_create_event'
      ? (contentTitle ? w.calendarCreateQuestion.replace('{title}', contentTitle) : w.calendarCreateQuestionFallback)
      : request.tool === 'calendar_update_event'
        ? (contentTitle ? w.calendarUpdateQuestion.replace('{title}', contentTitle) : w.calendarUpdateQuestionFallback)
        : request.tool === 'calendar_delete_event'
        ? (contentTitle ? w.calendarDeleteQuestion.replace('{title}', contentTitle) : w.calendarDeleteQuestionFallback)
        : request.tool === 'reminders_create'
          ? (contentTitle ? w.remindersCreateQuestion.replace('{title}', contentTitle) : w.remindersCreateQuestionFallback)
          : request.tool === 'reminders_update'
            ? (contentTitle ? w.remindersUpdateQuestion.replace('{title}', contentTitle) : w.remindersUpdateQuestionFallback)
            : request.tool === 'reminders_delete'
              ? (contentTitle ? w.remindersDeleteQuestion.replace('{title}', contentTitle) : w.remindersDeleteQuestionFallback)
    : editable
    ? (firstRecipient ? w.mailSendQuestion.replace('{target}', firstRecipient) : w.mailSendQuestionFallback)
    : described.question);
  const viewMode = viewState?.requestId === request.id
    ? viewState.mode
    : defaultPermissionViewMode(request);
  // handback 卡保持原来的两键卡面：不进精简卡面，详情里也就不会出现「本次任务 / 24 小时」这类常驻授权。
  const quietFace = !handback && !editable && !appGrantCard && !sandboxEscalation && !request.details.browserSessionGrant;
  // 卡面只留一行真有后果的话，而且只用这类卡自己的那句（describeApproval 给的），不跨类套用：
  // 命令 / 文件 / 网络卡已收窄到删除、覆盖、工作区外写入、外发、高危或判不出风险的命令；
  // 网页上点击输入、交文件、读剪贴板和授权其他文件夹本身就是外发或越界。读取范围、通用提示留在详情里。
  const reasonCode = request.reasonCode;
  const fullAccessReason = reasonCode === PermissionRequestReason.FileWriteOutsideHome
    || reasonCode === PermissionRequestReason.ProtectedSettingsWrite
    || reasonCode === PermissionRequestReason.OutboundSend
    ? permissionReasonText(reasonCode, language)
    : undefined;
  const faceConsequence = quietFace && FACE_CONSEQUENCE_KINDS.has(described.kind) ? described.consequence : undefined;
  const showDangerBadge = safeDefaultDeny && (!quietFace || (request !== null && isHighRiskCommandRequest(request)));
  const headerEnd = showDangerBadge || pendingHeaderEnd ? (
    <span className="flex items-center gap-2">
      {showDangerBadge && (
        <span className="rounded-full border border-red-500/35 bg-red-500/10 px-2 py-0.5 text-[10px] text-badge-danger">
          {t.decisionCard.dangerBadge}
        </span>
      )}
      {pendingHeaderEnd}
    </span>
  ) : undefined;
  const visibleOptions: DecisionOption[] = handback
    ? [
        { id: 'user_did_it', label: NL_RULE_K2_TEXT.card.userDidIt, description: NL_RULE_K2_TEXT.card.userDidItDesc, shortcut: 'y' },
        { id: 'once', label: NL_RULE_K2_TEXT.card.letNeoOnce, description: NL_RULE_K2_TEXT.card.letNeoOnceDesc },
      ]
    : sandboxEscalation
    ? [
        { id: 'once', label: p.sandboxEscalationAllowOnce, shortcut: 'y' },
        { id: 'deny', label: p.optionDeny, shortcut: 'n' },
      ]
    : quietFace
    ? [{ id: 'once', label: p.allow }, { id: 'deny', label: p.notNow }]
    : isDangerous
    ? [{ id: 'once', label: p.allow, shortcut: 'y' }, { id: 'deny', label: p.notNow, shortcut: 'n' }]
    : appGrantCard
      ? appOptions
      : options;
  const secondaryOptions = quietFace ? options.filter((option) => option.id === 'run' || option.id === '24h') : [];

  // 已决请求不再由 PermissionCard 渲染；结果归属到对应工具步骤旁的一行存证。
  if (settled) return null;

  // ADR-088 敏感步骤交回卡：整卡换成交回状态机（三个按钮、无任何「记住」选项），
  // 应答仍走下方 handleApproval 既有投递链（once=一次性 allow / deny），无新应答值。
  if (sensitiveHandback && request) {
    return (
      <SensitiveStepHandbackCard
        request={request}
        requesterLine={requesterLine}
        onRespond={(level) => { void handleApproval(level); }}
        onCollapse={onCollapse}
      />
    );
  }

  // 编辑态：选项行让位给表单；主按钮 = 按修改后发送（必填为空时禁用），ghost = 放弃修改
  if (editable && draft !== null && request.rawArgs) {
    const invalid = validateWritebackDraft(request.tool, draft);
    return (
      <DecisionCard
        testId="permission-card"
        className="w-full animate-slideUp"
        pinActions
        viewMode="expanded"
        tone="amber"
        icon={icon}
        title={title}
        headerMeta={w.editingBadge}
        headerLine={requesterLine}
        headerEnd={pendingHeaderEnd}
        question={isMeetingCreate
          ? w.tmeetWriteWarning
          : isCalendarWrite
            ? w.calendarWriteWarning
            : isRemindersWrite ? w.remindersWriteWarning : w.irreversible}
        details={
          <>
            {request.details.outboundMasked === true && <OutboundMaskNotice message={w.outboundMaskedNote} />}
            <WritebackEditForm
              tool={request.tool}
              draft={draft}
              original={request.rawArgs}
              onChange={setDraft}
            />
          </>
        }
        options={[]}
        selectedId={invalid.length === 0 ? 'edit' : null}
        onSelect={() => {}}
        onConfirm={() => {
          if (invalid.length === 0) void handleApproval('once', draftToArgs(request.tool, draft, request.rawArgs));
        }}
        onCollapse={onCollapse}
        enterDisabled
        onCancel={() => setDraft(null)}
        cancelLabel={w.discard}
        confirmLabel={isMeetingCreate || isNativeCreate ? w.createEdited : isNativeUpdate ? w.updateEdited : w.sendEdited}
      />
    );
  }

  return (
    <DecisionCard
      testId="permission-card"
      className="w-full animate-slideUp"
      pinActions
      tone={safeDefaultDeny && !editable ? 'danger' : 'amber'}
      icon={icon}
      title={title}
      headerEnd={headerEnd}
      headerLine={requesterLine}
      question={question}
      quietFace={quietFace}
      faceContent={<>
        <UserRequestQuote details={editable ? { ...request.details, userRequest: undefined } : request.details} labels={p} />
        {fullAccessReason && <p className="break-words text-xs leading-5 text-zinc-400" data-testid="permission-reason">{fullAccessReason}</p>}
        {faceConsequence && <p className="break-words text-xs leading-5 text-zinc-400" data-testid="permission-consequence">{faceConsequence}</p>}
      </>}
      details={
        <>
          {request.details.outboundMasked === true && <OutboundMaskNotice message={w.outboundMaskedNote} />}
          {sandboxPath ? (
            <p
              className="break-all rounded bg-zinc-800 p-2 font-mono text-xs text-badge-info"
              data-testid="sandbox-escalation-path"
            >
              {sandboxPath}
            </p>
          ) : null}
          {/* N-PERM-NL-RULES-K2 handback：两种选择都不算失败，任务会继续往下走 */}
          {handback && (
            <p className="text-xs leading-relaxed text-zinc-400" data-testid="handback-note">
              {NL_RULE_K2_TEXT.card.note}
            </p>
          )}
          {/* 停车审批参数预览（host 已脱敏 + 截断）：一眼看清这步要干什么，缺省或 RequestDetails 已展示同源字段时不重复渲染 */}
          {request.argsPreview && !hasDetailFields && (
            <div className="rounded-lg bg-zinc-900/60 px-2.5 py-1.5" data-testid="permission-args-preview">
              <span className="text-[11px] text-zinc-500">{p.argsPreviewLabel}</span>
              <p className="mt-0.5 break-all text-xs leading-5 text-zinc-300">{request.argsPreview}</p>
            </div>
          )}
          {connector
          && request.details.purpose
          && request.details.purpose.trim() !== scheduledTaskOriginName(request.details)?.trim() ? (
            <p data-testid="connector-purpose" className="text-sm text-zinc-300">
              {p.connectorPurpose.replace('{purpose}', request.details.purpose)}
            </p>
          ) : null}
          {(request.boundary?.id === 'file.external_read' || request.boundary?.id === 'file.external_write') && <p className="text-xs text-zinc-400">{p.workspaceOutside}</p>}
          <RequestDetails request={request} hideConsequence={Boolean(faceConsequence)} pathContext={pathContext} />
          {secondaryOptions.length > 0 && <div className="space-y-2" data-testid="permission-secondary-choices">
            {secondaryOptions.map((option) => (
              <Button key={option.id} size="sm" variant="ghost"
                className="h-auto w-full items-start justify-start gap-3 whitespace-normal rounded-lg border border-zinc-700 p-2.5 text-left hover:border-zinc-600"
                onClick={() => { void handleApproval(option.id as ApprovalLevel); }}>
                <span className="min-w-0 flex-1 whitespace-normal break-words text-left">
                  <span className="block text-sm font-medium text-zinc-200">{option.label}</span>
                  <span className="mt-0.5 block text-xs font-normal text-zinc-400">{option.description}</span>
                </span>
              </Button>
            ))}
          </div>}
        </>
      }
      options={visibleOptions}
      selectedId={selectedLevel}
      onSelect={(id) => {
        if (id === 'edit') {
          if (request.rawArgs) setDraft(draftFromArgs(request.tool, request.rawArgs));
          return;
        }
        setSelectedLevel(id as ApprovalLevel | 'user_did_it');
      }}
      onConfirm={() => {
        if (selectedLevel) void handleApproval(selectedLevel);
      }}
      onCollapse={onCollapse}
      enterDisabled={isDangerous || editable}
      viewMode={viewMode}
      onViewModeChange={(mode) => setViewState({ requestId: request.id, mode })}
      expandLabel={p.moreOptionsDetails}
      collapseLabel={t.decisionCard.collapse}
      directActions
      showActionDescriptions={!quietFace && Boolean(connector || (!handback && sourceRequest?.details.commandGrantTarget !== undefined))}
      primaryActionId={handback ? 'user_did_it' : appGrantCard && !isDangerous ? 'session' : (safeDefaultDeny ? 'deny' : 'once')}
      dangerActionId={dangerActionId}
      onDirectAction={(id, event) => {
        if (id === 'edit') {
          if (request.rawArgs) setDraft(draftFromArgs(request.tool, request.rawArgs));
          return;
        }
        if (safeDefaultDeny && id === dangerActionId && event && isActivationClick(event.nativeEvent)) {
          setActivationHintRequestId(request.id);
          return;
        }
        setActivationHintRequestId(null);
        void handleApproval(id as ApprovalLevel | 'user_did_it');
      }}
      confirmLabel={t.decisionCard.confirm}
      statusMessage={activationHintRequestId === request.id ? p.activationClickHint : undefined}
    />
  );
}
