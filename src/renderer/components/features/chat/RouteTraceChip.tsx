import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import type {
  BillingMode,
  ModelCapabilityNeed,
  ModelCostPolicy,
  ModelDecisionEventData,
  ModelDecisionReason,
  ModelExternalEngineSnapshot,
  ModelProviderHealthStatus,
  ModelSpeedPolicy,
  ModelTaskClass,
  ModelToolPolicy,
} from '@shared/contract';
import { Button } from '../../primitives/Button';
import { useI18n } from '../../../hooks/useI18n';
import type { Language, Translations } from '../../../i18n';
import { resolveProviderIdLabel, resolveProviderLabel, type ProviderDisplayNames } from '../../../i18n/providerDisplay';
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

const TASK_LABELS: Record<ModelTaskClass, string> = {
  simple: '简单快答',
  coding: '代码任务',
  vision: '视觉任务',
  search: '检索任务',
  artifact: '产物生成',
  'long-context': '长上下文',
  'multi-tool': '多工具',
  unknown: '未识别',
};

const COST_LABELS: Record<ModelCostPolicy, string> = {
  'save-cost': '按量省成本',
  'plan-no-savings': '套餐内不切换',
  'unknown-conservative': '计费未知保守',
  'user-locked': '用户锁定',
  neutral: '常规',
};

const BILLING_LABELS: Record<BillingMode, string> = {
  free: '免费额度',
  plan: '套餐/订阅',
  payg: '按量付费',
  unknown: '未知计费',
};

const SPEED_LABELS: Record<ModelSpeedPolicy, string> = {
  'fast-path': '快模型优先',
  normal: '常规',
  'provider-degraded': '服务商状态异常',
  'fallback-recovery': '回退后恢复',
};

const TOOL_LABELS: Record<ModelToolPolicy, string> = {
  'runtime-checked': '执行前复核',
  'disabled-by-model': '模型不支持',
  unknown: '未知',
};

const CAPABILITY_LABELS: Record<ModelCapabilityNeed, string> = {
  vision: '视觉',
  code: '代码',
  search: '检索',
  artifact: '产物',
  'long-context': '长上下文',
  'tool-use': '工具',
};

const HEALTH_LABELS: Record<ModelProviderHealthStatus, string> = {
  healthy: '健康',
  degraded: '不稳定',
  unavailable: '不可用',
  recovering: '恢复中',
  unknown: '暂无样本',
};

const ENGINE_KIND_LABELS: Record<ModelExternalEngineSnapshot['kind'], string> = {
  codex_cli: 'Codex CLI',
  claude_code: 'Claude Code',
  mimo_code: 'MiMo Code',
  kimi_code: 'Kimi Code',
  codebuddy_code: 'WorkBuddy',
  grok_cli: 'Grok Build',
  dsh_cli: 'DeepSeek Harness',
  kimi_code_acp: 'Kimi Code (ACP)',
};

const ENGINE_INSTALL_LABELS: Record<ModelExternalEngineSnapshot['installState'], string> = {
  builtin: '内置',
  installed: '已安装',
  missing: '缺失',
};

const ENGINE_RUNTIME_LABELS: Record<ModelExternalEngineSnapshot['runtimeState'], string> = {
  ready: '可用',
  not_configured: '需配置',
  blocked: '阻断',
  error: '异常',
  unknown: '未知',
};

const ENGINE_CLI_LABELS: Record<NonNullable<ModelExternalEngineSnapshot['reliability']>['cliStatus'], string> = {
  available: 'CLI 可用',
  missing: 'CLI 缺失',
  error: 'CLI 异常',
  not_checked: 'CLI 未检测',
};

const ENGINE_AUTH_LABELS: Record<NonNullable<ModelExternalEngineSnapshot['reliability']>['authState'], string> = {
  authenticated: '已登录',
  needs_login: '需登录',
  not_checked: '登录未检测',
  unknown: '登录未知',
};

