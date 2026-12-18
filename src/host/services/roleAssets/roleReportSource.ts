import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { presentReplyBody } from '../../../shared/replyBodyPresentation';
import { stripInlineAttachmentBlocks } from '../../../shared/utils/messageAttachments';
import { guardOutboundText } from '../../security/sensitiveDataGuard';

export function reportBody(raw: string) {
  const { text, technicalDetails } = presentReplyBody(raw, 'en', { protocol: 'wake' });
  const tags = raw.match(/<decision\b[^>]*>[\s\S]*?<\/decision\s*>/gi);
  if (tags?.length !== 1 || !technicalDetails?.includes(tags[0]) || text.includes(tags[0])
    || !/^<decision>\s*report\s*<\/decision>$/i.test(tags[0]) || !text.trim()) return;
  return guardOutboundText(text).text;
}

export function reportDigest(body: string) {
  return createHash('sha256').update(body).digest('hex');
}

// A receipt identifies only the last part. Resolve its original wake, never the latest turn.
export function readReport(db: Database.Database, ref: string, chat: string, receipt: number | string) {
  const row = db.prepare(`SELECT o.role,o.target,o.generation,d.account,d.chat,d.sender,b.generation AS currentGeneration,
      a.digest,m.content
    FROM role_report_action a JOIN role_report_outbox o USING(report)
    JOIN role_report_binding b USING(role,target) JOIN role_report_dm d USING(target)
    JOIN sessions s ON s.id=o.report AND s.is_deleted=0
    JOIN messages m ON m.session_id=s.id AND m.id=a.message
    WHERE a.ref=? AND d.chat=? AND o.state='sent' AND json_extract(o.receipts,'$[#-1]')=?
      AND json_extract(s.origin,'$.kind')='cron' AND json_extract(s.origin,'$.name')=?
      AND json_extract(s.origin,'$.metadata.roleId')=o.role
      AND m.role='assistant' AND m.is_meta=0 AND m.visibility='active'`)
    .get(ref, chat, receipt, ROLE_PROACTIVITY.CADENCE_JOB_TAG) as {
      account: string; chat: string; sender: string | null; target: string; generation: string; currentGeneration: string;
      content: string; digest: string;
    } | undefined;
  if (!row || row.generation !== row.currentGeneration) return;
  // The live session can contain raw text, while rowToMessage normalizes attachment
  // blocks and blank lines on reload. Only the exact delivered projection may leave.
  for (const content of new Set([row.content, stripInlineAttachmentBlocks(row.content)])) {
    const body = reportBody(content);
    if (body && reportDigest(body) === row.digest) return { ...row, body };
  }
}
