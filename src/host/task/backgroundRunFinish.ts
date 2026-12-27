// 后台 run 的收尾（从 TaskManager.startBackgroundTask 拆出，行为不变）：sendMessage 正常
// 返回时按本 run 新增的消息判出终态事件；无论成败，finally 里释放这个 run 的内存状态，
// 并撤下这个助手还没答的提问（宿主关机时的提问由 backgroundQuestionLedger 留给重启恢复）。
import { screenshotDelivery } from './screenshotDelivery';
import { inferArtifactKind, inferMimeType } from '../tools/artifacts/artifactMeta';
import { statSync } from 'node:fs';
import { formatSessionTaskDeliveryFailure } from '../../shared/constants/sessionCommandCenter';
import { createLogger } from '../services/infra/logger';
import { basename, resolve } from 'node:path';
import { checkBackgroundWrites, type RequestedOutputs } from './requestedOutputSlots';
import type { RunStartFileEvidence, WorkspaceSnapshot } from '../agent/workspaceSnapshot';
import { delegatedOriginalUserRequest, delegatedPlanText } from '../services/commandCenter/delegationGuidance';
import { stripCardToolCallMarkup } from '../../shared/modelMarkupStrip';
import { getModelAuthFailureMarker } from '../model/errorClassifier';
import { getProjectSourceTrustFailureMarker } from '../services/project/projectSourceTrustError';
import { stripTaskOutcomeMarkerFromError } from './taskOutcomeMarkerStrip';
import type { AgentOrchestrator } from '../agent/agentOrchestrator';
import { collectToolArtifactsFromMetadata } from '../../shared/contract/artifactBlob';
import { isDeliverableArtifact } from '../../shared/contract/artifactRoleRegistry';
import { resolveSessionTaskResultLocale } from '../services/commandCenter/sessionTaskResultLocale';
import { abortBackgroundQuestionsForHelper } from '../tools/utils/backgroundQuestionLedger';
import { resolveBackgroundRunTerminal, resolveParkedBrowserTakeoverOnRunError } from './backgroundRunOutcome';
import type { BackgroundRunEventFilter } from './backgroundRunEventFilter';
import type { BackgroundTaskRun } from './taskManagerTypes';

const logger = createLogger('BackgroundRunFinish');

function outputFailure(file: string | undefined, startedAt: number | undefined) {
  try {
    const info = file ? statSync(file) : undefined;
    if (!info?.isFile()) return 'missing';
    if (info.size === 0) return 'empty';
    if (startedAt === undefined || info.mtimeMs < startedAt) return 'stale';
  } catch {
    return 'missing';
  }
}

type BackgroundRunCompletion = {
  type: ReturnType<typeof resolveBackgroundRunTerminal>['type'];
  data: Record<string, unknown>;
};

function messagesForBackgroundRun(
  orchestrator: AgentOrchestrator,
  inheritedMessageIds: Set<string>,
) {
  const messages = typeof orchestrator.getMessages === 'function'
    ? orchestrator.getMessages().filter((message) => !inheritedMessageIds.has(message.id))
    : [];
  const finalText = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant' && message.content?.trim())
    ?.content;
  const seenArtifactLocations = new Set<string>();
  const artifacts = messages.flatMap((message) => (
    (message.toolResults ?? []).flatMap((result) => collectToolArtifactsFromMetadata(result.metadata))
  )).filter((artifact) => {
    const location = artifact.path ?? artifact.url;
    if (!isDeliverableArtifact(artifact) || !location || seenArtifactLocations.has(location)) return false;
    seenArtifactLocations.add(location);
    return true;
  });
  return { messages, finalText, artifacts };
}

function completionFromTerminal(
  terminal: ReturnType<typeof resolveBackgroundRunTerminal>,
  artifacts: ReturnType<typeof messagesForBackgroundRun>['artifacts'],
): BackgroundRunCompletion {
  return {
    type: terminal.type,
    data: {
      ...terminal.data,
      ...(terminal.type !== 'task_cancelled' && artifacts.length ? { artifacts } : {}),
    },
  };
}

