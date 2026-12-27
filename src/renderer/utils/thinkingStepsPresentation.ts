import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { TraceNode } from '@shared/contract/trace';
import type { ToolCall } from '@shared/contract';
import { isTerminalTaskStatus } from '@shared/contract/backgroundTask';
import { findConnectorIdForToolName } from '@shared/contract/workbenchTools';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { cloudBudgetReason } from '@shared/i18n/cloudBudget';
import type { Translations } from '../i18n';
import { interpolatePlural } from '../i18n/interpolate';
import { useAppStore } from '../stores/appStore';
import { useBackgroundTaskStore } from '../stores/backgroundTaskStore';
import { useSessionStore } from '../stores/sessionStore';
import { useApprovalPresentation, useToolCallTerminalResolver } from '../hooks/useToolCallTerminalResolver';
import { useEnvParkedStep } from '../hooks/useEnvParkedTarget';
import { traceTerminalToolCall } from './toolCallTerminalState';
import { supersededEnvParkedCalls } from './envParkedTurn';
import { resolveRecoveryInterruptionReason } from './streamRecoveryMessage';
import {
  classifyToolCall,
  humanizeToolStep,
  isInternalStreamTool,
  memoryActionForTool,
  parseDelegateSessionReceipt,
} from './humanizeToolStep';
import { humanizeToolError, humanizeToolFailureReason, isAutoLoadedRetry } from './toolExecutionPresentation';
import { buildToolStatusLineCopy } from './toolStatusLinePresentation';
import { getToolPreflightKind, toolPreflightCopy } from './toolPreflightPresentation';
import { readHelperOutcomes } from './helperOutcomeCopy';
import { getHumanToolLabel } from './toolHumanLabel';
import { computerStepLabelArgs } from './computerStepApp';
import { taskCommandReceipt } from '../components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';

type ThinkingStepState =
  | 'running'
  | 'done'
  | 'waiting-approval'
  | 'not-run'
  | 'failed'
  | 'interrupted';

interface ThinkingStepRow {
  id: string;
  state: ThinkingStepState;
  label: string;
}

const PATH_ARG_KEYS = new Set([
  'file_path',
  'path',
  'output_path',
  'target_path',
  'source_path',
  'destination_path',
  'notebook_path',
]);
const ANCHORED_PATH_RE = /^(?:[\\/]|[a-z]:[\\/]|~[\\/])/i;
const EMPTY_NODES: TraceNode[] = [];

function extractBasename(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  const cleaned = trimmed.includes(' offset=') || trimmed.includes(' limit=')
    ? trimmed.split(' ')[0]
    : trimmed;
  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  return segments[segments.length - 1] ?? '';
}

