// The editor and the local document generator share the same column and source names.
export const demoText = {
  zh: {
    title: '网页操作步骤', action: '我要做的事', before: '开始前先看', after: '做完后核对', mismatch: '对不上怎么办',
    observed: '已观察', inferred: '推测', edited: '已修改', sources: '数据来源', success: '成功标准',
    ask: '每次问我', lastWeek: '上周', fixed: '固定日期', keep: '固定这个值', choose: '请你选一下',
    period: '日期范围', fieldName: '输入项', page: '网页', file: '下载的文件',
    field: ['填写', '能看到并修改这一项', '与选定的值一致', '停下，请我核实取值'],
    click: ['点击', '只有一个匹配项且可点击', '页面响应了点击', '停下，不重复点击'],
    navigation: ['打开', '目标网页正确', '页面加载完成', '停下，请我核对网页'],
    download: ['下载', '导出条件正确', '新文件已下载', '停下，不使用旧文件'],
    opens: '能打开新下载的文件',
  },
  en: {
    title: 'Browser steps', action: 'What I do', before: 'Check before', after: 'Check after', mismatch: 'If it does not match',
    observed: 'Observed', inferred: 'Inferred', edited: 'Edited', sources: 'Data sources', success: 'Success criterion',
    ask: 'Ask me each time', lastWeek: 'Last week', fixed: 'Fixed date', keep: 'Use this fixed value', choose: 'Please choose',
    period: 'Date range', fieldName: 'Field', page: 'Page', file: 'Downloaded file',
    field: ['Set', 'The field is editable', 'The chosen value appears', 'Stop and ask me to check'],
    click: ['Click', 'One matching control is available', 'The page responds', 'Stop without clicking again'],
    navigation: ['Open', 'The destination is correct', 'The page has loaded', 'Stop and ask me to check'],
    download: ['Download', 'Export filters are correct', 'A new file arrived', 'Stop without using old files'],
    opens: 'The new download opens',
  },
};
