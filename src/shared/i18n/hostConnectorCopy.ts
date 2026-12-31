type Locale = 'zh' | 'en';

export type CalendarFailureCopyKey =
  | 'not_authorized' | 'not_found' | 'unavailable' | 'read_failed'
  | 'write_unconfirmed' | 'end_before_start' | 'end_must_follow_start'
  | 'no_writable_calendar' | 'calendar_name_not_found'
  | 'missing_title' | 'missing_start' | 'missing_update' | 'missing_start_for_end';

type ReadReceiptCopy = {
  collections: string;
  items: string;
  emptyCollections: string;
  emptyItems: string;
  status: string;
};

type NativeSummary = {
  access: (count: number, repair: boolean) => string;
  disconnect: string;
  remove: string;
  collections: (count: number) => string;
  items: (count: number) => string;
  detail: (title: string) => string;
};

type HostConnectorCopy = {
  separator: string;
  noSubject: string;
  weekdays: readonly string[];
  now: (time: string, zone: string) => string;
  appleScriptFailure: {
    not_authorized: string;
    awaiting_permission: string;
    not_found: string;
    timeout: string;
    read_failed: string;
  };
  mail: {
    summary: NativeSummary & { accounts: (count: number) => string };
    read: ReadReceiptCopy & {
      accounts: string;
      emptyAccounts: string;
      message: string;
      subject: string;
      sender: string;
      time: string;
      unknownTime: string;
      state: string;
      seen: string;
      unseen: string;
      attachments: (count: number) => string;
      body: string;
      emptyBody: string;
      refreshed: (validity?: number) => string;
    };
    draftBusy: string;
    sendBusy: string;
    sent: string;
    drafted: string;
    sendFailed: string;
    draftFailed: string;
    status: string;
    saved: string;
    unsaved: string;
  };
  reminders: {
    summary: NativeSummary;
    created: string;
    alreadyExists: string;
    reconciledNote: string;
    updated: string;
    deleted: string;
    createFailed: string;
    createUnconfirmed: string;
    createUncertain: string;
    updateFailed: string;
    deleteFailed: string;
    time: string;
    notes: string;
    notSet: string;
    unknownTime: string;
    noTime: string;
    dueLater: string;
    overdue: string;
    days: readonly string[];
    timeContext: (time: string, context: string[]) => string;
    unconfirmed: string;
    partialCreated: (list: string, title: string, reasons: readonly string[]) => string;
    partialMissingTime: string;
    partialMissingNotes: string;
    partialTimeMismatch: string;
    partialNotesMismatch: string;
    uncertainCreated: string;
    read: ReadReceiptCopy;
  };
  approvals: Record<
    | 'mail_send' | 'mail_draft'
    | 'calendar_create_event' | 'calendar_update_event' | 'calendar_delete_event'
    | 'reminders_create' | 'reminders_update' | 'reminders_delete',
    string
  >;
  calendar: {
    created: string;
    updated: string;
    deleted: string;
    createFailed: string;
    updateFailed: string;
    deleteFailed: string;
    unknown: string;
    start: string;
    end: string;
    location: string;
    notes: string;
    withTime: (title: string, time: string) => string;
    failureDetails: Record<CalendarFailureCopyKey, string>;
    availableCalendars: string;
    unknownStart: string;
    unknownEnd: string;
    read: ReadReceiptCopy;
  };
};

