// ============================================================================
// workspaceSnapshot — 验证工作区卫生（长任务收口）
//
// cowork 用户的工作区是他的"桌面"：QA/验证命令在工作区就地执行，产生的
// 临时产物此前无人核对。这里提供有界快照 + diff：验证跑前后各拍一次，
// diff 非空 → 证据标 workspaceSideEffects（不阻断验证，只如实入证据）。
// fail-safe：任何 IO 失败按空快照处理；超出条目上限标 truncated，调用方
// 应跳过 diff 防误报。纯同步实现（验证本身是命令级操作，快照成本相对可忽略）。
// ============================================================================

import { lstatSync, readdirSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join, relative, resolve } from 'path';
import { canonicalizeWorkspacePath, isNonexistentPathCode } from '../runtime/workspaceScope';
import { extractExplicitProducedFilePathTokens, MAX_EXPLICIT_FILE_PATH_PROBES } from '../tools/artifacts/commandProducedFiles';

/** 跳过的重目录/生成目录：变更噪声大且不属于"用户可感知的工作区污染" */
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', 'out',
  '.next', '.turbo', '.cache', 'target', '__pycache__', '.venv', 'venv',
]);

const DEFAULT_MAX_ENTRIES = 2_000;
const MAX_DEPTH = 6;

export interface WorkspaceSnapshot {
  /** 相对路径 → 指纹（size + mtimeMs） */
  entries: Map<string, string>;
  /** 超出 maxEntries 提前停止：快照不完整，调用方应跳过 diff */
  truncated: boolean;
  /** 没扫进去的相对路径（跳过的目录、读不了的、过深的、软链；空串 = 根目录读不了）：里面有没有某个文件不知道 */
  unlisted: string[];
}

/** 「不在快照里」只有在扫描过的位置才等于「当时不存在」。 */
export function isUnlistedInSnapshot(snapshot: WorkspaceSnapshot, path: string): boolean {
  const target = path.normalize('NFC');
  return snapshot.unlisted.some((raw) => {
    const entry = raw.normalize('NFC');
    return !entry || target === entry || target.startsWith(entry + '/');
  });
}

export type RunStartPathProbeState = 'absent' | 'present' | 'unknown';

/**
 * Bounded run-start evidence for file paths explicitly named by a delegated prompt.
 * `present` means a regular file existed at the canonical target; `absent` means no
 * regular deliverable file was there (a directory or other non-file cannot satisfy an old
 * output file, matching the recursive snapshot's file-only entries). `unknown` covers
 * unreadable paths, rejected escapes and safety guards, and is fail-closed.
 */
export interface RunStartFileEvidence {
  /** Canonical absolute path (NFC) → state when the run started. */
  entries: ReadonlyMap<string, RunStartPathProbeState>;
  probeBudget: number;
  probed: number;
  /** The workspace itself is the home directory or one of its ancestors. */
  workspaceGuarded: boolean;
}

export interface CaptureOptions {
  maxEntries?: number;
}

function pathContainsPath(candidate: string, root: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function workspaceIsHomeOrAncestor(cwd: string): boolean {
  return pathContainsPath(resolve(homedir()), resolve(cwd));
}

function resolveExplicitRunStartPath(raw: string, cwd: string): string | undefined {
  if (raw.includes('\0')) return undefined;
  const expanded = raw === '~' ? homedir() : raw.startsWith('~/') ? join(homedir(), raw.slice(2)) : raw;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}

function filesystemErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined;
}

/**
 * Probe only the deliverable paths explicitly named in a delegated prompt. Unlike a recursive
 * workspace listing this costs at most MAX_EXPLICIT_FILE_PATH_PROBES direct lstat probes, so a
 * crowded workspace or a skipped `out/` directory cannot erase the run-start fact for the target.
 * Escapes are not errors to the caller: they are recorded as unknown and close-out must fail closed.
 */
