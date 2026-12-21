import React, { useState } from 'react';
import { Anchor, ChevronDown, ChevronRight } from 'lucide-react';
import type { TurnHookActivity } from '@shared/contract/turnTimeline';
import { readableRuleName } from '@shared/contract/hookFailures';
import { hookFailures } from '../../../i18n/hookFailures';
import { useI18n } from '../../../hooks/useI18n';
import type { Translations } from '../../../i18n';
import { getHookEventLabel } from '../../../i18n/hookEventLabels';
import { interpolatePlural } from '../../../i18n/interpolate';

type HookItem = TurnHookActivity['items'][number];

function HookFailureDetails({ item }: { item: HookItem }) {
  const { language } = useI18n();
  const copy = hookFailures[language];
  const lines = (item.failures ?? []).map(({ kind, name, source }) => {
    let advice: string;
    switch (kind) {
      case 'access_denied':
        advice = source === 'project' ? copy.accessProject : copy.accessGlobal;
        break;
      case 'request_rejected':
        advice = source === 'project' ? copy.reviewProject : copy.reviewGlobal;
        break;
      case 'timeout':
      case 'request_failed':
        advice = copy.retry;
        break;
      case 'unknown':
        advice = '';
        break;
      default:
        advice = source === 'project' ? copy.checkProject : copy.checkGlobal;
    }
    return copy.format
      .replace('{name}', () => readableRuleName(name) ?? copy.unnamed)
      .replace('{source}', copy[source])
      .replace('{reason}', copy[kind]) + (advice ? (language === 'en' ? ' ' : '') + advice : '');
  });
  if (lines.length < (item.errorCount ?? 0)) lines.push(copy.missing);
  return lines.map((line, index) => (
    <div key={index} data-testid="hook-failure-detail" className="mt-1 break-words text-zinc-300">{line}</div>
  ));
}

