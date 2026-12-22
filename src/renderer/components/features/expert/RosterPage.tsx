import React, { useEffect, useMemo, useState } from 'react';
import { FullScreenPage, FullScreenPageHeader } from '../shared/FullScreenPage';
import { Search, Users } from 'lucide-react';
import { readPersistedExpertThread } from '@shared/contract/expertThread';
import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';
import { localizeBuiltinRoleCopy } from '@shared/localizeBuiltinRoleCopy';
import { useI18n } from '../../../hooks/useI18n';
import { listRoles } from '../../../services/rolesClient';
import { useRoleLabelsStore, useRoleName } from '../../../stores/roleLabelsStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { goToExpertThread } from '../../../utils/inviteExpert';
import { createLogger } from '../../../utils/logger';
import { Input } from '../../primitives/Input';
import { RoleAvatarTile } from './RoleAvatarTile';
import { formatRoleHistoryLine } from './roleHistoryPresentation';
import { NeoBrandMark } from '../sidebar/NeoBrandMark';

const logger = createLogger('RosterPage');
const rowClass = 'flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-zinc-800/70 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-500';
const nameClass = 'block truncate text-sm font-medium text-zinc-200';
const detailClass = 'block truncate text-xs text-zinc-400';

export function RosterPage({ onNewChat }: { onNewChat: () => void }) {
  const { t, language } = useI18n();
  const text = t.sidebar.roster;
  const roles = useRoleLabelsStore((state) => state.roles);
  const roleName = useRoleName(language);
  const [query, setQuery] = useState('');
  const sessions = useSessionStore((state) => state.sessions);
  const busy = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      if (session.status !== 'running') continue;
      const thread = readPersistedExpertThread(session.metadata);
      if (thread) ids.add(thread.roleId);
    }
    return ids;
  }, [sessions]);

  useEffect(() => {
    // App normally warms this store. Mine also refreshes it after edits and restores.
    if (roles === null) void listRoles().catch((error) => logger.warn('Failed to load roster', { error: String(error) }));
  }, [roles]);

  const searchable = (roles?.length ?? 0) > 5;
  const filter = searchable ? query.trim().toLowerCase() : '';
  const matches = (name: string) => name.toLowerCase().includes(filter);
  const showLead = matches(text.neo);
  const visible = (roles ?? []).filter(({ roleId }) => matches(roleId) || matches(roleName(roleId)));
  const { historyDecision, historyWake } = t.expert.roleDetail;

  return (
    <FullScreenPage variant="inline" testId="roster-page" aria-label={text.title}>
      <FullScreenPageHeader title={text.title} icon={<Users className="h-5 w-5" />} />
      {searchable && (
        <div className="mx-6 mb-3 max-w-md">
          <Input type="search" fullWidth leftIcon={<Search />} aria-label={text.search}
            placeholder={text.search} value={query} onChange={(event) => setQuery(event.target.value)} />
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
        {visible.map((role) => {
          const { roleId, lastWork, profession, description } = role;
          const name = roleName(roleId);
          const line = lastWork?.trim()
            ? formatRoleHistoryLine(lastWork, historyDecision, historyWake)
            : localizeBuiltinRole(roleId, { name, profession }, language).profession?.trim()
              || localizeBuiltinRoleCopy(roleId, { description }, language).description;
          return (
            <button /* ds-allow:button: two-line sidebar navigation row with avatar and activity */
              type="button" className={rowClass} key={roleId} data-testid={`roster-page-${roleId}`}
              onClick={() => void goToExpertThread(roleId, { title: name })}>
              <RoleAvatarTile roleId={roleId} icon={role.icon} name={name} />
              <span className="min-w-0 flex-1">
                <span className={nameClass}>{name}</span>
                <span className={detailClass} title={line}>{line}</span>
              </span>
              {busy.has(roleId) && <span role="img" aria-label={text.working} title={text.working} className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />}
            </button>
          );
        })}
        {!showLead && !visible.length && <p role="status" className="px-1.5 py-3 text-xs text-zinc-400">{text.empty}</p>}
      </div>
    </FullScreenPage>
  );
}
