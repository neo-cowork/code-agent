import { isJournalItem } from '../../../utils/memoryJournal';
import React, { useMemo, useState, useCallback } from 'react';
import type { TurnQualityScoreBreakdown, TurnQualitySummary, TurnQualityMemoryItem } from '@shared/contract/turnQuality';
import { IPC_DOMAINS } from '@shared/ipc';
import { Archive, Bot, Brain, ChevronDown, ChevronRight, Cpu, EyeOff, Gauge, Wrench } from 'lucide-react';
import ipcService from '../../../services/ipcService';
import { useAppStore } from '../../../stores/appStore';
import { useAgentRegistryStore } from '../../../stores/agentRegistryStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { toast } from '../../../hooks/useToast';
import { useI18n } from '../../../hooks/useI18n';
import type { Language, Translations } from '../../../i18n';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { resolveProviderIdLabel, type ProviderDisplayNames } from '../../../i18n/providerDisplay';
import { turnQualityStripEn, turnQualityStripZh, type TurnQualityStripCopy } from '../../../i18n/turnQualityStrip';
import { useLocalizeRole } from '../../../hooks/useLocalizeRole';
import { unescapeHtmlEntities } from '../../../utils/htmlEntities';
import { useSessionModels } from './sessionModelsContext';
import { MemorySourceChip, hasUsedMemory } from './MemorySourceChip';

interface TurnQualityStripProps {
  summary: TurnQualitySummary;
  /** 同一 UI 轮只在 chip owner 上画记忆芯片。缺省 true，单独复用本条时行为不变。 */
  showMemoryChip?: boolean;
}

function formatModel(summary: TurnQualitySummary, language: Language, providerNames: ProviderDisplayNames): string {
  const model = summary.strategy.model || summary.strategy.requestedModel || 'model';
  const provider = summary.strategy.provider || summary.strategy.requestedProvider;
  return provider ? `${resolveProviderIdLabel(provider, providerNames, language)}/${model}` : model;
}

/** 评分卡的 model 是宿主拼好的「provider/model」：只把开头的服务 id 换成名字。 */
function formatPackedModel(target: string, language: Language, providerNames: ProviderDisplayNames): string {
  const slash = target.indexOf('/');
  if (slash <= 0) return target;
  return `${resolveProviderIdLabel(target.slice(0, slash), providerNames, language)}${target.slice(slash)}`;
}

// user-directives 每轮无条件全量注入、不算本轮命中的记忆（同 MemorySourceChip 口径），
// 计数与块数回退一律排除。
function memoryItems(summary: TurnQualitySummary): TurnQualityMemoryItem[] {
  const items = summary.memory.blocks
    .filter((block) => block.blockType !== 'user-directives')
    .flatMap((block) => block.items || []);
  const seen = new Set<string>();
  return items.filter((item) => {
    if (isJournalItem(item) || seen.has(item.entryId)) return false;
    seen.add(item.entryId);
    return true;
  });
}

function memoryLabel(summary: TurnQualitySummary, copy: TurnQualityStripCopy): string {
  if (summary.memory.mode === 'off') return copy.memoryOff;
  const items = memoryItems(summary);
  if (items.length > 0) return interpolate(copy.memoryCount, { count: items.length });
  const injectedBlocks = summary.memory.blocks.filter(
    (block) => block.injected && block.blockType !== 'user-directives' && block.blockType !== 'failure_journal'
      && (!block.items?.length || block.items.some((item) => !isJournalItem(item))),
  );
  if (injectedBlocks.some((block) => block.blockType === 'memory_hint')) return copy.memoryHint;
  return interpolate(copy.memoryCount, { count: injectedBlocks.length });
}

function memoryTone(summary: TurnQualitySummary): string {
  return summary.memory.mode === 'off'
    ? 'border-zinc-700/70 bg-zinc-900/60 text-zinc-500'
    : 'border-badge-success/20 bg-emerald-400/10 text-badge-success';
}

function scoreTone(summary: TurnQualitySummary): string {
  const grade = summary.score?.grade || 'watch';
  switch (grade) {
    case 'excellent':
    case 'good':
      return 'border-badge-success/20 bg-emerald-400/10 text-badge-success';
    case 'watch':
      return 'border-badge-warning/20 bg-amber-400/10 text-badge-warning';
    case 'risk':
      return 'border-badge-danger/20 bg-red-400/10 text-badge-danger';
    default:
      return 'border-zinc-700 bg-zinc-900/60 text-zinc-300';
  }
}

