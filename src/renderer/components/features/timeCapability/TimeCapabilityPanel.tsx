import { ConnectorSystemSettingsButton } from '../../composites/ConnectorSystemSettingsButton';
import { getConnectorDeniedRecovery } from '../../../utils/connectorDeniedRecovery';
import { Button } from '../../primitives/Button';
import { formatDateTime as formatFullDateTime } from '../../../utils/formatDateTime';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Loader2,
  Play,
  RefreshCw,
  Settings,
  ShieldAlert,
  TimerReset,
  Wrench,
} from 'lucide-react';
import type { CronJobDefinition } from '@shared/contract';
import { cronProjectTrustFailureReason } from '@shared/i18n/cronProjectTrustFailure';
import { classifyCronFailure, stripCronModelHttpStatus } from '@shared/utils/cronFailureClassification';
import {
  IPC_DOMAINS,
  type ConnectorStatusSummary,
  type NativeConnectorInventoryItem,
} from '@shared/ipc';
import { useCronStore } from '../../../stores/cronStore';
import { useAppStore } from '../../../stores/appStore';
import { useI18n } from '../../../hooks/useI18n';
import { defaultLanguage, type Language } from '../../../i18n';
import { interpolatePlural } from '../../../i18n/interpolate';
import { timeCapabilityCopy } from '../../../i18n/timeCapabilityCopy';
import { getBuiltinMcpCatalogPayload } from '@shared/constants/mcpCatalog';
import { localizeMcpCatalog } from '../../../utils/catalogText';
import { getMcpServiceName } from '../../../utils/getRegisteredServiceName';
import ipcService from '../../../services/ipcService';
import { useWorkbenchCapabilityRegistry } from '../../../hooks/useWorkbenchCapabilityRegistry';
import { useCurrentTurnCapabilityScope } from '../../../hooks/useCurrentTurnCapabilityScope';
import { useWorkbenchCapabilityQuickActionRunner } from '../../../hooks/useWorkbenchCapabilityQuickActionRunner';
import {
  buildWorkbenchMcpRegistryItem,
  getWorkbenchCapabilityBlockedState,
  type WorkbenchCapabilityRegistryItem,
} from '../../../utils/workbenchCapabilityRegistry';
import {
  getWorkbenchCapabilityQuickActionFeedback,
  getWorkbenchCapabilityQuickActions,
  type WorkbenchQuickAction,
} from '../../../utils/workbenchQuickActions';
import {
  formatActionSummary,
  formatScheduleSummary,
  getLatestExecutionStatus,
} from '../cron/types';
import { getJobDisplayName } from '../cron/builtinJobDisplay';
import { CronJobEditor } from '../cron/CronJobEditor';
import { FullScreenPage, FullScreenPageHeader } from '../shared/FullScreenPage';
import { formatCronJobDateTime, formatCronScheduleLabelWithZone } from '../../../utils/formatCronJobTime';

type CalendarActionKey = 'retry' | 'probe' | 'repairPermission' | 'openApp';

interface CalendarCapabilityRow {
  key: 'read' | 'create' | 'update';
  label: string;
  ready: boolean;
  detail: string;
}

interface CalendarState {
  inventory: NativeConnectorInventoryItem | null;
  status: ConnectorStatusSummary | null;
}

function formatDateTime(value: string | number | null | undefined, language: Language): string {
  const copy = timeCapabilityCopy[language];
  if (value == null) return copy.notReturned;
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return copy.invalidTime;
  return formatFullDateTime(date, language);
}

function formatNextRun(job: CronJobDefinition, language: Language): string {
  const copy = timeCapabilityCopy[language];
  if (!job.enabled) return copy.notEnabled;
  if (!job.nextRunAt) return copy.noNextRun;
  return formatCronJobDateTime(
    job.nextRunAt,
    job.schedule.type === 'cron' ? job.schedule.timezone : undefined,
    language,
  );
}

function formatCheckedAt(value: number | undefined, language: Language): string {
  return value ? formatDateTime(value, language) : timeCapabilityCopy[language].notChecked;
}

