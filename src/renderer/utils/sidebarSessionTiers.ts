// ============================================================================
// sidebarSessionTiers —— 侧栏历史会话三分区（ADR-053 词表落地，批P 第三波）。
// 判据单一真源（禁止 UI 层各自猜）：
//   group.projectId 为空                → 'quick'（快速对话，散会话）
//   project.spacePromotedAt 非空        → 'space'（协作空间，项目的升级形态）
//   其余（有 projectId、未升级）        → 'project'（独立空间）
// meta 尚未拉回的组先按 'project' 落位，meta 到达后重算即可——与分组名/摘要同款异步语义。
// ============================================================================

import type { SidebarProjectMeta } from './sidebarProjectSummary';
import { getSidebarGroupKeyForSession, UNCATEGORIZED_WORKSPACE_KEY, type WorkspaceGroup } from './workspaceGrouping';

export type SidebarSessionTier = 'space' | 'project' | 'quick';

/** 分区顺序固定：协作空间 → 独立空间 → 快速对话（ADR-053）。 */
export const SIDEBAR_SESSION_TIER_ORDER: readonly SidebarSessionTier[] = ['space', 'project', 'quick'];

export interface SidebarSessionTierSection {
  tier: SidebarSessionTier;
  groups: WorkspaceGroup[];
  /** 分区内会话总数（过滤态下即命中数），节头计数用。 */
  sessionCount: number;
}

export function resolveSidebarGroupTier(
  group: Pick<WorkspaceGroup, 'projectId'>,
  projectMetaById: Record<string, SidebarProjectMeta>,
): SidebarSessionTier {
  const projectId = group.projectId?.trim();
  if (!projectId) {
    return 'quick';
  }
  return projectMetaById[projectId]?.spacePromotedAt != null ? 'space' : 'project';
}

/**
 * 空间自己的目录是 Neo 任务文件夹时，emptyCollaborationSpaces 给合成的空组取键会落到快速对话键上
 * （取键时不知道这是空间）；这里改回项目键，免得和快速对话共用按键记的展开、抽屉等状态。
 * 空间里会话的归组在分组时就按空间目录处理了（groupByWorkspace 的 spaceProjectIds）。
 */
function rekeyEmptySpaceGroups(groups: WorkspaceGroup[]): WorkspaceGroup[] {
  let changed = false;
  const result = groups.map((group) => {
    const projectId = group.projectId?.trim();
    if (group.isUncategorized || group.key !== UNCATEGORIZED_WORKSPACE_KEY || !projectId) return group;
    changed = true;
    return { ...group, key: getSidebarGroupKeyForSession({ projectId }, new Set([projectId])) };
  });
  return changed ? result : groups;
}

/**
 * 分组归位到三分区：只重排组的分桶，**组间相对顺序与组内会话排序一律不动**
 * （沿用 groupByWorkspace 的活动度排序；过滤态下「命中即显」的过滤结果同样按 tier 归位）。
 * 空分区整节省略（含节头）——返回数组里根本没有它。
 */
export function buildSidebarSessionTierSections(
  groups: WorkspaceGroup[],
  projectMetaById: Record<string, SidebarProjectMeta>,
): SidebarSessionTierSection[] {
  const byTier = new Map<SidebarSessionTier, WorkspaceGroup[]>();
  for (const group of rekeyEmptySpaceGroups(groups)) {
    const tier = resolveSidebarGroupTier(group, projectMetaById);
    const bucket = byTier.get(tier);
    if (bucket) {
      bucket.push(group);
    } else {
      byTier.set(tier, [group]);
    }
  }
  return SIDEBAR_SESSION_TIER_ORDER.flatMap((tier) => {
    const tierGroups = byTier.get(tier);
    if (!tierGroups || tierGroups.length === 0) return [];
    // 快速对话层：无组头的未分类会话排最前，否则会视觉并入上方有头的文件夹组（收起该文件夹时像收起失效）。
    if (tier === 'quick') {
      tierGroups.sort((a, b) => Number(b.isUncategorized) - Number(a.isUncategorized));
    }
    return [
      {
        tier,
        groups: tierGroups,
        sessionCount: tierGroups.reduce((total, group) => total + group.sessions.length, 0),
      },
    ];
  });
}
