import { parseScheduledJobName } from '../../../shared/i18n/cronNotificationTitle';
import { getNotificationDigestText, type NotificationDigestLocale } from '../../../shared/i18n/notificationDigest';
import { sanitizeNotificationText } from './notificationPolicy';

interface DigestItem {
  title: string;
  helperSuffix?: string;
  plainScheduledCompletion?: boolean;
  needsAttention?: boolean;
}

const COLUMNS = 38;
const LINES = 4;
const wide = /[\p{Unified_Ideograph}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Emoji_Presentation}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;

function width(text: string): number {
  let columns = 0;
  for (const char of text) columns += wide.test(char) ? 2 : 1;
  return columns;
}

function clip(text: string, limit: number): string {
  if (width(text) <= limit) return text;
  let prefix = '';
  for (const char of text) {
    limit -= width(char);
    if (limit < 1) break;
    prefix += char;
  }
  return prefix.trimEnd() + '…';
}

interface Group extends DigestItem {
  count: number;
  name?: string;
}

function fit(group: Group, marker: string, compact: boolean): string {
  const title = compact && group.name ? group.name : group.title;
  const limit = COLUMNS - width(marker);
  const suffix = group.helperSuffix;
  if (!suffix || !title.endsWith(suffix)) return clip(title, limit) + marker;
  const base = title.slice(0, -suffix.length);
  // Reserve the generated status before shortening an exceptionally long helper name.
  const boundary = base.indexOf(' - ');
  const reserved = boundary < 0 ? 1 : width(base.slice(0, boundary)) + 1;
  const tail = clip(suffix, limit - reserved);
  return clip(base, limit - width(tail)) + tail + marker;
}

function pack(groups: Group[], rows: string[], locale: NotificationDigestLocale): string[] {
  const separator = locale === 'zh' ? '、' : ', ';
  const lines: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const left = groups[i].name;
    const right = groups[i + 1]?.name;
    if (lines.length + rows.length - i > LINES && left && right
      && !left.includes(separator) && !right.includes(separator)) {
      const pair = left + separator + right;
      if (width(pair) <= COLUMNS) {
        lines.push(pair);
        i++;
        continue;
      }
    }
    lines.push(rows[i]);
  }
  return lines;
}

export function layoutNotificationDigest(items: DigestItem[], locale: NotificationDigestLocale) {
  const text = getNotificationDigestText(locale);
  const unique = new Map<string, Group>();
  for (const item of items) {
    const title = sanitizeNotificationText(item.title, 120, { omitIds: true });
    if (!title) continue;
    const previous = unique.get(item.title);
    if (previous) {
      previous.count++;
      previous.needsAttention ||= item.needsAttention;
      previous.helperSuffix ??= item.helperSuffix;
    } else {
      const name = item.plainScheduledCompletion ? parseScheduledJobName(title) : undefined;
      unique.set(item.title, { ...item, title, name, count: 1 });
    }
  }
  if (!unique.size) return;
  // Four rows at 38 columns (even as surrogate pairs) stay within 320 UTF-16 units.
  const groups = [...unique.values()];
  const row = (group: Group, compact: boolean) => fit(group,
    group.helperSuffix && group.count > 1 ? text.multiplicity(group.count) : '', compact);
  const complete = groups.reduce((sum, group) => sum + group.count, 0) === items.length;
  if (complete && groups.length < LINES) {
    const rows = groups.map(group => row(group, false));
    if (new Set(rows).size === rows.length) {
      let body = text.body(rows, items.length);
      // Repeated titles share the header line. Even with wrapping this uses at most two lines.
      if (groups.length === 1 && !groups[0].helperSuffix) body = body.replace('\n', ' ');
      return { body, omitted: 0 };
    }
  }

  const rows = groups.map(group => row(group, true));
  if (complete && new Set(rows).size === rows.length) {
    const lines = pack(groups, rows, locale);
    if (lines.length <= LINES && new Set(lines).size === lines.length) {
      return { body: lines.join('\n'), omitted: 0 };
    }
  }

  const visible = new Set<string>();
  let shown = 0;
  for (const group of groups.sort((a, b) => Number(!!b.needsAttention) - Number(!!a.needsAttention))) {
    const line = row(group, true);
    if (visible.has(line)) continue;
    visible.add(line);
    shown += group.count;
    if (visible.size === LINES - 1) break;
  }
  const omitted = items.length - shown;
  return { body: text.body([...visible], shown, omitted), omitted };
}
