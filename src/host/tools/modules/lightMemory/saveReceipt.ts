import path from 'node:path';
import type { Logger } from '../../../protocol/tools';
import { getMemoryDir } from '../../../lightMemory/indexLoader';
import { resolveCanonicalRunPath } from '../../../runtime/runContext';

export const MEMORY_SAVE_CONFIRMATION =
  'Saved to long-term memory. When confirming, say in plain words what you will remember and that it applies from now on. Do not mention the memory file name, folder, or path.';

// Match the direct memory entries indexed by recordGrantedMemoryWritePointer.
export function fileSaveReceipt(output: string, filePath: string, logger: Logger): string {
  if (!filePath.endsWith('.md')) return output;
  let target: string;
  let memoryDir: string;
  try {
    target = resolveCanonicalRunPath(filePath);
    memoryDir = resolveCanonicalRunPath(getMemoryDir());
  } catch (error) {
    logger.warn('Memory receipt path check failed', { error });
    return output;
  }
  const name = path.basename(target);
  if (!name.endsWith('.md') || name === 'INDEX.md' || name === 'recent-conversations.md' || path.dirname(target) !== memoryDir) {
    return output;
  }
  return `${output}\n${MEMORY_SAVE_CONFIRMATION}`;
}