// ── Local paths inside free text (URL, search text, task title, browser target,
// failure reason). Every row state passes through `reduceLocalPathsInText`:
// args before any preview truncation, the failure reason, and the final label.
// One left-to-right scan, so a reduced name is never read again as a path.
// Web addresses and ordinary text with a slash (「和/或」) stay as written.
const PATH_CHAR = String.raw`[^\s\\/"'<>|]`;
const EXTENSION = String.raw`\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}`;
// A folder name may hold spaces (「My Docs」) but never runs past the end of a
// file name or into an either/or phrase, so the prose after it stays.
const FOLDER_WORD = String.raw`(?:(?!${EXTENSION}(?![A-Za-z0-9._/\\-]))${PATH_CHAR})+`;
const FOLDER = String.raw`${FOLDER_WORD}(?: (?!(?:\p{Script=Han}/\p{Script=Han}|and/or)(?!\p{L}))${FOLDER_WORD})*[\\/]`;
const PATH_TAIL = `(?:${FOLDER})*(?:${PATH_CHAR}+)?`;
const TEXT_BOUNDARY = String.raw`(?<![\p{L}\p{N}_.:/\\~%@-])`;
// Known roots also count right after Chinese text or a colon (「整理/Users/…」).
const ROOT_BOUNDARY = String.raw`(?<![A-Za-z0-9_./\\~%@-])`;
const KNOWN_ROOT = '(?:Users|home|root|private|var|tmp|Volumes|Applications|Library|System|opt|usr|etc|mnt)';
const NOT_CJK_PUNCTUATION = /(?![，。；、！？：（）「」『』【】《》])/u.source;
// A known root after such text starts its own path and is not a relative folder.
const RELATIVE_FOLDER = String.raw`(?:${NOT_CJK_PUNCTUATION}[^\s\\/"'<>|*?:~])+/(?!(?<![A-Za-z0-9_-]/)${KNOWN_ROOT}/)`;
const LOCAL_PATH_RE = new RegExp([
  String.raw`(?<web>https?://(?:${NOT_CJK_PUNCTUATION}[^\s?#"'<>])*)`,
  String.raw`(?<file>file://${PATH_CHAR}*/${PATH_TAIL})`,
  String.raw`(?<![A-Za-z0-9_])[A-Za-z]:[\\/]${PATH_TAIL}`,
  String.raw`(?<!\\)\\\\${PATH_CHAR}+\\${PATH_TAIL}`,
  `${ROOT_BOUNDARY}(?:~|/${KNOWN_ROOT})/${PATH_TAIL}`,
  `${TEXT_BOUNDARY}(?:\\.{1,2}|/${PATH_CHAR}+)/${PATH_TAIL}`,
  `${TEXT_BOUNDARY}(?![A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+/)(?:${RELATIVE_FOLDER})+[^\\s\\\\/"'<>|*?:]+${EXTENSION}(?![A-Za-z0-9_/])`,
].join('|'), 'giu');
// Rows show short previews. Text past this point (a whole written file, an
// embedded image) never reaches a row, so it is not scanned.
const PATH_SCAN_LIMIT = 4_000;

function lastPathSegment(match: string): string {
  const segments = match.split(/[\\/]+/).filter(Boolean);
  return segments[segments.length - 1] ?? match;
}

function fileUrlName(url: string): string {
  const withoutQuery = url.replace(/[?#].*$/, '');
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    // Malformed escapes: fall back to the raw URL text.
  }
  const name = lastPathSegment(decoded.replace(/^file:\/\/[^/]*/i, ''));
  return name.includes(':') ? '' : name;
}

function reduceLocalPathsInText(text: string): string {
  if (!text || !/[\\/]/.test(text)) return text;
  const reduced = text.slice(0, PATH_SCAN_LIMIT).replace(LOCAL_PATH_RE, (match, ...rest) => {
    const groups = rest[rest.length - 1] as { web?: string; file?: string };
    if (groups.web !== undefined) return match;
    return groups.file === undefined ? lastPathSegment(match) : fileUrlName(match);
  });
  return reduced + text.slice(PATH_SCAN_LIMIT);
}

function reduceLocalPathsInValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return reduceLocalPathsInText(value);
  if (depth <= 0 || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const reduced = reduceLocalPathsInValue(item, depth - 1);
      if (reduced !== item) changed = true;
      return reduced;
    });
    return changed ? next : value;
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const reduced = reduceLocalPathsInValue(item, depth - 1);
    if (reduced !== item) changed = true;
    next[key] = reduced;
  }
  return changed ? next : value;
}

/**
 * Strip folder segments from path arguments so thinking-step rows show only
 * the user-facing file name, while preserving memory-path detection and
 * ListDirectory's privacy-safe anchored-path fallback. Local paths inside any
 * other argument are reduced to their file name before preview truncation.
 */
