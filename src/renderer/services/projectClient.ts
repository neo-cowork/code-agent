// ============================================================================
// projectClient - 渲染层项目空间 domain API 封装（P0-2）
// ============================================================================
//
// 走 ipcService.invokeDomain(IPC_DOMAINS.PROJECT, action, payload)，桌面原生 IPC
// 与 HTTP 双链路统一（见 内部文档 §5.3）。
// ============================================================================

import { IPC_DOMAINS } from '@shared/ipc';
import type {
  CloudCollabCard,
  CloudSpacePromotion,
  CollabCardSyncReport,
  CreateSpaceInput,
  CreateProjectInput,
  Project,
  ProjectArtifact,
  ProjectCapabilityKind,
  ProjectCapabilitySelection,
  ProjectDetail,
  ProjectGoal,
  ProjectGoalStatus,
  ProjectInvite,
  ProjectMember,
  ProjectRoleLink,
  ProjectSourceGitState,
  ProjectStatus,
  ProjectWithActivity,
  UpdateProjectInput,
} from '@shared/contract/project';
import type { ArtifactIssue, ArtifactIssueStatus } from '@shared/contract/productClosure';
import ipcService, { DomainInvokeError } from './ipcService';
import { notifyProjectSpaceList } from './projectSpaceListEvents';

export async function listProjects(includeArchived = false): Promise<Project[]> {
  return ipcService.invokeDomain<Project[]>(IPC_DOMAINS.PROJECT, 'list', { includeArchived });
}

/** 项目列表页数据源：项目 + 活跃 topic 数 + 最近活动时间；spacesOnly=true 只回显式空间 */
export async function listProjectsWithActivity(includeArchived = false, spacesOnly = false): Promise<ProjectWithActivity[]> {
  return ipcService.invokeDomain<ProjectWithActivity[]>(IPC_DOMAINS.PROJECT, 'listWithActivity', { includeArchived, spacesOnly });
}

/** 新建显式协作空间；撞已有 workspace 项目时 host 侧自动升级并返回该项目 */
export async function createSpace(input: CreateSpaceInput): Promise<Project> {
  const project = await ipcService.invokeDomain<Project>(IPC_DOMAINS.PROJECT, 'createSpace', input);
  notifyProjectSpaceList('created');
  return project;
}

/** 将已有普通项目升级为显式协作空间；项目带目录且含危险项时需 trustAcknowledged 知情确认 */
export async function promoteToSpace(
  projectId: string,
  opts?: { trustAcknowledged?: boolean },
): Promise<Project> {
  const project = await ipcService.invokeDomain<Project>(IPC_DOMAINS.PROJECT, 'promoteToSpace', {
    projectId,
    trustAcknowledged: opts?.trustAcknowledged,
  });
  notifyProjectSpaceList('promoted');
  return project;
}

/** 升级为云协作空间：创建云项目壳并写回本地映射；失败 error.message 已是人话（host 侧映射） */
export async function promoteToCloudSpace(projectId: string): Promise<CloudSpacePromotion> {
  return ipcService.invokeDomain<CloudSpacePromotion>(IPC_DOMAINS.PROJECT, 'promoteToCloudSpace', { projectId });
}

/** owner 创建空间邀请码；失败 error.message 已是人话，toast 直接展示 */
export async function createInvite(
  projectId: string,
  opts: { expiresInHours: number; maxUses: number },
): Promise<ProjectInvite> {
  return ipcService.invokeDomain<ProjectInvite>(IPC_DOMAINS.PROJECT, 'createInvite', {
    projectId,
    expiresInHours: opts.expiresInHours,
    maxUses: opts.maxUses,
  });
}

/** 读取云协作空间成员卡（仅 cloudProjectId 非空的空间可用） */
export async function listMembers(projectId: string): Promise<ProjectMember[]> {
  return ipcService.invokeDomain<ProjectMember[]>(IPC_DOMAINS.PROJECT, 'listMembers', { projectId });
}

