// ============================================================================
// RequestDetails - 权限请求详情组件
// ============================================================================

import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { ApprovalTechnicalDetails } from './ApprovalTechnicalDetails';
import { approvalMcpLabel, approvalMcpTool, formatApprovalCommand, formatApprovalText } from './approvalText';
import React, { useState } from 'react';
import type { PermissionRequest } from './types';
import { getPermissionBoundary, permissionReasonText, type DecisionTrace, type PermissionBoundary } from '@shared/contract';
import { imageReadApproval } from '../../i18n/imageReadApproval';
import { imageReadBatchEntries, presentApprovalPath, presentImageBatchFullPaths, presentImageBatchPaths } from './imageReadApprovalPresentation';
import { filterAllowlistedGenericPreview, isHiddenParamEntry } from '@shared/i18n/toolParamLabels';
import { humanizeToolPath } from '@shared/utils/humanizeToolPath';
import { isWebActionInput, WEB_ACTION_FIELDS, type WebActionField } from '@shared/utils/webActionPreviewFields';
import { catalogConnectorParamRows } from '@shared/utils/catalogConnectorToolLabel';
import { DiffView } from '../DiffView';
import { WritebackFieldsView } from './WritebackFields';
import { redactCredentialText } from '@shared/security/secretPatterns';
import { Badge } from '../primitives/Badge';
import { Button } from '../primitives/Button';
import { Eye, EyeOff } from 'lucide-react';
import { fullAccessReasonText } from '../../i18n/decisionCard';
import { useI18n } from '../../hooks/useI18n';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { resolveHostReasonCopy } from '../../utils/hostReasonPresentation';
import { browserSessionGrantEn, browserSessionGrantZh } from '../../i18n/browserSessionGrant';
import { isDangerousRequestShape, isSafeDefaultDeny } from './permissionPresentation';
import { describeApproval } from './describeApproval';
import { describeSessionTaskApproval } from './sessionTaskApprovalPresentation';
import { excelApprovalFilePath } from './excelApprovalPresentation';
import { selfWakeDetailRows } from './selfWakeApprovalPresentation';
import { localConnectorDetailRows } from './localConnectorApprovalPresentation';
import { sessionTaskDetailRows } from './taskApprovalPresentation';
import { resolveApprovalWorkspaceRoot, type ApprovalPathContext } from './utils';
import { describeRoleSettingChange } from './roleSettingRows';
import { ConnectorWriteDisclosure } from './ConnectorWriteDisclosure';
import { estimateMediaPriceCny } from './mediaPriceEstimate';
import { formatCny } from '@shared/media/imageCost';
import { OS_SANDBOX_CODES } from '@shared/constants/sandbox';
import { interpolatePlural } from '../../i18n/interpolate';

interface RequestDetailsProps {
  hideConsequence?: boolean;
  pathContext?: ApprovalPathContext;
  request: PermissionRequest;
}

/**
 * 网页操作卡（web_action）：host 预览是「参数名: 值」逐行（action/text/selector…）。action 已由标题
 * 「操作网页」表达，其余只保留 WEB_ACTION_FIELDS 白名单内已登记字段，未知/内部字段一律屏蔽。
 */
function webActionRows(diff: string | undefined, action: unknown, savedSecret: string): Array<{ field: WebActionField; key: string; value: string }> {
  const rows: Array<{ field: WebActionField; key: string; value: string }> = [];
  const seen = new Set<string>();
  // ConfirmationGate prefixes each continuation with two spaces, even when it contains a colon.
  const entries = (diff ?? '').split(/\r?\n(?! {2})/u);
  const hasTarget = entries.some((entry) =>
    /^(?:selector|targetRef|ref):\s*\S/u.test(entry) && !/\btref_[\w-]+/iu.test(entry));
  for (const entry of entries) {
    const at = entry.indexOf(':');
    if (at < 0) continue;
    const key = entry.slice(0, at).trim();
    if (key === 'action' || key === 'engine' || key === 'tabId') continue;
    const field = Object.hasOwn(WEB_ACTION_FIELDS, key) ? WEB_ACTION_FIELDS[key] : null;
    if (!field) continue;
    const raw = entry.slice(at + 1).replace(/^ /u, '').replace(/\r?\n {2}/gu, '\n');
    let value = isWebActionInput(key) ? raw : raw.trim();
    // Only suppress apparent target lines for an unresolved action. A resolved target has its own row.
    if (!hasTarget && (action === 'click' || action === 'type') && field === 'text') {
      value = value.replace(/\n[ \t]*(?:targetRef|ref|selector):[^\n]*/gu, '');
    }
    if (!value) continue;
    if ((field === 'target' || field === 'destination') && /\btref_[\w-]+/iu.test(value)) continue;
    const dedupe = `${field}\u0000${value}`;
    if (seen.has(dedupe)) continue;   // ref 与 targetRef 同值时只上一行
    seen.add(dedupe);
    rows.push({ field, key, value: field === 'savedSecret' ? savedSecret : value });
  }
  return rows;
}

/**
 * 子代理并发预览：保留代理名标题行 + 完整多行「任务 / Task」「权限 / Permission」正文（含正文内普通冒号），
 * 仅过滤显式内部开关或 snake_case 未登记参数行，绝不静默截断用户多行指令。
 */
