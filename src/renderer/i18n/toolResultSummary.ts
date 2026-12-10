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
    // 文件搜索只有一条结果时带上位置；多条时的计数用 toolStatus.globFiles / grepMatches
    singleFile: '找到 1 个文件：{file}',
    singleMatchAt: '找到 1 处匹配：{location}',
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
    // 折叠行的摘要栏上限 220px：带 Found 的前缀会把行号挤出这一栏
    singleFile: 'Found 1 file: {file}',
    singleMatchAt: '1 match in {location}',
  },
};
