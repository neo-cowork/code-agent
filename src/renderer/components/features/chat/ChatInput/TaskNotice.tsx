import React, { useEffect, useState } from 'react';
import { ArrowRight, Bell, CircleCheck, X } from 'lucide-react';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate } from '../../../../i18n/interpolate';
import { openNativeDesktopSystemSettings } from '../../../../services/nativeDesktop';
import { useTaskNoticeStore } from '../../../../stores/taskNoticeStore';
import { useRegisterComposerSlotOccupant } from '../../../../stores/composerNoticeStore';

export function TaskNotice({ currentSessionId }: { currentSessionId?: string | null }) {
  const { t } = useI18n();
  const copy = t.settings.general.notifications;
  const { items, offer: pendingOffer, read, dismiss, pause, resume } = useTaskNoticeStore();
  const visibleItems = currentSessionId
    ? items.filter((item) => item.sessionId !== currentSessionId)
    : items;
  const offer = pendingOffer && !visibleItems.length;
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const first = visibleItems[0];
  const many = visibleItems.length > 1;
  useRegisterComposerSlotOccupant('task-notice', !!first || offer);
  useEffect(() => {
    if (currentSessionId) read(currentSessionId);
  }, [currentSessionId, read, items]);
  useEffect(() => {
    if (!many) setExpanded(false);
    if (!offer) setFailed(false);
  }, [many, offer]);
  useEffect(() => () => resume(), [resume]);
  if (!first && !offer) return null;

  const activate = async () => {
    if (offer) {
      try {
        await openNativeDesktopSystemSettings('notifications');
        useTaskNoticeStore.setState({ offer: false });
      } catch {
        setFailed(true);
      }
    } else if (many) {
      setExpanded(!expanded);
    } else {
      dismiss();
      first.open();
    }
  };
  return (
    <div className="mb-3 w-full rounded-xl border border-zinc-700/50 bg-zinc-900 shadow-sm"
      onMouseEnter={pause} onMouseLeave={(e) => {
        if (!e.currentTarget.contains(document.activeElement)) resume();
      }}
      onFocus={pause} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) resume(); }}>
      <div className="flex items-center gap-2 px-4 py-3.5">
        <button type="button" onClick={() => void activate()} aria-expanded={many ? expanded : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[14px] leading-5">
          {offer ? <Bell size={17} className="shrink-0 text-zinc-400" />
            : <CircleCheck size={17} className="shrink-0 text-badge-success" />}
          <span role="status" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="font-medium text-zinc-200">{offer ? copy.offerTitle
              : many ? interpolate(copy.completedCount, { count: visibleItems.length }) : copy.completed}</span>
            {offer && <span className="text-[13px] leading-5 text-zinc-400">{failed ? copy.openSettingsFailed : copy.offerDescription}</span>}
            {!offer && !many && <span className="flex min-w-0 flex-[1_1_18rem] items-center gap-2 text-[13px] leading-5 text-zinc-400">
              <span className="truncate" title={first.title}>{first.title}</span>
              {first.duration && <span className="shrink-0">· {first.duration}</span>}
            </span>}
          </span>
          <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-[color:var(--mark-accent)]">
            {offer ? copy.turnOn : many ? copy.viewAllTasks : copy.viewTask}
            {!offer && <ArrowRight size={14} />}
          </span>
        </button>
        <button type="button" aria-label={t.common.close} onClick={dismiss}
          className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800"><X size={14} /></button>
      </div>
      {expanded && many && <div className="max-h-40 overflow-y-auto border-t border-zinc-700/50">
        {visibleItems.map((item) => <button key={item.id} type="button" title={item.title}
          className="block w-full truncate px-4 py-2 text-left text-sm text-zinc-300 hover:bg-zinc-800"
          onClick={() => { read(item.sessionId); item.open(); }}>{item.title}</button>)}
      </div>}
    </div>
  );
}
