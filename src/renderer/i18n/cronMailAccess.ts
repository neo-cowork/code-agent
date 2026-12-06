interface CronMailAccessCopy {
  lost: string;
  recoveryHint: string;
}

export const cronMailAccessZh: { cronMailAccess: CronMailAccessCopy } = {
  cronMailAccess: {
    lost: '邮件授权已失效',
    recoveryHint: 'Neo 现在读不到「邮件」，新邮件不会触发这个任务。恢复访问后，任务会在下次检查时自动恢复。',
  },
};

export const cronMailAccessEn: { cronMailAccess: CronMailAccessCopy } = {
  cronMailAccess: {
    lost: 'Mail access lost',
    recoveryHint: "Neo can't read Mail right now, so new mail won't trigger this task. The task will resume on the next check after access is restored.",
  },
};