function sanitizeArgsForThinkingStep(
  name: string,
  args: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!args) return undefined;
  if (memoryActionForTool(name, args)) return args;
  const category = classifyToolCall(name, args);
  let changed = false;
  const next: Record<string, unknown> = { ...args };
  for (const key of Object.keys(next)) {
    const value = next[key];
    if (!PATH_ARG_KEYS.has(key)) {
      const reduced = reduceLocalPathsInValue(value, 3);
      if (reduced !== value) {
        next[key] = reduced;
        changed = true;
      }
      continue;
    }
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (category === 'listDir' && (
      trimmed === '.'
      || trimmed === './'
      || trimmed === '~'
      || trimmed === '~/'
      || ANCHORED_PATH_RE.test(trimmed)
    )) {
      continue;
    }
    const base = extractBasename(trimmed);
    if (base && base !== value) {
      next[key] = base;
      changed = true;
    }
  }
  return changed ? next : args;
}

function formatNonCompletedGlobStep(
  name: string,
  args: Record<string, unknown> | undefined,
  status: 'running' | 'pending-approval' | 'failed' | 'interrupted',
  t: Translations,
): string | null {
  if (name !== 'Glob' && name !== 'glob') return null;
  const pattern = typeof args?.pattern === 'string' ? args.pattern.trim() : '';
  const forms = t.thinkingSteps.glob[status];
  if (!pattern || /^(?:\.\*|\^\.\*\$)$/.test(pattern)) return forms.browse;
  const extension = /(?:^|\/)\*\.([a-z\d]+)$/i.exec(pattern)?.[1];
  if (extension) return forms.extension.replace('{extension}', extension);
  const candidateName = pattern.slice(pattern.lastIndexOf('/') + 1);
  if (candidateName && candidateName !== '.' && candidateName !== '..' && !/[*?[\]{}]/.test(candidateName)) {
    return forms.file.replace('{name}', candidateName);
  }
  return forms.browse;
}

const PDF_READ_TOOLS = new Set(['ReadDocument', 'read_pdf']);
const EXPAND_DETAILS_HINT_RE = /展开|expand/i;
// WebFetch sends NETWORK_ERROR for every failure. Only its own fixed wording is read
// here: search errors repeat the user's query and setup advice, so they stay unread.
const FETCH_FAILURE_RE = /^Failed to fetch URL: (?:(?<address>web_fetch blocked:|Invalid URL:)|(?<status>HTTP \d{3})\b|(?<timeout>Request timed out|The operation was aborted due to timeout))/;

/** The cause of a failed step. Shared copy pairs it (`summary`) with next-step advice (`detail`). */
function readFailureCause(toolCall: ToolCall, t: Translations): string {
  const { error, metadata } = toolCall.result ?? {};
  const fetchFailure = FETCH_FAILURE_RE.exec(error ?? '')?.groups;
  if (fetchFailure?.address) return t.thinkingSteps.failureReasons.addressNotAllowed;
  if (fetchFailure?.status) return t.toolStepHumanize.failureCode.replace('{code}', fetchFailure.status);
  if (fetchFailure?.timeout) return t.thinkingSteps.failureReasons.timeout;
  const reason = humanizeToolFailureReason(toolCall, t);
  const copy = humanizeToolError(error, toolCall.name, t, metadata);
  const detailIsAdvice = copy?.kind !== undefined
    || (typeof metadata?.code === 'string' && Object.hasOwn(t.toolErrors.codes, metadata.code));
  return copy && detailIsAdvice && reason === copy.detail ? copy.summary : reason;
}

