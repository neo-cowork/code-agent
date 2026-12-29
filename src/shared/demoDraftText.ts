import type { DesktopStep } from './contract/desktopDemo';

// The editor and the local document generator share the same column and source names.
export const demoText = {
  zh: {
    desktopTitle: 'Excel 操作步骤', cell: ['在「{sheet}」的 {address} 填写', '单元格可以编辑', '单元格显示选定的值', '停下，请我核对单元格'],
    sheet: ['切换到「{sheet}」', '工作表存在', '已选中这张表', '停下，请我核对工作表'],
    copy: ['另存副本「{fileName}」', '正在操作选定的工作簿', '副本已保存', '停下，不覆盖原文件'],
    copyOpens: '能打开副本「{fileName}」',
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
    desktopTitle: 'Excel steps', cell: ['Fill in {address} on sheet {sheet}', 'The cell is editable', 'The cell shows the chosen value', 'Stop and ask me to check the cell'],
    sheet: ['Switch to sheet {sheet}', 'The sheet exists', 'The sheet is selected', 'Stop and ask me to check the sheet'],
    copy: ['Save a copy as {fileName}', 'The chosen workbook is active', 'The copy is saved', 'Stop without overwriting the original'],
    copyOpens: 'The copy {fileName} opens',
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

export function desktopAction(step: DesktopStep, language: string) {
  const template = demoText[language === 'en' ? 'en' : 'zh'][step.kind][0];
  if (step.kind === 'copy') return template.replace('{fileName}', () => step.fileName);
  return template.replace(/\{(sheet|address)\}/g, (_, key: string) =>
    key === 'address' && step.kind === 'cell' ? step.address : step.sheet);
}