function filterSubtaskPreviewText(diff: string, locale: 'zh' | 'en', summary?: string): string {
  const blocks = diff.split(/\r?\n\r?\n/u);
  const renderedBlocks: string[] = [];
  const subtaskFieldLine = /^(?:任务|权限|task|permission)\s*[:：]/iu;
  const internalKeyLine = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+|detail|role|engine|tabId)\s*[:：]([\s\S]*)$/iu;

  for (const block of blocks) {
    const outEntries: string[] = [];
    let inTaskContinuation = false;
    for (const rawEntry of block.split(/\r?\n(?! {2})/u)) {
      const normalized = rawEntry.replace(/\r?\n {2}/gu, '\n').trim();
      if (!normalized || normalized === summary?.trim()) continue;
      if (subtaskFieldLine.test(normalized)) {
        outEntries.push(normalized);
        inTaskContinuation = /^(?:任务|task)\s*[:：]/iu.test(normalized);
        continue;
      }
      const internalMatch = internalKeyLine.exec(normalized);
      if (internalMatch) {
        const [, rawKey, rawVal] = internalMatch;
        if (isHiddenParamEntry(rawKey, rawVal) || rawKey.toLowerCase() === 'role' || rawKey.toLowerCase() === 'engine' || rawKey.includes('_')) {
          inTaskContinuation = false;
          continue;
        }
      }
      // 保留代理标题行（块首行）或任务正文的未缩进续行（包括正文里含普通冒号的句子）
      if (outEntries.length === 0 || inTaskContinuation) {
        outEntries.push(normalized);
      }
    }
    if (outEntries.length > 0) renderedBlocks.push(outEntries.join('\n'));
  }
  return renderedBlocks.join('\n\n');
}

function webActionLabel(field: WebActionField, labels: Record<`detailWeb${string}` | 'detailFile', string>): string {
  return {
    savedSecret: labels.detailWebText, text: labels.detailWebText, target: labels.detailWebTarget, dialogText: labels.detailWebDialogText,
    dialogAction: labels.detailWebDialogAction, task: labels.detailWebTask, key: labels.detailWebKey,
    url: labels.detailWebUrl, destination: labels.detailWebDestination, file: labels.detailFile,
  }[field];
}

function sandboxStatusCopy(
  sandbox: NonNullable<PermissionRequest['details']['sandbox']>,
  labels: {
    sandboxApplied: string;
    sandboxDegraded: string;
    sandboxDegradedUnsandboxable: string;
    sandboxDegradedUnsandboxableNoLabel: string;
    sandboxDegradedUnavailable: string;
    sandboxDegradedDisabled: string;
    sandboxExceptionLabels: Record<string, string>;
  },
): string {
  if (sandbox.code === OS_SANDBOX_CODES.DEGRADED_UNSANDBOXABLE) {
    // FB-746：host 的异常 id（docker_engine / macos_launch_services）是工程黑话，
    // 卡上只给映射过的人话；id 缺失或映射不到就整体不带括号注释。
    const label = labels.sandboxExceptionLabels[sandbox.exception ?? ''];
    if (label) return labels.sandboxDegradedUnsandboxable.replace('{exception}', label);
    return labels.sandboxDegradedUnsandboxableNoLabel;
  }
  if (sandbox.code === OS_SANDBOX_CODES.DEGRADED_UNAVAILABLE) return labels.sandboxDegradedUnavailable;
  if (sandbox.code === OS_SANDBOX_CODES.DEGRADED_DISABLED) return labels.sandboxDegradedDisabled;
  if (sandbox.degraded) return labels.sandboxDegraded;
  if (sandbox.applied) return labels.sandboxApplied;
  return labels.sandboxDegraded;
}