function resolveStepFailureReason(
  toolCall: ToolCall,
  t: Translations,
  language: 'zh' | 'en',
  allowEmpty = false,
): string {
  const raw = reduceLocalPathsInText(allowEmpty ? humanizeToolFailureReason(toolCall, t) : readFailureCause(toolCall, t));
  if (
    !raw
    || raw === t.toolStepHumanize.failureReasonMissing
    || raw === t.deliveryExperience.errorDetails
  ) {
    return allowEmpty ? '' : t.thinkingSteps.noFailureReason;
  }
  if (raw === t.toolStepHumanize.rawFailureCodes.COMMAND_FAILED) {
    return t.thinkingSteps.failureReasons.commandFailed;
  }
  if (raw === t.toolStepHumanize.delegationRejectionFallback) {
    return t.thinkingSteps.failureReasons.delegationRejected;
  }
  if (raw === t.toolStepHumanize.rawFailureCodeFallback) {
    const rawCode = typeof toolCall.result?.metadata?.code === 'string'
      ? toolCall.result.metadata.code.trim().toUpperCase()
      : '';
    if (rawCode === 'TIMEOUT' || rawCode === 'ETIMEDOUT') {
      return t.thinkingSteps.failureReasons.timeout;
    }
    if (rawCode === 'ABORTED') {
      return t.thinkingSteps.failureReasons.aborted;
    }
    if (rawCode === 'NETWORK_ERROR' && !PDF_READ_TOOLS.has(toolCall.name)) {
      return t.thinkingSteps.failureReasons.networkError;
    }
    return allowEmpty ? '' : t.thinkingSteps.noFailureReason;
  }
  const humanized = humanizeInternalText(raw, language).text;
  if (EXPAND_DETAILS_HINT_RE.test(humanized)) {
    return allowEmpty ? '' : t.thinkingSteps.noFailureReason;
  }
  return humanized;
}

function prefixConnectorIfNeeded(name: string, step: string, t: Translations): string {
  const connectorId = findConnectorIdForToolName(name);
  if (!connectorId) return step;
  const connector = getHumanToolLabel({
    toolName: name,
    labels: t.receiptPresentation.humanToolLabels,
  });
  return step.startsWith(`${connector} · `) ? step : `${connector} · ${step}`;
}

/**
 * Success only means the host answered. What a task command did (started, queued, reused, declined,
 * no match, still stopping) is in its receipt. Without a receipt the row says what was asked, not that it happened.
 * `taskResult` is how a task ended that was still stopping when the call returned.
 */
function describeTaskCommand(
  toolCall: NonNullable<TraceNode['toolCall']>,
  args: Record<string, unknown> | undefined,
  t: Translations,
  language: 'zh' | 'en',
  taskResult: string | undefined,
): Pick<ThinkingStepRow, 'state' | 'label'> | undefined {
  const { name, success, result: output, metadata } = toolCall;
  if (success !== true) return undefined;
  if (name === 'delegate_session') {
    const block = parseDelegateSessionReceipt({ success, output, metadata })?.budgetBlock;
    if (!block) return undefined;
    const action = humanizeToolStep(name, args, t, undefined, 'failed');
    return { state: 'failed', label: `${action} · ${cloudBudgetReason(block, language)}` };
  }
  if (name !== 'delegate_task' && name !== 'steer_task' && name !== 'cancel_task') return undefined;

  const copy = t.thinkingSteps.taskCommand;
  const unchanged = t.thinkingSteps.unchangedTask;
  const receipt = taskCommandReceipt(metadata);
  const title = [args?.description, args?.title].find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim();
  const row = (state: ThinkingStepState, action: string, object?: string, reason?: string) => {
    const named = object ? copy.named.replace('{action}', () => action).replace('{name}', () => object) : action;
    return { state, label: reason ? `${named} · ${reason}` : named };
  };

  if (!receipt) return row('done', copy.asked[name], title);
  switch (receipt.outcome) {
    case 'accepted':
      return undefined;
    case 'queued':
      return row('done', copy.queued, title || receipt.name);
    case 'reused':
      return row('not-run', copy.reused, title || receipt.name,
        copy.reusedReasons[receipt.taskStatus as keyof typeof copy.reusedReasons]);
    case 'declined':
    case 'not_created':
      return {
        state: 'not-run',
        label: `${t.chat.delegationReceipt.headlines.declined.replace('{name}', () => receipt.name || title || '')} · ${
          receipt.outcome === 'declined' ? t.chat.delegationReceipt.declinedDetail : unchanged.reasons.not_created}`,
      };
    case 'missing':
    case 'ambiguous':
      return row('not-run', name === 'steer_task' ? unchanged.steer : unchanged.cancel, undefined, unchanged.reasons[receipt.outcome]);
    case 'cancelled':
      return row('done', copy.cancelled, receipt.name);
    case 'cancelling':
      if (taskResult === 'cancelled') return row('done', copy.cancelled, receipt.name);
      return row('done', copy.asked.cancel_task, receipt.name, !taskResult
        ? copy.cancelProgress.waiting
        : taskResult === 'completed' ? copy.cancelProgress.completed : copy.cancelProgress.ended);
  }
}