/** 读取其他成员共享的云端只读卡元数据（仅云空间可用；host 已剔除本机卡，readonly 恒 true） */
export async function listCloudCards(projectId: string): Promise<CloudCollabCard[]> {
  return ipcService.invokeDomain<CloudCollabCard[]>(IPC_DOMAINS.PROJECT, 'listCloudCards', { projectId });
}

/** 重新推送本机卡元数据到云端；失败 error.message 已是人话，直接展示 */
export async function resyncCloudCards(projectId: string): Promise<CollabCardSyncReport> {
  return ipcService.invokeDomain<CollabCardSyncReport>(IPC_DOMAINS.PROJECT, 'resyncCloudCards', { projectId });
}

/** 项目级能力选用清单（connector 等 kind 维度；skill 走 SKILL IPC 覆盖模型） */
export async function listCapabilitySelections(projectId: string): Promise<ProjectCapabilitySelection[]> {
  return ipcService.invokeDomain<ProjectCapabilitySelection[]>(IPC_DOMAINS.PROJECT, 'listCapabilitySelections', { projectId });
}

export async function selectCapability(
  projectId: string,
  kind: ProjectCapabilityKind,
  capabilityId: string,
): Promise<ProjectCapabilitySelection> {
  return ipcService.invokeDomain<ProjectCapabilitySelection>(IPC_DOMAINS.PROJECT, 'selectCapability', {
    projectId,
    kind,
    capabilityId,
  });
}

export async function unselectCapability(
  projectId: string,
  kind: ProjectCapabilityKind,
  capabilityId: string,
): Promise<{ removed: boolean }> {
  return ipcService.invokeDomain<{ removed: boolean }>(IPC_DOMAINS.PROJECT, 'unselectCapability', {
    projectId,
    kind,
    capabilityId,
  });
}

export async function createProject(input: CreateProjectInput): Promise<Project> {
  return ipcService.invokeDomain<Project>(IPC_DOMAINS.PROJECT, 'create', input);
}

export async function getProjectDetail(projectId: string): Promise<ProjectDetail> {
  return ipcService.invokeDomain<ProjectDetail>(IPC_DOMAINS.PROJECT, 'detail', { projectId });
}

// A missing primary normally fails the host's trust or writability check even
// when adding an additional source. In that case submit the final set atomically
// under the same revision and all of updateProject's normal safeguards.
export async function replaceMissingProjectFolder(projectId: string, path: string): Promise<ProjectDetail> {
  const detail = await getProjectDetail(projectId);
  const { project, sources } = detail;
  const old = sources.find(source => source.role === 'primary');
  if (old?.trustFailureKind !== 'source_missing') throw new Error('Primary folder changed');
  const revision = project.sourceRevision ?? 0;
  let added: ProjectDetail;
  try {
    added = await ipcService.invokeDomain<ProjectDetail>(IPC_DOMAINS.PROJECT, 'addSource', { projectId, revision, path });
  } catch (error) {
    if (!(error instanceof DomainInvokeError)) throw error;
    // Folder trust resolves the retained primary with realpath before it
    // can return a typed trust error for a deleted directory.
    const missingPath = error.code === 'PROJECT_ERROR' && error.message.startsWith('ENOENT:');
    if (!missingPath && error.code !== 'PROJECT_UPDATE_FOLDER_TRUST'
      && error.code !== 'PROJECT_UPDATE_PRIMARY_UNWRITABLE') throw error;
    return updateProject({
      projectId, revision, name: project.name, description: project.description,
      sources: sources.map(source => source.id === old.id
        ? { path, role: 'primary', access: 'read_write' }
        : { id: source.id, path: source.path, role: source.role, access: source.access, trustState: source.trustState }),
    });
  }
  const next = added.sources.find(source => !sources.some(existing => existing.id === source.id));
  if (!next) throw new Error('Missing added source');
  const promoted = await ipcService.invokeDomain<ProjectDetail>(IPC_DOMAINS.PROJECT, 'setPrimarySource', {
    projectId, revision: added.project.sourceRevision, sourceId: next.id,
  });
  return ipcService.invokeDomain<ProjectDetail>(IPC_DOMAINS.PROJECT, 'removeSource', {
    projectId, revision: promoted.project.sourceRevision, sourceId: old.id,
  });
}

