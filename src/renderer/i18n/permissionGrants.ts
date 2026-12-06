// ============================================================================
// Unified permission ledger copy
// ============================================================================

export const permissionGrantsZh = {
  title: '你授权过的权限',
  description: '这里列出你给 Neo 的授权和保存的连接器设置，你可以逐项撤销。',
  empty: '还没有已保存的授权或连接器设置。',
  kind: { app: '电脑操作', toolTarget: '外部动作', toolSession: '会话内放行', toolTimed: '限时放行' },
  scope: { always: '始终', conversation: '本次对话', run: '本次任务', hours24: '24 小时内', automation: '自动化「{title}」' },
  preset: '预设：{level}',
  readOnly: '只读',
  targetLabel: '对象：{target}',
  grantedOn: '授权于 {date}',
  expiresOn: '有效期至 {date}',
  remainingHours: '剩余 {n} 小时',
  remainingMinutes: '剩余 {n} 分钟',
  revoke: '撤销',
};

export const permissionGrantsEn = {
  title: 'Permissions you have granted',
  description: 'Review and revoke individual permissions and saved connector settings.',
  empty: 'No saved permissions or connector settings yet.',
  kind: { app: 'Computer use', toolTarget: 'External action', toolSession: 'Conversation allow', toolTimed: 'Temporary allow' },
  scope: { always: 'Always', conversation: 'This conversation', run: 'This task', hours24: '24 hours', automation: 'Automation "{title}"' },
  preset: 'Preset: {level}',
  readOnly: 'Read-only',
  targetLabel: 'Target: {target}',
  grantedOn: 'Granted {date}',
  expiresOn: 'Valid until {date}',
  remainingHours: '{n} h left',
  remainingMinutes: '{n} min left',
  revoke: 'Revoke',
};
