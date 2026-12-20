import * as path from 'node:path';
import type { MessageAttachment } from '../../../shared/contract/message';

// Match the individual path sent to the model. A folder root alone cannot
// identify a readable upload, especially when the batch was split.
export function hasFolderPdf(attachments?: readonly MessageAttachment[]): boolean {
  return Boolean(attachments?.some(attachment => attachment.category === 'folder'
    && attachment.files?.some(({ absolutePath }) => absolutePath && /\.pdf$/i.test(absolutePath)
      && (path.posix.isAbsolute(absolutePath) || path.win32.isAbsolute(absolutePath)))));
}
