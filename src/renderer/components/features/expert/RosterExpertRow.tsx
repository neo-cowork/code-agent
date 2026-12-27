import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { RoleIdleWakeSummary, RolePanelEntry } from '@shared/contract/roleAssets';
import type { Language } from '../../../i18n';
import { getLocalizedSessionTitle } from '../../../utils/sessionPresentation';
import { Badge } from '../../primitives/Badge';
import { Button } from '../../primitives/Button';
import { IconButton } from '../../primitives/IconButton';
import { RoleIdleWakeInsight } from './RoleIdleWakeInsight';
import { RoleAvatarTile } from './RoleAvatarTile';
import { ROSTER_EXPANDED_LIMIT, type ExpertRosterSummary } from './rosterActivityModel';

const rowButtonClass = 'flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-zinc-800/70 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500';
const nameClass = 'block truncate text-sm font-medium text-zinc-200';
const detailClass = 'block truncate text-xs text-zinc-400';
const chatRowClass = 'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-zinc-300 hover:bg-zinc-800/70 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500';

interface RosterRowCopy {
  working: string;
  waitingCount: string;
  waiting: string;
  draft: string;
  viewAll: string;
  expandChats: string;
  collapseChats: string;
}

export interface RosterExpertRowProps {
  role: RolePanelEntry;
  name: string;
  line: string;
  language: Language;
  quickLabel: string;
  copy: RosterRowCopy;
  summary?: ExpertRosterSummary;
  idleWakes?: RoleIdleWakeSummary;
  hideWaitingCount?: boolean;
  expanded: boolean;
  showAll: boolean;
  onOpenHome: () => void;
  onToggleExpand: () => void;
  onShowAll: () => void;
  onOpenChat: (sessionId: string) => void;
}

export function RosterExpertRow({
  role,
  name,
  line,
  language,
  quickLabel,
  copy,
  summary,
  idleWakes,
  hideWaitingCount = false,
  expanded,
  showAll,
  onOpenHome,
  onToggleExpand,
  onShowAll,
  onOpenChat,
}: RosterExpertRowProps) {
  const { roleId } = role;
  const waitingCount = hideWaitingCount ? 0 : (summary?.waitingCount ?? 0);
  const running = summary?.running ?? false;
  const hasChats = (summary?.allChats.length ?? 0) > 0;
  const visibleChats = summary
    ? (showAll ? summary.allChats : summary.primaryChats.slice(0, ROSTER_EXPANDED_LIMIT))
    : [];
  const hasMore = Boolean(
    summary && !showAll && (summary.primaryChats.length > ROSTER_EXPANDED_LIMIT || summary.quietSideChats.length > 0),
  );

  return (
    <div className="rounded-lg">
      <div className="flex items-center gap-1">
        <button /* ds-allow:button: two-line sidebar navigation row with avatar and activity */
          type="button"
          className={rowButtonClass}
          data-testid={`roster-page-${roleId}`}
          onClick={onOpenHome}
        >
          <RoleAvatarTile roleId={roleId} icon={role.icon} name={name} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className={nameClass}>{name}</span>
              {waitingCount > 0 && (
                <Badge
                  data-testid={`roster-waiting-${roleId}`}
                  className="border-amber-500/30 bg-amber-500/15 text-[11px] font-medium text-badge-warning"
                >
                  {copy.waitingCount.replace('{count}', String(waitingCount))}
                </Badge>
              )}
            </span>
            <span className={detailClass} title={line}>{line}</span>
          </span>
          {running && (
            <span
              role="img"
              aria-label={copy.working}
              title={copy.working}
              className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
            />
          )}
        </button>
        {hasChats && (
          <IconButton
            variant="ghost"
            size="sm"
            type="button"
            className="mr-1 shrink-0"
            data-testid={`roster-expand-${roleId}`}
            aria-expanded={expanded}
            aria-label={expanded ? copy.collapseChats : copy.expandChats}
            icon={expanded ? <ChevronDown /> : <ChevronRight />}
            onClick={onToggleExpand}
          />
        )}
      </div>
      <RoleIdleWakeInsight roleId={roleId} summary={idleWakes} />
      {expanded && hasChats && (
        <div
          className="ml-12 mr-2 mb-2 flex flex-col gap-0.5 border-l border-zinc-800 pl-3"
          data-testid={`roster-chats-${roleId}`}
        >
          {visibleChats.map((chat) => {
            const displayTitle = getLocalizedSessionTitle(chat.title, language);
            const currentTask = (chat.waiting || chat.busy) && chat.currentTask !== displayTitle ? chat.currentTask : undefined;
            const workspaceLabel = chat.kind === 'home' ? (chat.workspace ?? quickLabel) : null;
            return (
              <button /* ds-allow:button: compact expanded chat navigation item */
                key={chat.sessionId}
                type="button"
                className={chatRowClass}
                data-testid={`roster-chat-${chat.sessionId}`}
                onClick={() => onOpenChat(chat.sessionId)}
              >
                <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{displayTitle}</span>
                    {workspaceLabel && (
                      <span className="shrink-0 truncate text-[11px] text-zinc-500" data-testid={`roster-chat-workspace-${chat.sessionId}`}>
                        {workspaceLabel}
                      </span>
                    )}
                  </span>
                  {currentTask && (
                    <span
                      className="block truncate text-[11px] leading-4 text-zinc-400"
                      title={currentTask}
                      data-testid={`roster-chat-task-${chat.sessionId}`}
                    >
                      {currentTask}
                    </span>
                  )}
                </span>
                {chat.waiting ? (
                  <Badge className="border-amber-500/30 bg-amber-500/15 text-[10px] font-medium text-badge-warning">
                    {copy.waiting}
                  </Badge>
                ) : chat.busy ? (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-badge-success">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    {copy.working}
                  </span>
                ) : chat.hasDraft ? (
                  <Badge className="border-zinc-700 bg-zinc-800/80 text-[10px] text-zinc-400">
                    {copy.draft}
                  </Badge>
                ) : null}
              </button>
            );
          })}
          {hasMore && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-0.5 self-start text-xs text-zinc-400 hover:text-zinc-200"
              data-testid={`roster-view-all-${roleId}`}
              onClick={onShowAll}
            >
              {copy.viewAll}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
