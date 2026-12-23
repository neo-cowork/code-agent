import type { TurnArtifactOwnershipItem } from '@shared/contract/turnTimeline';
import { getFileExtension } from './previewable';

const PROCESS_SUBDIRECTORY_RE = /^(?:source|sources|tmp|temp|_tmp|_work|inspection|inspect|frames|captures|debug|checks|verify|verification|scratch|intermediates?)$/i;

const SCRIPT_EXTENSIONS = new Set([
  'py', 'mjs', 'cjs', 'sh', 'bash', 'zsh', 'rb', 'pl', 'swift', 'ps1', 'bat', 'cmd',
]);

const CODE_HELPER_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'log',
]);

const PRIMARY_CREATIVE_EXTENSIONS = new Set([
  'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'xls', 'html', 'htm', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'png', 'jpg', 'jpeg', 'webp', 'svg', 'pdf',
]);

// 明确的源码副本、提纲或临时草稿命名（非正式创意成品时归入 supporting）。
const SUPPORTING_DOC_NAME_RE = /^(?:source[-_.]|outline(?:[-_.]|$)|slides?(?:[-_.]?data|[-_.]?spec|[-_.]?plan)?\.json$|raw\d*[-_.]|tmp[-_.]|temp[-_.]|wip[-_.]|scratch[-_.]|draft[-_.]|notes?(?:[-_.]|$)|manifest(?:[-_.]|$))/i;

// 仅作用于代码/脚本/文本辅助文件的过程脚本前缀，不误杀正式创意成品（如 render-poster.png / test-game.html）。
const SUPPORTING_HELPER_NAME_RE = /^(?:(?:build|inspect|check|verify|render|make|gen|generate|test|debug|smoke|helper|script)[-_.]|.*[-_](?:source|outline|notes?|raw|tmp|temp|check|verify|inspect|frame|capture|debug|script)\.[a-z0-9]+$)/i;

// 仅匹配带数字编号的过程帧/质检截图序列（如 frame_001.png、frame_01.png、check_02.png），
// 绝不把工作区根目录下的常规图片名（如 preview.png、render.png）误判为过程帧。
const PROCESS_FRAME_SEQUENCE_RE = /^(?:(?:frame|check|verify|inspect|capture|debug|step)[-_.]?\d+|.*[-_](?:frame|check|verify|inspect|capture|debug)[-_.]?\d+)\.(?:png|jpe?g|webp)$/i;

function normalizedPath(item: TurnArtifactOwnershipItem): string {
  return (item.path || item.label || '').replace(/\\/g, '/').trim();
}

