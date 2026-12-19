export const connectorRecoveryZh = {
  connectorRecovery: {
    denied: '访问受限',
    settingsUnavailable: {
      automation: '无法打开系统设置。请手动前往“系统设置 > 隐私与安全性 > 自动化”。',
      calendars: '无法打开系统设置。请手动前往“系统设置 > 隐私与安全性 > 日历”。',
    },
    // 新邮件触发的「没授权」专用（CronMailEventFields）：这里紧挨着「重试」按钮，
    // 所以直接点名下一步；设置页/工作台的同款提示走 automation_not_authorized（那边是「再检查一次」）。
    mailTriggerDenied: 'Agent Neo 还没有被允许读取“邮件”。请在“系统设置 > 隐私与安全性 > 自动化”里打开 Agent Neo 下面的“邮件”开关，然后点击“重试”。',
    unchecked: { detail: '{name}已启用，等待检查授权。', hint: '请先检查访问权限。检查时可能会打开本地应用或显示系统授权提示。' },
    failed: { detail: '{name}的访问检查失败。', hint: '请打开本地应用，确认已登录并允许访问，再检查一次。' },
    disconnected: { detail: '{name}当前未连接。', hint: '请先启用连接器，再检查访问权限。' },
    repair: '修复权限',
    openApp: '打开本地应用',
    openConnectorSettings: '打开连接器设置',
    retry: '启用/重试',
    disconnectedFeedback: '已断开连接器，后续消息将不再使用它。',
    removedFeedback: '已移除连接器。你可以在连接器设置中重新启用。',
    readyFeedback: '连接器可用，下条消息可以使用它。',
    retryFeedback: '已启用或刷新连接器。请检查访问权限。',
    probeFeedback: '已检查访问权限。如果仍然无法使用，请打开本地应用确认登录和系统授权。',
    repairFeedback: '已尝试修复权限。恢复访问后，下条消息可以使用连接器。',
    openAppFeedback: '已打开本地应用。请启用连接器并检查访问权限。',
    openConnectorSettingsFeedback: '已打开连接器设置。启用后请检查访问权限。',
    openedFeedback: '在系统设置里允许访问后，请回到这里检查一次，再重新发送。',
    sheet: {
      kind: '连接器',
      selected: '当前消息已选',
      blocked: '阻塞原因',
      actions: '可用操作',
    },
  },
};

export const connectorRecoveryEn: typeof connectorRecoveryZh = {
  connectorRecovery: {
    denied: 'Access restricted',
    settingsUnavailable: {
      automation: 'Could not open System Settings. Go to System Settings > Privacy & Security > Automation.',
      calendars: 'Could not open System Settings. Go to System Settings > Privacy & Security > Calendars.',
    },
    mailTriggerDenied: 'Agent Neo has not been allowed to read Mail yet. Turn on Mail for Agent Neo in System Settings under Privacy & Security > Automation, then click Retry.',
    unchecked: { detail: '{name} is enabled and waiting for a permission check.', hint: 'Check access first. The check may open the local app or display a system permission prompt.' },
    failed: { detail: 'The access check for {name} failed.', hint: 'Open the local app, confirm you are signed in and access is allowed, then check again.' },
    disconnected: { detail: '{name} is disconnected.', hint: 'Enable the connector, then check access.' },
    repair: 'Repair permissions',
    openApp: 'Open local app',
    openConnectorSettings: 'Open connector settings',
    retry: 'Enable or retry',
    disconnectedFeedback: 'The connector was disconnected. Future messages will no longer use it.',
    removedFeedback: 'The connector was removed. You can enable it again in connector settings.',
    readyFeedback: 'The connector is ready for your next message.',
    retryFeedback: 'The connector was enabled or refreshed. Check access to continue.',
    probeFeedback: 'Access was checked. If it still fails, open the local app and confirm sign-in and system permissions.',
    repairFeedback: 'Permission repair was attempted. Once access is restored, your next message can use the connector.',
    openAppFeedback: 'The local app was opened. Enable the connector and check access.',
    openConnectorSettingsFeedback: 'Connector settings are open. Enable the connector and then check access.',
    openedFeedback: 'After allowing access in System Settings, come back, check access, and resend your message.',
    sheet: {
      kind: 'Connector',
      selected: 'Selected for this message',
      blocked: 'Why access is blocked',
      actions: 'Available actions',
    },
  },
};
