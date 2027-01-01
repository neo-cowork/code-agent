// Shared cron editor restatement and urgency-rule copy.
export const cronRoutineRestateZh = {
  // 内置维护任务分组（N-FIX-CRON-LIST-BUILTIN-MAINTENANCE-MIXED-WITH-USER-JOBS）；cronCenter.ts 已到 max-lines，新键放这里随 spread 合入
  builtinGroupTitle: '系统自动维护（{count}）',
  builtinMaintenanceNote: '这是系统自动维护任务，不是你创建的；可以暂停或立即运行，不能修改或删除。',
  savedRestateTitle: '已保存 · 这个自动化会这样做',
  savedRestateDone: '完成',
  savedRestateWhenEvent: '有新消息到达时',
  savedRestateRolePrefix: '由 {role} 执行：',
  // 停用副本的第四行「状态」（N-ROLE-ROUTINE-RESTATE-FU1-FU1）
  savedRestateStatusLabel: '状态',
  savedRestateStatusPaused: '当前已停用，点启用后才会按时跑',
  // 产出归档行（N-FIX-CRON-CONFIRM-CARD-OMITS-ARCHIVE-PROJECT）
  savedRestateArchiveLabel: '产出归档到',
  savedRestateArchiveUnknown: '所选项目（名称暂时读不到）',
  archiveProjectArchived: '{name}（已归档）',
  archiveProjectMissing: '找不到原项目，可以在「编辑」中重新选择。',
  // 保存前确认卡（N-CRON-MORNING-TRIAGE-REST1）：无角色任务先复述再落库；
  // 行文案复用 chatInput 的 scheduleConfirm（what/when/notifyWhen/result）
  pendingRestateTitle: '保存前确认 · 这个自动化会这样做',
  pendingRestateHint: '现在还没有创建任何任务，核对无误再保存；想改就返回。',
  pendingRestateHintUpdate: '改动还没有保存，核对无误再确认；想改就返回。',
  pendingRestateConfirm: '确认保存',
  pendingRestateBack: '返回修改',
  // 手动编辑器 Agent 动作：自定义紧急判据（N-CRON-MORNING-TRIAGE-URGENCY-RULE）
  urgencyCriteriaLabel: '紧急判据（可选）',
  urgencyCriteriaPlaceholder: '例如：只有老板发来的邮件算今天必须处理',
  simpleTimeAutoHint: '已按你写的「{word}」设为 {time}，不合适可以直接改',
  urgencyCriteriaHint: '设置后，非今日必办（可以稍后 / 仅供参考）的运行不再弹通知，结果在「自动化」→「运行记录」里。',
};

export const cronRoutineRestateEn = {
  builtinGroupTitle: 'System maintenance ({count})',
  builtinMaintenanceNote: 'Automatic system maintenance, not created by you. You can pause or run it now, but not change or delete it.',
  savedRestateTitle: 'Saved · what this automation will do',
  savedRestateDone: 'Done',
  savedRestateWhenEvent: 'When a new message arrives',
  savedRestateRolePrefix: 'Run by {role}: ',
  savedRestateStatusLabel: 'Status',
  savedRestateStatusPaused: 'Currently paused — it will only run on schedule after you turn it on.',
  savedRestateArchiveLabel: 'Archive output to',
  savedRestateArchiveUnknown: 'The project you picked (name unavailable)',
  archiveProjectArchived: '{name} (archived)',
  archiveProjectMissing: 'The original project could not be found. You can choose another in Edit.',
  pendingRestateTitle: 'Before saving · what this automation will do',
  pendingRestateHint: 'Nothing is created yet — check it over, then save. Or go back and edit.',
  pendingRestateHintUpdate: 'Your changes are not saved yet — check them, then confirm. Or go back and edit.',
  pendingRestateConfirm: 'Save it',
  pendingRestateBack: 'Back to edit',
  urgencyCriteriaLabel: 'Urgency rule (optional)',
  urgencyCriteriaPlaceholder: 'e.g. only mail from my boss counts as must-do today',
  simpleTimeAutoHint: 'Set to {time} because your task says “{word}” — change it if you like',
  urgencyCriteriaHint: 'With a rule set, non-urgent runs (can wait / FYI) skip notifications. Find their results in Automations → Run history.',
};
