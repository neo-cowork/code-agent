// ============================================================================
// Scoped Memory Write-Back History Copy — 冲突转入待确认或保留原版时的履历摘要
// ============================================================================

export function getDivertedWriteBackHistorySummary(
  locale: 'zh' | 'en',
  options: { hasWritten?: boolean } = {},
): string {
  if (options.hasWritten) {
    return locale === 'en'
      ? 'Completed task; saved non-conflicting memories, and a conflicting update is pending review.'
      : '已完成任务；非冲突记忆已记录，冲突更新建议待确认。';
  }
  return locale === 'en'
    ? 'Completed task; suggested memory update is pending review.'
    : '已完成任务；记忆更新建议待确认，未覆盖原有记忆。';
}

export function getClosedConflictWriteBackHistorySummary(locale: 'zh' | 'en'): string {
  return locale === 'en'
    ? 'Completed task; kept the current manually edited memory.'
    : '已完成任务；已保留当前手动修改的记忆。';
}
