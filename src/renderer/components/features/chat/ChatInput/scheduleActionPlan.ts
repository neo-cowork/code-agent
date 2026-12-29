import type { CreateCronJobInput } from '../../../../services/cronClient';

type ActionId = 'mail.read' | 'mail.reply' | 'mail.draft' | 'mail.send' | 'calendar.read' | 'file.note' | 'file.write';

// Presentation only. Match a verb and its object together, never a connector
// mention, task title, notification criterion or a previous conversation.
const readVerb = /\b(?:read|check|summarize|search|find|fetch|retrieve|review|triages?)\b|读取|阅读|查阅|查看|检查|汇总|总结|整理|梳理|搜索|查找|提取|获取/gi;
const mailObject = /^(?:(?:\s+(?:the|all|only|my|new|unread|test|latest|recent|matching|an?|your|from|in)){0,5}\s+(?:e-?mails?|mail|inbox|mailbox)\b|(?:我的|当前的?|今天的?|当天的?|测试|新|未读|最新|一封|所有|指定的|合同){0,4}(?:邮件|邮箱|收件箱))/i;
const calendarObject = /^(?:(?:\s+(?:the|my|your|today['’]s|upcoming)){0,3}\s+calendars?\b|(?:我的|当前的?|今天的?|当日的?|当天的?|近期的?){0,3}(?:日历|日程))/i;
const coordinated = /^(?:\s+and\b|以及|和|与|及|、)/i;
const draftReply = /(?:^|\b(?:and|then|please|to)\s+)drafts?\s+(?:(?:a|the|suggested)\s+)?repl(?:y|ies)\b|(?:起草|草拟)回复/i;
const readMessage = /\b(?:read|find|search|fetch|retrieve)\b(?:\s+[\w-]+){0,4}\s+messages?\b/i;
const draftMail = /(?:^|\b(?:and|then|please)\s+)draft\s+(?:(?:a|an|the)\s+)?(?:e-?mail|mail)\b|(?:^|\b(?:and|then|please)\s+)(?:create|save) (?:an? )?(?:email|reply) draft\b/i;
const sendMail = /(?:^|\b(?:and|then|please)\s+)send\s+(?:(?:a|an|the|my)\s+)?(?:e-?mail|mail)\b/i;

// In Chinese, a sender or a reporting verb before 发送 makes it unsafe
// to infer an instruction. Accept only a direct or coordinated command.
function chineseMailCommand(clause: string): string {
  return clause
    .replace(/^(?:请帮我|请|帮我)?(?:每天|每日|每周[一二三四五六日天]?)?(?:早上|上午|下午|晚上)?(?:[0-9一二三四五六七八九十]{1,3}点)?/, '')
    .replace(/^(?:读取|查看|起草|草拟)(?:一封)?邮件(?:并且|并|后)/, '')
    .replace(/^(?:然后|接着|再|并)/, '');
}

function isChineseSendInstruction(command: string): boolean {
  // Accept a recipient on either side of the verb, without assuming a role.
  const send = /^(?:[给向](.+?))?(?:发送|发出)(?:一封)?邮件(?:给(.+))?$/.exec(command);
  if (!send || (send[1] && send[2])) return false;
  const recipient = send[1] ?? send[2];
  return !recipient || !/(?:的时间|的日期|的记录|时长|提取|统计|记录|发送|发出)/.test(recipient);
}

const draftMailZh = /^(?:(?:起草|草拟)(?:一封)?(?:邮件|回信)|(?:创建|保存|撰写)(?:邮件|回复)草稿)(?:$|并|然后)/;
const saveFile = /\b(?:save|write|create|store)\b|(?:^|\b(?:and|then|please)\s+)record\b|(?:保存|写入|写到|新建|存为|存到)(?!的)/i;
const note = /\.(?:md|txt)\b|\b(?:a|the|markdown) note\b|笔记|便笺/i;
const file = /\bfile\b|\.(?:csv|json|pdf|docx|xlsx)\b|文件(?!夹)/i;

/** For a task bound to a file, pass the user's instruction. Its prompt wraps that in fixed read/write steps. */
export function scheduleActionPlan(action: CreateCronJobInput['action'], instruction?: string): ActionId[] {
  if (action.type !== 'agent') return [];
  const ids = new Set<ActionId>();
  // Subjects can contain imperatives. Keep only a quoted file extension.
  const prompt = (instruction ?? action.prompt).replace(/“[^”\n]*”|‘[^’\n]*’|"[^"\n]*"|「[^」\n]*」|(?<!\w)'[^'\n]*'/g, (quoted) =>
    /\.(?:md|txt|csv|json|pdf|docx|xlsx)[”’"」']$/i.exec(quoted)?.[0] ?? ' ');
  // Scope prohibitions before splitting coordinated actions. A comma or
  // list item need not repeat "do not", so resume only at a new sentence.
  const uncertain = /\b(?:remind|reminder|not|never|no|without|avoid|don['’]t|cannot|shouldn['’]t|mustn['’]t|forbid(?:den)?|prohibited|if|maybe|unless|whether|instead of|how to)\b|提醒|避免|如果|是否|(?<!识)别|勿|切忌|严防/i;
  const postposedBan = /不|无需|禁|排除|\b(?:is|are|was|were)(?:n['’]t|\s+(?:not|forbidden|prohibited|excluded|outside|out of scope))\b/i;
  for (const sentence of prompt.split(/[。！!？?]|\.(?=\s|$)/)) {
    // A contrast or a direct prohibition starts a new instruction. Otherwise a negative predicate
    // can qualify the whole clause, so never turn its prefix into a command.
    for (const part of sentence.split(/[；;，,\n]|(?:但是?|而)(?=不|无需)|(?=不要(?:发送|发出|起草|草拟))/)) {
      if (postposedBan.test(part)) break;
      const clause = part.split(uncertain, 1)[0];
      collectActions(clause.trim(), ids);
      if (clause !== part) break;
    }
  }
  // Use the same group order for the review and the saved snapshot.
  const groupOrder = (id: ActionId) => id.startsWith('mail.') ? 0 : id.startsWith('calendar.') ? 1 : 2;
  return [...ids].sort((a, b) => groupOrder(a) - groupOrder(b));
}

function collectActions(clause: string, ids: Set<ActionId>) {
  const command = chineseMailCommand(clause);
  // A single verb can govern both objects, but only across a direct conjunction.
  for (const verb of clause.matchAll(readVerb)) {
    const target = clause.slice(verb.index + verb[0].length);
    const mail = mailObject.exec(target);
    const calendar = calendarObject.exec(target);
    const first = mail ?? calendar;
    if (!first) continue;
    const rest = target.slice(first[0].length);
    const next = coordinated.test(rest) ? rest.replace(coordinated, '') : '';
    if (mail || mailObject.test(next)) ids.add('mail.read');
    if (calendar || calendarObject.test(next)) ids.add('calendar.read');
  }
  if (readMessage.test(clause) && /\b(?:mail|inbox|mailbox)\b/i.test(clause)) ids.add('mail.read');
  if (draftReply.test(clause)) ids.add('mail.reply');
  if (draftMail.test(clause) || draftMailZh.test(command)) ids.add('mail.draft');
  if (sendMail.test(clause) || isChineseSendInstruction(command)) ids.add('mail.send');
  const writeAt = clause.search(saveFile);
  if (writeAt >= 0) {
    const target = clause.slice(writeAt);
    if (note.test(target)) ids.add('file.note');
    else if (file.test(target)) ids.add('file.write');
  }
}
