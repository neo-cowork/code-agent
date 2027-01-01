// ============================================================================
// Deliverable Path — how a file named in a reply is matched to the file on disk.
// Shared by the closing check and by what a scheduled run stores as its files.
// ============================================================================

import os from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export function normalizeNfc(value: string): string {
  return value.normalize('NFC');
}

/** 与 postLaunchSignals.expandUserPath 同口径展开 ~——模型写 ~/Desktop/x.md 并声称时，不展开会误判 not_on_disk。 */
function expandUserPath(raw: string): string {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return join(os.homedir(), raw.slice(2));
  return raw;
}

/**
 * 声称路径归一化（~ 展开 + 相对 resolve + NFC）。turnOutcomeStamp 的「本 run 真碰过」
 * 文件集合用同一把尺，否则同一文件以 ~/... 或 NFD/NFC 两种形态出现时，
 * 落盘核对通过但 claimsDeliveredThisRun 为假，误记 self_claimed（ai-review #2007 Nit）。
 */
export function normalizeDeliverablePath(raw: string, workingDirectory: string): string {
  const expanded = expandUserPath(raw.trim());
  return normalizeNfc(isAbsolute(expanded) ? expanded : resolve(workingDirectory, expanded));
}

/**
 * 回复里的相对名字先对到本 run 真写出的文件，对不上才按工作目录根 resolve：
 * 真文件可能在子目录（`x.ts` → src/sub/x.ts），也可能在工作目录之外（`share/x.md` → ~/reports/share/x.md）。
 * 带目录的名字要求整段目录一致。两种分隔符按同一种比：win32 上 resolve 产出反斜杠路径
 * （ai-review #2007 第六轮 Important）。
 */
export function resolveClaimedPath(claimed: string, touchedFiles: readonly string[], workingDirectory: string): string {
  const resolved = normalizeDeliverablePath(claimed, workingDirectory);
  const slashed = (value: string) => normalizeNfc(value).replace(/\\/g, '/');
  const relativeName = slashed(claimed).replace(/^(?:\.\/)+/, '');
  if (isAbsolute(expandUserPath(claimed)) || /^[A-Za-z]:\//.test(relativeName)) return resolved;
  if (relativeName.includes('/') && touchedFiles.includes(resolved)) return resolved;
  return touchedFiles.find((file) => slashed(file).endsWith(`/${relativeName}`)) ?? resolved;
}