function getHookReason(item: HookItem, labels: Translations['turnHooks']): string | undefined {
  const { reason } = item;
  if (!reason) return undefined;
  if (item.action === 'block' && reason === 'Blocked by hook script') return labels.blockedReason;
  // The host masks secrets in this reason. Also mask any diagnostic identifiers it repeats.
  const identifiers = [item.event, item.toolName, item.matcher, ...(item.matcher?.split(', ') ?? []), ...(item.names ?? [])]
    .filter((identifier): identifier is string => Boolean(identifier?.trim()) && identifier !== '*')
    .sort((left, right) => right.length - left.length);
  const pattern = identifiers.map((identifier) => identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  if (!pattern) return reason;
  const diagnosticPrefix = new RegExp(`^(?:${pattern})_[A-Za-z0-9_]+\\s*[:\\uFF1A]\\s*`);
  const repeatedIdentifier = new RegExp(`(?<![A-Za-z0-9])(?:${pattern})(?![A-Za-z0-9])`, 'g');
  return reason.replace(diagnosticPrefix, '').replace(repeatedIdentifier, '…');
}

function getHookActivityTone(activity: TurnHookActivity): 'success' | 'warning' | 'error' {
  if (activity.items.some((item) => (item.errorCount || 0) > 0)) return 'error';
  if (activity.items.some((item) => item.action === 'block' || item.modified)) return 'warning';
  return 'success';
}
function getHookStatusText(activity: TurnHookActivity, t: Translations): string {
  const blockedCount = activity.items.filter((item) => item.action === 'block').length;
  if (blockedCount > 0) return t.turnHooks.blockedCount.replace('{count}', String(blockedCount));
  const errors = activity.items.reduce((sum, item) => sum + (item.errorCount || 0), 0);
  if (errors > 0) return t.turnHooks.errored.replace('{count}', String(errors));
  const modified = activity.items.filter((item) => item.modified).length;
  if (modified > 0) return t.turnHooks.modifiedCount.replace('{count}', String(modified));
  return t.turnHooks.allowed;
}
export const HookExecutionBanner: React.FC<{
  activity: TurnHookActivity;
  DetailContainer?: React.ComponentType<React.PropsWithChildren>;
}> = (props) => {
  const { activity, DetailContainer = React.Fragment } = props;
  const { t } = useI18n();
  const labels = t.turnHooks;
  const [expanded, setExpanded] = useState(false);
  const tone = getHookActivityTone(activity);
  const statusText = getHookStatusText(activity, t);
  return (
    <div className="py-0.5 text-sm text-zinc-500">
      {activity.items.length > 0 && (
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 rounded-md py-0.5 text-left text-zinc-500 transition-colors hover:text-zinc-300"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          title={statusText}
        >
          <Anchor className="h-4 w-4 shrink-0" />
          <span className="shrink-0 font-medium">{t.turnHooks.title}</span>
          <span className="min-w-0 truncate text-zinc-600">{activity.summary}</span>
          <span className={`max-w-[360px] shrink-0 truncate rounded px-1 py-px text-[11px] ${getHookIssueClass(tone)}`}>
            {statusText}
          </span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
          )}
        </button>
      )}
      {/* 慢 hook 的 running 指示：>300ms 才淡入（CSS delay，无 JS 定时器），
          批次完成（hook_trigger 落账）后随 projection 移除，落为上面的常驻 banner。 */}
      {activity.running && (
        <div className="hook-running-enter flex items-center gap-2 py-0.5" data-testid="hook-running-indicator">
          <Anchor className="h-4 w-4 shrink-0 animate-pulse" />
          <span className="streaming-thinking-shimmer font-medium">
            {labels.title} · {labels.running.replace('{event}', getHookEventLabel(labels, activity.running.event))}
          </span>
        </div>
      )}
      {expanded && activity.items.length > 0 && (
        <div className="ml-7 mt-1 space-y-1 text-[13px] leading-5 text-zinc-500">
          {activity.items.map((item, index) => {
            const label = getHookEventLabel(labels, item.event);
            const count = interpolatePlural(labels.hookCount, item.hookCount);
            const { label: outcome, tone: itemTone } = getHookItemStatusText(item, t);
            const reason = (item.action === 'block' || item.modified) ? getHookReason(item, labels) : undefined;
            return (
              <DetailContainer key={`${item.event}-${item.timestamp}-${index}`}>
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5" title={`${label} · ${count} · ${outcome}`}>
                    <span>{label}</span>
                    <span className="text-zinc-600">{count}</span>
                    <span className={`shrink-0 whitespace-nowrap rounded px-1 py-px text-[11px] ${getHookIssueClass(itemTone)}`}>
                      {outcome}
                    </span>
                  </div>
                  {(item.errorCount ?? 0) > 0 && <HookFailureDetails item={item} />}
                  {reason && (
                    <div className="mt-0.5 truncate text-badge-warning/70" title={reason}>
                      {labels.reason.replace('{reason}', () => reason)}
                    </div>
                  )}
                </div>
              </DetailContainer>
            );
          })}
        </div>
      )}
    </div>
  );
};
function getHookItemStatusText(
  item: TurnHookActivity['items'][number],
  t: Translations,
): { label: string; tone: 'success' | 'warning' | 'error' } {
  // 拦下/改写是 hook 的正常决策（amber）；Stop 系拦下是「要求 agent 继续」，措辞区分开
  if (item.action === 'block') {
    const isStopGate = item.event === 'Stop' || item.event === 'StopFailure';
    return { label: isStopGate ? t.turnHooks.stopBlocked : t.turnHooks.blocked, tone: 'warning' };
  }
  // 只有 hook 自身执行出错才用红
  if ((item.errorCount || 0) > 0) return { label: t.turnHooks.errored.replace('{count}', String(item.errorCount)), tone: 'error' };
  if (item.modified) return { label: t.turnHooks.modified, tone: 'warning' };
  return { label: t.turnHooks.allowed, tone: 'success' };
}

function getHookIssueClass(tone: 'success' | 'warning' | 'error'): string {
  switch (tone) {
    case 'error':
      return 'bg-red-500/10 text-badge-danger';
    case 'warning':
      return 'bg-amber-500/10 text-badge-warning';
    default:
      return 'bg-zinc-800 text-zinc-400';
  }
}
