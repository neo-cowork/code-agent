interface CronMailAccessCopy {
  lost: string;
  recoveryHint: string;
  settingsUnavailable: string;
}

export const cronMailAccessZh: { cronMailAccess: CronMailAccessCopy } = {
  cronMailAccess: {
    lost: '邮件授权已失效',
    recoveryHint: 'Neo 现在读不到「邮件」，新邮件不会触发这个任务。在系统设置里允许 Agent Neo 控制「邮件」，下次检查时会自动恢复。',
    settingsUnavailable: '无法打开系统设置。',
  },
};

export const cronMailAccessEn: { cronMailAccess: CronMailAccessCopy } = {
  cronMailAccess: {
    lost: 'Mail access lost',
    recoveryHint: "Neo can't read Mail right now, so new mail won't trigger this task. Allow Agent Neo to control Mail in System Settings; it will recover on the next check.",
    settingsUnavailable: 'Could not open System Settings.',
  },
};
