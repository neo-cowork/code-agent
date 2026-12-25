import React from 'react';
import { AlertTriangle, CheckCircle2, Plug, Sparkles, Wrench } from 'lucide-react';
import type { BlockedCapabilityReason } from '@shared/contract/turnTimeline';
import { MCP_SIGN_IN_REQUIRED_ERROR_PREFIX } from '@shared/ipc/schemas/mcp';
import type { WorkbenchHistoryItem } from '../../hooks/useWorkbenchCapabilities';
import { Modal } from '../primitives/Modal';
import { Button } from '../primitives/Button';
import { getBuiltinMcpCatalogPayload } from '@shared/constants/mcpCatalog';
import { useI18n } from '../../hooks/useI18n';
import { localizeMcpCatalog } from '../../utils/catalogText';
import { getMcpServiceName } from '../../utils/getRegisteredServiceName';
import { getConnectorDeniedRecovery } from '../../utils/connectorDeniedRecovery';
import { describeWpsSignInError } from '../../utils/describeWpsSignInError';
import { nameConnectorActions } from '../../utils/nameConnectorActions';
import { WorkbenchPill, type WorkbenchPillTone } from './WorkbenchPrimitives';
import {
  formatWorkbenchHistoryActionSummary,
  getMcpTrustSummary,
  getWorkbenchCapabilityStatusPresentation,
} from '../../utils/workbenchPresentation';
import {
  buildWorkbenchMcpRegistryItem,
  getWorkbenchCapabilityBlockedState,
  type WorkbenchCapabilityRegistryItem,
} from '../../utils/workbenchCapabilityRegistry';
import type { Translations } from '../../i18n';
import {
  getWorkbenchCapabilityQuickActions,
  getWorkbenchCapabilityQuickActionFeedback,
  type WorkbenchQuickAction,
  type WorkbenchQuickActionOrigin,
} from '../../utils/workbenchQuickActions';

interface WorkbenchCapabilitySheetLiteProps {
  isOpen: boolean;
  capability: WorkbenchCapabilityRegistryItem | null;
  historyItem?: WorkbenchHistoryItem | null;
  blockedReason?: BlockedCapabilityReason | null;
  runningActionKey: string | null;
  actionError?: string | null;
  completedAction?: { kind: WorkbenchQuickAction['kind']; completedAt: number } | null;
  quickActionOrigin?: WorkbenchQuickActionOrigin;
  onQuickAction: (
    capability: WorkbenchCapabilityRegistryItem,
    action: WorkbenchQuickAction,
  ) => Promise<void>;
  onClose: () => void;
}

function getCapabilityTone(capability: WorkbenchCapabilityRegistryItem): WorkbenchPillTone {
  switch (capability.kind) {
    case 'skill':
      return 'skill';
    case 'connector':
      return 'connector';
    case 'mcp':
      return 'mcp';
    default:
      return 'neutral';
  }
}

type SheetCopy = Translations['capabilitySheet'];

function getCapabilityIcon(capability: WorkbenchCapabilityRegistryItem): React.ReactNode {
  switch (capability.kind) {
    case 'skill':
      return <Sparkles className="h-4 w-4 text-badge-accent" />;
    case 'connector':
      return <Plug className="h-4 w-4 text-badge-info" />;
    case 'mcp':
      return <Plug className="h-4 w-4 text-badge-success" />;
    default:
      return <Wrench className="h-4 w-4 text-zinc-300" />;
  }
}

function showAssessmentBadges(capability: WorkbenchCapabilityRegistryItem): boolean {
  return capability.kind !== 'mcp' || (capability.id !== 'brave-search' && capability.id !== 'filesystem');
}

function renderCapabilityAssessment(capability: WorkbenchCapabilityRegistryItem, sheet: SheetCopy): React.ReactNode {
  const assessment = capability.assessment;
  if (!assessment) {
    return null;
  }

  return (
    <div className="mt-2 space-y-1 border-t border-white/[0.06] pt-2 text-[11px] text-zinc-400">
      {showAssessmentBadges(capability) && (
        <div className="flex flex-wrap gap-1.5">
          <WorkbenchPill tone="mcp">{assessment.priority}</WorkbenchPill>
          <WorkbenchPill tone="info">{sheet.portability[assessment.portability]}</WorkbenchPill>
        </div>
      )}
      <div className="leading-relaxed text-zinc-300">{assessment.recommendedUse}</div>
    </div>
  );
}

