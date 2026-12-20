// Role proactivity requests need the force-confirm write tool in the foreground
// allowlist for this turn. Keep this predicate shared with deferred preloading so
// the tool cannot be loaded and then silently removed by run policy.
const ROLE_PROACTIVITY_INTENT_RE =
  /每天.{0,8}(?:一次|一回)|一天(?:只)?.{0,6}(?:一次|一回)|别(?:再)?.{0,6}(?:报|提|说).{0,6}(?:天气|气象)|少烦我|少打扰我|(?:别|不要|不用|勿)再?来?(?:打扰|打搅|吵)我(?!们|的|家|爸|妈|父|母|哥|姐|弟|妹|儿子|女儿|孩子|朋友|同事|客户|[”’」』"'])|别(?:再)?主动(?:提醒|打扰|介入)|停止主动(?:提醒|打扰|介入)|主动性|\bproactiv(?:ity|e)\b|\bonce (?:a|per) day\b|\bone (?:message|update|brief) (?:a|per) day\b|\b(?:never|don'?t|do not|stop)\b.{0,20}\b(?:bring(?:ing)? up|mention(?:ing)?|talk(?:ing)? about|report(?:ing)?)\b.{0,12}\bweather\b|\b(?:stop|quit) (?:bothering|bugging|pestering) me\b|\bbother me less\b|\b(?:don'?t|do not|stop)\b.{0,12}\b(?:proactively (?:remind|interrupt|reach out)|reach(?:ing)? out (?:to me )?on (?:your|its) own)\b/i;

export function isRoleProactivityChatIntent(text: string): boolean {
  return ROLE_PROACTIVITY_INTENT_RE.test(text);
}