function formatThinkingStepRow(
  node: TraceNode,
  toolCall: ToolCall,
  terminal: ReturnType<ReturnType<typeof useToolCallTerminalResolver>>,
  interruptionReason: ReturnType<typeof resolveRecoveryInterruptionReason>,
  envParkedStep: ReturnType<typeof useEnvParkedStep>,
  taskResult: string | undefined,
  t: Translations,
  language: 'zh' | 'en',
): ThinkingStepRow | null {
  const tc = node.toolCall;
  if (!tc || terminal.state === 'hidden') return null;

  const stepState: ThinkingStepState = terminal.state === 'interrupted'
    ? 'interrupted'
    : terminal.stepStatus === 'pending-approval'
      ? 'waiting-approval'
      : terminal.state === 'running'
        ? 'running'
        : terminal.neverRun || terminal.notRun
          ? 'not-run'
          : terminal.state === 'failed'
            ? 'failed'
            : 'done';

  const safeArgs = sanitizeArgsForThinkingStep(
    tc.name,
    computerStepLabelArgs(tc, tc.args as Record<string, unknown> | undefined, stepState === 'running'),
  );

  if (stepState === 'interrupted') {
    const interruptedStatus = buildToolStatusLineCopy({
      status: 'interrupted',
      interruptionReason,
      toolCall: {
        name: tc.name,
        arguments: safeArgs ?? {},
        stepLabel: tc.stepLabel,
        result: toolCall.result,
      },
      envWaitingTarget: envParkedStep?.toolCallId === tc.id ? envParkedStep.target : undefined,
      envWaitingLogin: envParkedStep?.toolCallId === tc.id ? envParkedStep.login : undefined,
      envWaitingRuntime: envParkedStep?.toolCallId === tc.id ? envParkedStep.isRuntime : undefined,
    }, t);
    const globAction = formatNonCompletedGlobStep(tc.name, safeArgs, 'interrupted', t);
    const line = globAction ? `${interruptedStatus.terminal} · ${globAction}` : interruptedStatus.line;
    return { id: tc.id, state: 'interrupted', label: humanizeInternalText(line, language).text };
  }

  const taskCommand = stepState === 'done' ? describeTaskCommand(tc, safeArgs, t, language, taskResult) : undefined;
  if (taskCommand) return { id: tc.id, ...taskCommand };

  const effectiveStatus = stepState === 'waiting-approval'
    ? 'pending-approval'
    : stepState === 'running'
      ? 'running'
      : stepState === 'failed' || stepState === 'not-run'
        ? 'failed'
        : 'completed';

  const connectorId = findConnectorIdForToolName(tc.name);
  const preflight = toolPreflightCopy({
    name: tc.name,
    arguments: safeArgs ?? {},
    result: tc.result === undefined ? undefined : {
      toolCallId: tc.id,
      success: tc.success ?? true,
      error: tc.success === false ? tc.result : undefined,
      output: tc.result,
      metadata: tc.metadata,
    },
  }, t);

  let action: string;
  if (stepState === 'not-run') {
    const globPending = formatNonCompletedGlobStep(tc.name, safeArgs, 'pending-approval', t);
    if (globPending) {
      action = `${t.toolStepHumanize.notRunPrefix} · ${globPending}`;
    } else {
      action = humanizeToolStep(
        tc.name,
        safeArgs,
        t,
        undefined,
        'failed',
        tc.stepLabel,
        {
          notRun: terminal.notRun,
          skipped: terminal.skipped,
          handedOff: terminal.handedOff,
          handoffTask: terminal.handoffTask,
          helperOutcomes: readHelperOutcomes(tc.metadata),
          connectorPrefixRendered: Boolean(connectorId),
          resultMetadata: tc.metadata,
        },
      );
      if (!action.startsWith(t.toolStepHumanize.notRunPrefix)) {
        action = `${t.toolStepHumanize.notRunPrefix} · ${action}`;
      }
    }
    action = prefixConnectorIfNeeded(tc.name, action, t);
    const rawReason = toolCall.result ? resolveStepFailureReason(toolCall, t, language, true) : '';
    const cleanedReason = rawReason
      ? rawReason.replace(new RegExp(`^${t.toolStepHumanize.notRunPrefix}\\s*·\\s*`), '').trim()
      : '';
    const label = cleanedReason && !action.includes(cleanedReason)
      ? `${action} · ${cleanedReason}`
      : action;
    return { id: tc.id, state: 'not-run', label };
  }

  const globStep = effectiveStatus !== 'completed'
    ? formatNonCompletedGlobStep(tc.name, safeArgs, effectiveStatus, t)
    : null;

  action = globStep
    ?? preflight?.action
    ?? humanizeToolStep(
      tc.name,
      safeArgs,
      t,
      undefined,
      effectiveStatus,
      tc.stepLabel,
      {
        notRun: false,
        skipped: false,
        handedOff: terminal.handedOff,
        handoffTask: terminal.handoffTask,
        helperOutcomes: readHelperOutcomes(tc.metadata),
        connectorPrefixRendered: Boolean(connectorId),
        delegationReceipt: tc.name === 'delegate_session'
          ? parseDelegateSessionReceipt({ success: tc.success, output: tc.result, metadata: tc.metadata })
          : undefined,
        resultMetadata: tc.metadata,
      },
    );
  action = prefixConnectorIfNeeded(tc.name, action, t);

  if (stepState === 'failed') {
    const reason = resolveStepFailureReason(toolCall, t, language);
    return { id: tc.id, state: 'failed', label: `${action} · ${reason}` };
  }

  if (stepState === 'done') {
    const rawPageCount = tc.metadata?.pageCount;
    const pageCount = typeof rawPageCount === 'number' && Number.isInteger(rawPageCount) && rawPageCount > 0
      ? rawPageCount
      : undefined;
    if (pageCount !== undefined) {
      return {
        id: tc.id,
        state: 'done',
        label: interpolatePlural(t.thinkingSteps.pdfPageCount, pageCount, { action }),
      };
    }
  }

  return { id: tc.id, state: stepState, label: action };
}