function getLifecycleRows(capability: WorkbenchCapabilityRegistryItem, sheet: SheetCopy): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];

  if (capability.lifecycle.installState !== 'not_applicable') {
    rows.push({
      label: sheet.install,
      value: sheet.state[capability.lifecycle.installState],
    });
  }

  if (capability.lifecycle.mountState !== 'not_applicable') {
    rows.push({
      label: sheet.mount,
      value: sheet.state[capability.lifecycle.mountState],
    });
  }

  if (capability.lifecycle.connectionState !== 'not_applicable') {
    rows.push({
      label: sheet.connection,
      value: capability.kind === 'mcp' && capability.enabled === false
        ? sheet.state.disabled
        : capability.kind === 'connector' && capability.lifecycle.connectionState === 'lazy'
          ? sheet.state.unchecked
          : sheet.state[capability.lifecycle.connectionState],
    });
  }

  return rows;
}

function renderCapabilityMeta(capability: WorkbenchCapabilityRegistryItem, t: Translations): React.ReactNode {
  const sheet = t.capabilitySheet;
  if (capability.kind === 'skill') {
    return (
      <div className="space-y-1 text-[11px] text-zinc-400">
        {capability.description && (
          <div className="leading-relaxed text-zinc-300">{capability.description}</div>
        )}
        {capability.source && <div>{sheet.source}: {capability.source}</div>}
        {capability.libraryId && <div>Library: {capability.libraryId}</div>}
        {renderCapabilityAssessment(capability, sheet)}
      </div>
    );
  }

  if (capability.kind === 'connector') {
    return (
      <div className="space-y-1 text-[11px] text-zinc-400">
        {capability.detail && (
          <div className="leading-relaxed text-zinc-300">{capability.detail}</div>
        )}
        {capability.capabilities.length > 0 && (
          <div>{sheet.abilities}: {capability.capabilities.slice(0, 4).join(' · ')}</div>
        )}
        {renderCapabilityAssessment(capability, sheet)}
      </div>
    );
  }

  return (
    <div className="space-y-1 text-[11px] text-zinc-400">
      <div>{capability.enabled ? sheet.enabled : sheet.disabled}</div>
      <div className="leading-relaxed">{getMcpTrustSummary(capability, t.settings.mcp.trustSummary)}</div>
      {capability.error && !capability.error.startsWith(MCP_SIGN_IN_REQUIRED_ERROR_PREFIX) && (
        <div className="leading-relaxed text-zinc-300">{capability.error}</div>
      )}
      {renderCapabilityAssessment(capability, sheet)}
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
      <div className="mb-2 text-[10px] uppercase tracking-[0.18em] text-zinc-500">{title}</div>
      {children}
    </section>
  );
}