function strategyLabel(summary: TurnQualitySummary, copy: TurnQualityStripCopy): string {
  const profile = summary.strategy.profile;
  if (profile === 'fast') return copy.strategy.fast;
  if (profile === 'deep') return copy.strategy.deep;
  if (profile === 'vision') return copy.strategy.vision;
  if (profile === 'main') return copy.strategy.main;
  if (summary.strategy.adaptive) return copy.strategy.adaptive;
  return copy.strategy.default;
}

function resolveMemoryOffReason(
  summary: TurnQualitySummary,
  language: Language,
  copy: TurnQualityStripCopy,
): string | undefined {
  if (language !== 'en') return summary.memory.offReason;
  if (!summary.memory.offReason && summary.memory.mode !== 'off') return undefined;
  return summary.memory.policy === 'isolated' || summary.memory.offReason === 'project_memory_isolated'
    ? copy.memoryOffReasons.isolated
    : copy.memoryOffReasons.sessionOff;
}

function resolveScoreReasons(
  summary: TurnQualitySummary,
  item: TurnQualityScoreBreakdown,
  language: Language,
  copy: TurnQualityStripCopy,
  routeReasons: Record<string, string>,
): string[] {
  if (language !== 'en') return item.reasons;
  // Mirrors host buildScoreBreakdown counting rules so English reasons match structured summary.
  const injectedMemoryBlocks = summary.memory.blocks.filter(
    (block) => block.injected && block.blockType !== 'user-directives',
  );
  const visibleMemoryItems = injectedMemoryBlocks.reduce(
    (sum, block) => sum + (block.items?.length || block.count || 0),
    0,
  );
  const warnings = summary.warnings || [];
  const toolsUsed = summary.capabilities?.toolsUsed || [];

  switch (item.dimension) {
    case 'strategy': {
      const reasons: string[] = [];
      if (summary.strategy.profile) {
        reasons.push(interpolate(copy.scoreReasons.strategyProfile, { profile: summary.strategy.profile }));
      }
      if (summary.strategy.decisionReason === 'fallback-availability') {
        reasons.push(copy.scoreReasons.strategyFallback);
      } else if (summary.strategy.decisionReason) {
        reasons.push(interpolate(copy.scoreReasons.strategyRouteReason, {
          reason: routeReasons[summary.strategy.decisionReason] ?? summary.strategy.decisionReason,
        }));
      }
      return reasons.length ? reasons : [copy.scoreReasons.strategyDefault];
    }
    case 'memory': {
      const reasons: string[] = [];
      if (summary.memory.mode === 'off') {
        reasons.push(resolveMemoryOffReason(summary, 'en', copy) ?? copy.scoreReasons.memoryOff);
      } else if (visibleMemoryItems > 0) {
        reasons.push(interpolatePlural(copy.scoreReasons.memoryItems, visibleMemoryItems));
      } else if (injectedMemoryBlocks.length > 0) {
        reasons.push(interpolatePlural(copy.scoreReasons.memoryBlocks, injectedMemoryBlocks.length));
      } else {
        reasons.push(copy.scoreReasons.memoryNone);
      }
      if (summary.memory.suppressedEntryIds?.length) {
        reasons.push(interpolatePlural(copy.scoreReasons.memorySuppressed, summary.memory.suppressedEntryIds.length));
      }
      return reasons;
    }
    case 'tooling':
      return toolsUsed.length > 0
        ? [interpolatePlural(copy.scoreReasons.toolingUsed, toolsUsed.length)]
        : [copy.scoreReasons.toolingNone];
    case 'capability':
      return summary.strategy.fallback
        ? [interpolate(copy.scoreReasons.capabilityFallback, { category: summary.strategy.fallback.category })]
        : [copy.scoreReasons.capabilityNone];
    case 'delivery':
      return warnings.length > 0
        ? [interpolatePlural(copy.scoreReasons.deliveryWarnings, warnings.length)]
        : [copy.scoreReasons.deliveryNone];
    default:
      return item.reasons;
  }
}

