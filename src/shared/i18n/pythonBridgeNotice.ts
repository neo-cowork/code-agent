const notices = {
  timeout: {
    zh: '这一步用时过长，已停止。请先看看文件有没有变化，再重试。',
    en: 'This step took too long and was stopped. Check whether the file changed before trying again.',
  },
  missing: {
    zh: 'Neo 缺少处理这类文件的组件。请重新安装 Neo 后再试。',
    en: 'Neo is missing a component it needs for this file. Reinstall Neo and try again.',
  },
  failure: {
    zh: '处理文件的组件出错了，这一步没有完成。请重试，仍不行就重启 Neo。',
    en: 'The component that handles this file ran into a problem, so this step did not finish. Try again, or restart Neo if it keeps happening.',
  },
  EXCEL_NO_OPEN_WORKBOOK: {
    zh: 'Excel 里没有打开的工作簿。请先打开要处理的文件，再让 Neo 继续。',
    en: 'No workbook is open in Excel. Open the file you want to work on, then ask Neo to continue.',
  },
  PDF_INPUT_NOT_FOUND: {
    zh: '找不到这份 PDF。请确认文件名和位置，再告诉 Neo。',
    en: 'Neo could not find this PDF. Check its name and location, then tell Neo.',
  },
  PDF_PAGE_RANGE_INVALID: {
    zh: '要拆分的页码超出了这份 PDF 的页数。请核对页码后再试。',
    en: 'The pages to split are outside this PDF. Check the page numbers and try again.',
  },
};

export function pythonBridgeNotice(reason: keyof typeof notices, locale: 'zh' | 'en'): string {
  return notices[reason][locale];
}

// Keep this diagnostic distinct from network timeouts in renderer error copy.
export function isPythonBridgeTimeout(text: string): boolean {
  return /\.py did not finish within \d+(?:\.\d+)?s and was stopped\b/.test(text);
}