const copy: Record<Locale, HostConnectorCopy> = {
  zh: {
    separator: '：',
    noSubject: '(无主题)',
    weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    now: (time, zone) => `现在：${time}；时区：${zone}。以下时间均按该时区显示。`,
    appleScriptFailure: {
      not_authorized: '请在系统设置中允许 Neo 访问此应用。',
      awaiting_permission: '请在 macOS 弹出的窗口中允许访问，然后再问一次。',
      not_found: '找不到所需的项目。',
      timeout: '应用没有及时确认操作。请先查看应用，再决定是否重试。',
      read_failed: '应用未能完成此操作。',
    },
    mail: {
      summary: {
        access: (n, repair) => `Mail ${repair ? '权限修复' : '授权/可用性'}检查通过，${n ? `可访问 ${n} 个账户` : '但没有找到可访问的邮件账户'}`,
        disconnect: 'Mail connector 已断开。',
        remove: 'Mail connector 已移除。',
        collections: n => n ? `找到 ${n} 个邮箱` : '没有找到可访问的邮箱',
        items: n => n ? `找到 ${n} 封邮件` : '没有找到匹配的邮件',
        detail: title => `读取邮件：${title}`,
        accounts: n => n ? `找到 ${n} 个邮件账户` : '没有找到可访问的邮件账户',
      },
      read: {
        accounts: '邮件账户', emptyAccounts: '没有找到可访问的邮件账户。',
        collections: '邮箱列表', emptyCollections: '没有找到可访问的邮箱。',
        items: '邮件列表', emptyItems: '没有找到匹配的邮件。',
        status: '邮件连接状态', message: '邮件', subject: '主题', sender: '发件人',
        time: '时间', unknownTime: '收信时间无法解析', state: '状态', seen: '已读', unseen: '未读',
        attachments: n => `附件：${n} 个`, body: '内容',
        emptyBody: '邮件正文是图片/附件，未能提取出文本。',
        refreshed: validity => `邮箱序号已更新（UIDVALIDITY ${validity}），下面是重新读取的邮件。`,
      },
      draftBusy: '邮件应用正忙，草稿未保存。请稍后重试。',
      sendBusy: '邮件应用正忙，邮件未发送。请稍后重试。',
      sent: '已发送邮件',
      drafted: '已创建邮件草稿',
      sendFailed: '发送邮件失败',
      draftFailed: '创建邮件草稿失败',
      status: '状态',
      saved: '已保存到草稿',
      unsaved: '未保存',
    },
    reminders: {
      summary: {
        access: (n, repair) => `Reminders ${repair ? '权限修复' : '授权/可用性'}检查通过，${n ? `可访问 ${n} 个列表` : '但没有找到可访问的提醒列表'}`,
        disconnect: 'Reminders connector 已断开。',
        remove: 'Reminders connector 已移除。',
        collections: n => n ? `找到 ${n} 个提醒列表` : '没有找到可访问的提醒列表',
        items: n => n ? `找到 ${n} 条提醒` : '没有找到匹配的提醒',
        detail: title => `找到提醒：${title}`,
      },
      created: '已创建提醒',
      alreadyExists: '已创建提醒',
      reconciledNote: 'Note: the create command reported an error, but the reminder already exists in Reminders and was not created again.',
      updated: '已更新提醒',
      deleted: '已删除提醒',
      createFailed: '创建提醒失败',
      createUnconfirmed: '创建提醒未确认',
      createUncertain: '创建提醒结果不确定',
      updateFailed: '更新提醒失败',
      deleteFailed: '删除提醒失败',
      time: '提醒时间',
      notes: '备注',
      notSet: '未设置',
      unknownTime: '无法确认，请在提醒事项中查看',
      noTime: '无提醒时间',
      dueLater: '（未到点）',
      overdue: '（已过点）',
      days: ['今天', '明天', '后天'],
      timeContext: (time, context) => `${time}（${context.join('，')}）`,
      unconfirmed: '创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。',
      partialCreated: (list, title, reasons) => `创建结果未完全确认：提醒事项「${list}」中已存在同名提醒「${title}」（${reasons.join('、')}）。请先在提醒事项中查看并确认，不要重复创建或直接重试。`,
      partialMissingTime: '缺少提醒时间',
      partialMissingNotes: '缺少备注',
      partialTimeMismatch: '提醒时间不一致',
      partialNotesMismatch: '备注不一致',
      uncertainCreated: '创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。',
      read: {
        collections: '可用提醒列表',
        items: '提醒事项',
        emptyCollections: '没有找到可访问的提醒列表。',
        emptyItems: '没有找到匹配的提醒。',
        status: '提醒事项状态',
      },
    },
    approvals: {
      mail_send: '发送邮件',
      mail_draft: '创建邮件草稿',
      calendar_create_event: '创建日历事件',
      calendar_update_event: '更新日历事件',
      calendar_delete_event: '删除日历事件',
      reminders_create: '创建提醒',
      reminders_update: '更新提醒',
      reminders_delete: '删除提醒',
    },
    calendar: {
      created: '已创建日历事件',
      updated: '已更新日历事件',
      deleted: '已删除日历事件',
      createFailed: '创建日历事件失败',
      updateFailed: '更新日历事件失败',
      deleteFailed: '删除日历事件失败',
      unknown: '未知',
      start: '开始',
      end: '结束',
      location: '地点',
      notes: '备注',
      withTime: (title, time) => `${title}（${time}）`,
      failureDetails: {
        not_authorized: 'Neo 需要访问日历的权限。',
        not_found: '找不到对应的日程或日历。',
        unavailable: '请在 macOS 的 Neo 桌面应用中使用日历。',
        read_failed: '暂时无法完成日历操作。',
        write_unconfirmed: '请先查看日历，确认修改是否保存，再决定要不要重试。',
        end_before_start: '结束时间不能早于开始时间。',
        end_must_follow_start: '结束时间必须晚于开始时间。日程没有被修改。',
        no_writable_calendar: '找不到可以添加日程的日历。',
        calendar_name_not_found: '找不到指定的日历。',
        missing_title: '请填写日程标题。',
        missing_start: '请填写开始时间。',
        missing_update: '请指定要修改的内容。',
        missing_start_for_end: '修改结束时间时，请同时填写开始时间。',
      },
      availableCalendars: '可选日历',
      unknownStart: '未知开始时间',
      unknownEnd: '未知结束时间',
      read: {
        collections: '可用日历',
        items: '日历事件',
        emptyCollections: '没有找到可访问的日历。',
        emptyItems: '没有找到匹配的日历事件。',
        status: '日历状态',
      },
    },
  },
  en: {
    separator: ': ',
    noSubject: '(no subject)',
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    now: (time, zone) => `Now: ${time}. Time zone: ${zone}. Times below use this time zone.`,
    appleScriptFailure: {
      not_authorized: 'Allow Neo to access this app in System Settings.',
      awaiting_permission: 'Answer the macOS dialog, then ask again.',
      not_found: 'The requested item could not be found.',
      timeout: 'The app did not confirm the action. Check the app before retrying.',
      read_failed: 'The app could not complete the request.',
    },
    mail: {
      summary: {
        access: (n, repair) => `Mail ${repair ? 'permission repair' : 'access'} check passed. Accessible accounts: ${n}.`,
        disconnect: 'Mail disconnected.',
        remove: 'Mail removed.',
        collections: n => n ? `Accessible mailboxes: ${n}` : 'No accessible mailboxes found',
        items: n => n ? `Matching messages: ${n}` : 'No matching messages found',
        detail: title => `Read message: ${title}`,
        accounts: n => n ? `Accessible mail accounts: ${n}` : 'No accessible mail accounts found',
      },
      read: {
        accounts: 'Mail accounts', emptyAccounts: 'No accessible mail accounts found.',
        collections: 'Mailboxes', emptyCollections: 'No accessible mailboxes found.',
        items: 'Messages', emptyItems: 'No matching messages found.',
        status: 'Mail connection status', message: 'Email', subject: 'Subject', sender: 'From',
        time: 'Time', unknownTime: 'Received time unavailable', state: 'Status', seen: 'Read', unseen: 'Unread',
        attachments: n => `Attachments: ${n}`, body: 'Body',
        emptyBody: 'No text could be extracted from the images or attachments in this message.',
        refreshed: validity => `Mailbox IDs changed (UIDVALIDITY ${validity}). The messages below were read again.`,
      },
      draftBusy: 'Mail is busy. Nothing was saved. Please try again shortly.',
      sendBusy: 'Mail is busy. Nothing was sent. Please try again shortly.',
      sent: 'Email sent',
      drafted: 'Email draft created',
      sendFailed: 'Could not send email',
      draftFailed: 'Could not create email draft',
      status: 'Status',
      saved: 'Saved to Drafts',
      unsaved: 'Unsaved',
    },
    reminders: {
      summary: {
        access: (n, repair) => `Reminders ${repair ? 'permission repair' : 'access'} check passed. Accessible lists: ${n}.`,
        disconnect: 'Reminders disconnected.',
        remove: 'Reminders removed.',
        collections: n => n ? `Accessible reminder lists: ${n}` : 'No accessible reminder lists found',
        items: n => n ? `Matching reminders: ${n}` : 'No matching reminders found',
        detail: title => `Reminder found: ${title}`,
      },
      created: 'Reminder created',
      alreadyExists: 'Reminder already exists',
      reconciledNote: 'The reminder is already in Reminders. A second copy was not created.',
      updated: 'Reminder updated',
      deleted: 'Reminder deleted',
      createFailed: 'Could not create reminder',
      createUnconfirmed: 'Reminder creation unconfirmed',
      createUncertain: 'Reminder creation uncertain',
      updateFailed: 'Could not update reminder',
      deleteFailed: 'Could not delete reminder',
      time: 'Reminder time',
      notes: 'Notes',
      notSet: 'Not set',
      unknownTime: 'Time could not be confirmed. Check Reminders.',
      noTime: 'No reminder time',
      dueLater: ' (due later)',
      overdue: ' (past due)',
      days: ['Today', 'Tomorrow', 'Day after tomorrow'],
      timeContext: (time, context) => `${time} (${context.join(', ')})`,
      unconfirmed: 'Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.',
      partialCreated: (list, title, reasons) => `Creation could not be fully confirmed: a reminder named "${title}" already exists in "${list}" (${reasons.join(', ')}). Check Reminders before making changes; do not retry or create a duplicate.`,
      partialMissingTime: 'missing reminder time',
      partialMissingNotes: 'missing notes',
      partialTimeMismatch: 'reminder time differs',
      partialNotesMismatch: 'notes differ',
      uncertainCreated: 'Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.',
      read: {
        collections: 'Available reminder lists',
        items: 'Reminders',
        emptyCollections: 'No accessible reminder lists found.',
        emptyItems: 'No matching reminders found.',
        status: 'Reminders status',
      },
    },
    approvals: {
      mail_send: 'Send email',
      mail_draft: 'Create email draft',
      calendar_create_event: 'Create calendar event',
      calendar_update_event: 'Update calendar event',
      calendar_delete_event: 'Delete calendar event',
      reminders_create: 'Create reminder',
      reminders_update: 'Update reminder',
      reminders_delete: 'Delete reminder',
    },
    calendar: {
      created: 'Calendar event created',
      updated: 'Calendar event updated',
      deleted: 'Calendar event deleted',
      createFailed: 'Could not create calendar event',
      updateFailed: 'Could not update calendar event',
      deleteFailed: 'Could not delete calendar event',
      unknown: 'Unknown',
      start: 'Start',
      end: 'End',
      location: 'Location',
      notes: 'Notes',
      withTime: (title, time) => `${title} (${time})`,
      failureDetails: {
        not_authorized: 'Neo needs permission to access Calendar.',
        not_found: 'The event or calendar could not be found.',
        unavailable: 'Calendar is available in the Neo desktop app on macOS.',
        read_failed: 'Calendar could not complete the request.',
        write_unconfirmed: 'Check Calendar to see whether the change was saved before retrying.',
        end_before_start: 'The end time cannot be earlier than the start time.',
        end_must_follow_start: 'The end time must be later than the start time. The event was left as it was.',
        no_writable_calendar: 'There are no calendars where Neo can add an event.',
        calendar_name_not_found: 'The specified calendar could not be found.',
        missing_title: 'Enter a title for the event.',
        missing_start: 'Enter a start time for the event.',
        missing_update: 'Specify what to change about the event.',
        missing_start_for_end: 'Provide a start time when changing the end time.',
      },
      availableCalendars: 'Available calendars',
      unknownStart: 'Unknown start time',
      unknownEnd: 'Unknown end time',
      read: {
        collections: 'Available calendars',
        items: 'Calendar events',
        emptyCollections: 'No accessible calendars found.',
        emptyItems: 'No matching calendar events found.',
        status: 'Calendar status',
      },
    },
  },
};

export const remindersDataPendingCopy = {
  zh: '还没有访问提醒事项。请回答 macOS 的提醒事项授权提示，然后再试。',
  en: 'Neo hasn’t accessed your reminders yet. Answer the macOS prompt for Reminders access, then try again.',
} as const;

export const remindersDataRefusedCopy = {
  zh: '没有访问提醒事项的权限。请在「系统设置 > 隐私与安全性 > 提醒事项」中允许 Neo 访问，然后重试。',
  en: 'Neo does not have access to your reminders. Allow access in System Settings > Privacy & Security > Reminders, then try again.',
} as const;

export function getHostConnectorCopy(locale: Locale): HostConnectorCopy {
  return copy[locale];
}
