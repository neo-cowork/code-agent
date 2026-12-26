// ============================================================================
// SidePanelFourQuestions - Four-question side-panel overview
// Answers four core user questions at a glance:
//   1. Environment: where work is happening (machine + bound folder)
//   2. Context: how much capacity remains (color usage bar + breakdown)
//   3. Connectors: which external services are available (plain names + Local Ops)
//   4. Background tasks: what is running in the background and how to stop it
// ============================================================================

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  CircleStop,
  Clock3,
  FolderOpen,
  Gauge,
  Loader2,
  Monitor,
  MonitorSmartphone,
  Plug,
  Shrink,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { useAppStore } from '../../stores/appStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useCronStore } from '../../stores/cronStore';
import { useContextCompactionStore } from '../../stores/contextCompactionStore';
import { useI18n } from '../../hooks/useI18n';
import { useConnectorStatuses } from '../../hooks/useConnectorStatuses';
import { useMcpServerStates } from '../../hooks/useMcpServerStates';
import { useContextHealthActions } from '../../hooks/useContextHealthActions';
import { isTauriMode } from '../../utils/platform';
import { formatPathForDisplay } from '../../utils/formatPathForDisplay';
import { connectorDisplayName } from '../../utils/connectorDisplayName';
import { mcpServerDisplayName } from '../../utils/mcpServerLabel';
import { getDisplaySessionTitle } from '../../utils/sessionPresentation';
import { formatNextRun } from '../../utils/formatNextRun';
import {
  bucketSharePercent,
  clampUsagePercent,
  formatContextTokenNumber,
  formatContextTokens,
  formatContextUsagePercent,
  isContextWindowKnown,
} from '../../utils/contextUsageFormat';
import { interpolate, interpolatePlural } from '../../i18n/interpolate';
import { buildContextBuckets } from '../features/chat/contextBuckets';
import { getJobDisplayName, isBuiltinMaintenanceJob } from '../features/cron/builtinJobDisplay';
import { Badge, Button, IconButton } from '../primitives';

