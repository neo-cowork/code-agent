import { useContext, useEffect, useRef, useState } from 'react';
import type { RoleFirstWakeSnapshot, RoleWakeProposal } from '@shared/contract/roleAssets';
import { IPC_CHANNELS } from '@shared/ipc';
import ipcService from '../../../services/ipcService';
import { getFirstWake, listWakeProposals } from '../../../services/rolesClient';
import { useAppStore } from '../../../stores/appStore';
import { RoleFirstWakeStateContext } from './roleFirstWakeStateContext';

// The banner and the empty thread each own one list, including both kinds of proposal.
export function useWakeProposals(roleId: string | undefined) {
  const wakeState = useContext(RoleFirstWakeStateContext);
  const firstWakeCardRoleId = useAppStore((state) => state.firstWakeCardRoleId);
  const [snapshot, setSnapshot] = useState<{
    roleId: string;
    wake: RoleFirstWakeSnapshot | null;
    proposals: RoleWakeProposal[];
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const reading = useRef<{ roleId: string; removed: Set<string> } | null>(null);

  useEffect(() => {
    if (!roleId) return;
    const refresh = () => setRevision(value => value + 1);
    const stops = [
      ipcService.on(IPC_CHANNELS.CRON_EXECUTION_SETTLED, refresh),
      ipcService.on(IPC_CHANNELS.ROLE_PROPOSALS_CHANGED, (event) => { if (event.roleId === roleId) refresh(); }),
    ];
    return () => stops.forEach(stop => stop?.());
  }, [roleId]);

  useEffect(() => {
    if (!roleId) {
      setSnapshot(null);
      return;
    }
    // A list read begun before accept/dismiss may finish after the host consumed the card.
    const request = { roleId, removed: new Set<string>() };
    reading.current = request;
    void Promise.all([listWakeProposals(roleId), getFirstWake(roleId)])
      .then(([proposals, wake]) => {
        if (reading.current !== request) return;
        setSnapshot({ roleId, wake, proposals: proposals.filter(p => !request.removed.has(p.title)) });
      })
      .catch(() => { if (reading.current === request) setSnapshot(null); });
    return () => { reading.current = null; };
  }, [roleId, firstWakeCardRoleId, wakeState, revision]);

  const remove = (title: string): void => {
    if (!roleId) return;
    if (reading.current?.roleId === roleId) reading.current.removed.add(title);
    setSnapshot(prev => prev?.roleId === roleId
      ? { ...prev, proposals: prev.proposals.filter(p => p.title !== title) }
      : prev);
  };

  // Only the completed no-source introduction has no competing first-wake suggestions.
  const wake = snapshot?.wake;
  const introOnly = wake?.state === 'completed' && wake.sourcesMode === 'none';
  const visible = introOnly || (firstWakeCardRoleId !== roleId && (!wake || wake.state === 'skipped'));
  // A new role is not one of today's tasks, so it can stand next to a first wake that has finished.
  const wakeFinished = wake?.state === 'completed' || wake?.state === 'failed';
  const current = snapshot && snapshot.roleId === roleId ? snapshot.proposals : [];
  const proposals = visible ? current : wakeFinished ? current.filter(p => p.kind === 'create_role') : [];
  return { proposals, remove };
}
