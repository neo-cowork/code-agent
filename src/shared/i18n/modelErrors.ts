// Persisted diagnostics use the original wire locale even when the UI
// changes. Writers and readers must agree on the envelope boundaries.
export const providerDiagnosticLabels = {
  apiError: '错误',
  urlHint: '\n请求 URL:',
} as const;

export const modelErrors = {
  en: {
    silentTwice: 'The model did not respond twice. Your completed steps are preserved.',
    resume: 'Send “/ continue” to resume, or switch models using the model button at the bottom right of the input.',
    resumeCli: (modelCommand: string) => `Send “continue” to resume, or use ${modelCommand} to switch models.`,
    temperatureWithoutFallback: 'Model parameter not supported: this model only accepts the default temperature of 1, and the gateway has no usable fallback configured for it.',
    temperature: 'Model parameter not supported: this model only accepts the default temperature of 1.',
    temperatureSuggestionWithoutFallback: 'Retrying will use the default temperature of 1; if it still fails, switch models, or add a fallback mapping for this model on the gateway side.',
    temperatureSuggestion: 'Retrying will use the default temperature of 1; if it still fails, switch to a model that supports a custom temperature.',
    incomplete: 'The model service returned an incomplete response, and it still failed after one automatic retry.',
    retry: 'Try again later; if it keeps failing, switch to a different model.',
    auth: 'Model authentication failed: the API Key is invalid, expired, or does not have permission.',
    quota: 'The model account has insufficient balance or quota, so the request was rejected.',
    unavailable: 'The model service is temporarily unavailable: the upstream gateway could not forward the request (usually the provider is unstable or rate-limiting).',
    retryGateway: 'Wait a few seconds and retry; if it keeps failing, switch to a different model.',
    noFallback: 'Model fallback not configured: the gateway has no usable fallback for this model.',
    configureFallback: 'Switch to a configured model, or add a fallback mapping for this model on the gateway side, then retry.',
    suggestion: 'Suggestion: ',
  },
  zh: {
    silentTwice: '模型连续两次没有响应。已完成的步骤都保留了。',
    resume: '发送“/ 继续”接着做，或用输入框右下角的模型按钮切换模型。',
    resumeCli: (modelCommand: string) => `发送“继续”接着做，或用 ${modelCommand} 切换模型。`,
    temperatureWithoutFallback: '模型参数不兼容：当前模型只支持默认温度 1；同时中转没有为当前模型配置可用降级。',
    temperature: '模型参数不兼容：当前模型只支持默认温度 1。',
    temperatureSuggestionWithoutFallback: '重试会使用默认温度 1；如果仍失败，请切换模型，或在中转侧补上当前模型的 fallback 映射。',
    temperatureSuggestion: '重试会使用默认温度 1；如果仍失败，请切换到支持自定义温度的模型。',
    incomplete: '模型服务返回的内容不完整，已自动重试一次仍然失败。',
    retry: '请稍后再试一次；持续失败就在输入框右下角换一个模型。',
    auth: '模型鉴权失败：API Key 无效、已过期或没有权限。',
    quota: '模型账户余额或配额不足（欠费），请求被拒绝。',
    unavailable: '模型服务暂时不可用：上游网关没能把请求转过去（通常是服务方在抖动或限流）。',
    retryGateway: '稍等几秒重试；持续失败就在输入框右下角换一个模型。',
    noFallback: '模型降级未配置：中转没有为当前模型配置可用 fallback。',
    configureFallback: '请切换到已配置的模型，或在中转侧补上当前模型的 fallback 映射后重试。',
    suggestion: '建议：',
  },
};
