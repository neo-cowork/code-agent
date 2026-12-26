import { useEffect, useId, useState } from 'react';
import type { Project } from '@shared/contract/project';
import { useI18n } from '../../../hooks/useI18n';
import { listProjects } from '../../../services/projectClient';
import { getProjectDisplayName } from '../../../utils/projectDisplayName';
import { FormField } from '../../composites/FormField';
import { Select } from '../../primitives/Select';

function useArchiveProjects(projectId: string) {
  const { t } = useI18n();
  const copy = t.cronCenter;
  const [projects, setProjects] = useState<Project[]>();
  useEffect(() => {
    let active = true;
    listProjects(true).then((result) => {
      if (active) setProjects(result);
    }).catch(() => {
      if (active) setProjects(undefined);
    });
    return () => { active = false; };
  }, []);

  const selected = projects?.find((project) => project.id === projectId);
  let label = projects ? copy.archiveProjectMissing : copy.savedRestateArchiveUnknown;
  if (selected) {
    const name = getProjectDisplayName(selected, t);
    label = selected.status === 'archived' ? copy.archiveProjectArchived.replace('{name}', () => name) : name;
  }
  return { t, projects, selected, label };
}

export function CronArchiveProjectDetail({ projectId }: { projectId: string }) {
  const { t, label } = useArchiveProjects(projectId);
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="text-zinc-400">{t.cronCenter.savedRestateArchiveLabel}</span>
      <span className="text-zinc-200">{label}</span>
    </div>
  );
}

export function CronArchiveProjectSelect({ projectId, onChange }: {
  projectId: string;
  onChange: (id: string) => void;
}) {
  const { t, projects, selected, label } = useArchiveProjects(projectId);
  const selectId = useId();
  const options = [
    { value: '', label: t.cronCenter.simpleArchiveNone },
    ...(projects ?? []).filter((project) => project.status !== 'archived')
      .map((project) => ({ value: project.id, label: getProjectDisplayName(project, t) })),
  ];
  if (projectId && (!selected || selected.status === 'archived')) {
    options.push({ value: projectId, label });
  }
  return (
    <FormField label={t.cronCenter.savedRestateArchiveLabel} htmlFor={selectId}>
      <Select value={projectId} options={options} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );
}