function getToneClasses(tone: 'ready' | 'warning' | 'error' | 'neutral'): string {
  switch (tone) {
    case 'ready':
      return 'border-badge-success/30 bg-emerald-500/10 text-badge-success';
    case 'warning':
      return 'border-badge-warning/30 bg-amber-500/10 text-badge-warning';
    case 'error':
      return 'border-red-500/30 bg-red-500/10 text-badge-danger';
    default:
      return 'border-zinc-700 bg-zinc-900/70 text-zinc-300';
  }
}

export function getCalendarCapabilityRows(
  calendar: CalendarState,
  language: Language = defaultLanguage,
): CalendarCapabilityRow[] {
  const copy = timeCapabilityCopy[language];
  const enabled = Boolean(calendar.inventory?.enabled);
  const ready = Boolean(enabled && calendar.status?.connected && calendar.status.readiness === 'ready');
  const capabilities = new Set(calendar.status?.capabilities || []);

  const readReady = ready && capabilities.has('list_events');
  const createReady = ready && capabilities.has('create_event');
  const updateReady = ready && capabilities.has('update_event');

  return [
    {
      key: 'read',
      label: copy.calendarRows.read,
      ready: readReady,
      detail: readReady ? copy.calendarCellAvailable : copy.calendarCellUnavailable,
    },
    {
      key: 'create',
      label: copy.calendarRows.create,
      ready: createReady,
      detail: createReady ? copy.calendarCellAvailable : copy.calendarCellUnavailable,
    },
    {
      key: 'update',
      label: copy.calendarRows.update,
      ready: updateReady,
      detail: updateReady ? copy.calendarCellAvailable : copy.calendarCellUnavailable,
    },
  ];
}

export function getCalendarRepairActions(calendar: CalendarState): CalendarActionKey[] {
  if (!calendar.inventory?.enabled || !calendar.status) {
    return ['retry', 'openApp'];
  }

  if (calendar.status.readiness === 'ready' && calendar.status.connected) {
    return ['probe'];
  }

  if (calendar.status.readiness === 'failed') {
    return ['repairPermission', 'openApp', 'probe'];
  }

  return ['probe', 'repairPermission', 'openApp'];
}

function getCalendarStatusLabel(
  calendar: CalendarState,
  language: Language,
): { label: string; tone: 'ready' | 'warning' | 'error' | 'neutral' } {
  const statusCopy = timeCapabilityCopy[language].calendarStatus;
  if (!calendar.inventory) {
    return { label: statusCopy.notFound, tone: 'warning' };
  }
  if (!calendar.inventory.enabled) {
    return { label: statusCopy.notEnabled, tone: 'warning' };
  }
  if (!calendar.status) {
    return { label: statusCopy.statusNotReturned, tone: 'warning' };
  }
  if (calendar.status.readiness === 'ready' && calendar.status.connected) {
    return { label: statusCopy.ready, tone: 'ready' };
  }
  if (calendar.status.readiness === 'failed') {
    return { label: statusCopy.permissionError, tone: 'error' };
  }
  if (calendar.status.readiness === 'unavailable') {
    return { label: statusCopy.envUnavailable, tone: 'warning' };
  }
  return { label: statusCopy.pendingCheck, tone: 'warning' };
}

function getCapabilityIssueLabel(capability: WorkbenchCapabilityRegistryItem, language: Language): string {
  const issues = timeCapabilityCopy[language].issues;
  if (capability.kind === 'skill') {
    if (capability.lifecycle.installState === 'missing') return issues.skillMissing;
    if (capability.lifecycle.mountState === 'unmounted') return issues.skillUnmounted;
    if (!capability.selected) return issues.notInCurrentTurn;
    return issues.skillNeedsAttention;
  }

  if (capability.kind === 'mcp') {
    if (capability.lifecycle.connectionState === 'error') return issues.mcpError;
    if (capability.lifecycle.connectionState === 'disconnected') return issues.mcpDisconnected;
    if (!capability.selected) return issues.notInCurrentTurn;
    return issues.mcpNeedsAttention;
  }

  if (capability.lifecycle.connectionState === 'error' || capability.lifecycle.connectionState === 'lazy') {
    return issues.nativePermissionMissing;
  }
  if (capability.lifecycle.connectionState === 'disconnected') {
    return issues.connectorDisconnected;
  }
  if (!capability.selected) {
    return issues.notInCurrentTurn;
  }
  return issues.connectorNeedsAttention;
}

