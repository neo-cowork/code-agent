// ============================================================================
// 本轮命令输出与最终回复里报告的、盘上核对过的本轮新文件
// （N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// 交付物收尾核对以前只认三处「本轮写过」的账：outputPath / changedFiles / nudge 修改账。
// Bash/脚本写出的文件三处都没有（修改账只记工作目录内），于是明明写出了 Excel，还被追加
// 「文件本轮没有生成」。这里补第四处来源，判据是盘上事实而不是模型声明：
//   · 命令输出（Bash / Process / task_output）里报告的文件；
//   · 最终回复里链接到的文件。
// 两者都经 commandProducedFiles 核对文件存在、非空及本轮时间。
// 收尾核对和 Bash 沿用成品发现规则，最终回复挂卡还可纳入工作区内的过程材料。
// ============================================================================

import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import type { Message, ToolResult } from '../../../shared/contract';
import { isReadOnlyArtifactTool, resolveWrittenFileArtifactRole } from '../../../shared/contract/artifactRoleRegistry';
import type { ToolArtifact } from '../../../shared/contract/artifactBlob';
import { collectToolArtifactsFromMetadata } from '../../../shared/contract/artifactBlob';
import { createFileArtifact } from '../../tools/artifacts/artifactMeta';
import {
  collectReportedFilesOnDisk,
  isCommandOutputTool,
} from '../../tools/artifacts/commandProducedFiles';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { currentMessages } from './documentEvidenceBoundary';

interface ProducedFileInput {
  messages: readonly Message[];
  workingDirectory: string;
}

function toolNamesById(messages: readonly Message[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
  }
  return names;
}

/** 库里还原出来的旧行可能没有配对的调用：退回结果自带 artifact 的 sourceTool。 */
function artifactSourceTool(metadata: Record<string, unknown> | undefined): string | undefined {
  const artifact = metadata?.artifact;
  if (!artifact || typeof artifact !== 'object') return undefined;
  const sourceTool = (artifact as { sourceTool?: unknown }).sourceTool;
  return typeof sourceTool === 'string' ? sourceTool : undefined;
}

/** 命令的工作目录取结果里记的 process.cwd；没有就按会话工作目录解析相对路径。 */
function commandWorkingDirectory(result: ToolResult, fallback: string): string {
  const process = result.metadata?.process;
  const cwd = process && typeof process === 'object' ? (process as { cwd?: unknown }).cwd : undefined;
  return typeof cwd === 'string' && cwd.trim() ? cwd : fallback;
}

function commandOutputText(result: ToolResult): string {
  const metaOutput = result.metadata?.output;
  return [
    result.output,
    result.error,
    typeof metaOutput === 'string' ? metaOutput : undefined,
  ].filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n');
}

/**
 * 本轮命令/脚本输出里报告的、盘上核对过的新文件（绝对路径）。
 * 失败的命令也看：脚本先存盘、后在别的行报错是常事，文件在不在由盘决定。
 */
function collectCommandProducedPaths(input: ProducedFileInput): string[] {
  const names = toolNamesById(input.messages);
  const window = currentMessages(input.messages);
  const sinceMs = window.find((message) => message.role === 'user')?.timestamp ?? 0;
  const paths: string[] = [];
  for (const message of window) {
    for (const result of message.toolResults ?? []) {
      if (!isCommandOutputTool(names.get(result.toolCallId) ?? artifactSourceTool(result.metadata))) continue;
      const text = commandOutputText(result);
      if (!text) continue;
      for (const file of collectReportedFilesOnDisk(text, {
        cwd: commandWorkingDirectory(result, input.workingDirectory),
        sinceMs,
      })) {
        if (!paths.includes(file.path)) paths.push(file.path);
      }
    }
  }
  return paths;
}

/**
 * 回复里的链接以哪一刻为「本轮起点」：最后一条不是后台唤醒消息的 user 消息。
 * 后台唤醒轮的唤醒消息是宿主脚手架；被唤醒汇报的文件是用户那条请求派出去的后台任务写的，
 * 早于唤醒、晚于请求——按唤醒消息算就成了「旧文件」。
 */
