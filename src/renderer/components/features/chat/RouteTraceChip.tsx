import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import type {
  ModelDecisionEventData,
  ModelExternalEngineSnapshot,
} from '@shared/contract';
import { resolveModelDecisionReason } from '@shared/contract/modelDecision';
import { Button } from '../../primitives/Button';
import { useI18n } from '../../../hooks/useI18n';
import type { Language, Translations } from '../../../i18n';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { resolveProviderIdLabel, resolveProviderLabel, type ProviderDisplayNames } from '../../../i18n/providerDisplay';
import { routeTraceChipEn, routeTraceChipZh, type RouteTraceChipCopy } from '../../../i18n/routeTraceChip';
import { useAppStore } from '../../../stores/appStore';
import { mcpServerDisplayName } from '../../../utils/mcpServerLabel';
import { routeTraceDiagnosticsEn, routeTraceDiagnosticsZh } from '../../../i18n/routeTraceDiagnostics';

/**
 * 路由 chip 是否值得展示。默认模型 / 纯用户直连且没有发生任何路由变化、降级或
 * 外部引擎异常时，这条 chip 是噪音（会在每个 assistant 文本节点重复刷屏），不显示；
 * 只有真正发生路由/降级/外部引擎问题时才显示。
 */
export function shouldRenderModelDecisionChip(decision: ModelDecisionEventData): boolean {
  if (decision.fallbackFrom || decision.fallbackRoute) return true;
  if (decision.externalEngine?.failure) return true;
  if (
    decision.resolvedModel
    && decision.requestedModel
    && decision.resolvedModel !== decision.requestedModel
  ) {
    return true;
  }
  // 没有任何变化时：默认模型 / 用户直连都属于噪音，不显示。
  return decision.reason !== 'default-model' && decision.reason !== 'user-selected';
}

function resolveChipPresentation(
  decision: ModelDecisionEventData,
  routeCopy: RouteTraceCopy,
  chipCopy: RouteTraceChipCopy,
): { label: string; isAvailabilityWarning: boolean } {
  const reason = resolveModelDecisionReason(decision);
  const isUnprovenFallback = reason === 'fallback-availability' && decision.fallbackKind !== 'availability';
  return {
    label: isUnprovenFallback ? chipCopy.modelSwitchedLabel : routeCopy.reasons[reason],
    isAvailabilityWarning: reason === 'fallback-availability' && !isUnprovenFallback,
  };
}

function getToneClass(isAvailabilityWarning: boolean): string {
  // 收敛为两档：正常路由一律中性灰，仅降级/兜底用单一警示色，
  // 避免一个 chip 覆盖 6 种饱和色和正文/diff 抢注意力。
  if (isAvailabilityWarning) {
    return 'border-badge-warning/25 bg-amber-500/[0.08] text-badge-warning';
  }
  return 'border-border-muted bg-surface-subtle text-zinc-400';
}

function formatRouteProvider(
  provider: string,
  identity: ModelDecisionEventData['providerIdentity'],
  language: Language,
  providerNames: ProviderDisplayNames,
): string {
  const sourceLabel = identity?.provider === provider ? identity.sourceLabel : undefined;
  // 宿主没读到名字时 sourceLabel 就是原始 id，这时看设置里读到的名字。
  return sourceLabel && sourceLabel !== provider
    ? resolveProviderLabel(provider, sourceLabel, language)
    : resolveProviderIdLabel(provider, providerNames, language);
}

function formatSummaryProvider(
  provider: string,
  identity: ModelDecisionEventData['providerIdentity'],
  language: Language,
  providerNames: ProviderDisplayNames,
): string {
  const formatted = formatRouteProvider(provider, identity, language, providerNames);
  return formatted !== provider
    ? formatted
    : resolveProviderLabel(provider, providerNames[provider], language);
}

type RouteTraceCopy = Translations['rendererHumanPipe']['routeTrace'];

type FallbackEndpoint = NonNullable<ModelDecisionEventData['fallbackRoute']>['from'];

function replaceTemplateValues(template: string, values: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z]+)\}/g, (placeholder, key: string) => values[key] ?? placeholder);
}

