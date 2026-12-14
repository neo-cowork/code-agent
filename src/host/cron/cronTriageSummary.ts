import { CRON_SUMMARY_TAG_PATTERN } from '../../shared/cronRunDigest';

// Only propagate explicit source notices from this report. A connector being
// mentioned in a finding is not evidence that the source was unread.
export function alignTriageSummary(text: string): string {
  const match = CRON_SUMMARY_TAG_PATTERN.exec(text);
  if (!match?.[1].trim()) return text;
  const report = text.slice(0, match.index);
  const lines = match[1].split('\n');
  const missing: string[] = [];
  for (const notice of report.matchAll(/^未读取：(邮件|日历|微信\/IM)[^\r\n]+/gm)) {
    const prefix = `未读取：${notice[1]}`;
    if (lines.some(line => line.startsWith(prefix)) || missing.some(line => line.startsWith(prefix))) continue;
    const inline = lines.findIndex(line => line.includes(prefix));
    if (inline >= 0) {
      const line = lines[inline];
      const at = line.indexOf(prefix);
      const before = line.slice(0, at).trim();
      const lead = /^(?:即时消息|微信\/IM|邮件|日历)(?:这边)?(?:未读取|未读到|没有读到|无法读取)(?:任何内容)?[，,]原因是[：:]?$/u.test(before);
      lines[inline] = (lead || !before ? '' : before + '\n') + line.slice(at);
      continue;
    }
    const label = notice[1] === '微信/IM' ? '即时消息' : notice[1];
    const prose = lines.findIndex(line => line.startsWith(label) && /^(?:这边)?(?:未连接|未读取|未读到|没有读到|无法读取)/u.test(line.slice(label.length)));
    if (prose >= 0) lines[prose] = prefix + '。' + lines[prose];
    else missing.push(notice[0]);
  }
  if (missing.length) lines.push(...missing, '');
  const body = lines.join('\n');
  if (body === match[1]) return text;
  return report + match[0].replace(match[1], () => body) + text.slice(match.index + match[0].length);
}
