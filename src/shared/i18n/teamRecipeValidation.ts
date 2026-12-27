export const teamRecipeValidationCopy = {
  zh: {
    unknownLead: (roleId: string) => `lead roleId 不可解析：${roleId || '(空)'}`,
    emptyBrief: 'lead 的 briefTemplate 为空',
    emptyMembers: 'members 不能为空',
    leadCollision: (roleId: string) => `lead roleId 与 member 键重复：${roleId}`,
    duplicateMembers: (keys: string) => `member 键重复：${keys}（同角色多实例请给不同 id）`,
    unknownMember: (roleId: string) => `member roleId 不可解析：${roleId || '(空)'}`,
    emptyTask: (member: string) => `member ${member} 的 taskTemplate 为空`,
    unknownDependency: (member: string, dependency: string) => `member ${member} 依赖不存在的 ${dependency}`,
    cycle: 'dependsOn 存在环',
  },
  en: {
    unknownLead: (roleId: string) => `The team lead could not be found: ${roleId || '(empty)'}`,
    emptyBrief: 'Add a brief for the team lead.',
    emptyMembers: 'Add at least one team member.',
    leadCollision: (roleId: string) => `The team lead and a team member share the same ID: ${roleId}`,
    duplicateMembers: (keys: string) => `Team members share the same ID: ${keys}. Give each member a different ID.`,
    unknownMember: (roleId: string) => `The role for a team member could not be found: ${roleId || '(empty)'}`,
    emptyTask: (member: string) => `Add a task for team member ${member}.`,
    unknownDependency: (member: string, dependency: string) => `Team member ${member} depends on a member that does not exist: ${dependency}`,
    cycle: 'Some team members are waiting on one another in a loop.',
  },
};
