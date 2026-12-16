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

const ZH_TARGET_MODIFIER = '(?:(?:输出|导出|保存|生成|创建|制作|合成|写入|目标|结果|交付|产物)(?:的|到|至)?)';
const ZH_FILE_LABEL = `(?:${ZH_TARGET_MODIFIER}?(?:文件(?:名称?|路径)|路径)(?:为|是)?|${ZH_TARGET_MODIFIER}文件(?:(?:为|是)|(?=[\\s"'「『：:\\x60]))|(?<![\\s"'「『：:(（、\\x60])${ZH_TARGET_MODIFIER}文件(?=[a-z0-9_./\\\\]))`;
const ZH_VERB_CUE = '(?:(?:输出|导出|文件|图片|表格|报告|文档)?名称(?:为|是)|(?:文件)?名为|名字(?:为|是|叫)|重?命名为?|取名为?|另存为|保存[为到至]|存[为到至]|写入[到至]|写[到至]|(?:生成|合成|制作|创建)为|转成|转为|转换成|转换为|导出[为到至]|输出[为到至])';
const ZH_BARE_VERB = '(?:保存|写入|生成|合成|制作|创建|导出|输出)';
const ZH_DESTINATION_START = `(?:${ZH_FILE_LABEL}|${ZH_VERB_CUE}|(?<![\\s"'「『：:(（、\\x60])${ZH_BARE_VERB}|(?<![:"'「『：\\x60])${ZH_BARE_VERB}(?=[\\s"'「『：:\\x60a-z0-9_./\\\\]))`;
const ZH_CLAUSE_CUE = new RegExp(
  `${ZH_TARGET_MODIFIER}?(?:文件(?:名称?|路径)(?:为|是)?|路径(?:为|是)?)|${ZH_TARGET_MODIFIER}文件(?:为|是)?|${ZH_VERB_CUE}|${ZH_BARE_VERB}`,
  'g',
);
const ZH_NEGATION_OR_SOURCE_PREFIX = /(?:(?:不要|请勿|不用|无需|不需要|别|勿|禁止|不得|不可|不能|切勿)(?:再|去)?\s*|(?:源|原|原始|输入|参考|示例|模板|旧|既有|现有)(?:的)?)$/;
const ZH_BRIDGE_DISQUALIFIER = /(?:不要|请勿|不用|无需|不需要|禁止|不得|不可|不能|切勿|读取|查看|打开|参照|参见|详见|来自|源于|基于|根据|按照|保留|不变|不动|不(?:要|可|得|能)?(?:修改|覆盖|删除|改动))/;
const IMMEDIATE_SOURCE_CUE = /(?:\b(?:from|read|reading|using|use|input|source|original|reference|existing|current|old|sample|template|convert|turn)\b|读取|查看|打开|把|将|从|(?:^|请|先|再|只|仅|都|全|改|换|使|采|利|调)用|输入|来源|使用(?!说明|指南|手册|报告)|利用|通过|(?<!常|意|可|预)见|参见|详见|参考|参照|基于|根据|按照|(?:源|原|原始|输入|参考|示例|模板|旧|既有|现有)(?:的)?(?:文件|图片|图像|图|表格|文档|数据)?(?:名称?|路径)?(?:为|是)?)$/i;
const EN_EXPLICIT_TARGET = /(?<!\b(?:input|source|original|reference|existing|current|old|previous|sample|template)\s)\b(?:(?:output|target|destination|result|generated|exported|saved)(?:\s+(?:file(?:\s*name|\s*path)?|path|name))?|file\s*name|filepath|file\s*path)(?:\s+(?:is|to\s+create))?$/i;
const EN_REDIRECT_TARGET = /(?<!\b(?:do\s+not|don't|never|not|without|avoid|refer|according|compared|similar|prior|due|up|point|link|related|such|same|well|known)\s)\b(?:named|called|into|to|as)(?:\s+(?:a|an|the|new|final|target|output|csv|xlsx|excel|docx|pptx|pdf|png|jpg|jpeg|image|audio|html|zip|file|document|report|spreadsheet|workbook|presentation|deliverable)){0,4}$/i;
const EN_VERB_CUE = /\b(?:write|produce|create|make|generate|save|export|render|build)\b/gi;
const EN_VERB_DISQUALIFIER_PREFIX = /\b(?:do\s+not|don't|never|not|without|avoid|existing|current|original|old|previous|input|source|reference|sample|template)\s*$/i;
const EN_BRIDGE_DISQUALIFIER = /\b(?:is|are|was|were|be|been|has|have|had|must|should|will|would|can|could|may|might|do|does|did|not|never|from|using|use|with|without|of|in|on|at|by|via|per|for|about|regarding|based|according|read|reading|keep|keeping|modify|modifying|touch|touching|overwrite|overwriting|see|check|input|source|original|reference|existing)\b/i;

function isDestinationPrefix(prefix: string): boolean {
  const clause = (prefix.split(/[。！？!?；;\n，,]/).pop() ?? '').trim();
  if (!clause || IMMEDIATE_SOURCE_CUE.test(clause)) return false;
  for (const cue of clause.matchAll(ZH_CLAUSE_CUE)) {
    const before = clause.slice(0, cue.index);
    const bridge = clause.slice(cue.index + cue[0].length);
    if (ZH_NEGATION_OR_SOURCE_PREFIX.test(before)) continue;
    if (/^[a-z0-9_\u4e00-\u9fff\s、/-]{0,30}$/i.test(bridge) && !ZH_BRIDGE_DISQUALIFIER.test(bridge)) return true;
  }
  if (EN_EXPLICIT_TARGET.test(clause) || EN_REDIRECT_TARGET.test(clause)) return true;
  for (const cue of clause.matchAll(EN_VERB_CUE)) {
    const before = clause.slice(0, cue.index);
    const bridge = clause.slice(cue.index + cue[0].length);
    if (EN_VERB_DISQUALIFIER_PREFIX.test(before)) continue;
    if (/^(?:\s+[a-z0-9_-]+){0,6}$/i.test(bridge) && !EN_BRIDGE_DISQUALIFIER.test(bridge)) return true;
  }
  return false;
}

// Select the destination before inspecting tool results. In particular, a
// successful write to the input of "convert a.csv to b.csv" proves nothing.
function outputNames(text: string, format: string): string[] {
  const extensions: Record<string, string> = { image: 'png|jpe?g', audio: 'wav|mp3', pptx: 'pptx|ppt', html: 'html?' };
  // Consume compound labels and separators together so the following token stays
  // literal, even when its first characters also form a verb (文件名： 输出结果.png).
  const start = String.raw`(?:${ZH_DESTINATION_START}[\s"'「『：:\x60]*|^|(?<=[\s"'「『：:(（、，,\x60]))`;
  const file = String.raw`((?:[a-z]:(?=[\\/]))?[^\s"'「」『』【】《》<>()（），、,：:。！？!?；;\x60]+\.(?:${extensions[format] ?? format}))`;
  const names = new RegExp(String.raw`${start}${file}(?=$|[\s"'」』】》>,，。！？!?；;:：(（)）、\x60]|\.(?:\s|$))`, 'gi');
  const targets: string[] = [];
  let previousEnd = -1;
  for (const match of text.matchAll(names)) {
    const end = match.index + match[0].length;
    const stripped = text.slice(0, end - match[1].length).replace(/[\s"'「『：:\x60]+$/, '');
    const prefix = /^[)）]/.test(text.slice(end)) ? stripped.replace(/[（(]+$/, '') : stripped;
    const continuation = previousEnd >= 0 && /^[\s,，、]*(?:and|or|和|及|以及|与)?[\s,，、]*$/i.test(text.slice(previousEnd, match.index));
    if (/^\s*(?:转成|转为|转换成|转换为|导出为|导出到|合成为|合并为|\b(?:to|into)\b)/i.test(text.slice(end))) continue;
    if (!continuation && !isDestinationPrefix(prefix)) continue;
    targets.push(match[1]);
    previousEnd = end;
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