function parseLegacyFallbackEndpoint(value: string): FallbackEndpoint | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf('/');
  const provider = (slash < 0 ? trimmed : trimmed.slice(0, slash)).trim();
  if (!provider) return null;
  if (slash < 0) return { provider };
  const model = trimmed.slice(slash + 1).trim();
  return model ? { provider, model } : { provider };
}

function formatFallbackEndpointLabel(
  endpoint: FallbackEndpoint,
  decision: ModelDecisionEventData,
  language: Language,
  providerNames: ProviderDisplayNames,
): string {
  const provider = formatSummaryProvider(endpoint.provider, decision.providerIdentity, language, providerNames);
  return endpoint.model ? `${provider}/${endpoint.model}` : provider;
}

function isFallbackDecision(decision: ModelDecisionEventData): boolean {
  return Boolean(
    decision.fallbackRoute
    || decision.fallbackFrom
    || decision.fallbackKind
    || decision.fallbackCapability
    || decision.reason === 'fallback-availability'
    || decision.reason === 'capability-vision'
    || decision.reason === 'capability-fallback',
  );
}

/**
 * 当前回落记录带结构化 fallbackRoute；旧记录只有 fallbackFrom 与 resolved*。
 * 两种来源都在渲染层按界面语言和服务名组句，类别不明的旧记录只说是中性切换。
 */
function formatFallbackSummary(
  decision: ModelDecisionEventData,
  copy: RouteTraceCopy,
  language: Language,
  providerNames: ProviderDisplayNames,
  changed: boolean,
): string | null {
  const structuredFrom = decision.fallbackRoute?.from?.provider?.trim()
    ? decision.fallbackRoute.from
    : null;
  const legacyFrom = decision.fallbackFrom ? parseLegacyFallbackEndpoint(decision.fallbackFrom) : null;
  const hasExplicitFallbackMetadata = Boolean(
    decision.fallbackKind
    || decision.fallbackCapability
    || (typeof decision.fallbackFrom === 'string' && decision.fallbackFrom.trim().length > 0),
  );
  const inferredFrom = hasExplicitFallbackMetadata && changed && decision.requestedProvider
    ? { provider: decision.requestedProvider, ...(decision.requestedModel ? { model: decision.requestedModel } : {}) }
    : null;
  const fromEndpoint = structuredFrom ?? legacyFrom ?? inferredFrom;
  if (!fromEndpoint) return null;
  const structuredTo = decision.fallbackRoute?.to?.provider?.trim()
    ? decision.fallbackRoute.to
    : null;
  const toEndpoint = structuredTo ?? { provider: decision.resolvedProvider, model: decision.resolvedModel };
  const from = formatFallbackEndpointLabel(fromEndpoint, decision, language, providerNames);
  const to = formatFallbackEndpointLabel(toEndpoint, decision, language, providerNames);
  const capability = decision.fallbackCapability ?? (decision.reason === 'capability-vision' ? 'vision' : undefined);
  const kind = decision.fallbackKind ?? (capability ? 'capability' : undefined);
  const capabilityLabel = capability === 'vision' || capability === 'reasoning'
    ? copy.fallbackCapabilities[capability]
    : copy.fallbackCapabilities.other;
  const template = kind === 'capability'
    ? copy.fallbackCapability
    : kind === 'availability'
      ? copy.fallbackUnavailable
      : copy.fallbackSwitch;
  // 一次替换完所有占位：用户起的服务名里带 {to} 这类字样时原样显示。
  return replaceTemplateValues(template, { from, to, capability: capabilityLabel });
}

