import { teamRecipeValidationCopy } from '../i18n/teamRecipeValidation';
import { TEAM_CHECK_GRAPH_INVALID } from '../constants/teamCheck';
import type { SkillCategory } from './skillRepository';

export const TEAM_LEAD_METADATA_KEY = 'teamLead';

export interface PersistedTeamLead {
  roleId: string;
  recipeId: string;
  setAt: number;
}

export function readPersistedTeamLead(
  metadata: Record<string, unknown> | undefined,
): PersistedTeamLead | null {
  const raw = metadata?.[TEAM_LEAD_METADATA_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const marker = raw as Record<string, unknown>;
  if (typeof marker.roleId !== 'string' || marker.roleId.length === 0) return null;
  if (typeof marker.recipeId !== 'string' || marker.recipeId.length === 0) return null;
  if (typeof marker.setAt !== 'number') return null;
  return {
    roleId: marker.roleId,
    recipeId: marker.recipeId,
    setAt: marker.setAt,
  };
}

export interface TeamRecipeMember {
  /** Independent attribution check on this member's sole dependency. */
  checkSource?: string;
  /** member-local 唯一键，dependsOn 引用它（同角色多实例时区分）；缺省视为 roleId */
  id?: string;
  /** 可解析的持久化角色 id（roles/<id>/ 目录名，内置或用户建） */
  roleId: string;
  /** 任务模板，含 {topic} 占位，启动时（E4-2）填用户输入的主题 */
  taskTemplate: string;
  /** 依赖的其它 member（引用其 id ?? roleId）；构成 DAG，禁止环 */
  dependsOn?: string[];
}

interface TeamRecipeLead {
  /** 主理人角色（可解析的持久化角色 id） */
  roleId: string;
  /** 含 {topic} 的主理人 SOP 简报 */
  briefTemplate: string;
}

export interface TeamRecipe {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  members: TeamRecipeMember[];
  lead?: TeamRecipeLead;
  tags?: string[];
  /** 快捷开场 prompt（一句话真实协作场景，点击预选团队并填进输入框）；仅内置配方携带 */
  quickPrompts?: string[];
}

export interface TeamRecipeValidationError {
  recipeId: string;
  code: TeamRecipeValidationErrorCode;
  reason: string;
}

type TeamRecipeValidationErrorCode =
  | 'unresolvable-role'
  | 'empty-members'
  | 'duplicate-member-key'
  | 'missing-brief'
  | 'lead-member-collision'
  | 'unknown-dependency'
  | 'cycle'
  | 'invalid-check'
  | 'empty-task';

/** 每个 member 的解析键（dependsOn 的引用目标） */
export function teamRecipeMemberKey(member: TeamRecipeMember): string {
  return member.id ?? member.roleId;
}

/**
 * 上架硬门：配方合法才准用。返回错误列表（空=合法），类比 validateBuiltinRolePack。
 * knownRoleIds = 当前可解析的持久化角色 id 全集（内置+用户建）。
 */
export function validateTeamRecipe(
  recipe: TeamRecipe,
  knownRoleIds: ReadonlySet<string> | readonly string[],
  language: 'zh' | 'en' = 'zh',
): TeamRecipeValidationError[] {
  const copy = teamRecipeValidationCopy[language];
  const known = knownRoleIds instanceof Set ? knownRoleIds : new Set(knownRoleIds);
  const errors: TeamRecipeValidationError[] = [];
  const err = (code: TeamRecipeValidationErrorCode, reason: string) => errors.push({ recipeId: recipe.id, code, reason });

  if (recipe.lead) {
    if (!recipe.lead.roleId || !known.has(recipe.lead.roleId)) {
      err('unresolvable-role', copy.unknownLead(recipe.lead.roleId));
    }
    if (!recipe.lead.briefTemplate.trim()) {
      err('missing-brief', copy.emptyBrief);
    }
  }

  if (!recipe.members.length) err('empty-members', copy.emptyMembers);

  const keys = recipe.members.map(teamRecipeMemberKey);
  if (recipe.lead && keys.includes(recipe.lead.roleId)) {
    err('lead-member-collision', copy.leadCollision(recipe.lead.roleId));
  }

  const duplicateKeys = keys.filter((key, index) => keys.indexOf(key) !== index);
  if (duplicateKeys.length) {
    err('duplicate-member-key', copy.duplicateMembers([...new Set(duplicateKeys)].join(', ')));
  }

  for (const member of recipe.members) {
    if (!member.roleId || !known.has(member.roleId)) {
      err('unresolvable-role', copy.unknownMember(member.roleId));
    }
    if (!member.taskTemplate.trim()) {
      err('empty-task', copy.emptyTask(teamRecipeMemberKey(member)));
    }
    for (const dependency of member.dependsOn ?? []) {
      if (!keys.includes(dependency)) {
        err('unknown-dependency', copy.unknownDependency(teamRecipeMemberKey(member), dependency));
      }
    }
  }

  const reviews = recipe.members.filter(m => m.checkSource !== undefined);
  if (reviews.length) {
    const authors = recipe.members.filter(m => m.checkSource === undefined);
    if (!recipe.lead || authors.length !== reviews.length
      || reviews.some(m => typeof m.checkSource !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N}._ -]{0,100}\.md$/u.test(m.checkSource)
        || m.dependsOn?.length !== 1)
      || authors.some(a => a.dependsOn?.length || reviews.filter(r =>
        r.dependsOn?.[0] === teamRecipeMemberKey(a) && r.roleId !== a.roleId).length !== 1)) {
      err('invalid-check', TEAM_CHECK_GRAPH_INVALID);
    }
  }

  const graph = new Map<string, string[]>();
  for (const member of recipe.members) {
    graph.set(
      teamRecipeMemberKey(member),
      (member.dependsOn ?? []).filter((dependency) => keys.includes(dependency)),
    );
  }

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  const hasCycle = (node: string): boolean => {
    color.set(node, GRAY);
    for (const next of graph.get(node) ?? []) {
      const nextColor = color.get(next) ?? WHITE;
      if (nextColor === GRAY) return true;
      if (nextColor === WHITE && hasCycle(next)) return true;
    }
    color.set(node, BLACK);
    return false;
  };

  for (const key of keys) {
    if ((color.get(key) ?? WHITE) === WHITE && hasCycle(key)) {
      err('cycle', copy.cycle);
      break;
    }
  }

  return errors;
}
