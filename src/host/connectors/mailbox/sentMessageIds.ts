// Message-IDs of mail Neo sent from the direct mailbox (N-CONNECTOR-AGENTMAIL-FORWARD-TASK).
// A reply Neo sends to the mailbox's own address lands in its inbox; the mail-forward
// poller skips it by this list so Neo's own mail never becomes a new task. Bounded,
// kept in the data folder so it survives a restart.

import fs from 'node:fs';
import path from 'node:path';
import { MAILBOX_FORWARD } from '../../../shared/constants';
import { getUserConfigDir } from '../../config/configPaths';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('Mailbox');

/** Read once per data folder (a slot switch or test that moves the folder reloads it). */
let cache: { file: string; ids: string[] } | null = null;

function filePath(): string {
  return path.join(getUserConfigDir(), MAILBOX_FORWARD.SENT_IDS_FILE);
}

/** `<id@host>` and `id@host` are the same Message-ID; case does not matter for matching. */
function normalizeMessageId(value: string): string {
  return value.trim().replace(/^<|>$/g, '').trim().toLowerCase();
}

function load(): string[] {
  const file = filePath();
  if (cache?.file === file) return cache.ids;
  let ids: string[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    ids = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`mailbox sent-id list unreadable error=${error instanceof Error ? error.name : typeof error}`);
    }
  }
  cache = { file, ids };
  return ids;
}

export function rememberSentMessageId(messageId: string): void {
  const id = normalizeMessageId(messageId);
  if (!id) return;
  const file = filePath();
  const ids = [...load().filter((item) => item !== id), id].slice(-MAILBOX_FORWARD.SENT_IDS_MAX);
  cache = { file, ids };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(ids));
  } catch (error) {
    // The id stays in memory for this run; after a restart that reply could be read as new mail.
    logger.warn(`mailbox sent-id list not saved error=${error instanceof Error ? error.name : typeof error}`);
  }
}

export function wasSentByNeo(messageId: string): boolean {
  const id = normalizeMessageId(messageId);
  return Boolean(id) && load().includes(id);
}
