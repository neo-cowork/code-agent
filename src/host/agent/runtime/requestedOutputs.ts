import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { runTouchedPathValues } from './deliverableDiskCheck';
import type { RuntimeContext } from './runtimeContext';

function namedFiles(request: string): string[] {
  return [...new Set(request.match(/(?<![\p{L}\p{N}_.\/\\-])[\p{L}\p{N}_-]+\.(?:mp4|mov|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip)\b/giu))];
}

export async function stoppedFileSummary(ctx: RuntimeContext, request: string, english: boolean): Promise<string> {
  if (ctx.channelGuest || !ctx.workingDirectory) return '';
  const names = namedFiles(request);
  if (names.length < 2) return '';
  const written = new Set(runTouchedPathValues(ctx.messages, ctx.nudgeManager, [], true)
    .map(file => resolve(ctx.workingDirectory, file)));
  const lines = await Promise.all(names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS).map(async name => {
    const file = resolve(ctx.workingDirectory, name);
    const unverified = english ? 'not verified' : '未核实';
    if (!written.has(file)) return '- ' + name + ' · ' + unverified;
    const stat = await lstat(file).catch(() => undefined);
    if (!stat?.isFile() || !stat.size) return '- ' + name + ' · ' + unverified;
    return '- [' + name + '](!open:' + name + ') · ' + (english ? 'written, checks incomplete' : '已写入，未完成检查');
  }));
  return '\n\n' + lines.join('\n');
}

export function requestedOutputs(request: string): string {
  const files = namedFiles(request);
  if (files.length < 2) return '';
  return '\nReconcile the entire user request, including prior turns and any interrupted work. '
    + 'For each requested output (including originals requested for comparison), report a verified link or explicitly say missing, failed or pending. '
    + 'Do not count inputs as outputs. Check these filenames from the request: '
    + files.join(', ') + '.';
}
