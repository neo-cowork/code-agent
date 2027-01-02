// Scope the account noun itself. A mention of Neo elsewhere in a question
// about another service is not enough to select Neo's recovery flow.
const DEVELOPMENT_RE = /源码|源文件|代码|组件|路径|文件|实现|开发|设计|制作|搭建|创建|写|构建|做(?:一?个|一?套)|页面设计|\b(?:source|component|file|path|build|make|create|implement|design|develop|write|typescript|tsx|code)\b|src\//i;
// Only exempt code in a delivery or verification phrase. A separate
// reference to program code in the same request still blocks the rule.
const VERIFICATION_CODE_RE = /\b(?:verification|reset|security|one-time|(?:never|didn[’']t|haven[’']t|did not|have not) (?:get|got|receive|received)(?: (?:my|a|the))?) code\b/gi;
const NEO_SIGN_IN_RE = /登(?:[录陆](?:不上|不了)?|不进)\s*(?:agent )?neo\b|\bneo\s*(?:怎么|如何|在哪里|无法|不能)?\s*登[录陆]|\b(?:sign|log)[ -]?in(?:to| to)? (?:agent )?neo\b|\bneo(?:'s)? (?:sign|log)[ -]?in\b/i;
const NEO_PASSWORD_RE = /\bneo\s*的?\s*(?:账号|账户)?(?:登录)?\s*密码|\bneo(?:'s)? (?:account |sign[ -]in |login )?password\b|\bpassword (?:for|on|in) neo\b/i;
const RECOVERY_RE = /忘|找回|重置|恢复|不记得|\b(?:forgot(?:ten)?|lost|reset|recover|recovery)\b/i;

// For unnamed accounts accept only a standalone help request.
const GENERIC_ZH_RE = /^(?:请问|请|帮)?我?(?:的|要|想)?(?:怎么|如何|在哪(?:里)?|怎样)?(?:登[录陆]|(?:忘记了?|忘了|找回|重置|不记得)?(?:我的)?(?:登录)?密码(?:忘了|忘记了|了)?)[，, ]*(?:怎么办|(?:怎么|如何|在哪(?:里)?|怎样)(?:才能|可以)?(?:找回|重置|恢复))?[？?。!！]*$/;
const GENERIC_EN_RE = /^(?:how (?:do|can) i |help me |i |where (?:do|can) i )?(?:(?:sign|log)[ -]?in|(?:forgot(?:ten)?|lost|reset|recover) (?:my |a |the )?(?:sign-in |login )?password(?:[.,!? ]+(?:how|where) (?:do|can|should) i (?:reset|recover) it)?)[?!.]*$/i;

export function isAccountHelpChatIntent(text: string): boolean {
  const prompt = text.trim();
  if (DEVELOPMENT_RE.test(prompt.replace(VERIFICATION_CODE_RE, ''))) return false;
  return NEO_SIGN_IN_RE.test(prompt)
    || (NEO_PASSWORD_RE.test(prompt) && RECOVERY_RE.test(prompt))
    || GENERIC_ZH_RE.test(prompt)
    || GENERIC_EN_RE.test(prompt);
}