export function RequestDetails({ request, hideConsequence = false, pathContext }: RequestDetailsProps) {
  const { language, t } = useI18n();
  const appStore = useAppStore();
  const developerMode = appStore.developerMode === true;
  const currentSessionId = useSessionStore((state) => state?.currentSessionId);
  const sessions = useSessionStore((state) => state?.sessions);
  const resolvedPathContext: ApprovalPathContext = pathContext ?? {
    workspaceRoot: resolveApprovalWorkspaceRoot({
      requestSessionId: request.sessionId,
      currentSessionId,
      sessions,
      appWorkingDirectory: appStore.workingDirectory,
    }),
    homeDir: appStore.hostHomeDir ?? null,
  };
  const [openCommand, setOpenCommand] = useState<string>();
  const { type, details } = request;
  const formatPreview = details.preview?.type === 'command' ? formatApprovalCommand : formatApprovalText;
  const mcpTool = details.localConnector ? undefined : approvalMcpTool(request);
  const mcpLabel = mcpTool && approvalMcpLabel(mcpTool, language);
  const labels = t.decisionCard.permission;
  const cc = t.cronCenter;
  const { kind, title, question, consequence, dedicatedBrowserCard, formSubmit, taskRows } = describeApproval(request, t, language, resolvedPathContext);

  const summary = details.preview?.summary;
  const sharedPreview = details.preview?.type === 'generic' && (summary === toolUserLabel(request.tool, 'zh')
    || summary === toolUserLabel(request.tool, 'en'));

  const browser = details.browserSessionGrant;
  const browserCopy = language === 'en' ? browserSessionGrantEn : browserSessionGrantZh;
  const browserSite = browser?.target ? browser.target.slice(browser.target.indexOf('@') + 1) : undefined;
  const submitCopy = formSubmit?.kind === 'form' && formSubmit.byKey ? browserCopy.keySubmit : browserCopy;
  const formSubmitReason = formSubmit?.kind === 'relay_unknown'
    ? (formSubmit.oldExtension
      ? (formSubmit.byKey ? browserCopy.relayTargetUnknownOldExtensionKey : browserCopy.relayTargetUnknownOldExtension)
      : (formSubmit.byKey ? browserCopy.relayTargetUnknownKey : browserCopy.relayTargetUnknown))
    : formSubmit?.kind === 'button'
      ? (formSubmit.site ? browserCopy.buttonClick : browserCopy.buttonClickUnknownSite)
      : formSubmit?.site
        ? (formSubmit.crossOrigin ? submitCopy.formSubmitCrossOrigin : submitCopy.formSubmit)
          .replace('{method}', formSubmit.method).replace('{site}', formSubmit.site)
        : formSubmit ? submitCopy.formSubmitUnknownSite : null;
  const submitTarget = formSubmit
    ? /^formSubmitTarget: ([^\r\n]+)/mu.exec(details.preview?.diff ?? '')?.[1]
    : undefined;
  const submitTargetFallback = formSubmit?.kind === 'relay_unknown'
    ? browserCopy.relayTargetUnknownFallback
    : browserCopy.formSubmitTargetFallback;
  if (browser && dedicatedBrowserCard) {
    return <p className="break-all text-xs leading-5 text-zinc-300" data-testid="browser-session-reason">
      {!browserSite ? browserCopy.unresolved : browser.previousOrigins.length > 0
        ? browserCopy.crossSite.replace('{previous}', browser.previousOrigins.join(', ')).replace('{site}', browserSite)
        : null}
    </p>;
  }
  // 兼容旧版 API：path -> filePath；Excel 卡的工作簿路径在 file_path / output_path。
  const filePath = details.filePath || details.path || (kind === 'excel_workbook' ? excelApprovalFilePath(request) : undefined);
  const batchEntries = kind === 'image_read' && !filePath ? imageReadBatchEntries(details) : [];
  const batchPathText = batchEntries.length > 0
    ? presentImageBatchPaths(batchEntries, language, resolvedPathContext)
    : '';
  const batchFullPathText = batchEntries.length > 0
    ? presentImageBatchFullPaths(batchEntries)
    : '';

  // ADR-067 D3：peer 消息触发的动作必须在卡上标明来源（写回分支同样适用）。
  const peerOriginNotice = details.triggeredByAgentMessage ? (
    <p className="text-xs leading-5 text-badge-warning" data-testid="permission-peer-origin">
      {labels.triggeredByAgentMessage.replace('{sender}', details.triggeredByAgentMessage.senderAgentId ?? '?')}
    </p>
  ) : null;
  const pluginOriginNotice = (details.pluginName ?? details.pluginId) ? (
    <p className="text-xs leading-5 text-zinc-400" data-testid="permission-plugin-origin">
      {labels.pluginOrigin.replace('{plugin}', details.pluginName ?? details.pluginId ?? '')}
    </p>
  ) : null;

  // N-APPROVAL-EXTERNAL-SCOPENOTE：external（离开本机）工具的交互卡作用域提示——收不回警示，
  // 有 target 时再点一行去向（与停车审批收件箱同 i18n 组同口径）。mail_send 编辑态的问句已是
  // w.irreversible（发出后无法撤回），该分支不渲染 RequestDetails，天然不会出第二条收不回提示。
  const externalScopeNotice = request.riskClass === 'external' ? (
    <p className="text-xs leading-5 text-badge-warning" data-testid="permission-external-scope">
      {cc.scopeExternalRecall}
      {details.standingGrantTarget && (
        <span className="block" data-testid="permission-external-scope-target">
          {cc.parkedScopeExternal.replace('{target}', details.standingGrantTarget)}
        </span>
      )}
    </p>
  ) : null;

  // N-WRITEBACK-EDIT：可编辑写回工具把参数全部摊开（含正文），不再用只拼 To/CC 的通用预览，
  // 也不显示按 permissionLevel 推断出来的「修改当前项目文件」边界（对邮件是误导）。
  if (request.rawArgs) {
    return (
      <div className="space-y-3">
        {peerOriginNotice}
        {pluginOriginNotice}
        {externalScopeNotice}
        <WritebackFieldsView tool={request.tool} args={request.rawArgs} />
        {request.tool === 'calendar_delete_event' && (
          <p className="text-xs leading-5 text-zinc-400" data-testid="calendar-delete-note">{labels.writeback.calendarDeleteNote}</p>
        )}
        {request.tool === 'reminders_delete' && (
          <p className="text-xs leading-5 text-zinc-400" data-testid="reminders-delete-note">{labels.writeback.remindersDeleteNote}</p>
        )}
        {request.boundary?.id === 'connector.external_write' && (
          <BoundaryDisclosure
            boundary={getPermissionBoundary(request.boundary.id, {
              language,
              connectorName: language === 'en'
                ? request.boundary.connectorNameEn ?? request.boundary.connectorName
                : request.boundary.connectorName,
            })}
            reason={language === 'en' ? request.boundary.reasonEn ?? request.boundary.reason : request.boundary.reason}
            label={labels.privacyDetails}
          />
        )}
        {developerMode && request.decisionTrace && request.decisionTrace.steps.length > 0 && (
          <DecisionTraceView trace={request.decisionTrace} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {peerOriginNotice}
      {pluginOriginNotice}
      {externalScopeNotice}
      {formSubmitReason && (
        <p className="break-words text-xs leading-5 text-zinc-300" data-testid="browser-session-reason">
          {formSubmitReason}
        </p>
      )}
      {formSubmit && (
        <DetailItem
          label={labels.detailWebTarget}
          value={submitTarget && !/\btref_[\w-]+/iu.test(submitTarget) ? submitTarget : submitTargetFallback}
        />
      )}
      {!hideConsequence && consequence && (
        <p className={`text-xs leading-5 ${type === 'dangerous_command' || request.dangerLevel === 'danger' ? 'text-badge-danger' : 'text-zinc-400'}`} data-testid="permission-consequence">
          {consequence}
        </p>
      )}

      {/* 文件路径：常规文件读写保留工作区外完整位置防同名混淆；图片识图与工具参数走保留根前缀的可展开简写 */}
      {filePath && type !== 'directory_access' && kind !== 'local_connector' && (
        <DetailItem
          key={`path-${request.id}`}
          label={kind === 'image_read' ? imageReadApproval[language].picture : labels.detailFile}
          value={filePath}
          isPath
          abbreviatePath={kind === 'image_read'}
          pathDisplay={details.pathDisplay}
          pathContext={resolvedPathContext}
        />
      )}

      {batchEntries.length > 0 && (
        <DetailItem
          key={`batch-path-${request.id}`}
          label={batchEntries.length > 1 ? imageReadApproval[language].pictures : imageReadApproval[language].picture}
          value={batchPathText}
          fullPathOverride={batchFullPathText}
          isPath
          preserveWhitespace
          pathContext={resolvedPathContext}
        />
      )}

      {/* 命令 */}
      {details.command && (
        <details key={request.id} onToggle={event => setOpenCommand(event.currentTarget.open ? request.id : undefined)} className="text-xs text-zinc-400" data-testid="permission-command-details">
          <summary className="cursor-pointer py-1 hover:text-zinc-200">{labels.commandDetails}</summary>
          <DetailItem
            key={`command-${request.id}`}
            label={labels.detailCommand}
            value={details.command}
            pathContext={resolvedPathContext}
            isCode
            isDangerous={isSafeDefaultDeny(request)}
            collapsible={openCommand !== request.id && type === 'command' && !(isDangerousRequestShape(request) || isSafeDefaultDeny(request))}
          />
        </details>
      )}

      {/* 沙盒正常生效不用说，只在没有生效时提醒。 */}
      {details.sandbox && (details.sandbox.degraded || !details.sandbox.applied) && (
        <p
          className={`text-xs leading-5 ${details.sandbox.degraded ? 'text-badge-warning' : 'text-zinc-400'}`}
          data-testid="permission-sandbox-status"
        >
          {sandboxStatusCopy(details.sandbox, labels)}
        </p>
      )}

      {/* URL */}
      {details.url && !details.connectorWriteTarget && <DetailItem label="URL" value={details.url} isUrl />}

      {/* 连接器令牌写：方法 + 路径 + 请求内容摘要 + 隐私边界（与 rawArgs 分支同款披露） */}
      {request.boundary?.id === 'connector.external_write' && (
        <>
          <ConnectorWriteDisclosure method={details.method} url={details.url} body={details.body} />
          <BoundaryDisclosure
            boundary={getPermissionBoundary(request.boundary.id, {
              language,
              connectorName: language === 'en'
                ? request.boundary.connectorNameEn ?? request.boundary.connectorName
                : request.boundary.connectorName,
            })}
            reason={language === 'en' ? request.boundary.reasonEn ?? request.boundary.reason : request.boundary.reason}
            label={labels.privacyDetails}
          />
        </>
      )}

      {/* MCP 工具 */}
      {!details.connectorAccess && !details.localConnector && mcpLabel && mcpLabel !== title && (
        <DetailItem label={labels.detailMcpTool} value={mcpLabel} />
      )}

      {mcpTool && <ApprovalTechnicalDetails key={`technical-${request.id}`} tool={mcpTool} />}

      {/* 确认门控 Diff 预览（E2） */}
      {details.preview?.type === 'diff' && details.preview.before != null && details.preview.after != null && (
        <ConfirmationDiffPreview
          before={details.preview.before}
          after={details.preview.after}
          summary={details.preview.summary}
          filePath={filePath}
        />
      )}

      {kind === 'image_read' && details.imagePrompt && (
        <DetailItem label={imageReadApproval[language].prompt} value={details.imagePrompt} collapsible />
      )}

      {taskRows?.map(({ label, value }, index) => (
        <DetailItem key={index} label={label} value={formatApprovalText(value, resolvedPathContext)} collapsible />
      ))}
      {/* 自唤醒卡：问句已说何时回来；这里只列等的自动化与回来后要做的事，不出逐参数预览（ISO 时间 / PT2H / 两行「详情」） */}
      {kind === 'self_wake' && selfWakeDetailRows(request, t).map((row) => (
        <DetailItem key={row.label} label={row.label} value={row.value} />
      ))}

      {/* 内置本机连接器卡：连接器（本机）+ 操作 + 白名单参数行（含路径简写与展开） */}
      {kind === 'local_connector' && localConnectorDetailRows(request, language).map((row, index) => (
        <DetailItem
          key={`${request.id}-${index}-${row.label}`}
          label={row.label}
          value={row.value}
          isPath={row.isPath}
          abbreviatePath={row.isPath}
          pathDisplay={row.isPath ? details.pathDisplay : undefined}
          pathContext={resolvedPathContext}
          preserveWhitespace={row.value.includes('\n')}
        />
      ))}

      {/* 会话任务清单卡：将 taskId 与 in_progress/pending 等状态翻译为人话行（NEO-071），仅作 fallback 避免与 sessionTaskApprovalPresentation 重复 */}
      {kind === 'session_task' && !describeSessionTaskApproval(request, language) && sessionTaskDetailRows(request, t, {
        todos: useSessionStore.getState?.()?.todos,
        sessionTasks: useSessionStore.getState?.()?.sessionTasks,
      }).map((row, index) => (
        <DetailItem key={`${index}-${row.label}`} label={row.label} value={row.value} />
      ))}

      {/* 确认门控 非 diff 预览（命令/网络/通用） */}
      {/* Excel 卡的问句与「文件」行已说清楚，通用逐参数预览会把内部动作名（automate / run_macro）带上卡。 */}
      {details.preview && typeof details.preview === 'object' && typeof details.preview.summary === 'string' && details.preview.type !== 'diff' && kind !== 'session_task' && kind !== 'excel_workbook' && kind !== 'image_read' && kind !== 'self_wake' && kind !== 'local_connector' && !(details.preview.type === 'command' && details.command) && (
        <div className="mt-4">
          {!(details.connectorAccess && details.preview.type === 'generic')
            && details.preview.summary !== question
            && !(details.preview.type === 'generic' && (details.preview.summary.includes(request.tool)
              || sharedPreview)) && (
            <div className="text-xs text-zinc-400 mb-2 whitespace-pre-line">
              {(kind === 'role_setting' && describeRoleSettingChange(details as unknown as Record<string, unknown>, t, language)) || formatPreview(details.preview.summary, resolvedPathContext)}
            </div>
          )}
          {kind === 'web_action' && webActionRows(details.preview.diff, details.action, labels.detailWebSavedSecret)
            .filter((row) => !formSubmit || (details.action === 'click_text' && row.key === 'text'))
            .map((row, index) => (
              <DetailItem
                key={`${index}-${row.key}`}
                isPath={row.field === 'file'}
                abbreviatePath={row.field === 'file'}
                pathContext={resolvedPathContext}
                preserveWhitespace={isWebActionInput(row.key)}
                label={webActionLabel(row.field, labels)}
                value={row.field === 'dialogAction' && (row.value === 'accept' || row.value === 'dismiss')
                  ? (row.value === 'accept' ? labels.detailWebDialogAccept : labels.detailWebDialogDismiss)
                  : row.value}
              />
            ))}
          {details.connectorAccess && !details.connectorWriteTarget && details.preview.type === 'generic'
            && catalogConnectorParamRows(details.preview.diff, language, {
              hasTitleContext: Boolean(details.title),
              allowCalendarUidFallback: /calendar/iu.test(request.tool),
            }).map((row, index) => (
              <DetailItem
                key={`${request.id}-cat-${index}-${row.label}`}
                label={row.label}
                value={row.value}
                isPath={row.isPath}
                abbreviatePath={row.isPath}
                pathDisplay={row.isPath ? details.pathDisplay : undefined}
                pathContext={resolvedPathContext}
                preserveWhitespace={row.value.includes('\n')}
              />
            ))}
          {details.preview.diff && kind !== 'web_open' && kind !== 'web_action'
            && !(details.connectorAccess && details.preview.type === 'generic') && (() => {
              if (details.preview.type !== 'generic' || kind === 'memory_draft' || request.tool === 'library_add') {
                return (
                  <pre className="text-xs p-2 rounded bg-zinc-700 border border-zinc-700 text-zinc-400 overflow-x-auto max-h-32 whitespace-pre-wrap break-all">
                    {formatPreview(details.preview.diff, resolvedPathContext)}
                  </pre>
                );
              }
              if (kind === 'subtask') {
                const subtaskText = filterSubtaskPreviewText(details.preview.diff, language === 'en' ? 'en' : 'zh', details.preview.summary);
                if (!subtaskText) return null;
                return (
                  <pre className="text-xs p-2 rounded bg-zinc-700 border border-zinc-700 text-zinc-400 overflow-x-auto max-h-32 whitespace-pre-wrap break-all">
                    {formatPreview(subtaskText, resolvedPathContext)}
                  </pre>
                );
              }
              const allowlistedRows = filterAllowlistedGenericPreview(
                details.preview.diff,
                language === 'en' ? 'en' : 'zh',
                {
                  summary: details.preview.summary,
                  hasTitleContext: Boolean(details.title),
                  tool: request.tool,
                },
              );
              if (allowlistedRows.length === 0) return null;
              return (
                <div className="space-y-2" data-testid="permission-allowlist-preview">
                  {allowlistedRows.map((row, index) => (
                    <DetailItem
                      key={`${request.id}-${index}-${row.canonicalKey}`}
                      label={row.label}
                      value={row.isPath ? row.value : formatPreview(row.value, resolvedPathContext)}
                      isPath={row.isPath}
                      abbreviatePath={row.isPath}
                      pathDisplay={row.isPath ? details.pathDisplay : undefined}
                      pathContext={resolvedPathContext}
                      preserveWhitespace={row.value.includes('\n')}
                    />
                  ))}
                </div>
              );
            })()}
        </div>
      )}

      {/* 编辑预览（简化版，显示变更内容） - 仅在无 diff 预览时显示 */}
      {type === 'file_edit' && details.changes && !details.preview && (
        <div className="mt-4">
          <div className="text-xs text-zinc-500 mb-2">{labels.detailChanges}</div>
          <pre
            className="
              text-xs p-2 rounded
              bg-amber-500/10 border border-badge-warning/20
              text-badge-warning
              overflow-x-auto max-h-32
              whitespace-pre-wrap break-all
            "
          >
            {details.changes.length > 500
              ? `${details.changes.slice(0, 500)}...`
              : details.changes}
          </pre>
        </div>
      )}

      {/* Decision Trace: 为什么需要审批 */}
      {developerMode && request.decisionTrace && request.decisionTrace.steps.length > 0 && (
        <DecisionTraceView trace={request.decisionTrace} />
      )}
      {developerMode && request.reasonCode && !request.decisionTrace && (
        <p className="text-[10px] text-zinc-500" data-testid="developer-permission-reason">
          {fullAccessReasonText(request.reasonCode, t.decisionCard.permission.fullAccessReasons)
            ?? permissionReasonText(request.reasonCode, language)}
        </p>
      )}
    </div>
  );
}

function BoundaryDisclosure({
  boundary,
  reason,
  label,
}: {
  boundary?: PermissionBoundary;
  reason?: string;
  label: string;
}) {
  if (!boundary) return null;

  return (
    <details className="rounded-md border border-zinc-700/80 bg-zinc-900/70 px-2.5 py-2 text-[11px] text-zinc-400">
      <summary className="cursor-pointer text-zinc-500">{label}</summary>
      <p className="mt-2 leading-relaxed">{reason || boundary.trigger} {boundary.storage} {boundary.redaction}</p>
    </details>
  );
}

// ----------------------------------------------------------------------------
// DecisionTraceView - 决策链透明展示
// ----------------------------------------------------------------------------

const LAYER_LABELS: Record<string, string> = {
  policy_enforcer: 'Policy',
  guard_fabric: 'Guard',
  permission_classifier: 'Classifier',
  plan_approval: 'Plan',
  plugin_hook: 'Hook',
};

function DecisionTraceView({ trace }: { trace: DecisionTrace }) {
  const [expanded, setExpanded] = useState(false);
  const { t } = useI18n();

  return (
    <div className="mt-3">
      <button
        onClick={() => setExpanded(!expanded)}
        className="text-[10px] text-zinc-500 hover:text-zinc-400 flex items-center gap-1"
      >
        <span>{expanded ? '\u25BC' : '\u25B6'}</span>
        <span>{t.decisionCard.permission.traceToggle}</span>
        <span className="text-zinc-600">({interpolatePlural(t.decisionCard.permission.traceSteps, trace.steps.length)})</span>
      </button>
      {expanded && (
        <div className="mt-1.5 space-y-1">
          {trace.steps.map((step, i) => {
            const reason = resolveHostReasonCopy(step.reason, t);
            return (
            <div
              key={i}
              className="flex items-start gap-2 text-[10px] text-zinc-500 pl-2 border-l border-zinc-700"
            >
              <span className="shrink-0 text-zinc-600">
                {LAYER_LABELS[step.layer] || step.layer}
              </span>
              <span className="shrink-0">
                {step.result === 'deny' ? '\u2715' : step.result === 'ask' ? '?' : '\u2713'}
              </span>
              <span className="text-zinc-400 break-all">
                {reason?.summary ?? t.agentError.categories.generic.title}
              </span>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// MediaPriceNotice - 付费生成工具的按次计费参考价（N-MEDIA-GEN-PRICE-CARD）
// ----------------------------------------------------------------------------

// 价格经 mediaPriceEstimate 查 shared/media/*Cost 单一真源；文案走 decisionCard.permission
// 词条（zh/en 同 key）。取参说明：normalizePermissionRequest 的 details 白名单不透传
// 生成工具的 prompt/model/duration（N-WRITEBACK-EDIT 的「其余不背这份」），而审批期间
// store 里的原始请求（host 默认分支 details = {...params}）按 id+tool 对齐后就是整份参数。
export function MediaPriceNotice({ request }: { request: PermissionRequest }) {
  const { t } = useI18n();
  const labels = t.decisionCard.permission;
  const pending = useAppStore((s) => s.pendingPermissionRequest);
  const args =
    pending?.id === request.id && pending.tool === request.tool
      ? (pending.details as Record<string, unknown>)
      : undefined;
  const estimate = estimateMediaPriceCny(request.tool, args);
  if (!estimate) return null;

  let text: string;
  if (estimate.kind === 'video') {
    text = labels.mediaPriceVideo
      .replace('{price}', formatCny(estimate.totalCny))
      .replace('{duration}', String(estimate.durationSec));
  } else if (estimate.kind === 'music') {
    text = labels.mediaPriceMusic.replace('{price}', formatCny(estimate.totalCny));
  } else if (estimate.count > 1) {
    text = interpolatePlural(labels.mediaPriceImageBatch, estimate.count, { unitPrice: formatCny(estimate.unitPriceCny), total: formatCny(estimate.totalCny) });
  } else {
    text = labels.mediaPriceImage.replace('{price}', formatCny(estimate.unitPriceCny));
  }

  return (
    <p className="text-xs leading-5 text-badge-warning" data-testid="permission-media-price">
      {text}
    </p>
  );
}

// 详情项组件
interface DetailItemProps {
  label: string;
  value: string;
  isPath?: boolean;
  abbreviatePath?: boolean;
  fullPathOverride?: string;
  pathDisplay?: NonNullable<PermissionRequest['details']['pathDisplay']>;
  pathContext?: ApprovalPathContext;
  isCode?: boolean;
  isUrl?: boolean;
  isDangerous?: boolean;
  collapsible?: boolean;
  preserveWhitespace?: boolean;
}

const COMMAND_FOLD_MAX_LINES = 8;
const COMMAND_FOLD_MAX_CHARS = 400;

// ----------------------------------------------------------------------------
// ConfirmationDiffPreview - E2 确认门控 Diff 预览
// ----------------------------------------------------------------------------

interface ConfirmationDiffPreviewProps {
  before: string;
  after: string;
  summary: string;
  filePath?: string;
}

function ConfirmationDiffPreview({ before, after, summary, filePath }: ConfirmationDiffPreviewProps) {
  const { t } = useI18n();
  const labels = t.decisionCard.permission;
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mt-4">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs text-zinc-500">{summary}</div>
        <button
          onClick={() => setExpanded(!expanded)}
          className="text-[10px] text-badge-info hover:text-badge-info"
        >
          {expanded ? labels.collapseDiff : labels.expandDiff}
        </button>
      </div>
      {expanded && (
        <div className="max-h-48 overflow-y-auto rounded border border-zinc-700">
          <DiffView
            oldText={before}
            newText={after}
            fileName={filePath?.split('/').pop()}
          />
        </div>
      )}
    </div>
  );
}

function DetailItem({ label, value, isPath, abbreviatePath, fullPathOverride, pathDisplay, pathContext, isCode, isUrl, isDangerous, collapsible, preserveWhitespace }: DetailItemProps) {
  const { t, language } = useI18n();
  const [revealed, setRevealed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fullPathExpanded, setFullPathExpanded] = useState(false);
  // 所有 DetailItem 的值只在这一处统一脱敏；展开与 tooltip 均只使用脱敏值，绝不凭当前 renderer workspace 反拼路径。
  const redactedValue = redactCredentialText(value);
  const hasRedaction = redactedValue !== value;
  const visibleValue = revealed && isCode ? value : redactedValue;
  const locale = language === 'en' ? 'en' : 'zh';
  // 审批卡路径统一走 humanizeToolPath / presentApprovalPath（先按原值核对 host 位置词再脱敏，
  // 非上传/临时路径默认简写，并提供可点击展开查看权威脱敏完整路径核实的能力）。
  const placedUploadOrTemp = isPath && fullPathOverride === undefined
    ? humanizeToolPath(value, locale, pathDisplay) !== value
    : false;
  const fullPathText = isPath
    ? (fullPathOverride !== undefined
      ? redactedValue
      : abbreviatePath
        ? (() => {
            const placed = humanizeToolPath(value, locale, pathDisplay);
            return placed !== value
              ? redactCredentialText(placed)
              : humanizeToolPath(redactedValue, locale, undefined, {
                  shorten: true,
                  workspaceRoot: pathContext?.workspaceRoot,
                  homeDir: pathContext?.homeDir,
                });
          })()
        : presentApprovalPath(value, locale, pathDisplay, pathContext))
    : visibleValue;
  const expandedTargetText = isPath
    ? redactCredentialText(fullPathOverride !== undefined ? fullPathOverride : redactedValue)
    : redactedValue;
  const canExpandFullPath = Boolean(isPath && fullPathText !== expandedTargetText);
  // 工作区 ./、家目录 ~/、上传/临时位置词与批量图保持简写 title 不泄露私有根前缀；
  // 其余外部路径（如 /etc/ssh/sshd_config vs /tmp/ssh/sshd_config）折叠态保留已脱敏完整路径 title 便于悬停区分。
  const isExternalShortenedPath = Boolean(
    isPath
    && fullPathOverride === undefined
    && !placedUploadOrTemp
    && fullPathText !== expandedTargetText
    && !fullPathText.startsWith('./')
    && !fullPathText.startsWith('.\\')
    && !fullPathText.startsWith('~/')
    && !fullPathText.startsWith('~\\'),
  );
  const pathTitle = isExternalShortenedPath ? expandedTargetText : fullPathText;
  const rawDisplayValue = isCode && pathContext && !revealed ? formatApprovalCommand(fullPathText, pathContext) : fullPathText;

  const lines = rawDisplayValue.split('\n');
  const shouldFold = Boolean(
    collapsible &&
    !isDangerous &&
    (lines.length > COMMAND_FOLD_MAX_LINES || rawDisplayValue.length > COMMAND_FOLD_MAX_CHARS)
  );
  const foldedByLines = lines.length > COMMAND_FOLD_MAX_LINES
    ? lines.slice(0, COMMAND_FOLD_MAX_LINES).join('\n')
    : rawDisplayValue;
  const foldedValue = foldedByLines.length > COMMAND_FOLD_MAX_CHARS
    ? foldedByLines.slice(0, COMMAND_FOLD_MAX_CHARS)
    : foldedByLines;
  const displayValue = shouldFold && !expanded ? foldedValue : rawDisplayValue;
  const shownLinesCount = Math.min(lines.length, COMMAND_FOLD_MAX_LINES);
  const foldHint = interpolatePlural(t.decisionCard.permission.commandFoldLineHint, lines.length, { total: lines.length, shown: String(shownLinesCount) });

  return (
    <div>
      <div className="text-xs text-zinc-400 mb-1">{label}</div>
      <div
        className={`
          p-2 rounded font-mono text-xs
          break-all
          ${isCode ? 'max-h-48 overflow-y-auto' : ''}
          ${isCode || preserveWhitespace ? 'whitespace-pre-wrap' : ''}
          ${
            isCode
              ? isDangerous
                ? 'bg-red-500/10 border border-red-500/20 text-badge-danger'
                : 'bg-zinc-700 border border-zinc-700 text-zinc-400'
              : ''
          }
          ${isPath ? 'bg-zinc-800 text-badge-info' : ''}
          ${isUrl ? 'bg-zinc-800 text-badge-info' : ''}
          ${!isCode && !isPath && !isUrl ? 'bg-zinc-800 text-zinc-400' : ''}
        `}
        title={isCode ? undefined : (isPath ? pathTitle : redactedValue)}
      >
        {displayValue}
      </div>
      {canExpandFullPath && (
        <div className="mt-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[10px]"
            data-testid="permission-path-toggle"
            aria-expanded={fullPathExpanded}
            onClick={() => setFullPathExpanded((current) => !current)}
          >
            {fullPathExpanded
              ? t.decisionCard.permission.hideFullPath
              : t.decisionCard.permission.showFullPath}
          </Button>
          {fullPathExpanded && (
            <div
              className={`mt-1 p-2 rounded bg-zinc-900/70 border border-zinc-700/70 font-mono text-xs text-zinc-300 break-all ${preserveWhitespace ? 'whitespace-pre-wrap' : ''}`}
              data-testid="permission-path-full"
            >
              {expandedTargetText}
            </div>
          )}
        </div>
      )}
      {/* Default-deny operations need an exact target for inspection, even inside quotes
          where the shell would not expand ~. Credentials use the separate reveal control. */}
      {isCode && isDangerous && !hasRedaction && rawDisplayValue !== value && (
        <details className="mt-1.5 text-xs text-zinc-400">
          <summary className="cursor-pointer">{t.decisionCard.permission.revealOriginalCommand}</summary>
          <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-all">{value}</pre>
        </details>
      )}
      {shouldFold && (
        <div className="mt-1.5 flex items-center gap-2 text-[10px] text-zinc-400" data-testid="permission-command-fold">
          {!expanded && <span>{foldHint}</span>}
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[10px]"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded
              ? t.decisionCard.permission.commandCollapse
              : t.decisionCard.permission.commandShowAll}
          </Button>
        </div>
      )}
      {isCode && hasRedaction && (
        <div className="mt-1.5">
          <div className="flex items-center gap-2">
            {!revealed && (
              <Badge
                data-testid="permission-redacted-badge"
                className="border-badge-success/30 bg-emerald-500/10 text-[10px] text-badge-success"
              >
                {t.decisionCard.permission.redacted}
              </Badge>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[10px]"
              leftIcon={revealed ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              aria-pressed={revealed}
              onClick={() => setRevealed((current) => !current)}
            >
              {revealed
                ? t.decisionCard.permission.hideOriginalCommand
                : t.decisionCard.permission.revealOriginalCommand}
            </Button>
          </div>
          {revealed && (
            <p className="mt-1 text-[10px] text-badge-warning" role="note">
              {t.decisionCard.permission.originalCommandWarning}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
