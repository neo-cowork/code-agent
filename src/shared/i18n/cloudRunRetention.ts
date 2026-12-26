export type CloudRunRetentionLocale = 'zh' | 'en';

type CloudRunRetentionNoticeKind = 'first' | 'final' | 'cleanup-exhausted';

function formatCloudRunRetentionDateTime(timestampMs: number, locale: CloudRunRetentionLocale): string {
  const formatter = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  // Append the offset explicitly. Some locales put it directly against the hour.
  const offset = new Intl.DateTimeFormat('en-US', { timeZoneName: 'shortOffset' })
    .formatToParts(timestampMs).find(part => part.type === 'timeZoneName')?.value;
  return `${formatter.format(timestampMs)} (${offset ?? formatter.resolvedOptions().timeZone})`;
}

export function getCloudRunRetentionNoticeCopy(
  locale: CloudRunRetentionLocale,
  kind: CloudRunRetentionNoticeKind,
  removalAtMs?: number,
): { title: string; body: string } {
  const when = removalAtMs !== undefined ? formatCloudRunRetentionDateTime(removalAtMs, locale) : '';
  if (locale === 'zh') {
    if (kind === 'first') {
      return {
        title: '云端文件保留期提醒',
        body: `本次云端任务生成的文件将保留至 ${when}。如需保存到本地，请在此之前导出；到期后文件将被清理，对话记录会继续保留。`,
      };
    }
    if (kind === 'final') {
      return {
        title: '云端文件即将清理',
        body: `本次云端任务生成的文件将于 ${when}（约 24 小时后）清理。如需保留请尽快导出，清理后对话记录仍会保留。`,
      };
    }
    return {
      title: '云端文件清理未完成',
      body: '多次尝试自动清理已到期的云端任务文件均未成功，已停止自动重试。你的对话记录不受影响，如需处理请联系支持或稍后手动检查。',
    };
  }

  if (kind === 'first') {
    return {
      title: 'Cloud task files retention notice',
      body: `Files from this cloud task will be kept until ${when}. Export them before then if you need a local copy. After removal, this conversation remains available.`,
    };
  }
  if (kind === 'final') {
    return {
      title: 'Cloud task files will be removed soon',
      body: `Files from this cloud task are scheduled for removal at ${when} (in about 24 hours). Export them before then if you still need them; this conversation will remain available.`,
    };
  }
  return {
    title: 'Cloud task file cleanup stopped',
    body: 'Automatic removal of expired cloud task files failed repeatedly and retries have been stopped. Your conversation is unaffected.',
  };
}