function formatElapsedDuration(
  startedAt: number,
  now: number,
  labels: { seconds: string; minutes: string; hours: string },
): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return labels.seconds.replace('{n}', String(seconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return labels.minutes.replace('{n}', String(minutes));
  return labels.hours
    .replace('{n}', String(Math.floor(minutes / 60)))
    .replace('{m}', String(minutes % 60));
}

function usageBarToneClass(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 70) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function SectionHeading({
  icon,
  title,
  subtitle,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0 text-zinc-400" aria-hidden="true">{icon}</span>
        <h3 className="truncate text-xs font-semibold text-zinc-200">{title}</h3>
        <span className="truncate text-[11px] text-zinc-500">{subtitle}</span>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export const SidePanelFourQuestions: React.FC = () => {
  const { t, language } = useI18n();
  const sp = t.workbenchTabs.sidePanelFourQuestions;
  const ch = t.taskStatusPanels.contextHealth;
  const bp = t.backgroundPanel;

  const workingDirectory = useAppStore((s) => s.workingDirectory);
  const contextHealth = useAppStore((s) => s.contextHealth);
  const openCapabilityHub = useAppStore((s) => s.openCapabilityHub);
  const openLocalOpsPanel = useAppStore((s) => s.openLocalOpsPanel);
  const setShowCronCenter = useAppStore((s) => s.setShowCronCenter);

  const { handleCompact, isCompacting } = useContextHealthActions();
  const compactResult = useContextCompactionStore((s) => s.result);
  const compactError = useContextCompactionStore((s) => s.error);

  const connectorStatuses = useConnectorStatuses();
  const mcpServerStates = useMcpServerStates();

  const backgroundSessions = useSessionStore((s) => s.backgroundSessions);
  const liveSessions = useSessionStore((s) => s.sessions);
  const moveToForeground = useSessionStore((s) => s.moveToForeground);
  const stopBackgroundSession = useSessionStore((s) => s.stopBackgroundSession);
  const dismissBackgroundSession = useSessionStore((s) => s.dismissBackgroundSession);

  const cronJobs = useCronStore((s) => s.jobs);
  const latestExecutions = useCronStore((s) => s.latestExecutions);
  const updateCronJob = useCronStore((s) => s.updateJob);
  const refreshCron = useCronStore((s) => s.refresh);

  useEffect(() => {
    if (cronJobs.length === 0) {
      void refreshCron();
    }
  }, [cronJobs.length, refreshCron]);

  const hasRunningBackground = backgroundSessions.some((item) => item.status === 'running');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasRunningBackground) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRunningBackground]);

  // Q1: Environment
  const machineLabel = isTauriMode() ? sp.machineDesktop : sp.machineWeb;
  const displayFolder = workingDirectory ? formatPathForDisplay(workingDirectory) : null;

  // Q2: Context
  const hasContextData = Boolean(contextHealth && contextHealth.maxTokens > 0);
  const windowKnown = isContextWindowKnown(contextHealth);
  const usagePercent = contextHealth?.usagePercent ?? 0;
  const displayPercent = windowKnown ? clampUsagePercent(usagePercent) : 0;
  const displayRemaining = Math.max(0, 100 - displayPercent);
  const canCompact = hasContextData && usagePercent >= 70;
  const buckets = useMemo(
    () => (contextHealth ? buildContextBuckets(contextHealth, ch) : []),
    [contextHealth, ch],
  );
  const bucketTotal = useMemo(
    () => buckets.reduce((sum, bucket) => sum + bucket.tokens, 0),
    [buckets],
  );

  // Q3: Connectors (plain localized service names only)
  const connectedServices = useMemo(() => {
    const seen = new Set<string>();
    const items: Array<{ id: string; name: string }> = [];
    const computerUseLabel = t.receiptPresentation.humanToolLabels.tools.computerUse;

    for (const connector of connectorStatuses) {
      if (!connector.connected) continue;
      const name = connectorDisplayName(connector.id, language, connectorStatuses).trim();
      if (!name) continue;
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ id: `connector:${connector.id}`, name });
    }

    for (const server of mcpServerStates) {
      if (server.status !== 'connected') continue;
      const name = mcpServerDisplayName(server.config.name, computerUseLabel).trim();
      if (!name) continue;
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ id: `mcp:${server.config.name}`, name });
    }

    return items;
  }, [connectorStatuses, mcpServerStates, language, t.receiptPresentation.humanToolLabels.tools.computerUse]);

  // Q4: Background & scheduled tasks
  const activeScheduledJobs = useMemo(
    () => cronJobs.filter((job) => job.enabled && !isBuiltinMaintenanceJob(job)),
    [cronJobs],
  );
  const hasAnyBackgroundItems = backgroundSessions.length > 0 || activeScheduledJobs.length > 0;

  const titleOfBackground = (session: BackgroundSessionInfo): string =>
    getDisplaySessionTitle(
      liveSessions.find((item) => item.id === session.sessionId)?.title || session.title,
      language,
    );

  const durationLabels = {
    seconds: bp.durationSeconds,
    minutes: bp.durationMinutes,
    hours: bp.durationHours,
  };

  return (
    <div
      data-testid="sidepanel-four-questions"
      aria-label={sp.regionLabel}
      className="space-y-4 overflow-x-hidden"
    >
      {/* 1. Environment: Where is work happening? */}
      <section
        data-testid="sidepanel-section-environment"
        aria-label={sp.environmentTitle}
        className="rounded-xl border border-zinc-800/90 bg-zinc-950/40 p-3"
      >
        <SectionHeading
          icon={<Monitor className="h-3.5 w-3.5" />}
          title={sp.environmentTitle}
          subtitle={sp.environmentQuestion}
        />
        <div className="space-y-1.5 text-xs">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="truncate font-medium text-zinc-200" data-testid="sidepanel-env-machine">
              {machineLabel}
            </span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-zinc-400">
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
            <span
              className="min-w-0 flex-1 truncate"
              title={displayFolder ?? sp.noFolderBound}
              data-testid="sidepanel-env-folder"
            >
              {displayFolder ?? sp.noFolderBound}
            </span>
          </div>
        </div>
      </section>

      {/* 2. Context: How much capacity remains? */}
      <section
        data-testid="sidepanel-section-context"
        aria-label={sp.contextTitle}
        className="rounded-xl border border-zinc-800/90 bg-zinc-950/40 p-3"
      >
        <SectionHeading
          icon={<Gauge className="h-3.5 w-3.5" />}
          title={sp.contextTitle}
          subtitle={sp.contextQuestion}
        />
        {hasContextData && contextHealth ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 tabular-nums">
              <span className="min-w-0 text-xs font-medium text-zinc-100" data-testid="sidepanel-context-summary">
                {windowKnown
                  ? interpolate(ch.usageSummary, {
                    percent: formatContextUsagePercent(displayPercent),
                    remaining: formatContextUsagePercent(displayRemaining),
                  })
                  : interpolate(ch.windowUnknownSummary, {
                    used: formatContextTokenNumber(contextHealth.currentTokens),
                  })}
              </span>
              <span className="shrink-0 text-[11px] text-zinc-400">
                {windowKnown
                  ? interpolate(ch.tokensFraction, {
                    used: formatContextTokenNumber(contextHealth.currentTokens),
                    max: formatContextTokenNumber(contextHealth.maxTokens),
                  })
                  : interpolate(ch.windowUnknownSubline, {
                    max: formatContextTokenNumber(contextHealth.maxTokens),
                  })}
              </span>
            </div>

            <div
              className="flex h-2 w-full overflow-hidden rounded-full bg-zinc-800"
              data-testid="sidepanel-context-bar"
            >
              {buckets.length > 0 && bucketTotal > 0 ? (
                <div
                  className="flex h-full overflow-hidden rounded-full transition-all duration-300"
                  style={{ width: `${windowKnown ? displayPercent : 100}%` }}
                >
                  {buckets.map((bucket) => {
                    const share = bucketSharePercent(bucket.tokens, bucketTotal);
                    return (
                      <div
                        key={bucket.key}
                        className="h-full"
                        data-bucket-key={bucket.key}
                        style={{ width: `${share}%`, background: bucket.color }}
                        title={interpolate(ch.sourceBucketTitle, {
                          name: bucket.name,
                          tokens: formatContextTokens(bucket.tokens, ch.tokenUnit),
                          percent: share.toFixed(1),
                        })}
                      />
                    );
                  })}
                </div>
              ) : (
                <div
                  className={`h-full rounded-full transition-all duration-300 ${usageBarToneClass(displayPercent)}`}
                  style={{ width: `${displayPercent}%` }}
                />
              )}
            </div>

            {buckets.length > 0 && bucketTotal > 0 ? (
              <div className="space-y-1 pt-0.5" data-testid="sidepanel-context-breakdown">
                {buckets.map((bucket) => {
                  const share = bucketSharePercent(bucket.tokens, bucketTotal);
                  return (
                    <div
                      key={bucket.key}
                      className="flex min-w-0 items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 text-zinc-300">
                        <span
                          className="h-2 w-2 shrink-0 rounded-sm"
                          style={{ background: bucket.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate">{bucket.name}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-zinc-400">
                        {formatContextTokens(bucket.tokens, ch.tokenUnit)} · {share.toFixed(1)}%
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {(canCompact || compactResult || compactError) ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2">
                <div className="min-w-0 text-[11px]">
                  {compactResult ? (
                    <span className="text-badge-success">
                      {compactResult.totalSavedTokens > 0
                        ? interpolate(ch.freedTokens, { tokens: formatContextTokenNumber(compactResult.totalSavedTokens) })
                        : interpolatePlural(ch.compactedCount, compactResult.compressionCount)}
                    </span>
                  ) : null}
                  {compactError ? <span className="text-badge-danger">{compactError}</span> : null}
                </div>
                {canCompact ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleCompact}
                    disabled={isCompacting}
                    leftIcon={isCompacting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Shrink className="h-3.5 w-3.5" />}
                    data-testid="sidepanel-context-compact"
                  >
                    {isCompacting ? ch.compacting : ch.compactNow}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="text-xs text-zinc-500" data-testid="sidepanel-context-empty">
            {ch.waitingFirstTurn}
          </div>
        )}
      </section>

      {/* 3. Connectors: Which external services are available? */}
      <section
        data-testid="sidepanel-section-connectors"
        aria-label={sp.connectorsTitle}
        className="rounded-xl border border-zinc-800/90 bg-zinc-950/40 p-3"
      >
        <SectionHeading
          icon={<Plug className="h-3.5 w-3.5" />}
          title={sp.connectorsTitle}
          subtitle={sp.connectorsQuestion}
          action={(
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="!px-2 !py-0.5 text-[11px]"
              onClick={() => openCapabilityHub('connectors')}
              data-testid="sidepanel-connectors-manage"
            >
              {sp.manageConnectors}
            </Button>
          )}
        />
        {connectedServices.length > 0 ? (
          <div className="mb-2.5 flex flex-wrap gap-1.5" data-testid="sidepanel-connectors-list">
            {connectedServices.map((service) => (
              <Badge
                key={service.id}
                className="max-w-full gap-1.5 border-zinc-700/80 bg-zinc-900 text-zinc-200"
                data-testid="sidepanel-connector-chip"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-mark-success" aria-hidden="true" />
                <span className="truncate">{service.name}</span>
              </Badge>
            ))}
          </div>
        ) : (
          <div className="mb-2.5 text-xs text-zinc-500" data-testid="sidepanel-connectors-empty">
            {sp.connectorsEmpty}
          </div>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          fullWidth
          className="justify-start"
          leftIcon={<MonitorSmartphone className="h-3.5 w-3.5" />}
          title={sp.localOperationsHint}
          onClick={() => openLocalOpsPanel('desktop')}
          data-testid="sidepanel-local-ops-entry"
        >
          <span className="truncate">{sp.localOperationsEntry}</span>
        </Button>
      </section>

      {/* 4. Background tasks: What is running in the background and how to stop it? */}
      <section
        data-testid="sidepanel-section-background"
        aria-label={sp.backgroundTitle}
        className="rounded-xl border border-zinc-800/90 bg-zinc-950/40 p-3"
      >
        <SectionHeading
          icon={<Activity className="h-3.5 w-3.5" />}
          title={sp.backgroundTitle}
          subtitle={sp.backgroundQuestion}
          action={(
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="!px-2 !py-0.5 text-[11px]"
              onClick={() => setShowCronCenter(true)}
              data-testid="sidepanel-background-manage"
            >
              {sp.manageAutomation}
            </Button>
          )}
        />
        {hasAnyBackgroundItems ? (
          <div className="space-y-2" data-testid="sidepanel-background-list">
            {backgroundSessions.map((session) => {
              const title = titleOfBackground(session);
              const isRunning = session.status === 'running';
              const statusIcon = isRunning ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-badge-info" />
              ) : session.status === 'completed' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-badge-success" />
              ) : session.completionMessage === 'USER_CANCELLED' ? (
                <CircleStop className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              ) : (
                <XCircle className="h-3.5 w-3.5 shrink-0 text-badge-danger" />
              );
              const subline = isRunning
                ? formatElapsedDuration(session.startedAt, now, durationLabels)
                : session.status === 'completed'
                  ? t.outcomeWords.completed.timeline.label
                  : session.completionMessage === 'USER_CANCELLED'
                    ? bp.stoppedLine
                    : t.outcomeWords['failed-unknown'].timeline.label;

              return (
                <div
                  key={`${session.sessionId}-${session.startedAt}`}
                  data-testid="sidepanel-bg-session-item"
                  data-status={session.status}
                  className="flex min-w-0 items-center gap-2 rounded-lg bg-zinc-900/90 px-2.5 py-2"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-w-0 flex-1 !justify-start !px-0 !py-0 text-left"
                    aria-label={bp.foregroundAria.replace('{title}', title)}
                    onClick={() => moveToForeground(session.sessionId)}
                    data-testid="sidepanel-bg-session-open"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      {statusIcon}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-zinc-200">{title}</div>
                        <div className="truncate text-[11px] text-zinc-400">{subline}</div>
                        {isRunning && session.progress !== undefined ? (
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                            <div
                              className="h-full bg-blue-500 transition-all duration-300"
                              style={{ width: `${Math.min(100, Math.max(0, session.progress))}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </Button>
                  {isRunning ? (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      className="shrink-0 !px-2 !py-1 text-[11px]"
                      leftIcon={<Square className="h-3 w-3 fill-current" />}
                      aria-label={bp.stopAria.replace('{title}', title)}
                      onClick={() => void stopBackgroundSession(session.sessionId, session.backgroundedAt)}
                      data-testid="sidepanel-bg-session-stop"
                    >
                      {sp.stopButton}
                    </Button>
                  ) : (
                    <IconButton
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      aria-label={bp.clearAria.replace('{title}', title)}
                      variant="ghost"
                      size="sm"
                      onClick={() => void dismissBackgroundSession(session.sessionId)}
                      data-testid="sidepanel-bg-session-clear"
                    />
                  )}
                </div>
              );
            })}

            {activeScheduledJobs.map((job) => {
              const title = getJobDisplayName(job, language);
              const jobStatus = latestExecutions?.[job.id]?.status ?? 'idle';
              const isJobRunning = jobStatus === 'running';
              const timeZone = job.schedule.type === 'cron' ? job.schedule.timezone : undefined;
              const subline = isJobRunning
                ? sp.scheduledRunning
                : job.nextRunAt != null
                  ? sp.scheduledNextRun.replace(
                    '{time}',
                    formatNextRun(job.nextRunAt, language === 'zh' ? 'zh-CN' : 'en-US', timeZone),
                  )
                  : sp.scheduledEnabled;

              return (
                <div
                  key={job.id}
                  data-testid="sidepanel-scheduled-job-item"
                  data-status={jobStatus}
                  className="flex min-w-0 items-center gap-2 rounded-lg bg-zinc-900/90 px-2.5 py-2"
                >
                  <Clock3 className={`h-3.5 w-3.5 shrink-0 ${isJobRunning ? 'text-badge-success' : 'text-zinc-400'}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-zinc-200">{title}</div>
                    <div className="truncate text-[11px] text-zinc-400" data-testid="sidepanel-scheduled-job-next">
                      {subline}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="shrink-0 !px-2 !py-1 text-[11px]"
                    aria-label={sp.pauseScheduleAria.replace('{title}', title)}
                    onClick={() => void updateCronJob(job.id, { enabled: false })}
                    data-testid="sidepanel-scheduled-job-stop"
                  >
                    {sp.pauseScheduleButton}
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-xs text-zinc-500" data-testid="sidepanel-background-empty">
            {sp.backgroundEmpty}
          </div>
        )}
      </section>
    </div>
  );
};