function resolveStrategyBannerText(
  summary: TurnQualitySummary,
  language: Language,
  copy: TurnQualityStripCopy,
  routeCopy: Translations['rendererHumanPipe']['routeTrace'],
  providerNames: ProviderDisplayNames,
): string {
  if (language !== 'en') return summary.strategy.reason || strategyLabel(summary, copy);
  const { fallback, decisionReason } = summary.strategy;
  if (fallback) {
    const targetLabel = ({ provider, model }: typeof fallback.from) => {
      const label = resolveProviderIdLabel(provider, providerNames, language);
      return model ? `${label}/${model}` : label;
    };
    const targets = { from: targetLabel(fallback.from), to: targetLabel(fallback.to) };
    if (fallback.category === 'capability') {
      return interpolate(routeCopy.fallbackCapability, { ...targets, capability: routeCopy.fallbackCapabilities.other });
    }
    return interpolate(decisionReason === 'fallback-availability' ? routeCopy.fallbackUnavailable : routeCopy.fallbackSwitch, targets);
  }
  if (decisionReason === 'fallback-availability') return copy.strategyFallbackReason;
  if (summary.strategy.profile === 'fast') return routeCopy.summaries.strategyFast;
  if (summary.strategy.profile === 'main') return routeCopy.summaries.strategyMain;
  if (summary.strategy.profile === 'deep') return routeCopy.summaries.strategyDeep;
  if (summary.strategy.profile === 'vision') return routeCopy.summaries.strategyVision;
  if (summary.strategy.decisionReason && summary.strategy.decisionReason in routeCopy.reasons) {
    return routeCopy.reasons[summary.strategy.decisionReason as keyof typeof routeCopy.reasons];
  }
  return strategyLabel(summary, copy);
}

function blockLabel(blockType: string): string {
  switch (blockType) {
    case 'seed-memory':
      return 'Seed';
    case 'memory_index':
      return 'Index';
    case 'memory_hint':
      return 'Hint';
    case 'recent_conversations':
      return 'Recent';
    case 'failure_journal':
      return 'Failure';
    default:
      return blockType;
  }
}

