export const TOOL_FAILURE_STREAK = {
  zh: (label: string, count: number, mixed: boolean) => mixed
    ? `连续 ${count} 次操作没有成功，最近一次是「${label}」。可以让我重试，或换个说法再试。`
    : `「${label}」连续 ${count} 次没有成功。可以让我重试，或换个说法再试。`,
  en: (label: string, count: number, mixed: boolean) => mixed
    ? `${count} actions failed in a row. The latest was "${label}". You can ask me to retry, or rephrase the request.`
    : `"${label}" failed ${count} times in a row. You can ask me to retry, or rephrase the request.`,
};
