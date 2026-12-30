// ============================================================================
// Command-reported produced files — 命令/脚本输出里报告的、盘上核对过的本轮新文件
//
// Write/Edit 有 file_path 可报；Bash/脚本写出的文件没有。realrun141：模型用 Bash 跑
// make_xlsx.py 把 xlsx 写到了工作目录之外，命令输出明明打印了
// `saved: /…/11月流水.xlsx 7353 bytes`，但工具结果没有 outputPath、不进修改账（账只记
// 工作目录内）——收尾核对追加了「csv 文件没有生成」，右栏产物也只列了脚本。
//
// 来源不认模型声明，认盘上事实（Alma Artifact Mode、LibreChat processCodeOutput 的
// 同款思路）：输出里带交付物扩展名的路径，盘上存在、非空、不早于本轮起点才算数。
// 收尾核对与命令工具的文件 artifact 共用成品发现规则。
// 最终回复挂卡复用落盘核对，另支持发现工作区内的脚本、中间数据和笔记。
// ============================================================================

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { NON_DELIVERABLE_DIRECTORY_NAMES, SCRIPT_EXTENSIONS } from '../../../shared/contract/artifactRoleRegistry';
import type { ToolArtifact } from '../../../shared/contract/artifactBlob';
import type { ToolContext } from '../../protocol/tools';
import { isPathWithinRoot } from '../../runtime/workspaceScope';
import { createFileArtifact } from './artifactMeta';

/** 命令/脚本输出类工具：output 是命令的 stdout/stderr，脚本把写出文件的路径打印在这里。 */
const COMMAND_OUTPUT_TOOL_NAMES = new Set(['bash', 'process', 'task_output']);

/**
 * 交付物文件的扩展名：收尾核对会追问「请求了哪种文件」的那几种格式（表格 / 文档 /
 * 演示 / PDF / 数据 / 图片 / 音频 / 网页 / 压缩包）。代码与脚本不在内——它们不是产物。
 */
const PRODUCED_FILE_EXTENSION_SOURCE = 'xlsx|xls|docx|pptx|ppt|pdf|csv|png|jpe?g|wav|mp3|html?|zip';

function reportedPathPatterns(extensionSource: string) {
  return {
    extensionAnchor: new RegExp(
      String.raw`\.(?:${extensionSource})(?![A-Za-z0-9_]|\.[A-Za-z0-9])`,
      'gi',
    ),
    windowsDrivePath: new RegExp(
      String.raw`[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n]+\\)*[^\\/:*?"<>|\r\n]*?\.(?:${extensionSource})(?![A-Za-z0-9_]|\.[A-Za-z0-9])`,
      'gi',
    ),
  };
}

const COMMAND_PATH_PATTERNS = reportedPathPatterns(PRODUCED_FILE_EXTENSION_SOURCE);
const COMMAND_FILE_EXTENSION = new RegExp(`^(?:${PRODUCED_FILE_EXTENSION_SOURCE})$`, 'i');
const REPLY_ARTIFACT_PATH_PATTERNS = reportedPathPatterns([
  PRODUCED_FILE_EXTENSION_SOURCE,
  'md',
  'json',
  ...Array.from(SCRIPT_EXTENSIONS, (extension) => extension.slice(1)),
].join('|'));

