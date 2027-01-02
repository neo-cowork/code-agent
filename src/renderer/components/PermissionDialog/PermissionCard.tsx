import { runCopy } from '../../i18n/demoRun';
import { Button as SendButton } from '../primitives';
// ============================================================================
// PermissionCard - DecisionSlot 当前待决权限的卡片
// 固定在 ChatInput 上方；裁决后由对应工具步骤展示一行结果，不生成时间线历史卡
//
// 2026-07-29 拍板：视觉骨架统一迁移到 DecisionCard（与 AskUserQuestion 提问卡
// 同形）。2026-12-15 拍板：卡上只有问句、具体内容和「允许 / 不允许」，没有折叠区和授权档位；
// 「允许」管多久由 allowLevel 决定。y/n 字母快捷键直发（点了就执行，不经确认键），
// Shift+N=永不允许 作为隐藏直发保留；授权记忆命中仍 100ms 自动执行、不弹卡。
// ============================================================================

import { formatApprovalCommand, formatApprovalText } from './approvalText';
import { mailboxWaitReplyCopy } from '@shared/i18n/mailboxWaitReply';
import { redactCredentialText } from '@shared/security/secretPatterns';
import { catalogConnectorDisplayName } from '@shared/utils/catalogConnectorToolLabel';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarPlus, ListTodo, Mail } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { usePermissionStore, type PermissionRequestForMemory } from '../../stores/permissionStore';
import { DecisionCard, isEditableTarget, type DecisionOption } from '../DecisionCard';
import { Button } from '../primitives/Button';
import { MediaPriceNotice, RequestDetails } from './RequestDetails';
import { ConnectorWriteTargetFace, ConnectorWriteTargetMore } from './ConnectorWriteTargetView';
import { OutboundMaskNotice } from './OutboundMaskNotice';
import { UserRequestQuote, scheduledTaskOriginName } from './UserRequestQuote';
import type { PermissionRequest, ApprovalLevel } from './types';
import type { PermissionRequest as ContractPermissionRequest, PermissionResponse } from '@shared/contract';
import { isEditableTool, PermissionRequestReason } from '@shared/contract';
import { IPC_CHANNELS } from '@shared/ipc';
import { describeApproval } from './describeApproval';
import { connectorWriteTargetCopy } from '../../i18n/connectorWriteTarget';
import { fullAccessReasonText } from '../../i18n/decisionCard';
import { useI18n } from '../../hooks/useI18n';
import { useActivationClickGuard } from '../../hooks/useActivationClickGuard';
import ipcService from '../../services/ipcService';
import { toast } from '../../hooks/useToast';
import { claimApprovalResponse, releaseApprovalResponse } from '../../utils/approvalResponseGuard';
import {
  WritebackEditForm,
  calendarOriginalOf,
  draftFromArgs,
  draftToArgs,
  validateWritebackDraft,
  type WritebackDraft,
} from './WritebackFields';
import { commandPurpose, isDangerousRequestShape, isHighRiskCommandRequest, isSafeDefaultDeny, permissionSummary, singleFileDeleteName } from './permissionPresentation';
import { isSandboxEscalation, sandboxEscalationDeniedPath, sandboxEscalationQuestion } from './sandboxEscalationPresentation';
import { resolveApprovalWorkspaceRoot, type ApprovalPathContext } from './utils';
import { browserSessionGrantEn, browserSessionGrantZh } from '../../i18n/browserSessionGrant';
import { SensitiveStepHandbackCard } from './SensitiveStepHandbackCard';
import { classifyPermissionDelivery } from './permissionDelivery';
import { useAgentTreeSnapshot } from '../../hooks/useAgentTreeSnapshot';
import { agentNodeLabel } from '../../utils/agentRoleLabel';
import { logPermissionClickExit } from '../../services/permissionClickLog';
import { normalizePermissionRequest } from './normalizePermissionRequest';

