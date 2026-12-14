export const TOOL_FAILURE_STREAK = {
  zh: (label: string, count: number) =>
    `「${label}」连续 ${count} 次没有成功。可以让我重试，或换个说法再试。`,
  en: (label: string, count: number) =>
    `"${label}" failed ${count} times in a row. You can ask me to retry, or rephrase the request.`,
};
