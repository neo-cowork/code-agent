import { IPC_DOMAINS } from '@shared/ipc';
import type {
  SessionAutomationRecord,
  RoleWakeRunStatus,
  ResolvedParkedApprovalReceipt,
  SessionAutomationSessionSummary,
} from '@shared/contract';
import type { OutboundDraftActionCode, OutboundDraftInboxItem, ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import type { AwaitingApprovalRun } from '@shared/contract/sessionAutomation';
import type { SwarmLaunchRequest } from '@shared/contract/swarm';
import ipcService from './ipcService';

export const sessionAutomationClient = {
  listBySession(sessionId: string) {
    return ipcService.invokeDomain<SessionAutomationRecord[]>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'listBySession',
      { sessionId },
    );
  },

  listLaunchApprovalsBySession(sessionId: string) {
    return ipcService.invokeDomain<SwarmLaunchRequest[]>(
      IPC_DOMAINS.SESSION_AUTOMATION, 'listLaunchApprovalsBySession', { sessionId },
    );
  },

  summarizeSessions(sessionIds: string[]) {
    return ipcService.invokeDomain<Record<string, SessionAutomationSessionSummary>>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'summarizeSessions',
      { sessionIds },
    );
  },

  getRoleWakeRun(sessionId: string) {
    return ipcService.invokeDomain<RoleWakeRunStatus | null>(
      IPC_DOMAINS.SESSION_AUTOMATION, 'getRoleWakeRun', { sessionId },
    );
  },

  getSessionSummary(sessionId: string) {
    return ipcService.invokeDomain<SessionAutomationSessionSummary>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'getSessionSummary',
      { sessionId },
    );
  },

  listPendingReview() {
    return ipcService.invokeDomain<SessionAutomationRecord[]>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'listPendingReview',
      {},
    );
  },

  countPendingReview() {
    return ipcService.invokeDomain<number>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'countPendingReview',
      {},
    );
  },

  listAwaitingApprovalRuns(): Promise<AwaitingApprovalRun[]> {
    return ipcService.invokeDomain<AwaitingApprovalRun[]>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'listAwaitingApprovalRuns',
      {},
    );
  },

  getVoidedApprovalReason(sessionId: string) {
    return ipcService.invokeDomain<string | null>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'getVoidedApprovalReason',
      { sessionId },
    );
  },

  listParkedApprovals() {
    return ipcService.invokeDomain<ParkedApprovalInboxItem[]>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'listParkedApprovals',
      {},
    );
  },

  listResolvedParkedApprovals(sessionId: string) {
    return ipcService.invokeDomain<ResolvedParkedApprovalReceipt[]>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'listResolvedParkedApprovals',
      { sessionId },
    );
  },

  listOutboundDrafts() {
    return ipcService.invokeDomain<OutboundDraftInboxItem[]>(IPC_DOMAINS.SESSION_AUTOMATION, 'listOutboundDrafts');
  },

  resolveOutboundDraft(id: string, decision: 'send' | 'discard', revision: string) {
    return ipcService.invokeDomain<OutboundDraftActionCode>(
      IPC_DOMAINS.SESSION_AUTOMATION, 'resolveOutboundDraft', { id, decision, revision },
    );
  },

  markReviewed(automationId: string) {
    return ipcService.invokeDomain<SessionAutomationRecord | null>(
      IPC_DOMAINS.SESSION_AUTOMATION,
      'markReviewed',
      { automationId },
    );
  },
};

export default sessionAutomationClient;
