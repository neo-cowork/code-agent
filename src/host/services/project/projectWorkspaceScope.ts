import { UNSORTED_PROJECT_ID, type WorkspaceScope } from '../../../shared/contract/project';
import { resolveBackgroundWorkspaceAuthority } from '../../runtime/workspaceAuthority';
import { createWorkspaceScope, workspacePathIdentity } from '../../runtime/workspaceScope';
import type { ProjectRepository } from '../core/repositories/ProjectRepository';
import { createLogger } from '../infra/logger';
import { ProjectSourceTrustError } from './projectSourceTrustError';
import { sourceTrustFailureKind } from './projectUpdateError';

// Database startup needs the same authority checks before ProjectService and
// its database singleton are initialized. Keep this read independent of both.
export function readProjectWorkspaceScope(
  repo: Pick<ProjectRepository, 'getProject' | 'listSources'>,
  projectId: string,
): WorkspaceScope | undefined {
  const project = repo.getProject(projectId);
  if (!project || project.id === UNSORTED_PROJECT_ID) return undefined;
  const sources = repo.listSources(projectId);
  if (sources.length === 0) return undefined;
  for (const source of sources) {
    const identity = workspacePathIdentity(source.canonicalPath);
    const failureKind = sourceTrustFailureKind(source, identity);
    if (failureKind) throw new ProjectSourceTrustError(failureKind, source.path);
  }
  const scope = createWorkspaceScope(projectId, sources.map((source) => ({
    sourceId: source.id,
    path: source.canonicalPath,
    role: source.role,
    access: source.access,
    identityDev: source.identityDev,
    identityIno: source.identityIno,
    identityBirthtimeNs: source.identityBirthtimeNs,
  })));
  // 存量数据库可能已含 #1075 前静默铸造的 $HOME 项目。派生 scope 时重新走同一份
  // 宽度校验，保证这些行即便还在库中也绝不会成为 run 的写边界。
  if (scope.roots.some((root) => !resolveBackgroundWorkspaceAuthority({ workspace: root.path }))) {
    createLogger('ProjectService').warn('[ProjectService] rejected unsafe Project Source while deriving workspace scope', {
      projectId,
      primaryRoot: scope.primaryRoot,
    });
    return undefined;
  }
  return resolveBackgroundWorkspaceAuthority({ workspaceScope: scope });
}
