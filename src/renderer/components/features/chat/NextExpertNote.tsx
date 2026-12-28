import { useAgentRegistryStore } from '../../../stores/agentRegistryStore';
import { useI18n } from '../../../hooks/useI18n';
import { useLocalizeRole } from '../../../hooks/useLocalizeRole';

export function NextExpertNote({ owner, guest }: { owner: string; guest: string }) {
  const { t } = useI18n();
  const entries = useAgentRegistryStore((state) => state.entries);
  const localizeRole = useLocalizeRole();
  const nameOf = (id: string) => {
    const entry = entries.find((candidate) => candidate.id === id);
    return localizeRole(id, { name: entry?.displayName || entry?.name || id }).name;
  };
  return (
    <p className="text-xs text-text-secondary">
      {t.chat.nextExpertNote.replace('{owner}', () => nameOf(owner)).replace('{guest}', () => nameOf(guest))}
    </p>
  );
}
