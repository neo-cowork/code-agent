export interface RoleSkillHistoryDiff {
  previous: string;
  current: string;
}

export function isRoleSkillMemoryFilename(filename: unknown): filename is string {
  return typeof filename === 'string'
    && filename.startsWith('skill_')
    && filename.endsWith('.md')
    && !/[/\\:\p{Cc}]/u.test(filename);
}
