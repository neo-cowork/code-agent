// ============================================================================
// normalizePermissionRequest - 将共享契约 PermissionRequest 映射为渲染层本地类型
// ============================================================================

import { isEditableTool, type PermissionRequest as ContractPermissionRequest } from '@shared/contract';
import type { PermissionRequest, PermissionType } from './types';
import { imageReadBatchEntries } from './imageReadApprovalPresentation';

function stringField(source: object, key: string): string | undefined {
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function unknownField(source: object, key: string): unknown {
  return (source as Record<string, unknown>)[key];
}

// 将共享类型的 PermissionRequest 转换为本地类型
export function normalizePermissionRequest(
  request: ContractPermissionRequest,
  taskTitles?: ReadonlyMap<string, string>,
  memberNames?: ReadonlyMap<string, string>,
): PermissionRequest {
  // Batch image paths and the host classification of each, kept on the same index.
  const imageBatch = imageReadBatchEntries({
    paths: unknownField(request.details, 'paths'),
    pathDisplays: request.details.pathDisplays,
  });
  return {
    id: request.id,
    sessionId: request.sessionId,
    agentId: request.agentId,
    backgroundTask: request.backgroundTask,
    backgroundLane: request.backgroundLane,
    forceConfirm: request.forceConfirm,
    privateRead: request.privateRead,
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
      demoSend: request.tool === 'browser_action.demo_send' && request.outsideAgentTurn && request.forceConfirm
        ? request.details.demoSend : undefined,
      screenshotSend: request.details.screenshotSend,
      pluginId: request.details.pluginId,
      pluginName: request.details.pluginName,
      outboundMasked: request.details.outboundMasked,
      approvedBeforeRestart: request.details.approvedBeforeRestart,
      alwaysAllow: request.details.alwaysAllow,
      folderGrant: request.details.folderGrant,
      filePath: request.details.path,
      imagePrompt: stringField(request.details, request.details.path ? 'prompt' : 'filter'),
      imagePaths: imageBatch.length > 0 ? imageBatch.map((entry) => entry.path) : undefined,
      imagePathDisplays: imageBatch.some((entry) => entry.display) ? imageBatch.map((entry) => entry.display) : undefined,
      command: request.details.command,
      description: request.details.description,
      url: request.details.url,
      changes: request.details.changes,
      server: request.details.server,
      toolName: request.details.toolName,
      connectorAccess: request.details.connectorAccess,
      connectorWriteTarget: request.details.connectorWriteTarget,
      localConnector: request.details.localConnector,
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
      calendarBatchReadScopes: request.details.calendarBatchReadScopes,
      from_ms: unknownField(request.details, 'from_ms'),
      to_ms: unknownField(request.details, 'to_ms'),
      calendar: unknownField(request.details, 'calendar'),
      until: unknownField(request.details, 'until'),
      event: unknownField(request.details, 'event'),
      reason: unknownField(request.details, 'reason'),
      sensitiveStep: request.details.sensitiveStep,
      title: stringField(request.details, 'title'),
      status: stringField(request.details, 'status'),
      taskTitles, memberNames,
      taskId: stringField(request.details, 'taskId'),
      completionEvidence: stringField(request.details, 'completionEvidence'),
      blockedReason: stringField(request.details, 'blockedReason'),
      cancelReason: stringField(request.details, 'cancelReason'),
      owner: stringField(request.details, 'owner'),
      parentTaskId: stringField(request.details, 'parentTaskId'),
      addBlockedBy: unknownField(request.details, 'addBlockedBy'),
      addBlocks: unknownField(request.details, 'addBlocks'),
      tasks: unknownField(request.details, 'tasks'),
      subject: stringField(request.details, 'subject'),
      to: unknownField(request.details, 'to'),
      name: stringField(request.details, 'name'),
      operation: stringField(request.details, 'operation'),
      app: stringField(request.details, 'app'),
      document: stringField(request.details, 'document'),
      sheet: stringField(request.details, 'sheet'),
      table: stringField(request.details, 'table'),
      range: stringField(request.details, 'range'),
      index: unknownField(request.details, 'index'),
      count: unknownField(request.details, 'count'),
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