function formatNonFallbackSummary(
  decision: ModelDecisionEventData,
  copy: RouteTraceCopy,
  chipCopy: RouteTraceChipCopy,
  requested: string,
  resolved: string,
  changed: boolean,
): string {
  const summaries = copy.summaries;
  if (decision.externalEngine) {
    const engine = decision.externalEngine.label
      || chipCopy.engineKindLabels[decision.externalEngine.kind]
      || decision.externalEngine.kind;
    const model = decision.externalEngine.model || decision.resolvedModel;
    if (decision.externalEngine.failure) {
      return replaceTemplateValues(summaries.externalEngineFailure, { engine, model });
    }
    return replaceTemplateValues(summaries.externalEngineActive, { engine, model });
  }

  switch (decision.reason) {
    case 'role-tier':
      return replaceTemplateValues(summaries.roleTier, {
        role: decision.role?.trim() || summaries.defaultRole,
      });
    case 'simple-task-free':
      return summaries.simpleTaskFree;
    case 'billing-gate-skip':
      return decision.billingMode === 'unknown'
        ? summaries.billingGateUnknown
        : summaries.billingGateNoSavings;
    case 'strategy-fast':
      return summaries.strategyFast;
    case 'strategy-main':
      return summaries.strategyMain;
    case 'strategy-deep':
      return summaries.strategyDeep;
    case 'strategy-vision':
      return summaries.strategyVision;
    case 'default-model':
      return changed
        ? replaceTemplateValues(summaries.defaultModelResolved, { from: requested, to: resolved })
        : summaries.defaultModel;
    case 'user-selected':
    default:
      if (changed) {
        return replaceTemplateValues(summaries.userSelectedResolved, { from: requested, to: resolved });
      }
      if (decision.costPolicy === 'user-locked' || !decision.taskClass) {
        return summaries.userSelectedLocked;
      }
      if (decision.taskClass !== 'simple' && decision.taskClass !== 'unknown') {
        return summaries.userSelectedQuality;
      }
      return summaries.userSelectedKeep;
  }
}

function resolveRouteSummary(
  decision: ModelDecisionEventData,
  copy: RouteTraceCopy,
  chipCopy: RouteTraceChipCopy,
  language: Language,
  providerNames: ProviderDisplayNames,
  requested: string,
  resolved: string,
  changed: boolean,
): string {
  if (isFallbackDecision(decision)) {
    return formatFallbackSummary(decision, copy, language, providerNames, changed)
      ?? (changed ? `${requested} -> ${resolved}` : resolved);
  }
  return formatNonFallbackSummary(decision, copy, chipCopy, requested, resolved, changed);
}

function formatComplexityScore(score: number | undefined, chipCopy: RouteTraceChipCopy): string | null {
  if (score === undefined) return null;
  return interpolate(chipCopy.complexityScore, { score: score.toFixed(2) });
}

function formatSampleAge(sampledAt: number, chipCopy: RouteTraceChipCopy, now = Date.now()): string {
  const ageMs = Math.max(0, now - sampledAt);
  if (ageMs < 60_000) return chipCopy.sampleAge.justNow;
  if (ageMs < 60 * 60_000) return interpolatePlural(chipCopy.sampleAge.minutes, Math.floor(ageMs / 60_000));
  if (ageMs < 24 * 60 * 60_000) return interpolatePlural(chipCopy.sampleAge.hours, Math.floor(ageMs / (60 * 60_000)));
  return interpolatePlural(chipCopy.sampleAge.days, Math.floor(ageMs / (24 * 60 * 60_000)));
}

function formatFailureAge(occurredAt: number | undefined, chipCopy: RouteTraceChipCopy, now = Date.now()): string | null {
  if (typeof occurredAt !== 'number' || !Number.isFinite(occurredAt)) return null;
  const ageMs = Math.max(0, now - occurredAt);
  if (ageMs < 60_000) return chipCopy.failureAge.justNow;
  if (ageMs < 60 * 60_000) return interpolatePlural(chipCopy.failureAge.minutes, Math.floor(ageMs / 60_000));
  if (ageMs < 24 * 60 * 60_000) return interpolatePlural(chipCopy.failureAge.hours, Math.floor(ageMs / (60 * 60_000)));
  return interpolatePlural(chipCopy.failureAge.days, Math.floor(ageMs / (24 * 60 * 60_000)));
}

