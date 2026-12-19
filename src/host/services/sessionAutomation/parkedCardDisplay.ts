/** 收件箱卡片的用户可读形态：去掉系统给定时会话加的前缀，作废文件位置单独投影。 */

import { homedir } from 'node:os';
import { posix } from 'node:path';
import type { ToolApprovalPayload } from '@shared/contract/pendingApproval';
import { voidedFileTools, voidedToolKey } from '@shared/utils/voidedFileTools';
import { relativizeWorkspacePaths, resolveSessionWorkspaceRoot } from '../../agent/workspacePathDisplay';

const SYSTEM_TITLE_PREFIX = /^\[(?:定时|Scheduled?|Cron|Heartbeat)\]\s*/i;

export function stripSystemTitlePrefix(title: string): string {
  return title.trim().replace(SYSTEM_TITLE_PREFIX, '').trim();
}

const ABSOLUTE_PATH = /^(?:\/|~[/\\]|[A-Za-z]:[\\/])/;
const SHELL_SYNTAX = /[\n|&;<>$`]|\s-{1,2}\w/;

/** 整串就是一个绝对路径时只保留文件名；命令行等其它预览原样返回。 */
function toUserFacingArgsPreview(preview: string | undefined): string | undefined {
  if (!preview) return preview;
  const trimmed = preview.trim();
  if (!ABSOLUTE_PATH.test(trimmed) || SHELL_SYNTAX.test(trimmed)) return preview;
  const base = trimmed.split(/[\\/]/).filter(Boolean).pop();
  return base || preview;
}

function hideHome(value: string): string {
  const home = homedir().replaceAll('\\', '/');
  const path = value.replaceAll('\\', '/');
  if (path.startsWith(home + '/')) return '~' + path.slice(home.length);
  return value.replace(/^(?:[a-z]:[\\/]Users|\/(?:Users|home))[\\/][^\\/\r\n]+(?=[\\/])/i, '~');
}

export function voidedArgs(payload: Partial<ToolApprovalPayload>, sessionId: string | null) {
  const preview = toUserFacingArgsPreview(payload.argsPreview);
  const key = voidedToolKey(payload.tool ?? '');
  if (!voidedFileTools.some(tool => tool === key)) return { argsPreview: preview };
  const argsPreview = preview?.split(' · ').map(hideHome).join(' · ');

  // argsSummary holds the redacted target before the ledger joins/truncates preview details.
  const summary = typeof payload.argsSummary === 'string' ? payload.argsSummary.trim() : '';
  const target = summary || payload.argsPreview?.split(' · ')[0].trim();
  if (!target || /[\r\n]|^\w+:\/\//.test(target) || (!summary && /\s-{1,2}\w/.test(target))) return { argsPreview };
  const path = posix.normalize(target.replaceAll('\\', '/'));
  if (!ABSOLUTE_PATH.test(path)) {
    // Only a stored target establishes a root-level file. Old previews can be lossy.
    if (!/[\\/]/.test(target) && (!summary || !resolveSessionWorkspaceRoot(sessionId ?? undefined))) {
      return { argsPreview };
    }
    return { argsPreview, voidedFileLocation: './' + path };
  }

  const root = resolveSessionWorkspaceRoot(sessionId ?? undefined)?.replaceAll('\\', '/').replace(/\/+$/, '');
  // The prose formatter may stop at whitespace or skip a normalized drive letter.
  const relative = relativizeWorkspacePaths(path, root);
  const location = root && !relative.startsWith('./') && path.startsWith(root + '/')
    ? './' + path.slice(root.length + 1)
    : relative;
  return { argsPreview, voidedFileLocation: hideHome(location) };
}
