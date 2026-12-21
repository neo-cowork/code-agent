function permissionText(calendar: string, meetings: string, messages: string, service: string, account: string) {
  return {
    actions: {
      'calendar.events': calendar,
      'meeting.create': meetings,
      'message.send-as-user': messages,
      'http.request': service,
    },
    scopes: {
      openid: account,
      profile: account,
      email: account,
      'https://www.googleapis.com/auth/calendar.events': calendar,
      'im:message.send_as_user': messages,
      meeting: meetings,
    },
  };
}

const zh = permissionText('查看和管理日历日程', '创建会议', '以你的身份发消息', '访问这项服务', '你的账号名称和邮箱');
const en = permissionText('View and manage calendar events', 'Create meetings', 'Send messages as you', 'Access this service', 'Your account name and email');

export const oauthConsentZh = {
  title: '授权连接服务',
  description: '即将在系统浏览器打开授权页。继续前，请确认请求来源和登录后返回的地址。',
  thisComputer: '这台电脑（{host}）',
  authorize: '授权',
  decline: '拒绝',
  emptyValue: '-',
  fields: {
    serverName: '服务',
    serverUrl: '服务地址',
    configSource: '来源',
    scope: '要的权限',
    authorizationServer: '登录服务',
    redirectHost: '登录后返回的地址',
  },
  sources: {
    builtin: 'Neo 自带',
    cloud: 'Neo 推荐',
    user: '你自己添加（所有项目可用）',
    project: '当前项目文件夹里的设置（可能来自他人共享）',
    local: '你在当前项目里的私人设置',
    runtime: '刚在设置里添加',
  },
  otherSource: '其他来源',
  actions: zh.actions,
  otherAction: '连接这项服务',
  scopes: {
    ...zh.scopes,
    read: '查看内容',
    write: '修改内容',
    offline_access: '保持登录',
    'im:message': '收发消息',
  },
  separator: '、',
  otherPermissions: '服务方要求的其他权限',
  defaultAccess: '服务方默认权限',
};

export const oauthConsentEn = {
  title: 'Authorize a connected service',
  description: 'An authorization page will open in your system browser. Confirm the request source and where sign-in returns to before continuing.',
  thisComputer: 'This computer ({host})',
  authorize: 'Authorize',
  decline: 'Decline',
  emptyValue: '-',
  fields: {
    serverName: 'Service',
    serverUrl: 'Service address',
    configSource: 'Added from',
    scope: 'Access requested',
    authorizationServer: 'Sign-in service',
    redirectHost: 'Returns to after sign-in',
  },
  sources: {
    builtin: 'Built into Neo',
    cloud: 'Recommended by Neo',
    user: 'Added by you (all projects)',
    project: "This project folder's settings (may come from someone else)",
    local: 'Your private settings for this project',
    runtime: 'Just added in Settings',
  },
  otherSource: 'Other source',
  actions: en.actions,
  otherAction: 'Connect this service',
  scopes: {
    ...en.scopes,
    read: 'View content',
    write: 'Change content',
    offline_access: 'Stay signed in',
    'im:message': 'Read and send messages',
  },
  separator: ', ',
  otherPermissions: 'Other permissions requested by the service',
  defaultAccess: "The service's default access",
} satisfies typeof oauthConsentZh;
