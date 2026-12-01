import { useEffect, useLayoutEffect } from 'react';
import type { SwarmEvent, SwarmLaunchRequest } from '@shared/contract/swarm';
import { sessionAutomationClient } from '../services/sessionAutomationClient';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSwarmStore } from '../stores/swarmStore';
import { createLogger } from '../utils/logger';
import { shouldActivateSwarmScopeFromRoot } from '../utils/swarmEventRouting';

const logger = createLogger('SessionLaunchApprovals');

function replayLaunchApproval(request: SwarmLaunchRequest): void {
  const { sessionId, runId, treeId, parentNativeRunId, requestedAt } = request;
  const scope = { sessionId, runId, treeId, parentNativeRunId };
  const state = useSwarmStore.getState();
  const snapshot = Object.values(state.runSnapshots)
    .find((run) => run.sessionId === sessionId && run.runId === runId && run.treeId === treeId);
  const existing = snapshot?.launchRequests.find((item) => item.id === request.id);

  // A live event can arrive while the read is in flight. Keep a fresher attempt
  // and allow a stored terminal decision to settle an already-visible request.
  if (existing && existing.requestedAt > requestedAt) return;
  if (existing?.requestedAt === requestedAt
    && (request.status === 'pending'
      || (existing.resolvedAt ?? -1) > (request.resolvedAt ?? -1)
      || (existing.status === request.status && existing.resolvedAt === request.resolvedAt
        && existing.voidReason === request.voidReason))) return;

  const requested: SwarmEvent = {
    ...scope,
    type: 'swarm:launch:requested',
    timestamp: requestedAt,
    data: { launchRequest: request.status === 'pending' ? request : {
      ...request, status: 'pending', resolvedAt: undefined, feedback: undefined,
      voidReason: undefined, waitedMinutes: undefined,
    } },
  };
  if (!existing || existing.requestedAt < requestedAt) state.handleEvent(requested);
  if (request.status !== 'pending') {
    state.handleEvent({
      ...scope,
      type: request.status === 'approved' ? 'swarm:launch:approved' : 'swarm:launch:rejected',
      timestamp: request.resolvedAt ?? requestedAt,
      data: { launchRequest: request },
    });
  }
  if (shouldActivateSwarmScopeFromRoot(requested, sessionId, state)) {
    useSwarmStore.getState().activateScope(sessionId, runId);
  }
}

export function useSessionLaunchApprovals(sessionId: string | null): void {
  useLayoutEffect(() => {
    // Clear the previous session projection synchronously before reading persisted approvals.
    useSwarmStore.getState().activateScope(sessionId);
    useAppStore.getState().setSelectedSwarmAgentId(null);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    void sessionAutomationClient.listLaunchApprovalsBySession(sessionId).then((requests) => {
      if (cancelled || useSessionStore.getState().currentSessionId !== sessionId) return;
      requests?.forEach(replayLaunchApproval);
    }).catch((error: unknown) => {
      if (!cancelled) logger.warn('Could not reload session launch approvals', { error });
    });
    return () => { cancelled = true; };
  }, [sessionId]);
}
