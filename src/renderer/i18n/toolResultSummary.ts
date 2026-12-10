export const toolResultSummaryZh = {
  toolResultSummary: {
    lineCount: { one: '{count} 行', other: '{count} 行' },
    addedLines: { one: '+{count} 行', other: '+{count} 行' },
    removedLines: { one: '-{count} 行', other: '-{count} 行' },
    readLines: { one: '已读取 {count} 行', other: '已读取 {count} 行' },
    readLinesWithSize: { one: '已读取 {count} 行（约 {size}KB）', other: '已读取 {count} 行（约 {size}KB）' },
    itemCount: { one: '{count} 项', other: '{count} 项' },
    empty: '空',
    completed: '已完成',
    todoProgress: '已完成 {done}/{total} 项',
    updated: '已更新',
    workflowDurationMs: '{ms} 毫秒',
    workflowDurationSec: '{s} 秒',
  },
};

export const toolResultSummaryEn: typeof toolResultSummaryZh = {
  toolResultSummary: {
    lineCount: { one: '{count} line', other: '{count} lines' },
    addedLines: { one: '+{count} line', other: '+{count} lines' },
    removedLines: { one: '-{count} line', other: '-{count} lines' },
    readLines: { one: 'Read {count} line', other: 'Read {count} lines' },
    readLinesWithSize: { one: 'Read {count} line (~{size}KB)', other: 'Read {count} lines (~{size}KB)' },
    itemCount: { one: '{count} item', other: '{count} items' },
    empty: 'Empty',
    completed: 'Completed',
    todoProgress: '{done}/{total} done',
    updated: 'Updated',
    workflowDurationMs: '{ms}ms',
    workflowDurationSec: '{s}s',
  },
};