/**
 * Derive the ordered list of user-visible execution steps for a turn's
 * ThinkingDigestBanner (steps mode). Skips internal, hidden, and superseded calls.
 */
export function useTurnThinkingSteps(input: {
  enabled: boolean;
  turnNodes: readonly TraceNode[];
  sessionId?: string;
  isStreamingTurn?: boolean;
  t: Translations;
  language: 'zh' | 'en';
}): ThinkingStepRow[] {
  const { enabled, turnNodes, sessionId, isStreamingTurn = false, t, language } = input;
  const supersededCalls = useMemo(
    () => (!enabled || isStreamingTurn ? new Set<string>() : supersededEnvParkedCalls(turnNodes)),
    [enabled, isStreamingTurn, turnNodes],
  );
  const filteredNodes = useMemo(() => {
    if (!enabled) return EMPTY_NODES;
    return turnNodes.flatMap((node) => {
      const tc = node.type === 'tool_call' ? node.toolCall : undefined;
      // An auto-load record only asks the model to call again. Neither the call nor
      // the calls skipped with it ran, so only the actual retry is a step.
      if (!tc || supersededCalls.has(tc.id) || isInternalStreamTool(tc.name)
        || (tc.success === false && isAutoLoadedRetry(tc.metadata))) {
        return [];
      }
      if (getToolPreflightKind({
        name: tc.name,
        result: tc.result === undefined ? undefined : {
          toolCallId: tc.id,
          success: tc.success ?? true,
          output: tc.result,
          metadata: tc.metadata,
        },
      }) !== 'question') return [node];
      return [{ ...node, toolCall: { ...tc, success: false } }];
    });
  }, [enabled, turnNodes, supersededCalls]);

  const sessionProcessing = useAppStore((state) => Boolean(sessionId && state.processingSessionIds.has(sessionId)));
  const sessionLive = isStreamingTurn || sessionProcessing;
  const nodes = useApprovalPresentation(enabled ? sessionId : undefined, sessionLive, filteredNodes);
  const terminalCalls = useMemo(() => nodes.flatMap((node) => (
    node.toolCall
      ? [{ node, toolCall: traceTerminalToolCall(node.toolCall), agentId: node.metadata?.agentTeam?.agentId }]
      : []
  )), [nodes]);
  const resolveTerminal = useToolCallTerminalResolver(enabled ? sessionId : undefined, terminalCalls);
  const envParkedStep = useEnvParkedStep(enabled ? sessionId : undefined);
  const stoppingTaskIds = useMemo(() => terminalCalls.flatMap(({ node }) => {
    const receipt = node.toolCall?.name === 'cancel_task' ? taskCommandReceipt(node.toolCall.metadata) : undefined;
    return receipt?.outcome === 'cancelling' && receipt.taskId ? [receipt.taskId] : [];
  }), [terminalCalls]);
  // The stored result gives a reopened conversation the same ending. It is not sent to an open page,
  // which learns from the background task events that the task has stopped.
  const storedResults = useSessionStore(useShallow((state) => stoppingTaskIds.map((taskId) => (
    state.messages.find((message) => message.metadata?.backgroundTaskResult?.taskId === taskId)?.metadata?.backgroundTaskResult?.status
  ))));
  const liveResults = useBackgroundTaskStore(useShallow((state) => stoppingTaskIds.map((taskId) => (
    state.settledByTaskId[taskId]?.status
      ?? state.tasks.find((task) => task.id === taskId && isTerminalTaskStatus(task.status))?.status
  ))));

  return useMemo(() => {
    if (!enabled || terminalCalls.length === 0) return [];
    const rows: ThinkingStepRow[] = [];
    for (const call of terminalCalls) {
      const { agentId } = call;
      let { node, toolCall } = call;
      const interruptionReason = resolveRecoveryInterruptionReason(node.metadata, sessionLive);
      let terminal = resolveTerminal(toolCall, interruptionReason, agentId, sessionLive);
      // `recovered` keeps a tool row quiet after a later success. This list states what
      // each call did, so a call that ran and failed is read without that mark.
      if (node.toolCall?.recovered && !terminal.neverRun) {
        const ownResult = { ...node.toolCall, recovered: undefined };
        node = { ...node, toolCall: ownResult };
        toolCall = traceTerminalToolCall(ownResult);
        terminal = resolveTerminal(toolCall, interruptionReason, agentId, sessionLive);
      }
      const stopping = stoppingTaskIds.indexOf(taskCommandReceipt(node.toolCall?.metadata)?.taskId ?? '');
      const taskResult = storedResults[stopping] ?? liveResults[stopping];
      const row = formatThinkingStepRow(node, toolCall, terminal, interruptionReason, envParkedStep, taskResult, t, language);
      if (row) rows.push({ ...row, label: reduceLocalPathsInText(row.label) });
    }
    return rows;
  }, [enabled, terminalCalls, sessionLive, resolveTerminal, envParkedStep, stoppingTaskIds, storedResults, liveResults, t, language]);
}
