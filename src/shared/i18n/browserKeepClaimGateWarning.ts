// ============================================================================
// 浏览器「保留结果页」声明闸门（browserKeepClaimGate）warn 档的用户可见前置提示（zh/en）
//
// 作为前缀写进最终 assistant 消息并持久化。后台子任务的最终文本会被主会话转述，
// 所以前缀必须自成一句、不依赖「下面/below」这类指代：转述后仍然读得通。
// 大白话、不写内部工具名。模型侧修复提示不在此文件，保持英文原样。
// ============================================================================
export const BROWSER_KEEP_CLAIM_GATE_WARNING: Record<'zh' | 'en', string> = {
  zh: 'Neo 没有为你保留这个窗口，无法确认它是否还开着。如果需要，Neo 可以重新打开这个页面。',
  en: 'Neo did not keep this window for you and cannot confirm whether it is still open. Neo can reopen the page if needed.',
};