export async function getProjectSourceGitStates(projectId: string): Promise<ProjectSourceGitState[]> {
  return ipcService.invokeDomain<ProjectSourceGitState[]>(IPC_DOMAINS.PROJECT, 'gitStates', { projectId });
}

export async function updateProject(input: UpdateProjectInput): Promise<ProjectDetail> {
  return ipcService.invokeDomain<ProjectDetail>(IPC_DOMAINS.PROJECT, 'updateProject', input);
}

export async function getProjectArtifacts(projectId: string, limit?: number): Promise<ProjectArtifact[]> {
  return ipcService.invokeDomain<ProjectArtifact[]>(IPC_DOMAINS.PROJECT, 'artifacts', { projectId, limit });
}

export async function getArtifactIssuesByArtifactId(
  artifactIds: string[],
  opts: { status?: ArtifactIssueStatus; limit?: number } = {},
): Promise<Record<string, ArtifactIssue[]>> {
  if (artifactIds.length === 0) return {};
  return ipcService.invokeDomain<Record<string, ArtifactIssue[]>>(IPC_DOMAINS.PROJECT, 'artifactIssues', {
    artifactIds,
    status: opts.status,
    limit: opts.limit,
  });
}

export async function renameProject(projectId: string, name: string): Promise<Project> {
  const project = await ipcService.invokeDomain<Project>(IPC_DOMAINS.PROJECT, 'rename', { projectId, name });
  notifyProjectSpaceList('renamed');
  return project;
}

export async function setProjectDescription(projectId: string, description: string | null): Promise<Project> {
  return ipcService.invokeDomain<Project>(IPC_DOMAINS.PROJECT, 'setDescription', { projectId, description });
}

export async function setProjectStatus(projectId: string, status: ProjectStatus): Promise<Project> {
  const project = await ipcService.invokeDomain<Project>(IPC_DOMAINS.PROJECT, 'setStatus', { projectId, status });
  notifyProjectSpaceList('status');
  return project;
}

export async function deleteProject(projectId: string): Promise<{ deleted: boolean }> {
  const result = await ipcService.invokeDomain<{ deleted: boolean }>(IPC_DOMAINS.PROJECT, 'deleteProject', { projectId });
  notifyProjectSpaceList('deleted');
  return result;
}

export async function addProjectGoal(
  projectId: string,
  goal: string,
  opts?: { verify?: string; review?: string },
): Promise<ProjectGoal> {
  return ipcService.invokeDomain<ProjectGoal>(IPC_DOMAINS.PROJECT, 'addGoal', {
    projectId,
    goal,
    verify: opts?.verify ?? null,
    review: opts?.review ?? null,
  });
}

export async function updateProjectGoalStatus(
  goalId: string,
  status: ProjectGoalStatus,
  opts?: { lastRunSessionId?: string | null },
): Promise<ProjectGoal> {
  return ipcService.invokeDomain<ProjectGoal>(IPC_DOMAINS.PROJECT, 'updateGoalStatus', {
    goalId,
    status,
    lastRunSessionId: opts?.lastRunSessionId,
  });
}

export async function addProjectRole(projectId: string, roleId: string): Promise<ProjectRoleLink> {
  return ipcService.invokeDomain<ProjectRoleLink>(IPC_DOMAINS.PROJECT, 'addRole', { projectId, roleId });
}

export async function removeProjectRole(projectId: string, roleId: string): Promise<{ removed: boolean }> {
  return ipcService.invokeDomain<{ removed: boolean }>(IPC_DOMAINS.PROJECT, 'removeRole', { projectId, roleId });
}
