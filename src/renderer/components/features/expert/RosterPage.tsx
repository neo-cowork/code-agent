import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, Users } from 'lucide-react';
import type { ExpertRosterActivity, ExpertRosterActivityRequest } from '@shared/contract/expertThread';
import type { RoleIdleWakeSummary } from '@shared/contract/roleAssets';
import { IPC_DOMAINS } from '@shared/ipc';
import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';
import { localizeBuiltinRoleCopy } from '@shared/localizeBuiltinRoleCopy';
import { useI18n } from '../../../hooks/useI18n';
import ipcService from '../../../services/ipcService';
import { getRoleWakeFunnel, listRoles } from '../../../services/rolesClient';
import { useAppStore } from '../../../stores/appStore';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { useRoleLabelsStore, useRoleName } from '../../../stores/roleLabelsStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useTaskStore } from '../../../stores/taskStore';
import { goToExpertThread } from '../../../utils/inviteExpert';
import { createLogger } from '../../../utils/logger';
import { Badge } from '../../primitives/Badge';
import { Button } from '../../primitives/Button';
import { Input } from '../../primitives/Input';
import { FullScreenPage, FullScreenPageHeader } from '../shared/FullScreenPage';
import { NeoBrandMark } from '../sidebar/NeoBrandMark';
import { listComposerDraftSessionIds, subscribeComposerDraftChanges } from '../chat/ChatInput/composerDraftStore';
import { groupRolesByCategory } from './roleCategoryGroups';
import { formatRoleHistoryLine } from './roleHistoryPresentation';
import { RosterExpertRow } from './RosterExpertRow';
import {
  buildExpertRosterSummaries,
  collectLiveWaitingSessionIds,
  loadFoldedRosterGroups,
  rosterActivityRefreshKey,
  saveFoldedRosterGroups,
} from './rosterActivityModel';

const logger = createLogger('RosterPage');
const rowClass = 'flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-zinc-800/70 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500';
const nameClass = 'block truncate text-sm font-medium text-zinc-200';
const detailClass = 'block truncate text-xs text-zinc-400';
const withToggled = (ids: ReadonlySet<string>, id: string) => {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
};
const groupHeaderClass = 'mt-3 mb-1 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs font-medium text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500';

