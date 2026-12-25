interface CronMailAccessCopy {
  lost: string;
  pending: string;
  pendingHint: string;
  allow: string;
  allowFailed: string;
  recoveryHint: string;
}

export const cronMailAccessZh: { cronMailAccess: CronMailAccessCopy } = {
  cronMailAccess: {
    lost: '邮件授权已失效',
    pending: '等你允许读取邮件',
    pendingHint: '你还没有允许 Agent Neo 读取「邮件」，新邮件暂时不会触发这个任务。允许后会自动恢复，等待期间的未读邮件也会处理。',
    allow: '允许读取邮件',
    allowFailed: '还没有获得读取权限。如果没有看到系统提示，可以再试一次。',
    recoveryHint: 'Neo 现在读不到「邮件」，新邮件不会触发这个任务。恢复访问后，请保持「邮件」打开，任务会在下次检查时自动恢复。',
  },
};

export const cronMailAccessEn: { cronMailAccess: CronMailAccessCopy } = {
  cronMailAccess: {
    lost: 'Mail access lost',
    pending: 'Waiting for Mail access',
    pendingHint: "You haven't allowed Agent Neo to read Mail, so new mail won't trigger this task yet. Once you allow access, the task will resume automatically and process unread mail that arrived while it was waiting.",
    allow: 'Allow reading Mail',
    allowFailed: "Mail access wasn't granted. If you didn't see a system prompt, you can try again.",
    recoveryHint: "Neo can't read Mail right now, so new mail won't trigger this task. After restoring access, keep Mail open so the task can resume on its next check.",
  },
};
