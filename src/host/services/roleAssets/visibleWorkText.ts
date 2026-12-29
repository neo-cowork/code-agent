import { ROLE_ASSETS } from '../../../shared/constants';
import { extractUserRequest, stripSystemReminderBlocks } from '../../../shared/utils/turnScaffold';
import { redactSecrets } from '../../security/secretRedaction';
import { isSyntheticWakeTask } from './roleWriteBack';

const WORKDIR = /\[工作目录\s*:\s*[^\]]*\]/g;
const ABSOLUTE_PATH = /(?:\/(?:Users|private|tmp|var|home|opt|etc|Applications|Volumes)\/|~\/|[A-Za-z]:\\)[^\s，。；、！？)\]}>"'`]+/g;
const LINE_MARKS = /^[ \t]*(?:#{1,6}|[-*+>]|\d+\.)[ \t]+/gm;
const CURRENT_TASK_MAX_CHARS = 80;

/** Shared by the roster's one-line history and its current-task line. */
export function cleanVisibleWorkText(text: string): string {
  return text
    .replaceAll('（无产物落盘）', ' ')
    .replace(WORKDIR, ' ')
    .replace(ABSOLUTE_PATH, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Folders are dropped, the file name stays: that is what the user calls the thing. */
function fileNameOnly(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? parts[parts.length - 1] : ' ';
}

/** One short line for "what is this chat working on", or null when the message holds no words of the user. */
export function describeCurrentTask(content: string): string | null {
  if (isSyntheticWakeTask(content) || content.includes(ROLE_ASSETS.FIRST_WAKE_PROMPT_HEAD)) return null;
  const request = stripSystemReminderBlocks(extractUserRequest(content));
  if (request.includes('<system-reminder')) return null;
  const text = cleanVisibleWorkText(
    redactSecrets(request)
      .replace(ABSOLUTE_PATH, fileNameOnly)
      .replace(LINE_MARKS, '')
      .replace(/\*\*|`/g, ''),
  );
  const chars = [...text];
  if (chars.length === 0) return null;
  return chars.length > CURRENT_TASK_MAX_CHARS
    ? `${chars.slice(0, CURRENT_TASK_MAX_CHARS).join('').trimEnd()}…`
    : text;
}