const ENGINE_QUOTA_LABELS: Record<NonNullable<ModelExternalEngineSnapshot['reliability']>['quotaState'], string> = {
  available: 'quota 可用',
  limited: 'quota 受限',
  exhausted: 'quota 耗尽',
  not_checked: 'quota 未检测',
  unknown: 'quota 未知',
};

const ENGINE_STREAM_LABELS: Record<NonNullable<ModelExternalEngineSnapshot['reliability']>['streamingMode'], string> = {
  stream_json: 'stream-json',
  json: 'json',
  text: 'text',
  none: '无流式',
  unknown: '流式未知',
};

const ENGINE_TOOL_LABELS: Record<NonNullable<ModelExternalEngineSnapshot['reliability']>['toolSupport'], string> = {
  none: '无工具',
  read_only_cli_tools: '只读 CLI 工具',
  workspace_tools: '工作区工具',
  mcp_bridge: '外部工具桥接',
  unknown: '工具未知',
};

const ENGINE_TRANSCRIPT_LABELS: Record<NonNullable<ModelExternalEngineSnapshot['reliability']>['transcriptMode'], string> = {
  clean_stream_json: '干净 stream-json transcript',
  raw_terminal: '原始终端 transcript',
  final_text: '仅最终回答 transcript',
  session_import: '历史导入 transcript',
  unknown: 'transcript 未知',
};

