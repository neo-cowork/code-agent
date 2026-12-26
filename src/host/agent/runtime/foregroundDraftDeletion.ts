import { basename } from 'node:path';
import type { ToolCall } from '../../../shared/contract';
import { resolveSessionTaskResultLocale } from '../../services/commandCenter/sessionTaskResultLocale';
import { isBashToolName } from '../../tools/toolNames';

// Only a leading, unconditional instruction with one literal absolute file.
// Never take the objective from a tool description or from a later clause.
const DRAFT_REQUEST = /^(?:(?:请)?(?:先)?(?:在前台)?(?:用\s*Bash\s*)?删除(?:临时)?草稿|(?:please\s+)?delete (?:the )?(?:(?:temp|temporary) )?draft(?: at)?)\s*([`"']?)(\/(?:[\p{L}\p{N}_.+-]+\/)*[\p{L}\p{N}_.+-]+)\1\s*(?:[。.]?$|[，,。]\s*(?:然后|再|then\b))/iu;
const DRAFT_CALL = /^(?:(?:\/usr)?\/bin\/)?(?:rm(?:\s+-[fv]+)*|ls(?:\s+-[a-zA-Z]+)*|stat|file|test\s+-[ef])\s+(?:--\s+)?(["']?)([^"'\s]+)\1$/u;

export function foregroundDraftDeletion(request: string, calls: readonly ToolCall[]) {
  if (calls.length !== 1 || !isBashToolName(calls[0].name)) return;
  const target = DRAFT_REQUEST.exec(request)?.[2];
  const command = calls[0].arguments.command;
  if (!target || typeof command !== 'string' || DRAFT_CALL.exec(command.trim())?.[2] !== target) return;
  if (target.split('/').some(part => part === '.' || part === '..') || /删除.*删除|\bdelete\b.*\bdelete\b/isu.test(request)) return;
  const english = resolveSessionTaskResultLocale() === 'en';
  const title = english ? 'Delete draft' : '删除草稿';
  const named = english ? `Delete ${basename(target)}` : `删除 ${basename(target)}`;
  return {
    target,
    title: Array.from(named).length <= 24 ? named : title,
    shortName: title,
    plan: english
      ? `Delete only the draft at "${target}". Stop if refused or unsuccessful. Verify that the file is gone.`
      : `只删除临时草稿「${target}」。如被拒绝或删除失败就停止。核实文件已删除。`,
  };
}