export function RosterPage({ onNewChat }: { onNewChat: () => void }) {
  const { t, language } = useI18n();
  const text = t.sidebar.roster;
  const roles = useRoleLabelsStore((state) => state.roles);
  const roleName = useRoleName(language);
  const [query, setQuery] = useState('');
  const [idleWakes, setIdleWakes] = useState<Map<string, RoleIdleWakeSummary>>(new Map());

  const [hostActivity, setHostActivity] = useState<ExpertRosterActivity | null>(null);
  const [activityError, setActivityError] = useState(false);
  const [retryToken, bumpRetry] = useReducer((n: number) => n + 1, 0);
  const [draftRevision, refreshDrafts] = useReducer((n: number) => n + 1, 0);
  const [expandedRoles, setExpandedRoles] = useState<ReadonlySet<string>>(new Set());
  const [showAllRoles, setShowAllRoles] = useState<ReadonlySet<string>>(new Set());
  const [foldedGroups, setFoldedGroups] = useState<Record<string, boolean>>(() => loadFoldedRosterGroups());

  const sessions = useSessionStore((state) => state.sessions);
  const runningSessionIds = useSessionStore((state) => state.runningSessionIds);
  const pendingUserQuestionsBySessionId = useSessionStore((state) => state.pendingUserQuestionsBySessionId);
  const sessionStates = useTaskStore((state) => state.sessionStates);
  const backgroundTasks = useBackgroundTaskStore((state) => state.tasks);
  const pendingPermissionRequest = useAppStore((state) => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore((state) => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore((state) => state.queuedPermissionRequests);

  useEffect(() => subscribeComposerDraftChanges(refreshDrafts), []);

  useEffect(() => {
    // App normally warms this store. Mine also refreshes it after edits and restores.
    if (roles === null) void listRoles().catch((error) => logger.warn('Failed to load roster', { error: String(error) }));
  }, [roles]);

  useEffect(() => {
    if (!roles) return;
    let cancelled = false;
    void Promise.all(roles.map(async ({ roleId }) => {
      const funnel = await getRoleWakeFunnel(roleId).catch((error) => {
        logger.warn('Failed to load idle wakes', { roleId, error: String(error) });
        return undefined;
      });
      return [roleId, funnel?.idleWakes] as const;
    })).then((summaries) => {
      if (cancelled) return;
      const next = new Map<string, RoleIdleWakeSummary>();
      for (const [roleId, summary] of summaries) {
        if (summary) next.set(roleId, summary);
      }
      setIdleWakes(next);
    });
    return () => { cancelled = true; };
  }, [roles]);

  // Track sessions whose live waiting state just cleared in the store so counts
  // drop synchronously without requiring a remount or waiting for host round-trip.
  const prevLiveWaitingRef = useRef<Set<string>>(new Set());
  const answeredLocallyRef = useRef<Set<string>>(new Set());

  const liveWaitingIds = useMemo(
    () => collectLiveWaitingSessionIds({
      sessions,
      runningSessionIds,
      sessionStates,
      permissionState: {
        pendingPermissionRequest,
        pendingPermissionSessionId,
        queuedPermissionRequests,
      },
      backgroundTasks,
      pendingUserQuestionsBySessionId,
    }),
    [
      backgroundTasks,
      pendingPermissionRequest,
      pendingPermissionSessionId,
      pendingUserQuestionsBySessionId,
      queuedPermissionRequests,
      runningSessionIds,
      sessionStates,
      sessions,
    ],
  );

  for (const sid of prevLiveWaitingRef.current) {
    if (!liveWaitingIds.has(sid)) {
      answeredLocallyRef.current.add(sid);
    }
  }
  for (const sid of liveWaitingIds) {
    answeredLocallyRef.current.delete(sid);
  }
  prevLiveWaitingRef.current = liveWaitingIds;

  const refreshKey = useMemo(
    () => rosterActivityRefreshKey({ sessionStates, backgroundTasks }),
    [sessionStates, backgroundTasks],
  );
  // draftRevision re-reads localStorage; the joined ids only change when a draft appears or goes away.
  const draftSessionKey = useMemo(() => listComposerDraftSessionIds().join('\n'), [draftRevision]);

  useEffect(() => {
    let active = true;
    void ipcService.invokeDomain<ExpertRosterActivity | null>(IPC_DOMAINS.SESSION, 'expertRosterActivity', {
      draftSessionIds: draftSessionKey ? draftSessionKey.split('\n') : [],
    } satisfies ExpertRosterActivityRequest)
      .then((result) => {
        if (!active) return;
        answeredLocallyRef.current.clear();
        setHostActivity(result && typeof result === 'object' ? result : {});
        setActivityError(false);
      })
      .catch((error) => {
        if (!active) return;
        logger.warn('Failed to load roster activity', { error: String(error) });
        setHostActivity(null);
        setActivityError(true);
      });
    return () => { active = false; };
  }, [
    retryToken,
    refreshKey,
    draftSessionKey,
    sessions,
    runningSessionIds,
    pendingPermissionRequest,
    pendingPermissionSessionId,
    queuedPermissionRequests,
    pendingUserQuestionsBySessionId,
  ]);

  const summaries = useMemo(
    () => buildExpertRosterSummaries(
      activityError ? null : hostActivity,
      {
        sessions,
        runningSessionIds,
        sessionStates,
        permissionState: {
          pendingPermissionRequest,
          pendingPermissionSessionId,
          queuedPermissionRequests,
        },
        backgroundTasks,
        pendingUserQuestionsBySessionId,
        answeredLocallyIds: answeredLocallyRef.current,
      },
      liveWaitingIds,
    ),
    // draftRevision triggers recomputation when localStorage drafts change.
    [
      activityError,
      backgroundTasks,
      draftRevision,
      hostActivity,
      liveWaitingIds,
      pendingPermissionRequest,
      pendingPermissionSessionId,
      pendingUserQuestionsBySessionId,
      queuedPermissionRequests,
      runningSessionIds,
      sessionStates,
      sessions,
    ],
  );

  const handleOpenChat = useCallback((sessionId: string) => {
    const app = useAppStore.getState();
    app.setShowSettings(false);
    app.setShowCapabilityHub(false);
    void useSessionStore.getState().switchSession(sessionId);
  }, []);

  const handleToggleGroup = useCallback((groupKey: string) => {
    setFoldedGroups((prev) => {
      const next = { ...prev, [groupKey]: !prev[groupKey] };
      if (!next[groupKey]) delete next[groupKey];
      saveFoldedRosterGroups(next);
      return next;
    });
  }, []);

  const searchable = (roles?.length ?? 0) > 5;
  const filter = searchable ? query.trim().toLowerCase() : '';
  const matches = (name: string) => name.toLowerCase().includes(filter);
  const showLead = matches(text.neo);
  const visible = (roles ?? []).filter(({ roleId }) => matches(roleId) || matches(roleName(roleId)));
  const { historyDecision, historyWake } = t.expert.roleDetail;
  const categoryLabels = useMemo(
    () => ({
      categories: t.settings.roles.categories,
      uncategorized: t.settings.roles.uncategorizedCategory,
    }),
    [t.settings.roles.categories, t.settings.roles.uncategorizedCategory],
  );
  const groups = useMemo(() => groupRolesByCategory(visible, categoryLabels), [visible, categoryLabels]);
  const showGroupHeaders = groups.length >= 2;

  const renderRole = (role: (typeof visible)[number]) => {
    const { roleId, lastWork, profession, description } = role;
    const name = roleName(roleId);
    const line = lastWork?.trim()
      ? formatRoleHistoryLine(lastWork, historyDecision, historyWake)
      : localizeBuiltinRole(roleId, { name, profession }, language).profession?.trim()
        || localizeBuiltinRoleCopy(roleId, { description }, language).description;
    return (
      <RosterExpertRow
        key={roleId}
        role={role}
        name={name}
        line={line}
        language={language}
        quickLabel={t.expertHome.quick}
        copy={text}
        summary={summaries.get(roleId)}
        idleWakes={idleWakes.get(roleId)}
        hideWaitingCount={activityError}
        expanded={expandedRoles.has(roleId)}
        showAll={showAllRoles.has(roleId)}
        onOpenHome={() => void goToExpertThread(roleId, { title: name })}
        onToggleExpand={() => setExpandedRoles((prev) => withToggled(prev, roleId))}
        onShowAll={() => setShowAllRoles((prev) => new Set(prev).add(roleId))}
        onOpenChat={handleOpenChat}
      />
    );
  };

  return (
    <FullScreenPage variant="inline" testId="roster-page" aria-label={text.title}>
      <FullScreenPageHeader title={text.title} icon={<Users className="h-5 w-5" />} />
      {searchable && (
        <div className="mx-6 mb-3 max-w-md">
          <Input type="search" fullWidth leftIcon={<Search />} aria-label={text.search}
            placeholder={text.search} value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
      )}
      {activityError && (
        <div
          role="alert"
          data-testid="roster-activity-error"
          className="mx-6 mb-3 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-xs text-zinc-300"
        >
          <span>{text.loadFailed}</span>
          <Button variant="ghost" size="sm" data-testid="roster-activity-retry" onClick={bumpRetry}>
            {text.retry}
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        {showLead && (
          <button /* ds-allow:button: two-line sidebar navigation row with brand mark */
            type="button" className={rowClass} data-testid="roster-page-lead" onClick={onNewChat}>
            <NeoBrandMark size={36} showWordmark={false} />
            <span className="min-w-0">
              <span className={nameClass}>{text.neo}</span>
              <span className={detailClass}>{text.lead}</span>
            </span>
          </button>
        )}
        {showGroupHeaders
          ? groups.map((group) => {
            const isFolded = !filter && Boolean(foldedGroups[group.key]);
            const groupWaitingTotal = activityError
              ? 0
              : group.entries.reduce((sum, entry) => sum + (summaries.get(entry.roleId)?.waitingCount ?? 0), 0);
            return (
              <section key={group.key} data-testid={`roster-group-${group.key}`}>
                <button /* ds-allow:button: collapsible roster category group header */
                  type="button"
                  className={groupHeaderClass}
                  data-testid={`roster-group-toggle-${group.key}`}
                  aria-expanded={!isFolded}
                  onClick={() => handleToggleGroup(group.key)}
                >
                  {isFolded
                    ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />}
                  <span className="truncate">{group.label}</span>
                  {groupWaitingTotal > 0 && (
                    <Badge
                      data-testid={`roster-group-waiting-${group.key}`}
                      className="border-amber-500/30 bg-amber-500/15 text-[11px] font-medium text-badge-warning"
                    >
                      {text.waitingCount.replace('{count}', String(groupWaitingTotal))}
                    </Badge>
                  )}
                </button>
                {!isFolded && group.entries.map(renderRole)}
              </section>
            );
          })
          : visible.map(renderRole)}
        {!showLead && !visible.length && <p role="status" className="px-1.5 py-3 text-xs text-zinc-400">{text.empty}</p>}
      </div>
    </FullScreenPage>
  );
}
