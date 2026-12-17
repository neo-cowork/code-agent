import type { CreateCronJobInput } from '../../../../services/cronClient';

type ActionId = 'mail.read' | 'mail.draft' | 'mail.send' | 'file.note' | 'file.write';

// Presentation only. Match a verb and its object together, never a connector
// mention, task title, notification criterion or a previous conversation.
const readMail = /\b(?:read|check|summarize|search|find|fetch|retrieve|review)\b(?:\s+(?:the|all|only|my|new|unread|test|latest|recent|matching|an?|your|from|in)){0,5}\s+(?:e-?mails?|mail|inbox|mailbox)\b|(?:读取|阅读|查阅|查看|检查|汇总|总结|搜索|查找|提取|获取)[^，。]{0,12}(?:邮件|邮箱|收件箱)/i;
const readMessage = /\b(?:read|find|search|fetch|retrieve)\b(?:\s+[\w-]+){0,4}\s+messages?\b/i;
const draftMail = /(?:^|\b(?:and|then|please|to)\s+)draft\s+(?:(?:a|an|the)\s+)?(?:e-?mail|mail)\b|\b(?:create|save) (?:an? )?(?:email|reply) draft\b|(?:起草|草拟)(?:一封)?(?:邮件|回信)|(?:创建|保存|撰写)(?:邮件|回复)草稿/i;
const sendMail = /(?:^|\b(?:and|then|please|to)\s+)send\s+(?:(?:a|an|the|my)\s+)?(?:e-?mail|mail)\b/i;

// In Chinese, a sender or a reporting verb before 发送 makes it unsafe
// to infer an instruction. Accept only a direct or coordinated command.
function isChineseSendInstruction(clause: string): boolean {
  const command = clause
    .replace(/^(?:请帮我|请|帮我)?(?:每天|每日|每周[一二三四五六日天]?)?(?:早上|上午|下午|晚上)?(?:[0-9一二三四五六七八九十]{1,3}点)?/, '')
    .replace(/^(?:读取|查看|起草|草拟)(?:一封)?邮件(?:并且|并|后)/, '')
    .replace(/^(?:然后|接着|再|并)/, '');
  // Accept a recipient on either side of the verb, without assuming a role.
  const send = /^(?:[给向](.+?))?(?:发送|发出)(?:一封)?邮件(?:给(.+))?$/.exec(command);
  if (!send || (send[1] && send[2])) return false;
  const recipient = send[1] ?? send[2];
  return !recipient || !/(?:的时间|的日期|的记录|时长|提取|统计|记录|发送|发出)/.test(recipient);
}

const saveFile = /\b(?:save|write|create|store|record)\b|保存|写入|写到|新建|存为|存到/i;
const note = /\.(?:md|txt)\b|\b(?:a|the|markdown) note\b|笔记|便笺/i;
const file = /\bfile\b|\.(?:csv|json|pdf|docx|xlsx)\b|文件(?!夹)/i;

export function scheduleActionPlan(action: CreateCronJobInput['action']): ActionId[] {
  if (action.type !== 'agent') return [];
  const ids = new Set<ActionId>();
  // Subjects can contain imperatives. Keep only a quoted file extension.
  const prompt = action.prompt.replace(/“[^”\n]*”|‘[^’\n]*’|"[^"\n]*"|「[^」\n]*」|(?<!\w)'[^'\n]*'/g, (quoted) =>
    /\.(?:md|txt|csv|json|pdf|docx|xlsx)[”’"」']$/i.exec(quoted)?.[0] ?? ' ');
  // Scope prohibitions before splitting coordinated actions. A comma or
  // list item need not repeat "do not", so resume only at a new sentence.
  const uncertain = /\b(?:not|never|no|without|avoid|don['’]t|cannot|shouldn['’]t|mustn['’]t|forbid(?:den)?|prohibited|if|maybe|unless|whether|instead of|how to)\b|不|禁|无需|避免|如果|是否|别|勿|切忌|严防/i;
  const clauses = prompt.split(/[。！!？?]|\.(?=\s|$)/)
    .flatMap(sentence => sentence.split(uncertain, 1)[0].split(/[；;，,\n]/));
  for (const part of clauses) {
    const clause = part.trim();
    if (readMail.test(clause) || (readMessage.test(clause) && /\b(?:mail|inbox|mailbox)\b/i.test(clause))) ids.add('mail.read');
    if (draftMail.test(clause)) ids.add('mail.draft');
    if (sendMail.test(clause) || isChineseSendInstruction(clause)) ids.add('mail.send');
    const writeAt = clause.search(saveFile);
    if (writeAt >= 0) {
      const target = clause.slice(writeAt);
      if (note.test(target)) ids.add('file.note');
      else if (file.test(target)) ids.add('file.write');
    }
  }
  // Use the same group order for the review and the saved snapshot.
  return [...ids].sort((a, b) => Number(a.startsWith('file.')) - Number(b.startsWith('file.')));
}
