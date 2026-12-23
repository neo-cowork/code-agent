import type { ProjectMemoryPolicy } from '../../shared/contract/project';
import type { SessionMemoryMode } from '../../shared/contract/session';
import { getProjectService } from '../services/project/projectService';

export function resolveProjectMemoryPolicySafe(projectId: string | null | undefined): ProjectMemoryPolicy {
  try {
    return getProjectService().getProjectMemoryPolicy(projectId);
  } catch {
    return 'default';
  }
}

export function resolveEffectiveMemoryMode(
  sessionMemoryMode: SessionMemoryMode | undefined,
  projectMemoryPolicy: ProjectMemoryPolicy,
): SessionMemoryMode {
  return sessionMemoryMode === 'off' || projectMemoryPolicy === 'isolated' ? 'off' : 'auto';
}
