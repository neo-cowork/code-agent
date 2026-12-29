import { useApprovalPathContext } from '../../PermissionDialog/useApprovalPathContext';
import { approvalMcpLabel, formatApprovalCommand, formatApprovalText } from '../../PermissionDialog/approvalText';
import React, { useRef, useState, useSyncExternalStore } from 'react';
import type { ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import { IPC_CHANNELS } from '@shared/ipc';
import { useI18n } from '../../../hooks/useI18n';
import { toast } from '../../../hooks/useToast';
import ipcService from '../../../services/ipcService';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { refreshParkedApprovals, useParkedApprovals } from '../../../stores/parkedApprovalStore';
import { claimApprovalResponse, releaseApprovalResponse } from '../../../utils/approvalResponseGuard';
import { humanizeToolStep } from '../../../utils/humanizeToolStep';
import { classifyPermissionDelivery } from '../../PermissionDialog/permissionDelivery';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { ApprovalTechnicalDetails } from '../../PermissionDialog/ApprovalTechnicalDetails';
import { UserRequestQuote } from '../../PermissionDialog/UserRequestQuote';
import { SensitiveStepParkedRow } from '../../PermissionDialog/SensitiveStepHandbackCard';
import { Button } from '../../primitives';
import { getObservedCronRunStatusForSession, subscribeObservedCronRunStatus } from './cronRunSessionStatus';

function ParkedApprovalCard({ item }: { item: ParkedApprovalInboxItem }) {
  const { t, language } = useI18n();
  const [busy, setBusy] = useState(false);
  const responding = useRef(false);
  const pathContext = useApprovalPathContext(item.sessionId);
  const copy = t.cronCenter;
  const step = humanizeToolStep(item.tool,
    item.displayAction ? { description: item.displayAction, command: item.commandPreview ?? item.argsPreview } : undefined,
    t, undefined, 'pending-approval');
  const respond = async (response: 'allow' | 'deny') => {
    if (responding.current || !claimApprovalResponse(item.id)) return;
    responding.current = true;
    setBusy(true);
    try {
      const result = await ipcService.invoke(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, item.id, response, item.sessionId ?? undefined,
      );
      const delivery = classifyPermissionDelivery(result);
      if (delivery === 'stale') toast.info(copy.parkedResolveStale);
      if (delivery === 'retryable') toast.error(copy.parkedResolveFailed);
    } catch {
      toast.error(copy.parkedResolveFailed);
    } finally {
      try {
        await refreshParkedApprovals();
        // Re-read the host projection; never clear durableWaitingInput locally or resume the run.
        const sessionStore = useSessionStore.getState();
        await sessionStore.loadSessions({ silent: true });
        if (useSessionStore.getState().currentSessionId === item.sessionId && item.sessionId) {
          await useSessionStore.getState().switchSession(item.sessionId, { force: true });
        }
      } catch {
        toast.error(copy.parkedResolveFailed);
      }
      responding.current = false;
      releaseApprovalResponse(item.id);
      setBusy(false);
    }
  };
  return (
    <section
      aria-label={t.decisionCard.permission.genericApprovalTitle}
      data-testid="parked-approval-card"
      className="mx-auto mb-2 w-full max-w-3xl rounded-lg border border-badge-warning/60 bg-surface p-3 text-sm"
    >
      <div className="mb-2 font-medium text-zinc-200">
        {approvalMcpLabel(item.tool, language) ?? formatApprovalText(step === item.tool ? toolUserLabel(item.tool, language) : step, pathContext)}
      </div>
      <div className="mb-2 empty:hidden"><UserRequestQuote pathContext={pathContext} details={item} labels={t.decisionCard.permission} /></div>
      {item.tool.trim().toLowerCase() === 'bash' ? (() => {
        const bashCommand = item.argsPreview?.endsWith('…') && item.commandPreview
          ? item.commandPreview
          : (item.argsPreview ?? item.commandPreview);
        return bashCommand ? (
          <details className="mb-2 text-xs text-zinc-400">
            <summary className="cursor-pointer">{t.automationPresentation.showCommand}</summary>
            <pre className="whitespace-pre-wrap break-words">{formatApprovalCommand(bashCommand, pathContext)}</pre>
          </details>
        ) : null;
      })() : (
        <>
          {item.argsPreview && (
            <p className="mb-2 whitespace-pre-wrap break-words text-xs text-zinc-400">{formatApprovalText(item.argsPreview, pathContext)}</p>
          )}
          {item.commandPreview && item.commandPreview !== item.argsPreview && (
            <details className="mb-2 text-xs text-zinc-400">
              <summary>{t.decisionCard.permission.detailCommand}</summary>
              <pre className="whitespace-pre-wrap break-words">{formatApprovalCommand(item.commandPreview, pathContext)}</pre>
            </details>
          )}
        </>
      )}
      <ApprovalTechnicalDetails tool={item.tool} />
      {item.sensitiveStep ? (
        <SensitiveStepParkedRow step={item.sensitiveStep} disabled={busy} onRespond={(response) => void respond(response)} />
      ) : (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void respond('deny')}>
            {t.decisionCard.permission.optionDeny}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void respond('allow')}>
            {t.decisionCard.permission.optionOnce}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Ledger decisions survive process restarts, independently of in-memory permission requests. */
export function ParkedApprovalCards() {
  const sessionId = useSessionStore((state) => state.currentSessionId);
  const items = useParkedApprovals(sessionId);
  const pending = useAppStore((state) => state.pendingPermissionRequest);
  const queued = useAppStore((state) => state.queuedPermissionRequests);
  const resolved = useAppStore((state) => state.resolvedPermissionRequests);
  const observedCronStatus = useSyncExternalStore(
    subscribeObservedCronRunStatus,
    () => getObservedCronRunStatusForSession(sessionId),
    () => null,
  );
  const statusBarApprovalId = observedCronStatus?.kind === 'awaiting' ? observedCronStatus.approval.id : null;
  // Answered live cards (and the active CronRunSessionStatusBar awaiting row) still represent their ledger rows.
  const representedIds = new Set([
    ...(pending && !pending.resolved ? [pending.id] : []),
    ...Object.values(queued ?? {}).flat().filter((request) => !request.resolved).map((request) => request.id),
    ...Object.values(resolved ?? {}).flat().map((request) => request.id),
    ...(statusBarApprovalId ? [statusBarApprovalId] : []),
  ]);
  const visible = items.filter((item) => item.sessionId === sessionId && item.status === 'pending'
    && item.kind === 'tool_approval' && item.tool.trim() && !representedIds.has(item.id));
  if (!sessionId || visible.length === 0) return null;
  return (
    <div className="w-full shrink-0 chat-col-pad" data-testid="parked-approval-cards">
      {visible.map((item) => <ParkedApprovalCard key={item.id} item={item} />)}
    </div>
  );
}
