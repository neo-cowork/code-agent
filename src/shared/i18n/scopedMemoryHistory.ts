// ============================================================================
// Scoped Memory Write-Back History Copy — 冲突转入待确认时的履历摘要
// ============================================================================

export function getDivertedWriteBackHistorySummary(locale: 'zh' | 'en'): string {
  return locale === 'en'
    ? 'Completed task; suggested memory update is pending review.'
    : '已完成任务；记忆更新建议待确认，未覆盖原有记忆。';
}