function formatProviderHealth(
  decision: ModelDecisionEventData,
  language: Language,
  providerNames: ProviderDisplayNames,
  chipCopy: RouteTraceChipCopy,
): string | null {
  const snapshot = decision.providerHealthSnapshot;
  if (!snapshot) return null;
  const provider = formatRouteProvider(snapshot.provider, decision.providerIdentity, language, providerNames);
  const windowStatus = interpolate(chipCopy.providerHealth.recentWindow, {
    status: chipCopy.healthLabels[snapshot.status],
  });
  if (snapshot.status === 'unknown') {
    return `${provider} · ${windowStatus} · ${formatSampleAge(snapshot.sampledAt, chipCopy)} · ${chipCopy.providerHealth.nonRealtimeSla}`;
  }
  const parts = [
    `${provider} · ${windowStatus}`,
    formatSampleAge(snapshot.sampledAt, chipCopy),
    snapshot.latencyP50 !== undefined ? `p50 ${snapshot.latencyP50}ms` : null,
    snapshot.latencyP95 !== undefined ? `p95 ${snapshot.latencyP95}ms` : null,
    snapshot.errorRate !== undefined ? `err ${(snapshot.errorRate * 100).toFixed(0)}%` : null,
    chipCopy.providerHealth.nonRealtimeSla,
  ].filter(Boolean);
  return parts.join(' · ');
}

