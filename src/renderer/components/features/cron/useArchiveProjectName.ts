// 归档项目显示名：任务只存 id，确认卡要给人看名字。listProjects 读不到/项目已删
// 都返回 undefined，由 builder 落兜底文案，绝不把 id 当名字。
import { useEffect, useState } from 'react';
import type { Project } from '@shared/contract/project';
import { useI18n } from '../../../hooks/useI18n';
import { listProjects } from '../../../services/projectClient';
import { getProjectDisplayName } from '../../../utils/projectDisplayName';

export function useArchiveProjectName(projectId: string | undefined): string | undefined {
  const { t } = useI18n();
  const id = projectId?.trim() || '';
  const [project, setProject] = useState<Project>();
  useEffect(() => {
    let active = true;
    setProject(undefined);
    if (!id) return;
    listProjects()
      .then((projects) => {
        if (active) setProject(projects.find((candidate) => candidate.id === id));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id]);
  return project?.id === id ? getProjectDisplayName(project, t) : undefined;
}
