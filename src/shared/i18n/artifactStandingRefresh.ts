/** Both the host setup route and the renderer build persisted refresh jobs. */
export const standingRefreshJobName = {
  zh: (fileName: string) => `更新 ${fileName}`,
  en: (fileName: string) => `Refresh ${fileName}`,
};
