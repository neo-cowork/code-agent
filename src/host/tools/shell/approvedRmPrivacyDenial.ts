import { homedir } from 'node:os';
import path from 'node:path';
import type { DeletePrivacyFolder } from '../../../shared/contract/backgroundTask';
import { hasRecentApprovedRmTarget } from './approvedRmVerifyProbe';
import { sandboxDeniedWritePath } from './sandboxFailureDiagnostics';

export function approvedRmPrivacyDenials(sessionId: string | undefined, text: string) {
  if (process.platform !== 'darwin' || !sessionId) return [];
  const home = homedir();
  const denials: Array<{ path: string; folder: DeletePrivacyFolder; diagnostic: string }> = [];
  const rmDenial = /^(?:\[stderr\]: )?rm: (?:cannot remove '([^\r\n]+)'|([^\r\n]+)): Operation not permitted\r?$/gm;
  for (const match of text.matchAll(rmDenial)) {
    const operand = match[1] ?? match[2];
    if (!operand || operand.split('/').includes('..')) continue;
    const absolute = expandHome(operand, home);
    if (!path.isAbsolute(absolute)) continue;
    const resolved = path.resolve(absolute);
    const relative = path.relative(home, resolved);
    const [folder, child] = relative.split(path.sep);
    if (!child || (folder !== 'Desktop' && folder !== 'Documents' && folder !== 'Downloads')) continue;
    if (hasRecentApprovedRmTarget(sessionId, resolved)) {
      denials.push({ path: resolved, folder, diagnostic: match[0].replace(home, '~').trimEnd() });
    }
  }
  return denials;
}

function expandHome(operand: string, home: string): string {
  return operand.startsWith('~/') ? path.join(home, operand.slice(2)) : operand;
}

export function sandboxDeniedWritePathAfterApprovedRm(
  sessionId: string | undefined,
  text: string,
  command?: string,
): string | undefined {
  const deniedPath = sandboxDeniedWritePath(text, command);
  if (!deniedPath) return undefined;
  const resolved = path.resolve(expandHome(deniedPath, homedir()));
  return approvedRmPrivacyDenials(sessionId, text).some((denial) => denial.path === resolved) ? undefined : deniedPath;
}
