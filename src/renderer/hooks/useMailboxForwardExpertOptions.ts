import { useEffect, useState } from 'react';
import type { RolePanelEntry } from '@shared/contract/roleAssets';
import { listRoles } from '../services/rolesClient';
import { useI18n } from './useI18n';
import { useLocalizeRole } from './useLocalizeRole';

export function useMailboxForwardExpertOptions(reloadKey: boolean) {
  const { t } = useI18n();
  const localizeRole = useLocalizeRole();
  const copy = t.settings.mailboxConnector.forward;
  const [roles, setRoles] = useState<RolePanelEntry[]>([]);

  useEffect(() => {
    let cancelled = false;
    void listRoles().then(
      (entries) => { if (!cancelled) setRoles(Array.isArray(entries) ? entries : []); },
      () => { if (!cancelled) setRoles([]); },
    );
    return () => { cancelled = true; };
  }, [reloadKey]);

  const roleOptions = [
    { value: '', label: copy.defaultExpertNone },
    ...roles.map((role) => ({
      value: role.roleId,
      label: localizeRole(role.roleId, { name: role.displayName ?? '' }).name || copy.expertNameUnavailable,
    })),
  ];

  return roleOptions;
}