/** 路径 token 的左边界：空白、引号、括号、中英文标点。反斜杠也算边界（盘符路径单独认）。 */
const PATH_DELIMITER = /[\s"'`<>|*?()[\]{}，。；：！？、：「」『』【】《》（）；;！？,，=\\]/u;

const CLOSING_OPENING_QUOTES: readonly [string, string][] = [
  ['`', '`'], ['"', '"'], ['’', '‘'], ['”', '“'], ['」', '「'], ['』', '『'], ['》', '《'],
];

/** 一段输出/回复里最多核对这么多路径：find/ls 打出整棵目录树时不逐个 stat。 */
export const MAX_EXPLICIT_FILE_PATH_PROBES = 40;
const MAX_REPORTED_PATHS_PER_TEXT = MAX_EXPLICIT_FILE_PATH_PROBES;

/**
 * 文件系统时间戳的粒度（秒级盘）加上命令启动到写盘之间的取整差：留出这点余量，
 * 刚写出的文件不会因为盘上记的时间比启动时刻略早而被判成旧文件。
 */
const PRODUCED_FILE_MTIME_SKEW_MS = 2_000;

interface ReportedProducedFile {
  /** 盘上真实命中的路径（macOS 可能是 NFD 形态，读文件要用它） */
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

export function isCommandOutputTool(toolName: string | undefined): boolean {
  return typeof toolName === 'string' && COMMAND_OUTPUT_TOOL_NAMES.has(toolName.trim().toLowerCase());
}

function isWindowsDrivePath(raw: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(raw);
}

function resolveReportedPath(raw: string, cwd: string): string {
  // 盘符路径按正斜杠解析；非 Windows 主机上这种路径解析后不存在，自然落选。
  if (isWindowsDrivePath(raw)) return resolve(raw.replaceAll('\\', '/'));
  return resolve(cwd, raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : raw);
}

/**
 * 中文不留空格时路径前面会粘着话（「已保存到/Users/me/a.xlsx」）：同一段既按相对路径试，
 * 也从第一个斜杠起按绝对路径试——哪个在盘上算哪个。
 */
function candidateRaws(token: string): string[] {
  if (isWindowsDrivePath(token) || token.startsWith('/') || token.startsWith('~')) return [token];
  const firstSlash = token.indexOf('/');
  if (firstSlash <= 0) return [token];
  return /^[\w.~-]*$/.test(token.slice(0, firstSlash)) ? [token] : [token, token.slice(firstSlash)];
}

/** 从一段文本里抽出「像文件路径、且以交付物扩展名结尾」的 token（原样，未解析）。 */
function extractReportedFilePaths(text: string, { extensionAnchor, windowsDrivePath }: ReturnType<typeof reportedPathPatterns>): string[] {
  const drivePaths = text.match(windowsDrivePath) ?? [];
  // 先把盘符路径整段认走并抹平，通用扫描才不会把它的最后一段当成相对路径。
  const scanned = drivePaths.length > 0 ? text.replace(windowsDrivePath, (match) => ' '.repeat(match.length)) : text;
  const raws: string[] = [...drivePaths];
  for (const match of scanned.matchAll(extensionAnchor)) {
    const dotIndex = match.index ?? -1;
    if (dotIndex < 0) continue;
    const end = dotIndex + match[0].length;
    const quotePair = CLOSING_OPENING_QUOTES.find(([closing]) => scanned[end] === closing);
    let start = dotIndex;
    if (quotePair) {
      // 引号里允许空格：`/Users/me/My Report.xlsx`。
      const open = scanned.lastIndexOf(quotePair[1], dotIndex);
      if (open >= 0 && dotIndex - open <= 300 && !scanned.slice(open, end).includes('\n')) start = open + 1;
    }
    while (start > 0 && !PATH_DELIMITER.test(scanned[start - 1]) && dotIndex - start < 400) start -= 1;
    const token = scanned.slice(start, end);
    // 点前要有文件名（`.xlsx`、`…/..` 这种不算路径）。
    if (token.length <= match[0].length || /^\.+$/.test(token.slice(0, -match[0].length))) continue;
    raws.push(...candidateRaws(token));
    if (raws.length >= MAX_REPORTED_PATHS_PER_TEXT) break;
  }
  return raws;
}

function isPythonPackageFile(filePath: string): boolean {
  // pip install --target 装进来的 Python 包目录自带模板 .docx，不是交付物（与 newOfficeFiles 同一条规矩）。
  const parent = dirname(filePath);
  return existsSync(join(parent, '__init__.py')) || existsSync(join(dirname(parent), '__init__.py'));
}

function statFreshNonEmptyFile(filePath: string, sinceMs: number): ReportedProducedFile | undefined {
  for (const candidate of new Set([filePath, filePath.normalize('NFD')])) {
    try {
      const info = statSync(candidate);
      return info.isFile() && info.size > 0 && info.mtimeMs + PRODUCED_FILE_MTIME_SKEW_MS >= sinceMs
        ? { path: candidate, sizeBytes: info.size, mtimeMs: info.mtimeMs }
        : undefined;
    } catch {
      // NFC 形态不在盘上：再试 NFD 形态（macOS 盘上的文件名可能是 NFD）。
    }
  }
  return undefined;
}

/** 生产路径显式写出的交付物路径 token：同一个有界扫描器供 run 起点做直接落盘探针。 */
export function extractExplicitProducedFilePathTokens(text: string): string[] {
  return extractReportedFilePaths(text, COMMAND_PATH_PATTERNS);
}

/**
 * 一段命令输出或回复正文里报告的文件，逐个到盘上核对：存在、是非空普通文件、修改时间
 * 不早于 sinceMs（本轮起点）才返回。只是被提到、盘上没有或早于本轮的，一律不算。
 */
export function collectReportedFilesOnDisk(
  text: string,
  options: { cwd: string; sinceMs: number; forReplyArtifacts?: boolean },
): ReportedProducedFile[] {
  const files: ReportedProducedFile[] = [];
  const seen = new Set<string>();
  const forReplyArtifacts = options.forReplyArtifacts ?? false;
  const patterns = forReplyArtifacts ? REPLY_ARTIFACT_PATH_PATTERNS : COMMAND_PATH_PATTERNS;
  for (const raw of extractReportedFilePaths(text, patterns)) {
    const resolved = resolveReportedPath(raw, options.cwd).normalize('NFC');
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const segments = resolved.split(/[\\/]+/).map((segment) => segment.toLowerCase());
    const inDependencyDirectory = segments.some((segment) => NON_DELIVERABLE_DIRECTORY_NAMES.has(segment));
    // 内置技能的临时目录（./.work/ 下的重算副本、中间稿）：命令输出里报了也不做成产物，
    // 用户点名的文件走回复挂卡那一条，照样留得住。
    const inSkillScratchDirectory = segments.some((segment) => TURN_OUTCOME.SKILL_SCRATCH_DIR_NAMES.includes(segment));
    if (inDependencyDirectory ? !forReplyArtifacts : isPythonPackageFile(resolved)) continue;
    if (inSkillScratchDirectory && !forReplyArtifacts) continue;
    const info = statFreshNonEmptyFile(resolved, options.sinceMs);
    if (!info) continue;
    // A reply is not authorization to open a newly supported path outside the workspace.
    const replyOnly = forReplyArtifacts && (
      inDependencyDirectory || !COMMAND_FILE_EXTENSION.test(extname(info.path).slice(1))
    );
    if (replyOnly && !isPathWithinRoot(info.path, options.cwd)) continue;
    files.push(info);
  }
  return files;
}

/**
 * 工具结果侧：命令报告的新文件做成产物链里的文件 artifact（与 Write 产物、Bash 写出的
 * office 文件同一形状，聊天流和概览都按同一条链列出）。没有新文件时返回 undefined，调用方不必判空展开。
 */
export async function commandReportedFileArtifacts(input: {
  output: string;
  cwd: string;
  sinceMs: number;
  sourceTool: string;
  ctx?: Pick<ToolContext, 'sessionId'>;
}): Promise<ToolArtifact[] | undefined> {
  const files = collectReportedFilesOnDisk(input.output, input);
  if (files.length === 0) return undefined;
  const artifacts = await Promise.all(files.map((file) => createFileArtifact(
    file.path, input.sourceTool, input.ctx, { role: 'deliverable' },
  ).catch(() => undefined)));
  return artifacts.filter((artifact): artifact is ToolArtifact => artifact !== undefined);
}
