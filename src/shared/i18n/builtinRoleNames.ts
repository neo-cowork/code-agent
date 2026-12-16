// Presentation only: role ids, @-command tokens and persisted text keep the original names.
// English UI shows built-in experts by pinyin nickname + English profession; user-created roles are untouched.
const BUILTIN_ROLE_EN: Readonly<Record<string, { name: string; profession: string }>> = {
  数据分析师: { name: 'Zhiwei', profession: 'Data Analyst' },
  牧之: { name: 'Muzhi', profession: 'Senior Product Manager' },
  溯真: { name: 'Suzhen', profession: 'Competitive & Market Intelligence Analyst' },
  青禾: { name: 'Qinghe', profession: 'Content Lead' },
  明镜: { name: 'Mingjing', profession: 'Project Retrospective Advisor' },
  持衡: { name: 'Chiheng', profession: 'Contract Review Advisor' },
  记言: { name: 'Jiyan', profession: 'Meeting Notes & Admin Assistant' },
  万卷: { name: 'Wanjuan', profession: 'Literature Review Researcher' },
  岚析: { name: 'Lanxi', profession: 'Growth Analyst' },
  映川: { name: 'Yingchuan', profession: 'Visual Designer' },
  研究员: { name: 'Researcher', profession: 'Researcher' },
};

// Some surfaces only hold the zh display name (agent.name, memberName, speaker labels), not the roleId.
const BUILTIN_ROLE_ALIAS: Readonly<Record<string, string>> = { 知微: '数据分析师' };

export interface RoleNameParts {
  name: string;
  profession?: string;
}

export function localizeBuiltinRole(roleId: string, parts: RoleNameParts, lang: string): RoleNameParts {
  if (lang !== 'en') return parts;
  const key = Object.hasOwn(BUILTIN_ROLE_ALIAS, roleId) ? BUILTIN_ROLE_ALIAS[roleId] : roleId;
  if (!Object.hasOwn(BUILTIN_ROLE_EN, key)) return parts;
  const en = BUILTIN_ROLE_EN[key];
  return { name: en.name, profession: parts.profession ? en.profession : parts.profession };
}

const BUILTIN_PROFESSION_ZH: Readonly<Record<string, string>> = {
  资深产品经理: '牧之',
  竞品与市场情报分析师: '溯真',
  内容主理人: '青禾',
  项目复盘顾问: '明镜',
  合同审查顾问: '持衡',
  会议纪要与行政助理: '记言',
  文献综述研究员: '万卷',
  增长分析师: '岚析',
  视觉设计师: '映川',
};

/** For a stored memberName, which is the raw name or the raw profession of the member (render-time only). */
export function localizeStoredMemberName(stored: string, lang: string): string {
  if (lang !== 'en') return stored;
  if (Object.hasOwn(BUILTIN_PROFESSION_ZH, stored)) {
    return BUILTIN_ROLE_EN[BUILTIN_PROFESSION_ZH[stored]].profession;
  }
  return localizeBuiltinRole(stored, { name: stored }, lang).name;
}

const BUILTIN_EN_NAME_TO_ZH: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(BUILTIN_ROLE_EN).map(([zhId, entry]) => [entry.name, zhId]),
);

const LEGACY_ROLE_CADENCE_DESCRIPTION = /^角色主动性：/;
const ROLE_CADENCE_DESCRIPTION_ZH = /^[^\r\n。！？.!?]+ 定时醒来巡检，有值得你知道的事再告诉你$/;
const ROLE_CADENCE_DESCRIPTION_EN = /^[^\r\n。！？.!?]+ checks in on schedule and tells you when something is worth knowing$/;

/** Bidirectional display mapping for stored built-in role names (e.g. `[Cadence] <name>`). */
export function localizeStoredBuiltinRoleName(stored: string, lang: string, roleId?: string): string {
  if (lang === 'en') {
    if (roleId !== undefined) {
      const enName = localizeBuiltinRole(roleId, { name: roleId }, 'en').name;
      if (enName === roleId) return stored;
      return stored === roleId || stored === enName ? enName : stored;
    }
    return localizeBuiltinRole(stored, { name: stored }, 'en').name;
  }
  if (!Object.hasOwn(BUILTIN_EN_NAME_TO_ZH, stored)) return stored;
  const zhId = BUILTIN_EN_NAME_TO_ZH[stored];
  if (roleId !== undefined && roleId !== zhId) return stored;
  return zhId;
}

/** Canonical host/renderer copy for built-in and custom role cadence jobs. */
export function formatRoleCadenceJobCopy(roleId: string, lang: string): { name: string; description: string } {
  if (lang === 'en') {
    const roleName = localizeBuiltinRole(roleId, { name: roleId }, 'en').name;
    return {
      name: `[Cadence] ${roleName}`,
      description: `${roleName} checks in on schedule and tells you when something is worth knowing`,
    };
  }
  return {
    name: `[Cadence] ${roleId}`,
    description: `${roleId} 定时醒来巡检，有值得你知道的事再告诉你`,
  };
}

/** Matches factory zh/en cadence job names for `roleId` while rejecting user-renamed jobs. */
export function isFactoryRoleCadenceName(name: string | undefined, roleId: string): boolean {
  const trimmed = name?.trim();
  if (!trimmed) return true;
  return trimmed === formatRoleCadenceJobCopy(roleId, 'zh').name
    || trimmed === formatRoleCadenceJobCopy(roleId, 'en').name;
}

/** Matches empty, legacy, or factory zh/en cadence descriptions while rejecting custom user edits. */
export function isFactoryRoleCadenceDescription(description: string | undefined, roleId?: string): boolean {
  const trimmed = description?.trim();
  if (!trimmed) return true;
  if (roleId !== undefined) {
    const legacy = { zh: `角色主动性：${roleId} 定时醒来巡检（内部文档）` };
    return trimmed === legacy.zh
      || trimmed === formatRoleCadenceJobCopy(roleId, 'zh').description
      || trimmed === formatRoleCadenceJobCopy(roleId, 'en').description;
  }
  return LEGACY_ROLE_CADENCE_DESCRIPTION.test(trimmed)
    || ROLE_CADENCE_DESCRIPTION_ZH.test(trimmed)
    || ROLE_CADENCE_DESCRIPTION_EN.test(trimmed);
}
