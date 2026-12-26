import { useMemo } from 'react';
import type { TraceNode } from '@shared/contract/trace';
import type { ToolCall } from '@shared/contract';
import { findConnectorIdForToolName } from '@shared/contract/workbenchTools';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import type { Translations } from '../i18n';
import { interpolatePlural } from '../i18n/interpolate';
import { useAppStore } from '../stores/appStore';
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
import { humanizeToolFailureReason, isAutoLoadedRetry } from './toolExecutionPresentation';
import { buildToolStatusLineCopy } from './toolStatusLinePresentation';
import { getToolPreflightKind, toolPreflightCopy } from './toolPreflightPresentation';
import { readHelperOutcomes } from './helperOutcomeCopy';
import { getHumanToolLabel } from './toolHumanLabel';
import { computerStepLabelArgs } from './computerStepApp';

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

/**
 * Strip folder segments from path arguments so thinking-step rows show only
 * the user-facing file name, while preserving memory-path detection and
 * ListDirectory's privacy-safe anchored-path fallback.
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
    if (!PATH_ARG_KEYS.has(key)) continue;
    const value = next[key];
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

function resolveStepFailureReason(
  toolCall: ToolCall,
  t: Translations,
  language: 'zh' | 'en',
  allowEmpty = false,
): string {
  const raw = humanizeToolFailureReason(toolCall, t);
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

function formatThinkingStepRow(
  node: TraceNode,
  toolCall: ToolCall,
  terminal: ReturnType<ReturnType<typeof useToolCallTerminalResolver>>,
  interruptionReason: ReturnType<typeof resolveRecoveryInterruptionReason>,
  envParkedStep: ReturnType<typeof useEnvParkedStep>,
  t: Translations,
  language: 'zh' | 'en',
): ThinkingStepRow | null {
  const tc = node.toolCall;
  if (!tc || terminal.state === 'hidden') return null;

  const benign = isAutoLoadedRetry(tc.metadata) || (tc.recovered === true && !terminal.handedOff);
  const stepState: ThinkingStepState = terminal.state === 'interrupted'
    ? 'interrupted'
    : terminal.stepStatus === 'pending-approval'
      ? 'waiting-approval'
      : terminal.state === 'running'
        ? 'running'
        : terminal.neverRun || terminal.notRun
          ? 'not-run'
          : terminal.state === 'failed' && !benign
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

  const effectiveStatus = stepState === 'waiting-approval'
    ? 'pending-approval'
    : stepState === 'running'
      ? 'running'
      : stepState === 'failed' || stepState === 'not-run'
        ? 'failed'
        : 'completed';

  const connectorId = findConnectorIdForToolName(tc.name);
  const preflight = benign ? null : toolPreflightCopy({
    name: tc.name,
    arguments: safeArgs ?? {},
    result: tc.result === undefined ? undefined : {
      toolCallId: tc.id,
      success: tc.success ?? true,
      error: tc.success === false ? tc.result : undefined,
      output: tc.result,
      metadata: tc.recovered ? { ...tc.metadata, recovered: true } : tc.metadata,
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
      if (!tc || supersededCalls.has(tc.id) || isInternalStreamTool(tc.name)) {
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

  return useMemo(() => {
    if (!enabled || terminalCalls.length === 0) return [];
    const rows: ThinkingStepRow[] = [];
    for (const { node, toolCall, agentId } of terminalCalls) {
      const interruptionReason = resolveRecoveryInterruptionReason(node.metadata, sessionLive);
      const terminal = resolveTerminal(toolCall, interruptionReason, agentId, sessionLive);
      const row = formatThinkingStepRow(node, toolCall, terminal, interruptionReason, envParkedStep, t, language);
      if (row) rows.push(row);
    }
    return rows;
  }, [enabled, terminalCalls, sessionLive, resolveTerminal, envParkedStep, t, language]);
}