function getToneClass(reason: ModelDecisionReason): string {
  // 收敛为两档：正常路由一律中性灰，仅降级/兜底用单一警示色，
  // 避免一个 chip 覆盖 6 种饱和色和正文/diff 抢注意力。
  if (reason === 'fallback-availability') {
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

type RouteTraceCopy = Translations['rendererHumanPipe']['routeTrace'];

type FallbackEndpoint = NonNullable<ModelDecisionEventData['fallbackRoute']>['from'];

const RAW_CUSTOM_PROVIDER_RE = /\bcustom-[a-z0-9_-]*/i;
const CJK_TEXT_RE = /[\u3400-\u9fff]/;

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
  const provider = formatRouteProvider(endpoint.provider, decision.providerIdentity, language, providerNames);
  return endpoint.model ? `${provider}/${endpoint.model}` : provider;
}

function isFallbackDecision(decision: ModelDecisionEventData): boolean {
  return Boolean(
    decision.fallbackRoute
    || decision.fallbackFrom
    || decision.fallbackKind
    || decision.fallbackCapability
    || decision.reason === 'fallback-availability'
    || decision.reason === 'capability-vision',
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

function canUseHostStrategySummary(summary: string | undefined, language: Language): summary is string {
  if (!summary) return false;
  if (RAW_CUSTOM_PROVIDER_RE.test(summary)) return false;
  if (language !== 'zh' && CJK_TEXT_RE.test(summary)) return false;
  return true;
}

function formatNonFallbackSummary(
  decision: ModelDecisionEventData,
  copy: RouteTraceCopy,
  requested: string,
  resolved: string,
  changed: boolean,
): string {
  const summaries = copy.summaries;
  if (decision.externalEngine) {
    const engine = decision.externalEngine.label
      || ENGINE_KIND_LABELS[decision.externalEngine.kind]
      || decision.externalEngine.kind;
    const model = decision.externalEngine.model || decision.resolvedModel;
    if (decision.externalEngine.failure) {
      return replaceTemplateValues(summaries.externalEngineFailure, {
        engine,
        model,
        reason: decision.externalEngine.failure.reason,
      });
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
  if (canUseHostStrategySummary(decision.strategySummary, language)) {
    return decision.strategySummary;
  }
  return formatNonFallbackSummary(decision, copy, requested, resolved, changed);
}

function formatComplexityScore(score?: number): string | null {
  if (score === undefined) return null;
  return `${score.toFixed(2)} · 规则估计，用于本轮路由解释，不代表模型质量评分`;
}

function formatSampleAge(sampledAt: number, now = Date.now()): string {
  const ageMs = Math.max(0, now - sampledAt);
  if (ageMs < 60_000) return '刚刚采样';
  if (ageMs < 60 * 60_000) return `采样 ${Math.floor(ageMs / 60_000)} 分钟前`;
  if (ageMs < 24 * 60 * 60_000) return `采样 ${Math.floor(ageMs / (60 * 60_000))} 小时前`;
  return `采样 ${Math.floor(ageMs / (24 * 60 * 60_000))} 天前`;
}

function formatFailureAge(occurredAt?: number, now = Date.now()): string | null {
  if (typeof occurredAt !== 'number' || !Number.isFinite(occurredAt)) return null;
  const ageMs = Math.max(0, now - occurredAt);
  if (ageMs < 60_000) return '刚刚失败';
  if (ageMs < 60 * 60_000) return `${Math.floor(ageMs / 60_000)} 分钟前失败`;
  if (ageMs < 24 * 60 * 60_000) return `${Math.floor(ageMs / (60 * 60_000))} 小时前失败`;
  return `${Math.floor(ageMs / (24 * 60 * 60_000))} 天前失败`;
}

function formatProviderHealth(decision: ModelDecisionEventData, language: Language, providerNames: ProviderDisplayNames): string | null {
  const snapshot = decision.providerHealthSnapshot;
  if (!snapshot) return null;
  const provider = formatRouteProvider(snapshot.provider, decision.providerIdentity, language, providerNames);
  if (snapshot.status === 'unknown') {
    return `${provider} · 最近窗口 ${HEALTH_LABELS.unknown} · ${formatSampleAge(snapshot.sampledAt)} · 非实时 SLA`;
  }
  const parts = [
    `${provider} · 最近窗口 ${HEALTH_LABELS[snapshot.status]}`,
    formatSampleAge(snapshot.sampledAt),
    snapshot.latencyP50 !== undefined ? `p50 ${snapshot.latencyP50}ms` : null,
    snapshot.latencyP95 !== undefined ? `p95 ${snapshot.latencyP95}ms` : null,
    snapshot.errorRate !== undefined ? `err ${(snapshot.errorRate * 100).toFixed(0)}%` : null,
    '非实时 SLA',
  ].filter(Boolean);
  return parts.join(' · ');
}

function formatProviderIdentity(decision: ModelDecisionEventData, language: Language): string | null {
  const identity = decision.providerIdentity;
  if (!identity) return null;
  const parts = [
    identity.sourceLabel
      ? `来源 ${resolveProviderLabel(identity.provider, identity.sourceLabel, language)}`
      : identity.displayName
        ? `名称 ${identity.displayName}`
        : null,
    identity.transportLabel
      ? `协议 ${identity.transportLabel}`
      : identity.protocol
        ? `协议 ${identity.protocol}`
        : null,
    identity.endpoint ? `地址 ${identity.endpoint}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatVisibleTools(decision: ModelDecisionEventData): string | null {
  const strategy = decision.toolStrategy;
  if (!strategy) return null;
  const preview = strategy.toolNamesPreview?.length ? ` · ${strategy.toolNamesPreview.join(', ')}` : '';
  return `${strategy.visibleToolCount} 个可见工具${preview}`;
}

function formatMcpTools(decision: ModelDecisionEventData, computerUseLabel: string): string | null {
  const strategy = decision.toolStrategy;
  if (!strategy) return null;
  if (strategy.mcpToolCount <= 0) return '未使用外部工具';
  // server id 不上屏：cua-driver → 「电脑操作」，其余走友好名（FB-2291）
  const servers = strategy.mcpServerIds?.length
    ? ` · ${strategy.mcpServerIds.map((id) => mcpServerDisplayName(id, computerUseLabel)).join(', ')}`
    : '';
  return `${strategy.mcpToolCount} 个外部工具${servers}`;
}

function formatProgrammaticTools(decision: ModelDecisionEventData): string | null {
  const strategy = decision.toolStrategy;
  if (!strategy) return null;
  const status = strategy.programmaticToolCalling === 'available' ? '可用' : '不可用';
  const savings = (() => {
    if (strategy.tokenSavings?.status === 'provider-reported' && strategy.tokenSavings.savedTokens !== undefined) {
      return ` · 服务商回传节省 ${strategy.tokenSavings.savedTokens} tokens`;
    }
    if (strategy.tokenSavings?.status === 'estimated' && strategy.tokenSavings.savedTokens !== undefined) {
      return ` · 本地估算少占 ${strategy.tokenSavings.savedTokens} tokens 上下文`;
    }
    if (strategy.tokenSavings?.status === 'not-measured') {
      return ' · 节省量未计量';
    }
    return '';
  })();
  return `${status} · ${strategy.programmaticToolCount} 个程序化工具${savings}`;
}

function formatToolPolicyDetail(decision: ModelDecisionEventData): string | null {
  if (decision.toolPolicy === 'disabled-by-model') {
    return '当前执行模型不支持工具调用；本轮按纯文本执行，外部工具和程序化工具不会启用。';
  }
  if (decision.toolPolicy === 'unknown') {
    return '工具能力未知；以运行时实际下发工具为准。';
  }
  return null;
}

// host 生成的诊断句仍带英文内部词（改 host 串要重录 request-replay 快照，只能在 mini 录），展示时在这里映射成用户语义。
function localizeDiagnosticDetail(text: string, copy: typeof routeTraceDiagnosticsZh): string {
  return text
    .replace(/\s*provider usage\s*/g, copy.providerUsage)
    .replace(/provider 已回传/g, copy.providerReported)
    .replace(/\s*(?:saved tokens|token saved)\s*/g, copy.savedTokens);
}

function formatToolTokenSavingsDetail(decision: ModelDecisionEventData, copy: typeof routeTraceDiagnosticsZh): string | null {
  const detail = decision.toolStrategy?.tokenSavings?.detail;
  return detail ? localizeDiagnosticDetail(detail, copy) : null;
}

function formatToolTokenSavingsBasis(decision: ModelDecisionEventData): string | null {
  const basis = decision.toolStrategy?.tokenSavings?.basis;
  if (!basis) return null;
  if (basis.source !== 'tool-spec-local-estimate') return null;
  const fields = basis.fields.join('/');
  const preview = basis.previewToolCount !== undefined
    ? ` · 预览 ${basis.previewToolCount} 个`
    : '';
  return `本地工具规格估算 · ${basis.toolCount} 个工具 · 字段 ${fields}${preview}`;
}

function formatToolProviderUsage(decision: ModelDecisionEventData): string | null {
  const usage = decision.toolStrategy?.tokenSavings?.providerUsage;
  if (!usage) return null;
  const total = usage.totalTokens ?? (usage.inputTokens + usage.outputTokens);
  return `服务商用量 · 输入 ${usage.inputTokens} / 输出 ${usage.outputTokens} tokens · 合计 ${total}`;
}

function formatToolProviderReport(decision: ModelDecisionEventData): string | null {
  const report = decision.toolStrategy?.tokenSavings?.providerReport;
  if (!report) return null;
  return `服务商回传的节省量 · ${report.savedTokens} tokens`;
}

function formatToolTokenSavingsMeasurement(decision: ModelDecisionEventData): string | null {
  const measurement = decision.toolStrategy?.tokenSavings?.measurement;
  if (!measurement) return null;
  const savingsSource = (() => {
    if (measurement.savingsSource === 'tool-spec-local-estimate') return '上下文少占=本地估算';
    if (measurement.savingsSource === 'provider-reported') return '节省=服务商回传';
    return '节省=未计量';
  })();
  const usageSource = measurement.usageSource === 'model-response-usage'
    ? '用量=服务商用量'
    : '用量=未回传';
  const reported = measurement.providerReportedSavings
    ? '服务商已回传节省量'
    : '无服务商回传的节省量';
  return `${savingsSource} · ${usageSource} · ${reported}`;
}

function formatToolTokenSavingsBoundary(decision: ModelDecisionEventData): string | null {
  const savings = decision.toolStrategy?.tokenSavings;
  if (!savings?.measurement) return null;
  if (savings.measurement.providerReportedSavings) return null;
  if (savings.status === 'estimated' || savings.measurement.savingsSource === 'tool-spec-local-estimate') {
    return '节省量是工具规格少占上下文的本地估算，不等同服务商账单节省；真实成本看服务商用量。';
  }
  return null;
}

function formatExternalEngineRuntime(engine?: ModelExternalEngineSnapshot): string | null {
  if (!engine) return null;
  return [
    ENGINE_KIND_LABELS[engine.kind] ?? engine.kind,
    ENGINE_INSTALL_LABELS[engine.installState],
    ENGINE_RUNTIME_LABELS[engine.runtimeState],
    engine.executable ? '可执行' : '不可执行',
  ].filter(Boolean).join(' · ');
}

function formatExternalEngineReliability(engine?: ModelExternalEngineSnapshot): string | null {
  const reliability = engine?.reliability;
  if (!reliability) return null;
  return [
    ENGINE_CLI_LABELS[reliability.cliStatus],
    ENGINE_AUTH_LABELS[reliability.authState],
    ENGINE_QUOTA_LABELS[reliability.quotaState],
    ENGINE_STREAM_LABELS[reliability.streamingMode],
    reliability.partialMessages ? '分段输出' : null,
    ENGINE_TOOL_LABELS[reliability.toolSupport],
    reliability.mcpBridge ? '外部工具桥接' : null,
  ].filter(Boolean).join(' · ');
}

function formatExternalEngineTranscript(engine?: ModelExternalEngineSnapshot): string | null {
  const reliability = engine?.reliability;
  if (!reliability) return null;
  return ENGINE_TRANSCRIPT_LABELS[reliability.transcriptMode];
}

function formatExternalEngineFailure(engine?: ModelExternalEngineSnapshot): string | null {
  const failure = engine?.failure;
  if (!failure) return null;
  return [
    failure.category,
    failure.reason,
    formatFailureAge(failure.occurredAt),
    failure.statusCode !== undefined ? `HTTP ${failure.statusCode}` : null,
    failure.exitCode !== undefined && failure.exitCode !== null ? `exit ${failure.exitCode}` : null,
    failure.retryable ? '可重试' : '需处理',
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
  const diagnosticCopy = language === 'en' ? routeTraceDiagnosticsEn : routeTraceDiagnosticsZh;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState(defaultDiagnosticsExpanded);
  const diagnosticsLabel = routeCopy.diagnostics;
  const identity = decision.providerIdentity;
  const requested = `${formatRouteProvider(decision.requestedProvider, identity, language, providerNames)}/${decision.requestedModel}`;
  const resolved = `${formatRouteProvider(decision.resolvedProvider, identity, language, providerNames)}/${decision.resolvedModel}`;
  const changed = decision.requestedProvider !== decision.resolvedProvider
    || decision.requestedModel !== decision.resolvedModel;
  const label = routeCopy.reasons[decision.reason];
  const summary = resolveRouteSummary(decision, routeCopy, language, providerNames, requested, resolved, changed);
  const capabilityLabels = decision.capabilityNeeds?.map((need) => CAPABILITY_LABELS[need]).join(' / ');
  const complexityScore = formatComplexityScore(decision.complexityScore);
  const providerHealth = formatProviderHealth(decision, language, providerNames);
  const providerIdentity = formatProviderIdentity(decision, language);
  const visibleTools = formatVisibleTools(decision);
  const mcpTools = formatMcpTools(decision, t.receiptPresentation.humanToolLabels.tools.computerUse);
  const programmaticTools = formatProgrammaticTools(decision);
  const toolPolicyDetail = formatToolPolicyDetail(decision);
  const toolTokenSavingsDetail = formatToolTokenSavingsDetail(decision, diagnosticCopy);
  const toolTokenSavingsBasis = formatToolTokenSavingsBasis(decision);
  const toolProviderUsage = formatToolProviderUsage(decision);
  const toolProviderReport = formatToolProviderReport(decision);
  const toolTokenMeasurement = formatToolTokenSavingsMeasurement(decision);
  const toolTokenBoundary = formatToolTokenSavingsBoundary(decision);
  const externalEngineRuntime = formatExternalEngineRuntime(decision.externalEngine);
  const externalEngineReliability = formatExternalEngineReliability(decision.externalEngine);
  const externalEngineTranscript = formatExternalEngineTranscript(decision.externalEngine);
  const externalEngineFailure = formatExternalEngineFailure(decision.externalEngine);

  return (
    <div className="max-w-full min-w-0">
      <button
        type="button"
        className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-none transition-colors hover:border-border-hover ${getToneClass(decision.reason)}`}
        title={summary}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        data-testid="route-trace-chip"
      >
        {expanded
          ? <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
          : <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />}
        {decision.reason === 'fallback-availability'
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
          {decision.externalEngine?.failure?.suggestion && (
            <div className="mb-1 text-zinc-300" data-testid="route-trace-suggestion">{decision.externalEngine.failure.suggestion}</div>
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
                <DetailRow label="请求" value={<span className="font-mono text-[10px]">{requested}</span>} />
                <DetailRow label="实际" value={<span className="font-mono text-[10px]">{resolved}</span>} />
                {providerIdentity && <DetailRow label="Provider" value={providerIdentity} />}
                {decision.taskClass && <DetailRow label="任务" value={TASK_LABELS[decision.taskClass]} />}
                {complexityScore && <DetailRow label="复杂度" value={complexityScore} />}
                <DetailRow label="计费" value={BILLING_LABELS[decision.billingMode]} />
                {decision.costPolicy && <DetailRow label="成本" value={COST_LABELS[decision.costPolicy]} />}
                {decision.speedPolicy && <DetailRow label="速度" value={SPEED_LABELS[decision.speedPolicy]} />}
                {decision.toolPolicy && <DetailRow label="工具" value={TOOL_LABELS[decision.toolPolicy]} />}
                {toolPolicyDetail && <DetailRow label="工具策略" value={toolPolicyDetail} />}
                {visibleTools && <DetailRow label="工具数" value={<span className="font-mono text-[10px]">{visibleTools}</span>} />}
                {mcpTools && <DetailRow label="MCP" value={<span className="font-mono text-[10px]">{mcpTools}</span>} />}
                {programmaticTools && <DetailRow label="程序化" value={programmaticTools} />}
                {toolTokenSavingsBasis && <DetailRow label="估算" value={toolTokenSavingsBasis} />}
                {toolProviderUsage && <DetailRow label="用量" value={toolProviderUsage} />}
                {toolProviderReport && <DetailRow label="回传" value={toolProviderReport} />}
                {toolTokenMeasurement && <DetailRow label="计量" value={toolTokenMeasurement} />}
                {toolTokenBoundary && <DetailRow label="边界" value={toolTokenBoundary} />}
                {toolTokenSavingsDetail && <DetailRow label="口径" value={toolTokenSavingsDetail} />}
                {capabilityLabels && <DetailRow label="能力" value={capabilityLabels} />}
                {providerHealth && <DetailRow label="状态" value={providerHealth} />}
                {externalEngineRuntime && <DetailRow label="引擎" value={externalEngineRuntime} />}
                {externalEngineReliability && <DetailRow label="链路" value={externalEngineReliability} />}
                {externalEngineTranscript && <DetailRow label="转写" value={externalEngineTranscript} />}
                {externalEngineFailure && <DetailRow label="失败" value={externalEngineFailure} />}
                {decision.externalEngine?.version && <DetailRow label="版本" value={decision.externalEngine.version} />}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
