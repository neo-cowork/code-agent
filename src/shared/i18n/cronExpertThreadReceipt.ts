export const cronExpertThreadReceiptCopy = {
  zh: {
    ranAt: (name: string, time: string) => `定时任务「${name}」已于 ${time} 运行。`,
    succeeded: '结果：成功。',
    notDone: '结果：未完成。',
    failed: (reason: string) => `结果：失败${reason ? `（${reason}）` : ''}。`,
    conclusionHeading: '这次的结论：',
    noConclusion: '这次运行没有生成可读结论。',
    failedWithoutConclusion: '这次运行失败前没有留下可读结论。',
    runLink: (id: string) => `[查看这次运行的全过程](neo://thread/${id})`,
    projectTrustFailure: (folder: string | undefined) => folder
      ? `项目文件夹“${folder}”需要重新确认`
      : '项目文件夹需要重新确认',
  },
  en: {
    ranAt: (name: string, time: string) => `Scheduled task “${name}” ran at ${time}.`,
    succeeded: 'Result: succeeded.',
    notDone: 'Result: not completed.',
    failed: (reason: string) => reason ? `Result: failed (${reason}).` : 'Result: failed.',
    conclusionHeading: "This run's conclusion:",
    noConclusion: 'This run produced no readable conclusion.',
    failedWithoutConclusion: 'This run failed before leaving a readable conclusion.',
    runLink: (id: string) => `[See the full run](neo://thread/${id})`,
    projectTrustFailure: (folder: string | undefined) => folder
      ? `The project folder “${folder}” needs to be re-confirmed`
      : 'The project folder needs to be re-confirmed',
  },
};