export const TurnQualityStrip: React.FC<TurnQualityStripProps> = ({ summary, showMemoryChip = true }) => {
  const developerMode = useAppStore((state) => state.developerMode);
  const providerNames = useAppStore((state) => state.providerDisplayNames);
  const agentEntries = useAgentRegistryStore((state) => state.entries);
  const localizeRole = useLocalizeRole();
  // 与 composer 的 AgentChip 共用 agents:list 展示名；历史消息仍保留原始 agentId。
  const labelFor = (agentId?: string, name?: string): string | undefined => {
    const entry = agentEntries.find((candidate) => candidate.id === agentId);
    const raw = entry?.displayName || entry?.name || name || agentId;
    return raw && agentId ? localizeRole(agentId, { name: raw }).name : raw;
  };
  const agentName = labelFor(summary.capabilities?.agentId, summary.capabilities?.agentName);
  const sessionModels = useSessionModels();
  const { t, language } = useI18n();
  const copy = language === 'en' ? turnQualityStripEn : turnQualityStripZh;
  const routeCopy = t.rendererHumanPipe.routeTrace;
  const [expanded, setExpanded] = useState(false);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  const [archivedEntryIds, setArchivedEntryIds] = useState<Set<string>>(() => new Set());
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const currentSession = useSessionStore((state) =>
    state.currentSessionId
      ? state.sessions.find((session) => session.id === state.currentSessionId)
      : null
  );
  const suppressMemoryEntryForSession = useSessionStore((state) => state.suppressMemoryEntryForSession);
  const items = useMemo(() => memoryItems(summary), [summary]);
  const suppressedIds = new Set(currentSession?.suppressedMemoryEntryIds || summary.memory.suppressedEntryIds || []);
  const score = summary.score || { score: 0, max: 100, grade: 'watch' as const, breakdown: [] };
  const hasDetails = summary.memory.blocks.length > 0
    || items.length > 0
    || Boolean(summary.warnings?.length)
    || Boolean(score.breakdown.length);
  const memoryOffReasonText = summary.memory.offReason
    ? resolveMemoryOffReason(summary, language, copy)
    : undefined;

  const handleSuppress = useCallback(async (entryId: string) => {
    if (!currentSessionId) return;
    setBusyEntryId(entryId);
    try {
      await suppressMemoryEntryForSession(currentSessionId, entryId);
      toast.success(copy.suppressSuccess);
    } catch (error) {
      toast.error(interpolate(copy.suppressError, {
        error: error instanceof Error ? error.message : copy.unknownError,
      }));
    } finally {
      setBusyEntryId(null);
    }
  }, [copy, currentSessionId, suppressMemoryEntryForSession]);

  const handleArchive = useCallback(async (entryId: string) => {
    setBusyEntryId(entryId);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.MEMORY, 'memoryEntryUpdate', {
        entryId,
        status: 'archived',
      });
      if (currentSessionId) {
        await suppressMemoryEntryForSession(currentSessionId, entryId);
      }
      setArchivedEntryIds((prev) => new Set(prev).add(entryId));
      toast.success(copy.archiveSuccess);
    } catch (error) {
      toast.error(interpolate(copy.archiveError, {
        error: error instanceof Error ? error.message : copy.unknownError,
      }));
    } finally {
      setBusyEntryId(null);
    }
  }, [copy, currentSessionId, suppressMemoryEntryForSession]);

  // 默认（非开发者模式）：评分/记忆/failure-journal 是引擎自检信息，普通协作者
  // 不需要也看不懂，只留一颗安静的模型名徽标标注"这轮是谁在干活"。
  if (!developerMode) {
    const modelName = summary.strategy.model || summary.strategy.requestedModel;
    // 本轮发生了重路由/fallback（实际模型 ≠ 请求模型）时徽标始终值得显示。
    const rerouted = Boolean(
      summary.strategy.model
      && summary.strategy.requestedModel
      && summary.strategy.model !== summary.strategy.requestedModel,
    );
    // 会话内所有轮共用同一模型时，每轮重复印同一个模型名是纯噪音（2026-07-28 产品
    // 反馈：独占一行浪费空间）；只在模型有分歧（多模型会话）或本轮重路由时显示。
    // sessionModels 为 null（无会话级上下文，如单测/嵌套复用）时保持原行为。
    const showModel = Boolean(modelName)
      && (rerouted || sessionModels === null || sessionModels.size > 1);
    // 手动 /agent 指定（非 default）时透出"本轮由 X 执行"的安静徽标，
    // 恢复自动路由后 agentName 回到 default 徽标自然消失。
    const showAgent = Boolean(agentName && agentName !== 'default');
    // 显式选择降级：用户点名的 agent 没生效（requestedAgentId ≠ 实际 agentId）。
    // 徽标显示 host 实际路由值，降级不再静默——透出安静警示。
    const requestedAgentId = summary.capabilities?.requestedAgentId;
    const degradedAgentId = requestedAgentId && requestedAgentId !== summary.capabilities?.agentId
      ? requestedAgentId
      : null;
    const showMemory = showMemoryChip && hasUsedMemory(summary);
    if (!showModel && !showAgent && !degradedAgentId && !showMemory) return null;
    return (
      <div className="mb-2 flex min-w-0 flex-wrap items-start gap-1">
        {showModel && (
          <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] text-zinc-600">
            {modelName}
          </span>
        )}
        {showAgent && (
          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-500">
            <Bot className="h-3 w-3" />
            {agentName}
          </span>
        )}
        {degradedAgentId && (
          <span
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-badge-warning/80"
            title={`${t.agentCommand.badgeNotAppliedTitlePrefix}${agentName || 'default'}`}
          >
            <Bot className="h-3 w-3" />
            {labelFor(degradedAgentId)}
            {t.agentCommand.badgeNotAppliedSuffix}
          </span>
        )}
        {showMemory && <MemorySourceChip summary={summary} />}
      </div>
    );
  }

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => hasDetails && setExpanded((value) => !value)}
        disabled={!hasDetails}
        className="flex max-w-full items-center gap-1.5 rounded-md border border-border-muted bg-surface-subtle px-2 py-1 text-left text-[11px] text-zinc-400 transition-colors hover:border-border-hover hover:text-zinc-200 disabled:cursor-default disabled:hover:border-border-muted disabled:hover:text-zinc-400"
        aria-expanded={expanded}
        title={expanded ? copy.collapseTitle : copy.expandTitle}
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
        <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${scoreTone(summary)}`}>
          <Gauge className="h-3 w-3" />
          {score.score}/{score.max}
        </span>
        {/* 折叠态只保留语义色评分 chip；记忆/策略/agent/工具数在展开后才显示，
            避免一行 5 个平级彩 chip 把正文挤成配角。 */}
        {expanded && (
          <>
            <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${memoryTone(summary)}`}>
              <Brain className="h-3 w-3" />
              {memoryLabel(summary, copy)}
            </span>
            <span className="inline-flex min-w-0 items-center gap-1 rounded border border-badge-info/15 bg-sky-400/10 px-1.5 py-0.5 text-badge-info">
              <Cpu className="h-3 w-3 shrink-0" />
              <span className="truncate">{strategyLabel(summary, copy)} · {formatModel(summary, language, providerNames)}</span>
            </span>
            {agentName && (
              <span className="inline-flex items-center gap-1 rounded border border-badge-accent/15 bg-fuchsia-400/10 px-1.5 py-0.5 text-badge-accent">
                <Bot className="h-3 w-3" />
                {agentName}
              </span>
            )}
            {summary.capabilities?.toolsUsed?.length ? (
              <span className="inline-flex items-center gap-1 rounded border border-zinc-600/50 bg-zinc-900/40 px-1.5 py-0.5 text-zinc-300">
                <Wrench className="h-3 w-3" />
                {summary.capabilities.toolsUsed.length}
              </span>
            ) : null}
          </>
        )}
      </button>

      {expanded && (
        <div className="mt-1.5 rounded-md border border-border-muted bg-black/15 px-2.5 py-2 text-[11px] text-zinc-400">
          <div className="mb-2 grid gap-1.5 md:grid-cols-2">
            {score.breakdown.map((item) => {
              const reasons = resolveScoreReasons(summary, item, language, copy, routeCopy.reasons);
              return (
                <div key={item.dimension} className="rounded-md border border-border-muted bg-surface-subtle px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-300">{item.dimension}</span>
                    <span className="font-mono text-zinc-500">{item.score}/{item.max}</span>
                  </div>
                  {reasons.length ? (
                    <div className="mt-1 line-clamp-2 text-[10px] text-zinc-600">{reasons.join(' / ')}</div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {(summary.strategy.reason || summary.strategy.complexity || (language === 'en' && summary.strategy.fallback)) && (
            <div className="mb-2 rounded-md border border-badge-info/10 bg-sky-400/[0.04] px-2 py-1.5 text-badge-info/80">
              {resolveStrategyBannerText(summary, language, copy, routeCopy, providerNames)}
              {summary.strategy.complexity ? (
                <span className="ml-2 text-badge-info/50">
                  {summary.strategy.complexity.level} · {summary.strategy.complexity.score}
                </span>
              ) : null}
            </div>
          )}
          {summary.agentScorecard && (
            <div className="mb-2 rounded-md border border-badge-accent/10 bg-fuchsia-400/[0.04] px-2 py-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-300">
                <span>{labelFor(summary.agentScorecard.agentId, summary.agentScorecard.agentName) || 'Main agent'}</span>
                <span className="font-mono text-zinc-500">
                  {summary.agentScorecard.score.score}/{summary.agentScorecard.score.max}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-2 text-[10px] text-zinc-600">
                <span>{formatPackedModel(summary.agentScorecard.model, language, providerNames)}</span>
                <span>memory {summary.agentScorecard.memoryUsed}</span>
                <span>tools {summary.agentScorecard.toolsUsed}</span>
                <span>warnings {summary.agentScorecard.warnings}</span>
              </div>
            </div>
          )}
          {memoryOffReasonText && (
            <div className="mb-2 text-zinc-500">{copy.noMemoryInjectedPrefix}{memoryOffReasonText}</div>
          )}
          {summary.memory.blocks.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {summary.memory.blocks.map((block, index) => (
                <span
                  key={`${block.blockType}-${block.trigger}-${index}`}
                  className={`rounded border px-1.5 py-0.5 ${
                    block.injected
                      ? 'border-badge-success/20 bg-emerald-400/10 text-badge-success'
                      : 'border-zinc-700 bg-zinc-900/60 text-zinc-500'
                  }`}
                  title={`${block.source} / ${block.trigger}`}
                >
                  {blockLabel(block.blockType)} {block.injected ? block.count - (block.items?.filter(isJournalItem).length ?? 0) : 0}
                </span>
              ))}
            </div>
          )}
          {items.length > 0 && (
            <div className="space-y-1.5">
              {items.map((item) => {
                const isSuppressed = suppressedIds.has(item.entryId);
                const isArchived = archivedEntryIds.has(item.entryId);
                const busy = busyEntryId === item.entryId;
                return (
                  <div key={item.entryId} className="rounded-md bg-surface-subtle px-2 py-1.5">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-zinc-200">{unescapeHtmlEntities(item.title)}</div>
                        {item.preview && (
                          <div className="mt-0.5 line-clamp-2 text-zinc-500">{unescapeHtmlEntities(item.preview)}</div>
                        )}
                        {item.scoreReasons?.length ? (
                          <div className="mt-1 text-[10px] text-zinc-600">{unescapeHtmlEntities(item.scoreReasons.join(' / '))}</div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSuppress(item.entryId)}
                        disabled={busy || isSuppressed || isArchived || !currentSessionId}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-default disabled:opacity-40"
                        title={isSuppressed ? copy.suppressed : copy.suppressAction}
                        aria-label={isSuppressed ? copy.suppressed : copy.suppressAction}
                      >
                        <EyeOff className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleArchive(item.entryId)}
                        disabled={busy || isArchived}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-default disabled:opacity-40"
                        title={isArchived ? copy.archived : copy.archiveAction}
                        aria-label={isArchived ? copy.archived : copy.archiveAction}
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {summary.warnings?.length ? (
            <div className="mt-2 space-y-1 text-badge-warning/80">
              {summary.warnings.map((warning) => (
                <div key={warning}>{unescapeHtmlEntities(warning)}</div>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