function capabilitySeverity(capability: WorkbenchCapabilityRegistryItem): 'ready' | 'warning' | 'error' | 'neutral' {
  if (capability.health === 'healthy') return 'ready';
  if (capability.health === 'error') return 'error';
  if (capability.blocked || capability.health === 'degraded') return 'warning';
  return 'neutral';
}

function getCapabilityDetail(capability: WorkbenchCapabilityRegistryItem, displayLabel: string): string {
  if (capability.kind !== 'skill' && capability.error) {
    return capability.error;
  }
  return displayLabel;
}

function dedupeCapabilities(items: WorkbenchCapabilityRegistryItem[]): WorkbenchCapabilityRegistryItem[] {
  const seen = new Set<string>();
  const result: WorkbenchCapabilityRegistryItem[] = [];
  for (const item of items) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    result.push(item);
  }
  return result;
}

function buildCapabilityFixItems(args: {
  registryItems: WorkbenchCapabilityRegistryItem[];
  currentTurnBlocked: WorkbenchCapabilityRegistryItem[];
}): WorkbenchCapabilityRegistryItem[] {
  const selectedBlocked = args.registryItems.filter((item) => item.selected && (item.blocked || getWorkbenchCapabilityBlockedState(item)));
  const knownRuntimeIssues = args.registryItems.filter((item) => {
    if (item.selected) return false;
    if (item.kind === 'skill') return false;
    return item.health === 'error' || item.health === 'degraded' || item.lifecycle.connectionState === 'disconnected';
  });

  return dedupeCapabilities([
    ...args.currentTurnBlocked,
    ...selectedBlocked,
    ...knownRuntimeIssues,
  ]).slice(0, 8);
}