function formatProviderIdentity(
  decision: ModelDecisionEventData,
  language: Language,
  chipCopy: RouteTraceChipCopy,
): string | null {
  const identity = decision.providerIdentity;
  if (!identity) return null;
  const parts = [
    identity.sourceLabel
      ? replaceTemplateValues(chipCopy.providerIdentity.source, {
          value: resolveProviderLabel(identity.provider, identity.sourceLabel, language),
        })
      : identity.displayName
        ? replaceTemplateValues(chipCopy.providerIdentity.name, { value: identity.displayName })
        : null,
    identity.transportLabel
      ? replaceTemplateValues(chipCopy.providerIdentity.protocol, { value: identity.transportLabel })
      : identity.protocol
        ? replaceTemplateValues(chipCopy.providerIdentity.protocol, { value: identity.protocol })
        : null,
    identity.endpoint ? replaceTemplateValues(chipCopy.providerIdentity.endpoint, { value: identity.endpoint }) : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatVisibleTools(decision: ModelDecisionEventData, chipCopy: RouteTraceChipCopy): string | null {
  const strategy = decision.toolStrategy;
  if (!strategy) return null;
  const preview = strategy.toolNamesPreview?.length ? ` · ${strategy.toolNamesPreview.join(', ')}` : '';
  return `${interpolatePlural(chipCopy.visibleTools, strategy.visibleToolCount)}${preview}`;
}

function formatMcpTools(
  decision: ModelDecisionEventData,
  computerUseLabel: string,
  chipCopy: RouteTraceChipCopy,
): string | null {
  const strategy = decision.toolStrategy;
  if (!strategy) return null;
  if (strategy.mcpToolCount <= 0) return chipCopy.mcpNone;
  // server id 不上屏：cua-driver → 「电脑操作」，其余走友好名（FB-2291）
  const servers = strategy.mcpServerIds?.length
    ? ` · ${strategy.mcpServerIds.map((id) => mcpServerDisplayName(id, computerUseLabel)).join(', ')}`
    : '';
  return `${interpolatePlural(chipCopy.mcpTools, strategy.mcpToolCount)}${servers}`;
}

function ToolDiagnostics({ decision, copy }: {
  decision: ModelDecisionEventData;
  copy: typeof routeTraceDiagnosticsZh;
}) {
  const strategy = decision.toolStrategy;
  if (!strategy) return null;
  const { programmaticEvidence: evidence, tokenSavings: savings } = strategy;
  const offered = strategy.programmaticToolCalling === 'available' && strategy.programmaticToolCount > 0;
  const status = !offered ? copy.off : !evidence ? copy.unknown : [
    copy.offered.replace('{count}', String(strategy.programmaticToolCount)),
    evidence.selected === undefined ? null : evidence.selected ? copy.selected : copy.unused,
    evidence.selected && evidence.succeeded !== undefined ? evidence.succeeded ? copy.ok : copy.failed : null,
  ].filter(Boolean).join(' · ');
  const usage = savings?.providerUsage;
  const estimate = savings?.status === 'estimated' && savings.savedTokens !== undefined
    ? copy.spec.replace('{count}', String(savings.savedTokens))
    : null;
  const basis = savings?.basis;
  const measurement = savings?.measurement;
  const source = savings?.providerReport ? copy.reported : estimate ? copy.estimated : copy.missing;
  return (
    <div className="grid gap-1 sm:col-span-2" data-testid="route-tool-diagnostics">
      <DetailRow label={copy.program} value={status} />
      {evidence?.workflowExperiment && <DetailRow label={copy.program} value={copy.workflow} />}
      {usage && <DetailRow label={copy.usage} value={copy.amount
        .replace('{input}', String(usage.inputTokens))
        .replace('{output}', String(usage.outputTokens))
        .replace('{total}', String(usage.totalTokens ?? usage.inputTokens + usage.outputTokens))} />}
      {estimate && <DetailRow label={copy.estimate} value={estimate} />}
      {estimate && basis && <DetailRow label={copy.source} value={[
        copy.basis.replace('{count}', String(basis.toolCount)),
        basis.fields.map(field => copy.fields[field]).join('/'),
        basis.previewToolCount !== undefined && copy.preview.replace('{count}', String(basis.previewToolCount)),
      ].filter(Boolean).join(' · ')} />}
      {estimate && measurement && <DetailRow label={copy.estimate} value={copy.boundary} />}
      {savings?.providerReport && <DetailRow label={copy.report}
        value={copy.overall.replace('{count}', String(savings.providerReport.savedTokens))} />}
      {!evidence && savings?.status === 'not-measured' && <DetailRow label={copy.report} value={copy.unmeasured} />}
      {measurement && <DetailRow label={copy.source} value={[
        source,
        copy.usage + '=' + (usage ? copy.providerUsage : copy.noUsage),
        savings?.providerReport ? copy.confirmed : copy.absent,
      ].join(' · ')} />}
    </div>
  );
}

function formatToolPolicyDetail(decision: ModelDecisionEventData, chipCopy: RouteTraceChipCopy): string | null {
  if (decision.toolPolicy === 'disabled-by-model') {
    return chipCopy.toolPolicyDisabled;
  }
  if (decision.toolPolicy === 'unknown') {
    return chipCopy.toolPolicyUnknown;
  }
  return null;
}

function formatExternalEngineRuntime(
  engine: ModelExternalEngineSnapshot | undefined,
  chipCopy: RouteTraceChipCopy,
): string | null {
  if (!engine) return null;
  return [
    chipCopy.engineKindLabels[engine.kind] ?? engine.kind,
    chipCopy.engineInstallLabels[engine.installState],
    chipCopy.engineRuntimeLabels[engine.runtimeState],
    engine.executable ? chipCopy.executable : chipCopy.notExecutable,
  ].filter(Boolean).join(' · ');
}

function formatExternalEngineReliability(
  engine: ModelExternalEngineSnapshot | undefined,
  chipCopy: RouteTraceChipCopy,
): string | null {
  const reliability = engine?.reliability;
  if (!reliability) return null;
  return [
    chipCopy.engineCliLabels[reliability.cliStatus],
    chipCopy.engineAuthLabels[reliability.authState],
    chipCopy.engineQuotaLabels[reliability.quotaState],
    chipCopy.engineStreamLabels[reliability.streamingMode],
    reliability.partialMessages ? chipCopy.partialMessages : null,
    chipCopy.engineToolLabels[reliability.toolSupport],
    reliability.mcpBridge ? chipCopy.mcpBridge : null,
  ].filter(Boolean).join(' · ');
}

function formatExternalEngineTranscript(
  engine: ModelExternalEngineSnapshot | undefined,
  chipCopy: RouteTraceChipCopy,
): string | null {
  const reliability = engine?.reliability;
  if (!reliability) return null;
  return chipCopy.engineTranscriptLabels[reliability.transcriptMode];
}

function formatExternalEngineFailure(
  engine: ModelExternalEngineSnapshot | undefined,
  chipCopy: RouteTraceChipCopy,
): string | null {
  const failure = engine?.failure;
  if (!failure) return null;
  return [
    failure.category,
    failure.reason,
    formatFailureAge(failure.occurredAt, chipCopy),
    failure.statusCode !== undefined ? `HTTP ${failure.statusCode}` : null,
    failure.exitCode !== undefined && failure.exitCode !== null ? `exit ${failure.exitCode}` : null,
    failure.retryable ? chipCopy.retryable : chipCopy.needsAttention,
  ].filter(Boolean).join(' · ');
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <span className="w-11 shrink-0 text-zinc-500">{label}</span>
      <span className="min-w-0 text-zinc-300">{value}</span>
    </div>
  );
}

export const RouteTraceChip: React.FC<{
  decision: ModelDecisionEventData;
  defaultExpanded?: boolean;
  /** 诊断区默认收起；仅验收脚本/静态渲染需要直接看到工程细节时传 true。 */
  defaultDiagnosticsExpanded?: boolean;
}> = ({ decision, defaultExpanded = false, defaultDiagnosticsExpanded = false }) => {
  const { t, language } = useI18n();
  const providerNames = useAppStore((state) => state.providerDisplayNames);
  const routeCopy = t.rendererHumanPipe.routeTrace;
  const chipCopy = language === 'en' ? routeTraceChipEn : routeTraceChipZh;
  const diagnosticCopy = language === 'en' ? routeTraceDiagnosticsEn : routeTraceDiagnosticsZh;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState(defaultDiagnosticsExpanded);
  const diagnosticsLabel = routeCopy.diagnostics;
  const identity = decision.providerIdentity;
  const requested = `${formatRouteProvider(decision.requestedProvider, identity, language, providerNames)}/${decision.requestedModel}`;
  const resolved = `${formatRouteProvider(decision.resolvedProvider, identity, language, providerNames)}/${decision.resolvedModel}`;
  const summaryRequested = `${formatSummaryProvider(decision.requestedProvider, identity, language, providerNames)}/${decision.requestedModel}`;
  const summaryResolved = `${formatSummaryProvider(decision.resolvedProvider, identity, language, providerNames)}/${decision.resolvedModel}`;
  const changed = decision.requestedProvider !== decision.resolvedProvider
    || decision.requestedModel !== decision.resolvedModel;
  const { label, isAvailabilityWarning } = resolveChipPresentation(decision, routeCopy, chipCopy);
  const summary = resolveRouteSummary(
    decision,
    routeCopy,
    chipCopy,
    language,
    providerNames,
    summaryRequested,
    summaryResolved,
    changed,
  );
  const capabilityLabels = decision.capabilityNeeds?.map((need) => chipCopy.capabilityLabels[need]).join(' / ');
  const complexityScore = formatComplexityScore(decision.complexityScore, chipCopy);
  const providerHealth = formatProviderHealth(decision, language, providerNames, chipCopy);
  const providerIdentity = formatProviderIdentity(decision, language, chipCopy);
  const visibleTools = formatVisibleTools(decision, chipCopy);
  const mcpTools = formatMcpTools(decision, t.receiptPresentation.humanToolLabels.tools.computerUse, chipCopy);
  const toolPolicyDetail = formatToolPolicyDetail(decision, chipCopy);
  const externalEngineRuntime = formatExternalEngineRuntime(decision.externalEngine, chipCopy);
  const externalEngineReliability = formatExternalEngineReliability(decision.externalEngine, chipCopy);
  const externalEngineTranscript = formatExternalEngineTranscript(decision.externalEngine, chipCopy);
  const externalEngineFailure = formatExternalEngineFailure(decision.externalEngine, chipCopy);
  const failureSuggestion = decision.externalEngine?.failure?.suggestion
    ? (language === 'en'
      ? chipCopy.failureSuggestions[decision.externalEngine.failure.category]
      : decision.externalEngine.failure.suggestion)
    : null;

  return (
    <div className="max-w-full min-w-0">
      <button
        type="button"
        className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-none transition-colors hover:border-border-hover ${getToneClass(isAvailabilityWarning)}`}
        title={summary}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        data-testid="route-trace-chip"
      >
        {expanded
          ? <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
          : <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />}
        {isAvailabilityWarning
          ? <AlertTriangle className="h-3 w-3 shrink-0" />
          : <GitBranch className="h-3 w-3 shrink-0" />}
        <span className="shrink-0">{label}</span>
        <span className="min-w-0 truncate font-mono text-[10px] opacity-80">
          {changed ? `${decision.requestedModel} -> ${decision.resolvedModel}` : decision.resolvedModel}
        </span>
      </button>
      {expanded && (
        <div
          className="mt-1 max-w-xl rounded-md border border-border-muted bg-zinc-950/70 px-2.5 py-2 text-[11px] leading-relaxed text-zinc-300"
          data-testid="route-trace-details"
        >
          <div className="mb-1 text-zinc-200">{summary}</div>
          {failureSuggestion && (
            <div className="mb-1 text-zinc-300" data-testid="route-trace-suggestion">{failureSuggestion}</div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={diagnosticsExpanded}
            onClick={() => setDiagnosticsExpanded((value) => !value)}
            data-testid="route-trace-diagnostics-toggle"
          >
            {diagnosticsExpanded
              ? <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
              : <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />}
            {diagnosticsLabel}
          </Button>
          {diagnosticsExpanded && (
            <div className="mt-1" data-testid="route-trace-diagnostics">
              <div className="grid gap-1 sm:grid-cols-2">
                <DetailRow label={chipCopy.rows.requested} value={<span className="font-mono text-[10px]">{requested}</span>} />
                <DetailRow label={chipCopy.rows.resolved} value={<span className="font-mono text-[10px]">{resolved}</span>} />
                {providerIdentity && <DetailRow label={chipCopy.rows.provider} value={providerIdentity} />}
                {decision.taskClass && <DetailRow label={chipCopy.rows.task} value={chipCopy.taskLabels[decision.taskClass]} />}
                {complexityScore && <DetailRow label={chipCopy.rows.complexity} value={complexityScore} />}
                <DetailRow label={chipCopy.rows.billing} value={chipCopy.billingLabels[decision.billingMode]} />
                {decision.costPolicy && <DetailRow label={chipCopy.rows.cost} value={chipCopy.costLabels[decision.costPolicy]} />}
                {decision.speedPolicy && <DetailRow label={chipCopy.rows.speed} value={chipCopy.speedLabels[decision.speedPolicy]} />}
                {decision.toolPolicy && <DetailRow label={chipCopy.rows.tool} value={chipCopy.toolLabels[decision.toolPolicy]} />}
                {toolPolicyDetail && <DetailRow label={chipCopy.rows.toolPolicy} value={toolPolicyDetail} />}
                {visibleTools && <DetailRow label={chipCopy.rows.visibleTools} value={<span className="font-mono text-[10px]">{visibleTools}</span>} />}
                {mcpTools && <DetailRow label={chipCopy.rows.mcp} value={<span className="font-mono text-[10px]">{mcpTools}</span>} />}
                <ToolDiagnostics decision={decision} copy={diagnosticCopy} />
                {capabilityLabels && <DetailRow label={chipCopy.rows.capability} value={capabilityLabels} />}
                {providerHealth && <DetailRow label={chipCopy.rows.health} value={providerHealth} />}
                {externalEngineRuntime && <DetailRow label={chipCopy.rows.engine} value={externalEngineRuntime} />}
                {externalEngineReliability && <DetailRow label={chipCopy.rows.reliability} value={externalEngineReliability} />}
                {externalEngineTranscript && <DetailRow label={chipCopy.rows.transcript} value={externalEngineTranscript} />}
                {externalEngineFailure && <DetailRow label={chipCopy.rows.failure} value={externalEngineFailure} />}
                {decision.externalEngine?.version && <DetailRow label={chipCopy.rows.version} value={decision.externalEngine.version} />}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