export function captureRunStartFileEvidence(cwd: string, text: string): RunStartFileEvidence {
  const root = resolve(cwd);
  const entries = new Map<string, RunStartPathProbeState>();
  let workspaceGuarded = workspaceIsHomeOrAncestor(root);
  let canonicalRoot: string | undefined;
  try {
    canonicalRoot = canonicalizeWorkspacePath(root);
    // A symlinked workspace that is really the home directory (or its ancestor) gets the same guard.
    workspaceGuarded ||= pathContainsPath(canonicalizeWorkspacePath(homedir()), canonicalRoot);
  } catch {
    // An unreadable or malformed workspace makes every probe unknown below.
  }
  const seen = new Set<string>();
  let probed = 0;
  for (const raw of extractExplicitProducedFilePathTokens(text)) {
    const resolved = resolveExplicitRunStartPath(raw, root);
    if (!resolved) continue;
    const lexicalKey = resolved.normalize('NFC');
    if (seen.has(lexicalKey)) continue;
    seen.add(lexicalKey);
    if (probed >= MAX_EXPLICIT_FILE_PATH_PROBES) break;
    probed += 1;
    let key = lexicalKey;
    let state: RunStartPathProbeState = 'unknown';
    if (!workspaceGuarded && canonicalRoot) {
      try {
        const canonical = canonicalizeWorkspacePath(resolved);
        key = canonical.normalize('NFC');
        const inside = pathContainsPath(canonical, canonicalRoot);
        if (inside) {
          try {
            state = lstatSync(canonical).isFile() ? 'present' : 'absent';
          } catch (error) {
            state = isNonexistentPathCode(filesystemErrorCode(error)) ? 'absent' : 'unknown';
          }
        }
      } catch {
        // Canonicalization failed (for example a symlink loop): unknown stays fail-closed.
      }
    }
    if (!entries.has(key)) entries.set(key, state);
  }
  return { entries, probeBudget: MAX_EXPLICIT_FILE_PATH_PROBES, probed, workspaceGuarded };
}

export function captureWorkspaceSnapshot(
  cwd: string,
  options: CaptureOptions = {},
): WorkspaceSnapshot {
  // 家目录护栏（同 agentsDiscovery 的 TCC 教训）：工作目录=home 或它的祖先时绝不递归
  // 下钻——扫 ~/Desktop、~/Documents、~/Downloads 会逐个触发 macOS TCC 授权
  // 弹窗。标 truncated 让调用方跳过 diff，宁可不查也不弹窗。
  if (workspaceIsHomeOrAncestor(cwd)) {
    return { entries: new Map(), truncated: true, unlisted: [] };
  }
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const entries = new Map<string, string>();
  const unlisted: string[] = [];
  let truncated = false;

  const walk = (dir: string, rel: string, depth: number): void => {
    if (truncated) return;
    if (depth > MAX_DEPTH) {
      unlisted.push(rel);
      return;
    }
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      unlisted.push(rel);
      return; // fail-safe：目录不可读按空处理
    }
    for (const name of names) {
      if (truncated) return;
      const abs = join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      if (SKIP_DIRS.has(name)) {
        unlisted.push(relPath);
        continue;
      }
      let st;
      try {
        // lstat 不跟随 symlink：目录软链会把递归带出 cwd（外部变更误记为
        // 工作区副作用，且可能扫进 TCC 保护目录），symlink 一律跳过。
        st = lstatSync(abs);
      } catch {
        unlisted.push(relPath);
        continue;
      }
      if (st.isSymbolicLink()) {
        unlisted.push(relPath);
        continue;
      }
      if (st.isDirectory()) {
        walk(abs, relPath, depth + 1);
      } else if (st.isFile()) {
        if (entries.size >= maxEntries) {
          truncated = true;
          return;
        }
        entries.set(relPath, `${st.size}:${Math.floor(st.mtimeMs)}`);
      }
    }
  };

  walk(cwd, '', 0);
  return { entries, truncated, unlisted };
}

/**
 * 前后快照 diff。任一侧 truncated → 返回空（不完整快照 diff 必然误报）。
 * @returns 形如 'added: path' / 'modified: path' / 'removed: path' 的清单
 */
export function diffWorkspaceSnapshots(
  before: WorkspaceSnapshot,
  after: WorkspaceSnapshot,
): string[] {
  if (before.truncated || after.truncated) return [];
  const diff: string[] = [];
  for (const [path, fp] of after.entries) {
    const prev = before.entries.get(path);
    if (prev === undefined) diff.push(`added: ${path}`);
    else if (prev !== fp) diff.push(`modified: ${path}`);
  }
  for (const path of before.entries.keys()) {
    if (!after.entries.has(path)) diff.push(`removed: ${path}`);
  }
  return diff.sort();
}
