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

// Keep raw revisions for byte-exact restore. Only these fields belong in a comparison.
export function splitSkillRevision(text: string) {
  const normalized = text.replace(/\r\n/g, '\n');
  const header = /^\s*---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  const fields = header?.[1] ?? '';
  return {
    name: /^name:(.*)$/m.exec(fields)?.[1].trim() ?? '',
    description: /^description:(.*)$/m.exec(fields)?.[1].trim() ?? '',
    body: header ? normalized.slice(header[0].length).replace(/^\n/, '') : normalized,
  };
}