/** 终态事件类型 + 载荷（不含 taskId）；只看本 run 新增的消息，继承的会话历史不算。 */
export function resolveBackgroundRunCompletion(
  orchestrator: AgentOrchestrator,
  inheritedMessageIds: Set<string>,
  workingDirectory: string | undefined,
  sessionId?: string,
  runBaseline?: WorkspaceSnapshot,
  runStartEvidence?: RunStartFileEvidence,
  taskId?: string,
  requestedOutputs?: RequestedOutputs,
  startedAt?: number,
): BackgroundRunCompletion {
  const view = messagesForBackgroundRun(orchestrator, inheritedMessageIds);
  const { messages } = view;
  const locale = resolveSessionTaskResultLocale();
  const delivery = screenshotDelivery(messages, sessionId, workingDirectory, locale);
  const artifacts = delivery?.unavailablePath
    ? view.artifacts.filter(item => item.path !== delivery.unavailablePath) : view.artifacts;
  const terminal = resolveBackgroundRunTerminal({
    messages,
    finalText: delivery?.finalText ?? view.finalText,
    // Count artifacts produced during the run for the shared verdict. Only forward available files.
    artifactCount: view.artifacts.length,
    workingDirectory,
    sessionId,
    locale,
  });
  if (terminal.type === 'task_completed' && requestedOutputs?.hostOwned) {
    const failures = requestedOutputs.outputs.flatMap(({ file }) => {
      const reason = outputFailure(file, startedAt);
      return reason ? [{ file, reason }] : [];
    });
    if (failures.length) {
      const verdict = 'deliverable_incomplete';
      logger.warn('Packaged task output check failed', { taskId, sessionId, failures });
      return { type: 'task_error', data: { verdict, error: formatSessionTaskDeliveryFailure(verdict, locale) } };
    }
  }
  const prompt = messages.findLast((message) => message.role === 'user')?.content;
  const plan = prompt && delegatedPlanText(prompt);
  const requestedWrite = terminal.type === 'task_completed' && !stripCardToolCallMarkup(terminal.data.conclusion ?? '')
    && workingDirectory && prompt && plan
    ? checkBackgroundWrites({
      messages, workingDirectory, finalText: '', delegatedRequest: delegatedOriginalUserRequest(prompt) ?? plan, delegatedPlan: plan, runBaseline, runStartEvidence, taskId,
    }, requestedOutputs, startedAt)
    : undefined;
  if (!requestedWrite || !workingDirectory) return completionFromTerminal(terminal, artifacts);
  const outputs = requestedWrite.files.map(({ path, sizeBytes }) => {
    const original = artifacts.find((item) => item.path && resolve(workingDirectory, item.path) === path);
    return {
      kind: inferArtifactKind(path), role: 'deliverable', mimeType: inferMimeType(path),
      ...original, path, label: basename(path), sizeBytes,
    };
  });
  return {
    type: terminal.type,
    data: { ...terminal.data, requestedWrite, ...(outputs.length ? { artifacts: outputs } : {}) },
  };
}

/** 抛错回合只在仍有浏览器接管时改写终态，载荷与成功路径同一形状。 */
export function resolveParkedBrowserTakeoverCompletion(
  orchestrator: AgentOrchestrator,
  inheritedMessageIds: Set<string>,
  workingDirectory: string | undefined,
  sessionId?: string,
): BackgroundRunCompletion | undefined {
  const view = messagesForBackgroundRun(orchestrator, inheritedMessageIds);
  const terminal = resolveParkedBrowserTakeoverOnRunError({
    messages: view.messages,
    artifactCount: view.artifacts.length,
    workingDirectory,
    sessionId,
    locale: resolveSessionTaskResultLocale(),
  });
  return terminal ? completionFromTerminal(terminal, view.artifacts) : undefined;
}

/** 无论成败：撤下助手还没答的提问，再释放 run、事件过滤与审批归属的内存状态。 */
export function releaseBackgroundRun(
  taskId: string,
  runs: Map<string, BackgroundTaskRun>,
  outcomeEventFilter: BackgroundRunEventFilter,
  permissionOwners: Map<string, string>,
): void {
  abortBackgroundQuestionsForHelper(taskId);
  runs.delete(taskId);
  outcomeEventFilter.clear(taskId);
  for (const [requestId, ownerTaskId] of permissionOwners) {
    if (ownerTaskId === taskId) permissionOwners.delete(requestId);
  }
}

export function backgroundRunError(error: unknown): Record<string, unknown> {
  const failure = getProjectSourceTrustFailureMarker(error) ?? getModelAuthFailureMarker(error);
  return {
    error: error instanceof Error ? stripTaskOutcomeMarkerFromError(error.message) : 'Unknown error',
    ...(failure ? { failure } : {}),
  };
}