function replyFreshnessAnchor(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && !isBackgroundWakeMessage(message)) return message.timestamp;
  }
  return 0;
}

/** 最终回复里链接到的、盘上核对过的本轮新文件（绝对路径）。 */
function collectReplyProducedPaths(input: ProducedFileInput & { finalText: string }, forReplyArtifacts = false): string[] {
  const sinceMs = replyFreshnessAnchor(input.messages);
  return collectReportedFilesOnDisk(input.finalText, {
    cwd: input.workingDirectory,
    sinceMs,
    forReplyArtifacts,
  })
    // A reply can mention input files. The command collector's clock tolerance
    // is too broad to decide which of those paths should get an artifact card.
    .filter((file) => !forReplyArtifacts || file.mtimeMs >= sinceMs)
    .map((file) => file.path);
}

/** 本轮写出的文件里「命令输出 / 最终回复报告的」那一部分：两处来源合并去重后的绝对路径。 */
export function collectProducedPathsThisRun(input: ProducedFileInput & { finalText?: string }): string[] {
  const paths = collectCommandProducedPaths(input);
  if (!input.finalText) return paths;
  for (const filePath of collectReplyProducedPaths({ messages: input.messages, workingDirectory: input.workingDirectory, finalText: input.finalText })) {
    if (!paths.includes(filePath)) paths.push(filePath);
  }
  return paths;
}

/** 本会话非只读工具结果已经挂过的文件路径（NFC 归一化）：回复再链接到它们时不重复挂；Read 等只读工具不上屏，不拦回复挂卡。 */
function toolCarriedFilePaths(messages: readonly Message[]): Set<string> {
  const names = toolNamesById(messages);
  const carried = new Set<string>();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (isReadOnlyArtifactTool(names.get(result.toolCallId))) continue;
      for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
        if (isReadOnlyArtifactTool(artifact.sourceTool)) continue;
        if (artifact.path) carried.add(artifact.path.normalize('NFC'));
      }
    }
  }
  return carried;
}

/**
 * 最终回复链接到、本轮工具结果却没报过的新文件 → 挂到最终消息上的文件 artifact
 * （与工具结果里的 artifact 同一形状，聊天流和概览按同一条产物链列出）。
 * 典型来源：派出去的后台任务在别的记录里跑，文件路径只随结果摘要回到这条回复里。
 * 没有这样的文件时返回 undefined。
 */
export async function collectReplyFileArtifacts(input: ProducedFileInput & { finalText: string }): Promise<ToolArtifact[] | undefined> {
  const carried = toolCarriedFilePaths(input.messages);
  const paths = collectReplyProducedPaths(input, true).filter((filePath) => !carried.has(filePath.normalize('NFC')));
  if (paths.length === 0) return undefined;
  const artifacts = await Promise.all(paths.map((filePath) => createFileArtifact(
    filePath, 'assistant', undefined, { role: resolveWrittenFileArtifactRole(filePath) },
  ).catch(() => undefined)));
  return artifacts.filter((artifact): artifact is ToolArtifact => artifact !== undefined);
}

/**
 * 用户点名的产物本轮写过（mtime 不早于本轮用户消息）且非空时，不再追加「本轮没有生成」。
 * 只看存在不够：上一轮留下的同名旧文件会盖掉「这轮没交付」，用户以为文件已更新。
 */
export function namedRequestedFileWrittenThisTurn(text: string, workingDirectory: string, format: string, turnStartedAt: number): boolean {
  const extension = format === 'image' ? 'png|jpe?g' : format === 'pptx' ? 'pptx|ppt' : format;
  const re = new RegExp(String.raw`([^\s"'「」]+\.(?:${extension}))`, 'gi');
  const root = resolve(workingDirectory);
  for (const match of text.matchAll(re)) {
    const raw = match[1];
    const base = raw.split(/[/\\:：]/).pop();
    if (!base) continue;
    const candidates = isAbsolute(raw) ? [resolve(raw), resolve(root, base)] : [resolve(root, base)];
    for (const candidate of candidates) {
      if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) continue;
      try {
        const info = statSync(candidate);
        if (info.isFile() && info.size > 0 && info.mtimeMs >= turnStartedAt) return true;
      } catch {
        // 点名的文件还不在盘上。
      }
    }
  }
  return false;
}