export const WorkbenchCapabilitySheetLite: React.FC<WorkbenchCapabilitySheetLiteProps> = ({
  isOpen,
  capability,
  historyItem,
  blockedReason,
  runningActionKey,
  actionError,
  completedAction,
  quickActionOrigin,
  onQuickAction,
  onClose,
}) => {
  const { t, language } = useI18n();
  const sheet = t.capabilitySheet;
  if (!capability) {
    return null;
  }

  const recovery = capability.kind === 'connector' && !capability.connected
    ? getConnectorDeniedRecovery(capability, t)
    : undefined;
  const mcpCatalogServers = localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language).servers;
  const title = capability.kind === 'mcp' && capability.label === capability.id
    ? getMcpServiceName(capability.id, mcpCatalogServers, t.settings.mcp.grid)
    : capability.label;
  const displayCapability = capability.kind === 'mcp' && title !== capability.label && !capability.blockedReason
    ? buildWorkbenchMcpRegistryItem({ ...capability, label: title })
    : capability;
  const copy = t.connectorRecovery;
  const status = recovery
    ? { label: copy.denied, colorClass: 'text-badge-danger' }
    : getWorkbenchCapabilityStatusPresentation(capability, { locale: language });
  const lifecycleRows = getLifecycleRows(capability, sheet);
  const quickActions = getWorkbenchCapabilityQuickActions(displayCapability, { includeUnselected: true });
  const feedback = getWorkbenchCapabilityQuickActionFeedback(displayCapability, completedAction, quickActionOrigin);
  const actionSummary = historyItem
    ? formatWorkbenchHistoryActionSummary(nameConnectorActions(capability.id, historyItem.topActions, t), { maxActions: 3 })
    : null;
  const effectiveBlockedReason = blockedReason || getWorkbenchCapabilityBlockedState(displayCapability) || null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={recovery?.name ?? title}
      size="lg"
      className="ml-auto mr-0 h-full max-h-full rounded-none rounded-l-2xl border-r-0"
      headerIcon={getCapabilityIcon(capability)}
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <WorkbenchPill tone={getCapabilityTone(capability)}>
            {recovery ? copy.sheet.kind : sheet.kind[capability.kind]}
          </WorkbenchPill>
          <span className={`text-sm ${status.colorClass}`}>{status.label}</span>
          {capability.selected && (
            <WorkbenchPill tone="info">{recovery ? copy.sheet.selected : sheet.selected}</WorkbenchPill>
          )}
          {!recovery && capability.assessment && showAssessmentBadges(capability) ? (
            <WorkbenchPill tone={capability.assessment.priority === 'P0' ? 'mcp' : 'info'}>
              {capability.assessment.priority}
            </WorkbenchPill>
          ) : null}
        </div>

        {!recovery && (
          <>
            <Section title={sheet.overview}>
              {renderCapabilityMeta(capability, t)}
            </Section>

            <Section title={sheet.current}>
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm text-zinc-200">
                  <CheckCircle2 className={`h-4 w-4 ${status.colorClass}`} />
                  <span>{status.label}</span>
                </div>
                {lifecycleRows.length > 0 && (
                  <div className="space-y-1 text-[11px] text-zinc-400">
                    {lifecycleRows.map((row) => (
                      <div key={row.label} className="flex items-center justify-between gap-3">
                        <span>{row.label}</span>
                        <span className="text-zinc-300">{row.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Section>
          </>
        )}

        {effectiveBlockedReason && (
          <Section title={recovery ? copy.sheet.blocked : blockedReason ? sheet.turnBlocked : sheet.blocked}>
            <div className="flex items-start gap-2 text-[11px] text-zinc-300">
              <AlertTriangle
                className={`mt-0.5 h-3.5 w-3.5 flex-shrink-0 ${
                  effectiveBlockedReason.severity === 'error' ? 'text-badge-danger' : 'text-badge-warning'
                }`}
              />
              <div className="space-y-1">
                <div className="text-zinc-200">{recovery?.guidance ?? effectiveBlockedReason.detail}</div>
                {!recovery && effectiveBlockedReason.hint && (
                  <div className="text-zinc-500">{effectiveBlockedReason.hint}</div>
                )}
              </div>
            </div>
          </Section>
        )}

        {(quickActions.length > 0 || actionError || feedback) && (
          <Section title={recovery ? copy.sheet.actions : sheet.actions}>
            <div className="space-y-2">
              {quickActions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {quickActions.map((action) => {
                    const actionKey = `${capability.key}:${action.kind}`;
                    const loading = runningActionKey === actionKey;
                    return (
                      <Button
                        key={action.kind}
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
              )}
              {actionError && (
                <div role="alert" className="text-[11px] text-badge-danger">{describeWpsSignInError(actionError, t)}</div>
              )}
              {feedback && !actionError && (
                <div className={`text-[11px] ${feedback.tone === 'success' ? 'text-badge-success' : 'text-badge-info'}`}>
                  {feedback.message}
                </div>
              )}
            </div>
          </Section>
        )}

        {!recovery && (
          <Section title={sheet.recent}>
            {historyItem ? (
              <div className="space-y-1 text-[11px] text-zinc-400">
                <div>{sheet.usage.replace('{count}', String(historyItem.count))}</div>
                {actionSummary ? (
                  <div className="text-zinc-300">{sheet.latest}: {actionSummary}</div>
                ) : (
                  <div className="text-zinc-500">{sheet.noActions}</div>
                )}
              </div>
            ) : (
              <div className="text-[11px] text-zinc-500">{sheet.empty}</div>
            )}
          </Section>
        )}
      </div>
    </Modal>
  );
};

export default WorkbenchCapabilitySheetLite;
