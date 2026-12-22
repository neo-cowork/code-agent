import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { Message } from '../../../shared/contract';
import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { runTouchedPathValues } from './deliverableDiskCheck';
import type { RuntimeContext } from './runtimeContext';

function namedFiles(request: string): string[] {
  return [...new Set(request.match(/(?<![\p{L}\p{N}_.\/\\-])[\p{L}\p{N}_-]+\.(?:mp4|mov|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip)\b/giu))];
}

export async function stoppedFileSummary(ctx: RuntimeContext, request: string, english: boolean, reply = ''): Promise<string> {
  if (ctx.channelGuest || !ctx.workingDirectory) return '';
  const names = namedFiles(request);
  if (names.length < 2) return '';
  const written = new Set(runTouchedPathValues(ctx.messages, ctx.nudgeManager, [], true)
    .map(file => resolve(ctx.workingDirectory, file)));
  const lines = await Promise.all(names.filter(name => !reply.includes(name) || (!written.has(resolve(ctx.workingDirectory, name)) && !reply.includes(name + ' · '))).slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS).map(async name => {
    const file = resolve(ctx.workingDirectory, name);
    const unverified = english ? 'not verified' : '未核实';
    if (!written.has(file)) return '- ' + name + ' · ' + unverified;
    const stat = await lstat(file).catch(() => undefined);
    if (!stat?.isFile() || !stat.size) return '- ' + name + ' · ' + unverified;
    return '- [' + name + '](!open:' + name + ') · ' + (english ? 'written, checks incomplete' : '已写入，未完成检查');
  }));
  if (/附上|附带|随附/.test(request) && /对照|对比/.test(request)) {
    const normalized = (text: string) => text.replace(/\s+/g, '').toUpperCase();
    for (const label of ['原网页', '原PPTX']) {
      if (normalized(request).includes(label) && !normalized(reply).includes(label)) {
        lines.push('- ' + label + ' · 未核实');
      }
    }
  }
  if (!lines.length) return '';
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

export function lastUserText(ctx: RuntimeContext): string {
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const message = ctx.messages[i];
    if (message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && typeof message.content === 'string') return extractUserRequest(message.content);
  }
  return '';
}


export async function failedOutputSummary(ctx: RuntimeContext): Promise<string> {
  if (!ctx.workingDirectory || ctx.channelGuest || ctx.unattendedTurn || !ctx.messages?.length) return '';
  const request = lastUserText(ctx);
  if (!explicitMultiOutput(request)) return '';
  return (await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request))).trim();
}

function explicitMultiOutput(request: string): boolean {
  return /逐[件个项]|分别交付|多个文件|一并交付|each (?:file|output)|deliver (?:both|all)/i.test(request);
}

export async function reconcileFinalOutputs(ctx: RuntimeContext, message: Message): Promise<void> {
  if (!message.content.trim() || !ctx.workingDirectory || ctx.channelGuest) return;
  const request = lastUserText(ctx);
  if (!explicitMultiOutput(request)) return;
  const extra = await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request), message.content);
  if (!extra) return;
  message.content += extra;
  if (message.contentParts?.length) message.contentParts = [...message.contentParts, { type: 'text', text: extra }];
  delete message.responsesOutput;
}