// Display only the scoped account, never the mail query or other arguments.
function mailboxLabel(account: string, showName: boolean): string {
  const name = account.replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, ' ').trim();
  return redactCredentialText(name, { redacted: '•••' })
    .replace(/(?<!\S)(?:~?\/|[A-Za-z]:\\)\S+/gu, '•••')
    .replace(/(?<![^\s<>@])([^\s<>@]+)@([^\s<>@]+)/gu, (_, local: string, domain: string) => {
      // A second view distinguishes names differing only in the masked characters.
      if (showName) return local + '@•••';
      const chars = Array.from(local);
      // Keep recognizable prefixes and suffixes even when addresses share initials.
      const prefix = Math.max(1, Math.floor(chars.length / 2));
      const hidden = Math.max(1, Math.min(3, chars.length - prefix - 1));
      return chars.slice(0, prefix).join('') + '•••' + chars.slice(prefix + hidden).join('') + '@' + domain;
    }) || '•••';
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
  memberNames?: ReadonlyMap<string, string>;
  taskTitles?: ReadonlyMap<string, string>;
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
  // Self-wake cancellation and memory draft confirmation consequences.
  'self_wake',
  'local_connector',
  'calendar_read',
  'image_read',
  'memory_draft',
]);

export function PermissionCard({
  memberNames, taskTitles,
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
  const [mailboxNameRequest, setMailboxNameRequest] = useState<string | null>(null);
  const [activationHintRequestId, setActivationHintRequestId] = useState<string | null>(null);
  const isActivationClick = useActivationClickGuard();

  const sourceRequest = requestOverride ?? pendingPermissionRequest;
  const sourceSessionId = requestOverride ? sessionIdOverride : pendingPermissionSessionId;
  const request = sourceRequest && !(
    sourceSessionId &&
    currentSessionId &&
    sourceSessionId !== currentSessionId
  )
    ? normalizePermissionRequest(sourceRequest, taskTitles, memberNames)
    : null;
  const agentId = request?.agentId;
  const requestingSessionId = request?.sessionId ?? sourceSessionId ?? currentSessionId;
  const { snapshot } = useAgentTreeSnapshot(requestingSessionId, Boolean(agentId && requestingSessionId));
  const role = agentId
    ? snapshot?.nodes.find((node) => node.id === agentId || node.backgroundAgentId === agentId)?.role
    : undefined;
  const sandboxEscalation = request !== null && isSandboxEscalation(request);
  // ADR-088 敏感步骤交回卡：reasonCode 与 details.sensitiveStep 双判据（与 host 收口同口径）
  const sensitiveHandback = request !== null
    && (request.reasonCode === PermissionRequestReason.SensitiveStepHandback
      || request.details.sensitiveStep !== undefined);
  const settled = request?.resolved === true && request.decision !== undefined;
  // 删一条日程或提醒走中性写回卡：主按钮「删除」，不默认突出「取消」、不给红框。
  // 红色只留给删整个系列 / 一次删多条这类收不回的操作。
  const folderGrant = request?.details.alwaysAllow === true ? request.details.folderGrant : undefined;
  const safeDefaultDeny = request !== null
    && !folderGrant
    && request.tool !== 'calendar_delete_event'
    && request.tool !== 'reminders_delete'
    && isSafeDefaultDeny(request);
  // N-PERM-NL-RULES-K2：handback（交回我亲手做）卡——两键（我做完了 / 让 Neo 做这一次），
  // 不出会话/始终常驻授权，不走记忆直发（host 侧已 forceConfirm）。
  const handback = request !== null && request.handback === true && !settled;
  const appGrantCard = Boolean(request?.details.targetApp?.name) && request?.forceConfirm !== true;

  // 新请求进来时清空选中态（ processedRequestRef 之外的生命周期，独立于记忆直发 ）
  const requestId = request?.id ?? null;
  useEffect(() => {
    setSelectedLevel('once');
    setDraft(null);
  }, [requestId]);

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

  // 卡上只有一个「允许」：主进程说这类操作记得住，就写「始终允许」并长期记住；否则只管这一次。
  const allowLevel: ApprovalLevel = request?.details.alwaysAllow === true && !safeDefaultDeny && !isDangerous
    && !editable && !handback && !sandboxEscalation
    ? 'always'
    : 'once';
  const dangerActionId = safeDefaultDeny ? allowLevel : undefined;

  const memoryRequest = request ? toMemoryRequest(request) : null;
  const isNewRequest = request !== null && !settled && processedRequestRef.current !== request.id;
  const memoryResult = memoryRequest && isNewRequest && request?.forceConfirm !== true && !appGrantCard && !request?.details.connectorAccess && !request?.details.browserSessionGrant
    ? checkMemory(memoryRequest)
    : null;

  const toPermissionResponse = (level: ApprovalLevel): PermissionResponse => {
    if (level === 'session') return 'allow_session';
    if (level === 'always') return 'allow_standing';
    return level === 'once' ? 'allow' : 'deny';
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
        if (!appGrantCard && !request.details.connectorAccess && !request.details.browserSessionGrant && level === 'never' && request.forceConfirm !== true) {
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

        const response: PermissionResponse = level === 'user_did_it' ? 'user_did_it'
          : toPermissionResponse(request.privateRead && level === 'once' ? 'session' : level);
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
        toast.error(t.chatIo.approvalResponseFailed);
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
      // 旧版存在本机的「允许」只放行这一次，不借它铸长期授权。
      handleApproval(memoryResult === 'never' ? 'never' : 'once');
    }, 100);
    return () => clearTimeout(timer);
  }, [request, memoryResult, handleApproval, isNewRequest]);

  // 字母直发快捷键（点了就执行，不经确认键）— stopPropagation 防止触发 ChatView 的 Esc+Esc。
  // 数字键 1-N / Enter / Esc 由 DecisionCard 统一处理。交回卡不参与字母直发：它的
  // 「完成后继续」要求用户真的做完这一步，一次误触 y 不该等价于已完成。
  useEffect(() => {
    if (!request || request.details.demoSend || settled || sensitiveHandback) return;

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
          handleApproval(handback ? 'user_did_it' : allowLevel);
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
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [request, settled, handleApproval, allowLevel, draft, editable, handback, sensitiveHandback]);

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
  // Only the directory module supplies requestedAccess. The executor pre-gate
  // forwards raw access and cannot grant the folder. Keep decisions on the original request.
  const { requestedAccess, path } = request.details;
  const displayRequest = request.tool === 'request_directory' && path
    && (requestedAccess === 'read_only' || requestedAccess === 'read_write')
    ? { ...request, type: 'directory_access' as const }
    : request;
  const described = describeApproval(displayRequest, t, language, pathContext);

  const p = t.decisionCard.permission;
  // Generated shell task titles can contain the command and its arguments.
  const backgroundTitle = request.backgroundTask?.title;
  const memberLabel = agentId && memberNames?.get(agentId);
  const requesterLine = memberLabel ? p.requestedBy.replace('{name}', () => memberLabel)
    : role && role !== 'background'
    ? p.requestedBy.replace('{name}', agentNodeLabel({ role }, t.agentRoleLabels))
    : backgroundTitle && described.kind !== 'shell' && request.tool !== 'screenshot.analyze'
      ? p.requestedByBackgroundTask.replace('{title}', () => backgroundTitle)
      : backgroundTitle || request.backgroundLane
        ? p.requestedByBackgroundTaskGeneric
        : agentId ? p.requestedBy.replace('{name}', t.agentRoleLabels.assistant) : undefined;
  const w = p.writeback;
  const connector = request.details.connectorAccess;
  const connectorName = connector ? catalogConnectorDisplayName(connector.connectorId, language, connector.connectorName) : '';
  const connectorQuestion = connector
    ? (connector.access === 'read' ? p.connectorRead : p.connectorWrite).replace('{connector}', connectorName)
    : undefined;
  const pendingHeaderEnd = remainingCount > 0
    ? <span className="text-xs text-zinc-500">{p.remainingCount.replace('{count}', String(remainingCount))}</span>
    : undefined;
  const browserCopy = language === 'en' ? browserSessionGrantEn : browserSessionGrantZh;
  const writebackOptions: DecisionOption[] = isNativeDelete ? [
    { id: 'once', label: w.optionDelete, description: w.optionDeleteDesc, shortcut: 'y' },
    { id: 'deny', label: w.optionDenyDelete, description: w.optionDenyDeleteDesc, shortcut: 'n' },
  ] : [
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
  ];
  const scope = request.privateRead;
  const read = scope && p.privateRead[scope.category];
  const account = scope?.account;
  const canCheckName = scope?.category === 'mail' && account && /^[^\s<>@]+@[^\s<>@]+$/u.test(account);
  const showingName = Boolean(canCheckName && mailboxNameRequest === request.id);
  const readQuestion = scope?.category === 'mail'
    ? account
      ? p.privateRead.mail.question.replace('{account}', () => mailboxLabel(account, showingName))
      : p.privateRead.allMail
    : read?.question;
  const allowOption: DecisionOption = { id: allowLevel, label: read ? p.privateRead.allow : allowLevel === 'always' ? p.alwaysAllow : p.allow };
  const denyOption: DecisionOption = { id: 'deny', label: read ? p.privateRead.deny : p.notNow, hint: read ? undefined : p.denyHint };


  // 可编辑写回工具的专属呈现：标题 / 图标 / 问句点题（不再是「创建文件」+「允许这次操作？」）
  const firstRecipient = editable && Array.isArray(request.rawArgs?.to) ? String(request.rawArgs.to[0] ?? '') : '';
  const meetingSubject = isMeetingCreate && typeof request.rawArgs?.subject === 'string'
    ? request.rawArgs.subject.trim()
    : '';
  // A calendar rename is asked about by the name the event has now, not the proposed one.
  const namedBy = (calendarOriginalOf(request.tool, request.rawArgs) ?? request.rawArgs)?.title;
  const contentTitle = editable && typeof namedBy === 'string' ? namedBy.trim() : '';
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
    ? p.handback.title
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
    ? p.handback.question
    : connectorQuestion ?? (sandboxEscalation
    ? sandboxEscalationQuestion(request.reason, permissionSummary(request, t, language))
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
  // handback 卡保持原来的两键卡面，不进精简卡面。
  const quietFace = !handback && !editable && !appGrantCard && !sandboxEscalation && !request.details.browserSessionGrant;
  // 卡面只留一行真有后果的话，而且只用这类卡自己的那句（describeApproval 给的），不跨类套用：
  // 命令 / 文件 / 网络卡已收窄到删除、覆盖、工作区外写入、外发、高危或判不出风险的命令；
  // 网页上点击输入、交文件、读剪贴板和授权其他文件夹本身就是外发或越界。读取范围、通用提示留在详情里。
  const fullAccessReason = fullAccessReasonText(request.reasonCode, t.decisionCard.permission.fullAccessReasons);
  const faceConsequence = read ? p.privateRead.scope : folderGrant
    ? (request.type === 'command' ? p.folderGrantCommand : p.folderGrantSave).replace('{folder}', folderGrant.split(/[\\/]/).pop() ?? folderGrant)
    // 长期记住的是这个连接器的所有只读工具，范围要写在卡面上。
    : allowLevel === 'always' && connector?.access === 'read' ? p.connectorReadScope.replace('{connector}', connectorName)
    : quietFace && FACE_CONSEQUENCE_KINDS.has(described.kind) ? described.consequence : undefined;
  const writeTarget = request.details.connectorWriteTarget;
  // 写入的「始终允许」按工具记、不按文件记：卡上刚写了 A1，不说清范围就会被当成只管 A1。
  const writeScope = allowLevel === 'always' && connector?.access === 'write' && !request.details.standingGrantTarget
    ? connectorWriteTargetCopy[language].alwaysScope.replace('{connector}', connectorName)
    : undefined;
  const purpose = described.kind === 'shell' && !sandboxEscalation ? commandPurpose(request) : undefined;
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
        { id: 'user_did_it', label: p.handback.userDidIt, description: p.handback.userDidItDesc, shortcut: 'y' },
        { id: 'once', label: p.handback.letNeoOnce, description: p.handback.letNeoOnceDesc },
      ]
    : sandboxEscalation
    ? [
        { id: 'once', label: p.sandboxEscalationAllowOnce, shortcut: 'y' },
        { id: 'deny', label: p.optionDeny, shortcut: 'n' },
      ]
    : editable
    ? writebackOptions
    // 主按钮靠右：常规卡是「允许」，危险卡是「不允许」。
    : safeDefaultDeny
    ? [allowOption, denyOption]
    : [denyOption, allowOption];

  // 已决请求不再由 PermissionCard 渲染；结果归属到对应工具步骤旁的一行存证。
  if (settled) return null;

  const send = request.details.demoSend;
  if (described.kind === 'demo_send' && send) {
    const c = runCopy(language);
    return <section key={request.id} data-testid="demo-send" aria-label={c.title}
      className="space-y-2 rounded-xl border border-amber-500/40 p-3 text-sm">
      <strong className="block break-all">{described.question}</strong>
      <div className="max-h-48 space-y-1 overflow-auto break-words">
        <p>{send.step}</p>
        {send.attachments.map(({ name, size, rows }, i) => <p key={i}>
          <bdi>{name}</bdi> · {size} B {rows !== undefined && ' · ' + c.rows.replace('{n}', String(rows))}
        </p>)}
        {send.preview && <p><bdi>{send.preview}</bdi></p>}
      </div>
      {send.prior && <strong className="block">{send.prior === 'unknown' ? c.unknown : c.prior}</strong>}
      <div className="flex justify-end gap-2">
        <SendButton size="sm" variant="secondary" onClick={e => {
          if (!isActivationClick(e.nativeEvent)) void handleApproval('once');
        }}>{c.allow}</SendButton>
        <SendButton size="sm" onClick={() => void handleApproval('deny')}>{c.deny}</SendButton>
      </div>
    </section>;
  }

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
        tone="amber"
        icon={icon}
        title={title}
        headerMeta={w.editingBadge}
        headerLine={requesterLine && formatApprovalText(requesterLine, pathContext)}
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
      privateRead={scope?.category}
      className={scope?.category === 'mail' ? 'w-full animate-slideUp [overflow-wrap:anywhere]' : 'w-full animate-slideUp'}
      pinActions
      tone={safeDefaultDeny && !editable && (described.kind !== 'shell' || showDangerBadge || faceConsequence) ? 'danger' : 'amber'}
      icon={icon}
      title={formatApprovalText(read?.title ?? title, pathContext)}
      headerEnd={headerEnd}
      headerLine={requesterLine && formatApprovalText(requesterLine, pathContext)}
      question={formatApprovalText(readQuestion ?? question, pathContext)}
      quietFace={!read && quietFace && described.kind !== 'image_read'}
      faceContent={<>
        {/* 只说明自动任务 / 专家首见这类来源；用户自己发起的步骤不引用原话，也不标成自动任务。 */}
        {(editable || !request.details.userRequest) && <UserRequestQuote pathContext={pathContext} details={{ ...request.details, userRequest: undefined }} labels={p} />}
        {writeTarget && <ConnectorWriteTargetFace target={writeTarget} />}
        {/* 价格紧跟问句，先看到张数和总价再决定批不批 */}
        <MediaPriceNotice request={displayRequest} />
        {fullAccessReason && <p className="break-words text-xs leading-5 text-zinc-400" data-testid="permission-reason">{formatApprovalText(fullAccessReason, pathContext)}</p>}
        {request.tool === 'mail_send' && request.rawArgs?.waitForReply === true && (
          <p className="text-xs leading-5 text-muted-foreground" data-testid="mailbox-wait-approval">
            {mailboxWaitReplyCopy[language === 'en' ? 'en' : 'zh'].approval}
          </p>
        )}
        {canCheckName && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setMailboxNameRequest(showingName ? null : request.id)}
          >
            {showingName ? p.privateRead.showDomain : p.privateRead.checkName}
          </Button>
        )}
        {purpose && (
          <p className="break-words text-xs leading-5 text-zinc-400">
            {p.commandPurpose.replace('{purpose}', () => formatApprovalText(purpose, pathContext))}
          </p>
        )}
        {purpose && !faceConsequence && <p className="text-xs text-badge-warning">{p.checkCommand}</p>}
        {faceConsequence && <p className="whitespace-pre-line break-words text-xs leading-5 text-zinc-400" data-testid="permission-consequence">{formatApprovalText(faceConsequence, pathContext)}</p>}
        {writeScope && <p className="break-words text-xs leading-5 text-zinc-400" data-testid="connector-write-scope">{writeScope}</p>}
        {request.details.approvedBeforeRestart === true && <OutboundMaskNotice message={w.approvedBeforeRestartNote} testId="approved-before-restart-notice" />}
      </>}
      details={read ? undefined :
        <>
          {writeTarget && <ConnectorWriteTargetMore target={writeTarget} />}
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
              {p.handback.note}
            </p>
          )}
          {/* 停车审批参数预览（host 已脱敏 + 截断）：一眼看清这步要干什么，缺省或 RequestDetails 已展示同源字段时不重复渲染 */}
          {described.kind !== 'session_task' && !writeTarget && request.argsPreview && !hasDetailFields && !question.includes(request.argsPreview) && (
            <div className="rounded-lg bg-zinc-900/60 px-2.5 py-1.5" data-testid="permission-args-preview">
              <p className="break-all text-xs leading-5 text-zinc-300">{request.type === 'command' || request.type === 'dangerous_command'
                ? formatApprovalCommand(request.argsPreview, pathContext)
                : formatApprovalText(request.argsPreview, pathContext)}</p>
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
          <RequestDetails request={displayRequest} hideConsequence={Boolean(faceConsequence)} pathContext={pathContext} />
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
      directActions
      primaryActionId={handback ? 'user_did_it' : safeDefaultDeny ? 'deny' : allowLevel}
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