// Select the destination before inspecting tool results. In particular, a
// successful write to the input of "convert a.csv to b.csv" proves nothing.
function outputNames(text: string, format: string): string[] {
  const extensions: Record<string, string> = { image: 'png|jpe?g', audio: 'wav|mp3', pptx: 'pptx|ppt', html: 'html?' };
  // Consume a label and its separators together. The next token is literal,
  // even when its first characters also form a verb (文件名： 输出结果.png).
  const destination = '文件名为?|命名为|保存[为到至]?|存为|写入|生成|创建|转成|转换为|导出[为到至]?|输出[为到至]?';
  // Require the cue to introduce this name. An earlier instruction to create
  // a report does not make a later mention of a source file a destination.
  const chineseTarget = new RegExp(`(?:${destination})(?:一个|一份|一张)?(?:文件|图片|表格)?$`);
  const englishTarget = /\b(?:write|produce|create|make|generate|save|export|named|output|destination|into|to|as)(?:\s+(?:a|an|the|new|csv|image|pdf|html|file|document|report|spreadsheet|workbook)){0,4}$/i;
  const start = String.raw`(?:(?:${destination})[\s"'「：:\x60]*|^|(?<=[\s"'「：:(（、，,\x60]))`;
  const file = String.raw`((?:[a-z]:(?=[\\/]))?[^\s"'「」()（），、,：:\x60]+\.(?:${extensions[format] ?? format}))`;
  const names = new RegExp(String.raw`${start}${file}(?=$|[\s"'」,，。:：(（)）、\x60]|\.(?:\s|$))`, 'gi');
  const targets: string[] = [];
  let previousEnd = -1;
  for (const match of text.matchAll(names)) {
    const prefix = text.slice(0, match.index + match[0].length - match[1].length).replace(/[\s"'「：:\x60]+$/, '');
    const continuation = previousEnd >= 0 && /^[\s,，、]*(?:and|和|及)?[\s,，、]*$/i.test(text.slice(previousEnd, match.index));
    if (/^\s*(?:转成|转换为|导出为|\b(?:to|into)\b)/i.test(text.slice(match.index + match[0].length))) continue;
    if (!continuation) {
      if (/(?:\b(?:from|read|using|input|source|convert|turn)|读取|把|输入|来源|使用|用|(?:源|输入|参考)文件名为?)$/i.test(prefix)) continue;
      if (!chineseTarget.test(prefix) && !englishTarget.test(prefix)) continue;
    }
    targets.push(match[1]);
    previousEnd = match.index + match[0].length;
  }
  return targets;
}

// Only successful producer paths count here. A reply link, a matching basename in
// another directory, or the broad none-produced signal alone cannot close a task.
export function verifyRequestedWrites(
  request: string, plan: string | undefined, format: string, root: string, since: number, paths: string[],
): { path: string; sizeBytes: number }[] {
  if (!since) return [];
  const explicit = outputNames(request, format);
  const targets = explicit.length || !plan ? explicit : outputNames(plan, format);
  const written = new Set(paths.map((path) => resolve(root, path).normalize('NFC')));
  const verified = new Map<string, number>();
  for (const target of targets) {
    // A plan may supply an omitted name, but cannot promote a source in the request.
    if (!explicit.length && request.includes(target)) return [];
    const path = resolve(root, target).normalize('NFC');
    if (verified.has(path)) continue;
    if (!written.has(path) || resolveWrittenFileArtifactRole(path) !== 'deliverable') return [];
    try {
      if (!realpathSync(path).startsWith(realpathSync(root) + sep)) return [];
      const info = statSync(path);
      if (!info.isFile() || !info.size || info.mtimeMs < since) return [];
      verified.set(path, info.size);
    } catch {
      return [];
    }
  }
  return Array.from(verified, ([path, sizeBytes]) => ({ path, sizeBytes }));
}