function fileBasename(filePath: string): string {
  const withoutQuery = filePath.split(/[?#]/, 1)[0] || filePath;
  return withoutQuery.split('/').filter(Boolean).pop() || withoutQuery;
}

function dirAndStem(filePath: string): { dir: string; stem: string; ext: string } {
  const clean = filePath.split(/[?#]/, 1)[0] || filePath;
  const slash = clean.lastIndexOf('/');
  const dir = slash >= 0 ? clean.slice(0, slash).toLowerCase() : '';
  const base = slash >= 0 ? clean.slice(slash + 1) : clean;
  const dot = base.lastIndexOf('.');
  const stem = (dot >= 0 ? base.slice(0, dot) : base).toLowerCase();
  const ext = dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
  return { dir, stem, ext };
}

function canonicalizeMacSystemPrefix(filePath: string): string {
  return filePath.replace(/^\/private(\/(?:tmp|var)(?:\/|$))/i, '$1');
}

function isAbsolutePath(filePath: string): boolean {
  return filePath.startsWith('/') || /^[a-zA-Z]:\//.test(filePath);
}

/**
 * 提取工作区内的相对中间目录段，用于判断文件是否位于过程子目录（如 frames/、_work/、tmp/）。
 * 必须剥离 workingDirectory 前缀（及 macOS /private/tmp 等系统根目录），避免工作区本身
 * 位于 /private/tmp/project 时把根目录交付物误判为过程文件。
 */
function workspaceRelativeIntermediateDirs(
  filePath: string,
  workingDirectory?: string | null,
): string[] {
  const cleanPath = (filePath.split(/[?#]/, 1)[0] || filePath).replace(/\\/g, '/').trim();
  if (!cleanPath) return [];

  const rawWorkDir = workingDirectory ? workingDirectory.replace(/\\/g, '/').trim().replace(/\/+$/, '') : '';
  if (rawWorkDir) {
    const normPath = canonicalizeMacSystemPrefix(cleanPath);
    const normWorkDir = canonicalizeMacSystemPrefix(rawWorkDir);
    const lowerPath = normPath.toLowerCase();
    const lowerWorkDir = normWorkDir.toLowerCase();
    if (lowerPath === lowerWorkDir) return [];
    if (lowerPath.startsWith(`${lowerWorkDir}/`)) {
      const rel = normPath.slice(normWorkDir.length + 1);
      return rel.split('/').slice(0, -1).filter((seg) => seg && seg !== '.' && seg !== '..');
    }
    if (isAbsolutePath(cleanPath)) return [];
  }

  if (!isAbsolutePath(cleanPath)) {
    return cleanPath.split('/').slice(0, -1).filter((seg) => seg && seg !== '.' && seg !== '..');
  }

  // 未提供 workingDirectory 的绝对路径：剥掉系统临时根前缀，且不把单级项目目录名判为过程目录；
  // 仅当存在嵌套子目录时检查文件的直接父目录。
  const withoutSystemRoot = cleanPath
    .replace(/^\/(?:private\/)?(?:tmp|var\/tmp)(?:\/|$)/i, '')
    .replace(/^[a-zA-Z]:\//, '');
  const segments = withoutSystemRoot.split('/').filter(Boolean);
  const dirs = segments.slice(0, -1);
  if (dirs.length <= 1) return [];
  return [dirs[dirs.length - 1]];
}

function isInProcessSubdirectory(filePath: string, workingDirectory?: string | null): boolean {
  const dirs = workspaceRelativeIntermediateDirs(filePath, workingDirectory);
  return dirs.some((dir) => PROCESS_SUBDIRECTORY_RE.test(dir));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isExplicitlyRequestedByUser(
  filePath: string,
  base: string,
  ext: string,
  userPrompt?: string,
): boolean {
  const prompt = userPrompt?.trim();
  if (!prompt) return false;
  const lowerPrompt = prompt.toLowerCase();
  const lowerBase = base.toLowerCase();
  if (lowerBase) {
    const filePattern = new RegExp(`(?:^|[^a-z0-9_.-])${escapeRegExp(lowerBase)}(?:$|[^a-z0-9_.-])`, 'i');
    if (filePattern.test(lowerPrompt)) return true;
  }
  const cleanRel = filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (cleanRel && cleanRel !== lowerBase && lowerPrompt.includes(cleanRel)) {
    return true;
  }
  if (ext === 'pdf' && /(?:^|[^a-z0-9])pdf(?:$|[^a-z0-9])/i.test(lowerPrompt)) {
    return true;
  }
  return false;
}

function isDefinitelySupporting(
  item: TurnArtifactOwnershipItem,
  companionDocKeys: ReadonlySet<string>,
  hasRealCreativeOutput: boolean,
  options: { workingDirectory?: string | null; userPrompt?: string },
): boolean {
  if (item.kind !== 'file') return false;
  const path = normalizedPath(item);
  if (!path) return false;
  const base = fileBasename(path);
  const ext = getFileExtension(path);

  if (item.role === 'material') return true;

  const userRequested = isExplicitlyRequestedByUser(path, base, ext, options.userPrompt);
  if (userRequested) return false;

  if (isInProcessSubdirectory(path, options.workingDirectory)) return true;
  if (SCRIPT_EXTENSIONS.has(ext)) return true;
  if (PROCESS_FRAME_SEQUENCE_RE.test(base)) return true;

  const isPrimaryCreative = PRIMARY_CREATIVE_EXTENSIONS.has(ext);
  if (SUPPORTING_DOC_NAME_RE.test(base) && (!isPrimaryCreative || /^(?:source[-_.]|tmp[-_.]|temp[-_.]|wip[-_.]|scratch[-_.])/i.test(base))) {
    return true;
  }
  if (!isPrimaryCreative && SUPPORTING_HELPER_NAME_RE.test(base)) {
    return true;
  }

  // 同目录存在同名演示稿/文档时，仅在宿主未显式标为 deliverable 时才将自动转换 .pdf 归入过程参考文件；
  // 若宿主明确标为 deliverable（或用户请求提到 PDF），绝不自动降级。
  if (ext === 'pdf' && item.role !== 'deliverable') {
    const { dir, stem } = dirAndStem(path);
    if (companionDocKeys.has(`${dir}\u0000${stem}`)) return true;
  }

  // 当本轮已有正式创意成品（PPTX/HTML/视频/图片等）时，中间 JSON/JS 辅助数据文件降级为过程文件。
  if (hasRealCreativeOutput && CODE_HELPER_EXTENSIONS.has(ext)) return true;

  return false;
}

interface ClassifiedDeliverables {
  primary: TurnArtifactOwnershipItem[];
  supporting: TurnArtifactOwnershipItem[];
}

/**
 * 将同轮文件产物区分为「正式交付物」与「过程/参考文件」（NEO-062 / NEO-078 / NEO-088 / NEO-090）：
 * - 按工作区相对路径判断过程子目录（不因 /private/tmp/... 等工作区父路径误杀根目录交付物）；
 * - 优先尊重宿主角色（role === 'deliverable' / 'material'）与用户请求明确提到的文件或格式；
 * - 未点名的过程脚本（*.py）、编号过程帧序列（frame_001.png）、源笔记/提纲与过程子目录文件归入 supporting；
 * - 若整轮并非失败态且分类后 primary 为空，仅在非脚本/非过程子目录/非过程帧/非 material 的文档场景下保留原列表。
 */
export function classifyDeliverableItems(
  items: TurnArtifactOwnershipItem[],
  options: { turnFailed?: boolean; workingDirectory?: string | null; userPrompt?: string } = {},
): ClassifiedDeliverables {
  const companionDocKeys = new Set<string>();
  let hasRealCreativeOutput = false;

  for (const item of items) {
    if (item.kind !== 'file' || item.role === 'material') continue;
    const path = normalizedPath(item);
    const { dir, stem, ext } = dirAndStem(path);
    if (ext === 'pptx' || ext === 'ppt' || ext === 'docx' || ext === 'doc') {
      companionDocKeys.add(`${dir}\u0000${stem}`);
    }
    if (
      PRIMARY_CREATIVE_EXTENSIONS.has(ext)
      && !isInProcessSubdirectory(path, options.workingDirectory)
      && !PROCESS_FRAME_SEQUENCE_RE.test(fileBasename(path))
    ) {
      hasRealCreativeOutput = true;
    }
  }

  const primary: TurnArtifactOwnershipItem[] = [];
  const supporting: TurnArtifactOwnershipItem[] = [];

  for (const item of items) {
    if (isDefinitelySupporting(item, companionDocKeys, hasRealCreativeOutput, options)) {
      supporting.push(item);
    } else {
      primary.push(item);
    }
  }

  // 成功轮次如果唯一交付物本身就是文档/提纲（非 material、非脚本、非过程子目录、非过程帧），保留在主区。
  if (primary.length === 0 && !options.turnFailed && supporting.length > 0) {
    const fallbackPrimary: TurnArtifactOwnershipItem[] = [];
    const remainingSupporting: TurnArtifactOwnershipItem[] = [];
    for (const item of supporting) {
      const path = normalizedPath(item);
      const ext = getFileExtension(path);
      if (
        item.kind === 'file'
        && item.role !== 'material'
        && !SCRIPT_EXTENSIONS.has(ext)
        && !isInProcessSubdirectory(path, options.workingDirectory)
        && !PROCESS_FRAME_SEQUENCE_RE.test(fileBasename(path))
      ) {
        fallbackPrimary.push(item);
      } else {
        remainingSupporting.push(item);
      }
    }
    if (fallbackPrimary.length > 0) {
      return { primary: fallbackPrimary, supporting: remainingSupporting };
    }
  }

  return { primary, supporting };
}
