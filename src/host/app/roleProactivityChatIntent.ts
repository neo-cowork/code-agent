import type { Message } from '../../shared/contract/message';

// Role proactivity requests need the force-confirm write tool in the foreground
// allowlist for this turn. Keep this predicate shared with deferred preloading so
// the tool cannot be loaded and then silently removed by run policy.
const ROLE_PROACTIVITY_INTENT_RE =
  /每天.{0,8}(?:一次|一回)|一天(?:只)?.{0,6}(?:一次|一回)|别(?:再)?.{0,6}(?:报|提|说).{0,6}(?:天气|气象)|少烦我|少打扰我|别(?:再)?主动(?:提醒|打扰|介入)|停止主动(?:提醒|打扰|介入)|主动性|\bproactiv(?:ity|e)\b|\bonce (?:a|per) day\b|\bone (?:message|update|brief) (?:a|per) day\b|\bschedule one wake (?:a|per) day\b|\b(?:never|don'?t|do not|stop)\b.{0,20}\b(?:bring(?:ing)? up|mention(?:ing)?|talk(?:ing)? about|report(?:ing)?)\b.{0,12}\bweather\b|\b(?:stop|quit) (?:bothering|bugging|pestering) me\b|\bbother me less\b|\b(?:don'?t|do not|stop)\b.{0,12}\b(?:proactively (?:remind|interrupt|reach out)|reach(?:ing)? out (?:to me )?on (?:your|its) own)\b/i;

const IDLE_WAKE_CADENCE_RE =
  /空转唤醒|唤醒频率|主动唤醒|\bidle wakes?\b|\bproactive\s+wake\s+(?:frequency|cadence|schedule)\b|\bwake\s+cadence\b/i;

const CADENCE_FOLLOWUP_ASSISTANT_RE =
  /唤醒|频率|节奏|主动|简报|静默|cadence|frequency|daily|silent|wake/i;

// Require a first-person object boundary instead of enumerating every possible
// relative or other recipient following 我. Quoted examples are not commands.
const DO_NOT_DISTURB_RE =
  /(?:别|不要|不用|勿)再?来?(?:打扰|打搅|吵)我(?:休息|睡觉|工作|学习|开会)?[了啦吧啊呀哦哈]*(?=$|[\s，。！？、；,.!?;…])/u;
const END_TIME_REPLY_RE =
  /^(?:到|直到)?(?:次日|第二天|明天)?(?:凌晨|早上|早晨|明早|明晨|上午|中午|下午|晚上)?\s*(?:[零一二两三四五六七八九十\d]{1,3}点(?:半|[零一二三四五六七八九十\d]{1,3}分?)?|\d{1,2}[:：]\d{2})(?:结束|恢复)?[吧啊呀哦]?[。！!.]*$/;

function translationSentenceCount(header: string): number {
  const count = header.match(/(\d{1,9}|[一二两三四五六七八九]?十[一二两三四五六七八九]?|[一二两三四五六七八九])\s*句/)?.[1];
  if (!count) return 1;
  if (/^\d+$/.test(count)) return Number(count) || 1;
  const digits = '零一二三四五六七八九';
  const [tens, units] = count.replace('两', '二').split('十');
  if (units === undefined) return digits.indexOf(tens);
  return digits.indexOf(tens || '一') * 10 + digits.indexOf(units || '零');
}

function hasDirectQuietRequest(text: string): boolean {
  const unquoted = text.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/g, ' ');
  // Skip only the requested source sentences. A later sentence can be a direct request.
  const translation = /(?:[一二两三四五六七八九十\d]{1,9}\s*句(?:话)?[^。！？!?；;：:\n]{0,20}?)?(?:翻译|译成|译为|translate\b)[^。！？!?；;：:\n]{0,40}[：:\s]\s*/gi;
  const sentence = /[^。！？!?；;\n]+[。！？!?；;\n]*\s*/y;
  let direct = '';
  let start = 0;
  for (let header = translation.exec(unquoted); header; header = translation.exec(unquoted)) {
    direct += unquoted.slice(start, header.index) + ' ';
    sentence.lastIndex = translation.lastIndex;
    for (let left = translationSentenceCount(header[0]); left > 0 && sentence.test(unquoted); left--) {
      translation.lastIndex = sentence.lastIndex;
    }
    start = translation.lastIndex;
  }
  direct += unquoted.slice(start);
  const outsideNotes = direct.replace(/(?:便签|留言|纸条|备忘录)(?:\s*[：:]|[^。！？!?；;：:\n]{0,20}(?:内容|正文|写上|写着)(?:是|为)?[：:\s])\s*[^。！？!?；;\n]*/g, ' ');
  return DO_NOT_DISTURB_RE.test(outsideNotes);
}

export function isRoleProactivityChatIntent(
  text: string,
  priorMessages?: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility' | 'source'>[],
): boolean {
  if (ROLE_PROACTIVITY_INTENT_RE.test(text) || IDLE_WAKE_CADENCE_RE.test(text) || hasDirectQuietRequest(text)) {
    return true;
  }
  if (!priorMessages) return false;

  const visible = priorMessages.filter(m => !m.isMeta && m.visibility !== 'rewound');
  const question = visible.at(-1);
  const request = visible.at(-2);
  if (question?.role !== 'assistant' || request?.role !== 'user' || (request.source && request.source !== 'user')) {
    return false;
  }
  if (IDLE_WAKE_CADENCE_RE.test(request.content) && CADENCE_FOLLOWUP_ASSISTANT_RE.test(question.content)) {
    return true;
  }
  if (!END_TIME_REPLY_RE.test(text.trim())) return false;
  return /免打扰|别打扰/.test(question.content)
    && /几点|结束时间|恢复时间/.test(question.content)
    && hasDirectQuietRequest(request.content);
}
