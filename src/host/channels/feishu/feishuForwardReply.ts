import { softLimitChannelReply } from '../channelReplyBrevity';

export const FEISHU_FORWARD_REPLY_STYLE = [
  '飞书转发讨论：把所有发言人的具体要求放在飞书能收到的第一段，追加要求也归到原发言人。',
  '用纯文本，每位发言人一行（姓名或成员代称：具体要求。），行间不空行。直接写分工，不单独写引言、标题或表格，也不用 Markdown 加粗。',
  '使用本次转发内容显示的姓名或成员代称。不要猜测匿名成员的姓名，也不要把转发者的提问当成讨论里的要求。',
  '需要确认能否接手时，先完整复述分工，再简短确认能否接手。把每人的要求压缩成完整短句，让整段符合 IM 回复预算。',
].join('\n');

export function formatFeishuForwardReply(text: string, limit: number, speakerLabels: readonly string[] = []): string {
  const labels = [...new Set(speakerLabels.filter(Boolean))]
    .map(label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  // Only strip matching markers around a speaker from this forward. A colon
  // after the closing marker stays outside the match.
  const plain = labels
    ? text.replace(new RegExp(`(?<![*_])(\\*\\*|__|\\*|_)(${labels})([：:]?)\\1(?![*_])`, 'g'), '$2$3')
    : text;
  const limited = softLimitChannelReply(plain, limit);
  if (limited === plain) return plain;

  const [lead, recap] = plain.split(/\n\s*\n/, 2);
  // A standalone introduction can consume the first paragraph's budget.
  // Prioritize the next paragraph only when it holds a complete list that fits.
  if (recap && !limited.includes(recap) && /^[^\n]+[：:]$/.test(lead.trim())) {
    const lines = recap.trim().split('\n');
    if (lines.length > 1 && lines.every(line => /^(?:[-*] )?[^：:\n]+[：:].+[。！？.!?]$/.test(line.trim()))
      && softLimitChannelReply(recap, limit) === recap) {
      return softLimitChannelReply(plain.slice(plain.indexOf(recap, lead.length)), limit);
    }
  }
  return limited;
}
