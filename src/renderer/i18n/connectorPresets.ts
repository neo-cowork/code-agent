export const connectorPresetsZh = {
  title: '可以做什么',
  groups: { view: '查看', change: '更改或发送' },
  levels: { allow: '允许', ask: '每次询问', block: '阻止' },
  reads: { mail: '读取邮件', calendar: '查看日程', reminders: '查看提醒事项' },
  restricted: '只有查看和新建本机提醒事项可以免确认。其他操作请选每次询问或阻止。',
  disconnected: '连接器启用并可以使用后，这些设置就会生效。',
  loading: '正在读取操作设置',
  loadFailed: '无法读取操作设置，请重试。',
  saveFailed: '无法保存这项设置，请重试。',
  retry: '重试',
};

export const connectorPresetsEn: typeof connectorPresetsZh = {
  title: 'What it can do',
  groups: { view: 'View', change: 'Change or send' },
  levels: { allow: 'Allow', ask: 'Ask every time', block: 'Block' },
  reads: { mail: 'Read mail', calendar: 'View events', reminders: 'View reminders' },
  restricted: 'Only viewing and creating local reminders can run without confirmation. For other actions, choose Ask every time or Block.',
  disconnected: 'These settings apply once the connector is in use.',
  loading: 'Loading action settings',
  loadFailed: 'Could not load action settings. Try again.',
  saveFailed: 'Could not save this setting. Try again.',
  retry: 'Retry',
};