const TimeCapabilityPanel: React.FC = () => {
  const {
    jobs,
    stats,
    latestExecutions,
    isEditorOpen,
    editingJobId,
    isLoading,
    error,
    refresh,
    triggerJob,
    openCreateEditor,
    closeEditor,
  } = useCronStore();
  const openSettingsTab = useAppStore((state) => state.openSettingsTab);
  const { t, language } = useI18n();
  const copy = timeCapabilityCopy[language];
  const mcpCatalogServers = useMemo(
    () => localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language).servers,
    [language],
  );
  const capabilityRegistry = useWorkbenchCapabilityRegistry();
  const currentTurnScope = useCurrentTurnCapabilityScope();
  const {
    runningActionKey,
    actionErrors,
    completedActions,
    runQuickAction,
  } = useWorkbenchCapabilityQuickActionRunner();

  const [triggeringJobId, setTriggeringJobId] = useState<string | null>(null);
  const [calendarInventory, setCalendarInventory] = useState<NativeConnectorInventoryItem[]>([]);
  const [calendarStatuses, setCalendarStatuses] = useState<ConnectorStatusSummary[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [calendarBusyAction, setCalendarBusyAction] = useState<CalendarActionKey | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const refreshCalendar = useCallback(async () => {
    setCalendarLoading(true);
    setCalendarError(null);
    try {
      const [inventory, statuses] = await Promise.all([
        ipcService.invokeDomain<NativeConnectorInventoryItem[]>(
          IPC_DOMAINS.CONNECTOR,
          'listNativeInventory',
        ),
        ipcService.invokeDomain<ConnectorStatusSummary[]>(
          IPC_DOMAINS.CONNECTOR,
          'listStatuses',
        ),
      ]);
      setCalendarInventory(Array.isArray(inventory) ? inventory : []);
      setCalendarStatuses(Array.isArray(statuses) ? statuses : []);
    } catch (err) {
      setCalendarError(err instanceof Error ? err.message : String(err));
      setCalendarInventory([]);
      setCalendarStatuses([]);
    } finally {
      setCalendarLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCalendar();
  }, [refreshCalendar]);

  const activeJobs = useMemo(
    () => jobs.filter((job) => job.enabled),
    [jobs],
  );
  const failedJobs = useMemo(
    () => jobs.filter((job) => latestExecutions[job.id]?.status === 'failed'),
    [jobs, latestExecutions],
  );
  const upcomingJobs = useMemo(
    () => [...activeJobs]
      .sort((left, right) => (left.nextRunAt ?? Number.POSITIVE_INFINITY) - (right.nextRunAt ?? Number.POSITIVE_INFINITY))
      .slice(0, 6),
    [activeJobs],
  );
  const editingJob = useMemo(
    () => jobs.find((job) => job.id === editingJobId) || null,
    [editingJobId, jobs],
  );

  const calendarState = useMemo<CalendarState>(() => ({
    inventory: calendarInventory.find((item) => item.id === 'calendar') || null,
    status: calendarStatuses.find((status) => status.id === 'calendar') || null,
  }), [calendarInventory, calendarStatuses]);
  const calendarRecovery = calendarState.inventory?.enabled
    ? getConnectorDeniedRecovery(calendarState.status ?? undefined, t)
    : undefined;
  const calendarStatus = calendarRecovery
    ? { label: t.connectorRecovery.denied, tone: 'error' as const }
    : getCalendarStatusLabel(calendarState, language);
  const calendarCapabilityRows = getCalendarCapabilityRows(calendarState, language);
  const calendarDetailCode = calendarState.status?.detailCode;
  const calendarDetailText = calendarRecovery?.guidance ?? (calendarDetailCode
    ? t.settings.nativeConnectors.grid.detailCode[calendarDetailCode]
        .replaceAll('{name}', t.settings.nativeConnectors.grid.labels.calendar)
    : undefined);
  const calendarRepairActions = getCalendarRepairActions(calendarState);

  const fixItems = useMemo(
    () => buildCapabilityFixItems({
      registryItems: capabilityRegistry.items,
      currentTurnBlocked: currentTurnScope?.blockedCapabilities || [],
    }),
    [capabilityRegistry.items, currentTurnScope],
  );
  const selectedCapabilityCount = capabilityRegistry.items.filter((item) => item.selected).length;
  const scopeSummary = currentTurnScope
    ? copy.scopeCounts(
      currentTurnScope.scope.selected.length,
      currentTurnScope.scope.allowed.length,
      currentTurnScope.scope.blocked.length,
      currentTurnScope.scope.invoked.length,
    )
    : selectedCapabilityCount > 0
      ? interpolatePlural(copy.pendingCapabilities, selectedCapabilityCount)
      : copy.noExplicitScopeCapabilities;

  const handleTriggerJob = useCallback(async (jobId: string) => {
    setTriggeringJobId(jobId);
    try {
      await triggerJob(jobId);
    } finally {
      setTriggeringJobId(null);
    }
  }, [triggerJob]);

  const handleCalendarAction = useCallback(async (action: CalendarActionKey) => {
    setCalendarBusyAction(action);
    setCalendarError(null);
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, action, { connectorId: 'calendar' });
      await refreshCalendar();
    } catch (err) {
      setCalendarError(err instanceof Error ? err.message : String(err));
    } finally {
      setCalendarBusyAction(null);
    }
  }, [refreshCalendar]);

  const renderCronJobRow = (job: CronJobDefinition, options?: { showError?: boolean }) => {
    const latest = latestExecutions[job.id];
    const latestMeta = getLatestExecutionStatus(latest, t.cronCenter, t.cronWakeCadence);
    const isTriggering = triggeringJobId === job.id;
    const displayName = getJobDisplayName(job, language);
    const scheduleSummary = job.schedule.type === 'cron'
      ? formatCronScheduleLabelWithZone(job.schedule.expression, job.schedule.timezone, language)
      : formatScheduleSummary(job, language);
    return (
      <div key={job.id} className="grid gap-3 border-t border-zinc-800 px-4 py-3 md:grid-cols-[minmax(0,1.2fr)_150px_120px_auto] md:items-center">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-zinc-100">{displayName}</div>
          <div className="mt-1 truncate text-xs text-zinc-500">{scheduleSummary} · {formatActionSummary(job, language)}</div>
          {options?.showError && latest?.error && (() => {
            const classified = classifyCronFailure(latest.error);
            const message = classified.kind === 'project_trust'
              ? cronProjectTrustFailureReason(language, classified.trustKind, classified.folderName)
              : stripCronModelHttpStatus(latest.error);
            return <div className="mt-1 line-clamp-2 text-xs text-badge-danger">{message}</div>;
          })()}
        </div>
        <div className="text-xs text-zinc-400">
          <span className="text-zinc-500">{copy.nextLabel}</span>
          <div className="mt-1 text-zinc-200">{formatNextRun(job, language)}</div>
        </div>
        <div>
          <span className={`inline-flex rounded-md px-2 py-1 text-[11px] ${latestMeta.className}`}>
            {latestMeta.label}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleTriggerJob(job.id)}
          disabled={isTriggering}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-badge-info/30 px-2.5 py-1.5 text-xs text-badge-info transition-colors hover:bg-blue-500/10 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isTriggering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          {copy.triggerNow}
        </button>
      </div>
    );
  };

  return (
    <FullScreenPage testId="time-capability-panel" variant="inline">
      <FullScreenPageHeader
        icon={<CalendarDays className="h-4 w-4 text-badge-info" />}
        title={copy.pageTitle}
        description={copy.pageDescription}
      />

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto grid max-w-7xl gap-4 xl:grid-cols-[minmax(0,1.18fr)_minmax(360px,0.82fr)]">
          <section className="min-w-0 border border-zinc-800 bg-zinc-900/40">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
              <div className="flex items-center gap-2">
                <Clock3 className="h-4 w-4 text-badge-warning" />
                <h3 className="text-sm font-semibold text-zinc-100">{copy.timeWorkbenchHeading}</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void refresh()}
                  disabled={isLoading}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  {t.localOps.computerUse.refresh}
                </button>
                <button
                  type="button"
                  onClick={openCreateEditor}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:bg-zinc-800"
                >
                  <TimerReset className="h-3.5 w-3.5" />
                  {copy.newTaskButton}
                </button>
              </div>
            </div>

            <div className="grid divide-y divide-zinc-800 md:grid-cols-4 md:divide-x md:divide-y-0">
              <Metric label={copy.metrics.activeJobs} value={String(stats?.activeJobs ?? activeJobs.length)} />
              <Metric label={copy.metrics.totalJobs} value={String(stats?.totalJobs ?? jobs.length)} />
              <Metric label={copy.metrics.failedJobs} value={String(failedJobs.length)} tone={failedJobs.length > 0 ? 'error' : 'neutral'} />
              <Metric label={copy.metrics.successRate} value={`${(stats?.outcomeSuccessRate ?? stats?.successRate ?? 0).toFixed(0)}%`} />
            </div>

            {error && (
              <div className="border-t border-red-500/20 bg-red-500/10 px-4 py-2 text-sm text-badge-danger">
                {error}
              </div>
            )}

            <div className="border-t border-zinc-800">
              <div className="flex items-center justify-between px-4 py-2">
                <div className="text-xs font-medium text-zinc-300">{copy.nextRunsHeading}</div>
                <div className="text-[11px] text-zinc-500">{interpolatePlural(copy.enabledJobsCount, activeJobs.length)}</div>
              </div>
              {isLoading && jobs.length === 0 ? (
                <div className="flex items-center gap-2 px-4 py-8 text-sm text-zinc-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {copy.loadingJobs}
                </div>
              ) : upcomingJobs.length === 0 ? (
                <div className="border-t border-zinc-800 px-4 py-8 text-sm text-zinc-500">
                  {copy.noActiveJobs}
                </div>
              ) : (
                <div>{upcomingJobs.map((job) => renderCronJobRow(job))}</div>
              )}
            </div>

            <div className="border-t border-zinc-800">
              <div className="px-4 py-2 text-xs font-medium text-zinc-300">{copy.failedJobsHeading}</div>
              {failedJobs.length === 0 ? (
                <div className="border-t border-zinc-800 px-4 py-4 text-sm text-zinc-500">
                  {copy.noFailedJobs}
                </div>
              ) : (
                <div>{failedJobs.map((job) => renderCronJobRow(job, { showError: true }))}</div>
              )}
            </div>

            <div className="border-t border-zinc-800 px-4 py-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CalendarDays className="h-4 w-4 text-badge-info" />
                  <div className="text-sm font-medium text-zinc-100">{copy.calendarHeading}</div>
                </div>
                <span className={`rounded-md border px-2 py-1 text-[11px] ${getToneClasses(calendarStatus.tone)}`}>
                  {calendarStatus.label}
                </span>
              </div>

              {calendarLoading ? (
                <div className="flex items-center gap-2 text-sm text-zinc-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {copy.calendarLoading}
                </div>
              ) : (
                <>
                  <div className="grid gap-2 md:grid-cols-4">
                    <CapabilityStatusCell
                      label={copy.calendarConnectorCell}
                      ready={Boolean(calendarState.inventory?.enabled && calendarState.status)}
                      detail={calendarState.inventory?.enabled ? copy.enabled : copy.notEnabled}
                    />
                    <CapabilityStatusCell
                      label={copy.calendarPermissionCell}
                      ready={calendarState.status?.readiness === 'ready'}
                      detail={calendarDetailText || formatCheckedAt(calendarState.status?.checkedAt, language)}
                    />
                    {calendarCapabilityRows.map((row) => (
                      <CapabilityStatusCell
                        key={row.key}
                        label={row.label}
                        ready={row.ready}
                        detail={row.detail}
                      />
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {calendarRecovery && <ConnectorSystemSettingsButton recovery={calendarRecovery} />}
                    {calendarRepairActions.map((action) => (
                      <button
                        key={action}
                        type="button"
                        onClick={() => void handleCalendarAction(action)}
                        disabled={Boolean(calendarBusyAction)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {calendarBusyAction === action ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
                        {copy.calendarActions[action]}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {calendarError && (
                <div className="mt-3 text-xs text-badge-danger">{calendarError}</div>
              )}
            </div>
          </section>

          <section className="min-w-0 border border-zinc-800 bg-zinc-900/40">
            <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
              <div className="flex items-center gap-2">
                <Wrench className="h-4 w-4 text-badge-warning" />
                <h3 className="text-sm font-semibold text-zinc-100">{copy.capabilityFixHeading}</h3>
              </div>
              <span className={`rounded-md border px-2 py-1 text-[11px] ${getToneClasses(fixItems.length > 0 ? 'warning' : 'ready')}`}>
                {fixItems.length > 0 ? interpolatePlural(copy.fixNeededCount, fixItems.length) : copy.currentlyAvailable}
              </span>
            </div>

            <div className="border-b border-zinc-800 px-4 py-3">
              <div className="text-xs text-zinc-500">{copy.currentTurnScopeHeading}</div>
              <div className="mt-1 text-sm text-zinc-200">{scopeSummary}</div>
              {selectedCapabilityCount === 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openSettingsTab('skills')}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800"
                  >
                    <Settings className="h-3 w-3" />
                    {copy.openSkillsButton}
                  </button>
                  <button
                    type="button"
                    onClick={() => openSettingsTab('mcp')}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800"
                  >
                    <Settings className="h-3 w-3" />
                    {copy.openConnectorsButton}
                  </button>
                </div>
              )}
            </div>

            {fixItems.length === 0 ? (
              <div className="px-4 py-8 text-sm text-zinc-500">
                {copy.noBlockedCapabilities}
              </div>
            ) : (
              <div>
                {fixItems.map((capability) => {
                  const displayLabel = capability.kind === 'mcp' && capability.label === capability.id
                    ? getMcpServiceName(capability.id, mcpCatalogServers, t.settings.mcp.grid)
                    : capability.label;
                  const displayCapability = capability.kind === 'mcp' && displayLabel !== capability.label
                    ? buildWorkbenchMcpRegistryItem({ ...capability, label: displayLabel })
                    : capability;
                  const blockedReason = getWorkbenchCapabilityBlockedState(displayCapability);
                  const actions = getWorkbenchCapabilityQuickActions(displayCapability, {
                    includeUnselected: !capability.selected,
                  });
                  const error = actionErrors[capability.key] || null;
                  const feedback = getWorkbenchCapabilityQuickActionFeedback(
                    displayCapability,
                    completedActions[capability.key],
                  );
                  return (
                    <CapabilityFixRow
                      key={capability.key}
                      capability={capability}
                      displayLabel={displayLabel}
                      issueLabel={getCapabilityIssueLabel(capability, language)}
                      tone={capabilitySeverity(capability)}
                      detail={blockedReason?.detail || getCapabilityDetail(capability, displayLabel)}
                      hint={blockedReason?.hint}
                      actions={actions}
                      runningActionKey={runningActionKey}
                      error={error}
                      feedback={feedback?.message}
                      feedbackTone={feedback?.tone}
                      noDirectFixAction={copy.noDirectFixAction}
                      onQuickAction={runQuickAction}
                    />
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <CronJobEditor
        isOpen={isEditorOpen}
        job={editingJob}
        onClose={closeEditor}
      />
    </FullScreenPage>
  );
};

const Metric: React.FC<{ label: string; value: string; tone?: 'error' | 'neutral' }> = ({ label, value, tone = 'neutral' }) => (
  <div className="px-4 py-3">
    <div className="text-[11px] text-zinc-500">{label}</div>
    <div className={`mt-1 text-xl font-semibold ${tone === 'error' ? 'text-badge-danger' : 'text-zinc-100'}`}>{value}</div>
  </div>
);

const CapabilityStatusCell: React.FC<{ label: string; ready: boolean; detail: string }> = ({ label, ready, detail }) => (
  <div className="border border-zinc-800 bg-zinc-950/40 px-3 py-2">
    <div className="flex items-center gap-1.5 text-xs text-zinc-300">
      {ready ? <CheckCircle2 className="h-3.5 w-3.5 text-badge-success" /> : <ShieldAlert className="h-3.5 w-3.5 text-badge-warning" />}
      {label}
    </div>
    <div className="mt-1 truncate text-[11px] text-zinc-500" title={detail}>{detail}</div>
  </div>
);

const CapabilityFixRow: React.FC<{
  capability: WorkbenchCapabilityRegistryItem;
  displayLabel: string;
  issueLabel: string;
  tone: 'ready' | 'warning' | 'error' | 'neutral';
  detail: string;
  hint?: string;
  actions: WorkbenchQuickAction[];
  runningActionKey: string | null;
  error: string | null;
  feedback?: string;
  feedbackTone?: 'success' | 'info';
  noDirectFixAction: string;
  onQuickAction: (capability: WorkbenchCapabilityRegistryItem, action: WorkbenchQuickAction) => Promise<void>;
}> = ({
  capability,
  displayLabel,
  issueLabel,
  tone,
  detail,
  hint,
  actions,
  runningActionKey,
  error,
  feedback,
  feedbackTone,
  noDirectFixAction,
  onQuickAction,
}) => (
  <div className="border-t border-zinc-800 px-4 py-3">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium text-zinc-100">{displayLabel}</span>
          <span className={`rounded-md border px-1.5 py-0.5 text-[10px] ${getToneClasses(tone)}`}>
            {issueLabel}
          </span>
        </div>
        <div className="mt-1 line-clamp-2 text-xs text-zinc-400">{detail}</div>
        {hint && <div className="mt-1 line-clamp-2 text-[11px] text-zinc-500">{hint}</div>}
      </div>
      {tone === 'error' ? (
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-badge-danger" />
      ) : (
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-badge-warning" />
      )}
    </div>

    {actions.length > 0 ? (
      <div className="mt-3 flex flex-wrap gap-2">
        {actions.map((action) => {
          const actionKey = `${capability.key}:${action.kind}`;
          const loading = runningActionKey === actionKey;
          return (
            <Button
              key={actionKey}
              type="button"
              size="sm"
              variant={action.emphasis === 'primary' ? 'primary' : 'secondary'}
              loading={loading}
              onClick={() => void onQuickAction(capability, action)}
            >
              {action.label}
            </Button>
          );
        })}
      </div>
    ) : (
      <div className="mt-2 text-[11px] text-zinc-500">{noDirectFixAction}</div>
    )}

    {error && <div className="mt-2 text-[11px] text-badge-danger">{error}</div>}
    {!error && feedback && (
      <div className={`mt-2 text-[11px] ${feedbackTone === 'success' ? 'text-badge-success' : 'text-badge-info'}`}>
        {feedback}
      </div>
    )}
  </div>
);

export default TimeCapabilityPanel;
