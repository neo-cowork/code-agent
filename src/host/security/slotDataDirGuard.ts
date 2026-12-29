// ============================================================================
// Slot data-dir isolation — default-deny reads of other CODE_AGENT_HOME slots
// ============================================================================
// 槽的存在意义就是隔离。folder-trust 管的是「工作目录可不可信」，不管
// 「另一个槽的私有数据目录能不能读」。这里拦的是后者。
//
// 判据不按名字枚举（.code-agent-dev / .code-agent-chatprobe …）：新开一个槽就漏一个。
// 家族 = home 下以 CONFIG_DIR_NEW 为前缀的直接子目录；不是当前 getUserConfigDir()
// 的，就是别人的。
//
// 覆盖面 = 结构化参数工具（Read/Glob/Grep/LS 等）：路径由调用方明确给出，直接判定。
// Glob ** / Grep -r 会从允许的入口走进别人的槽根，槽根排除交给遍历/结果侧过滤
// （collectForeignSlotTraversalExcludes / isListedPathInsideForeignSlot）。
// 软链会让字面路径和真实路径分离：放行要求字面与真实路径都属于当前槽，
// 任一命中别人的槽就拒；realpath 仍要做（防 ~/x/../.code-agent）。
//
// Bash 只检查可确定的记忆写入，不推断读取（ai-review 第 8 轮砍线）：从 shell 命令推断会读哪些路径，
// 枚举漏一个就等于放行，而 shell 语义的形状枚举不完（ADR-065：AST/推断可用于
// 「判定这条命令是什么」，不可用于「枚举需要检查什么」）。Bash 的跨槽读拦截
// 需要换机制（下沉 seatbelt 沙箱），不在本模块。
// ============================================================================

import { FOREIGN_SLOT_DENIAL_ZH } from '../../shared/i18n/foreignSlotDenial';
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBashWorkingDirectory, resolveToolWriteTargets, type ResolveToolWriteTargetsInput } from '../tools/writeTargets';
import { getHomeDir, getUserConfigDir } from '../config/configPaths';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { lenientCommandWords, parseShellCommand } from './commandParse';
import { isOwnRoleTaskLog } from './roleTaskAccess';
import { getRoleFolders, getRoleRecordPaths, isRoleWakeFile } from '../sandbox/sensitivePaths';
import { materialReferenceId } from '../services/roleAssets/roleMaterialPaths';
import { ROLE_ASSETS } from '../../shared/constants/memory';
import { CONFIG_DIR_NEW } from '../../shared/constants/configDir';

export const MATERIAL_PATH_DENIAL = 'This location is unavailable.';
export const FOREIGN_SLOT_DATA_DIR_CODE = 'FOREIGN_SLOT_DATA_DIR';

/** 显式允许跨槽读取。仅评测/诊断用，取值 `'1'` 才放行。 */
const CROSS_SLOT_READ_ALLOW_ENV = 'CODE_AGENT_ALLOW_CROSS_SLOT_READ';

/** 逗号分隔的允许跨槽读取的数据目录绝对路径白名单。 */
const CROSS_SLOT_READ_ALLOWLIST_ENV = 'CODE_AGENT_CROSS_SLOT_READ_ALLOWLIST';

export type SlotDataDirAccess =
  | { allowed: true }
  | {
    allowed: false;
    reason: string;
    userMessage?: string;
    slotName: string;
    slotRoot: string;
    candidatePath: string;
  };

export interface SlotDataDirGuardOptions {
  currentDataDir?: string;
  homeDirs?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface ForeignSlotTraversalExcludes {
  /** 字面槽根 + 真实槽根，供结果侧做前缀过滤（不逐文件 realpath）。 */
  roots: string[];
  /** 相对搜索根的 glob ignore，给 Glob / rg --glob 用。 */
  ignoreGlobs: string[];
}

interface FamilySlot {
  name: string;
  lexicalRoot: string;
  canonicalRoot: string;
}

interface SlotGuardContext {
  env: NodeJS.ProcessEnv;
  currentLexical: string;
  currentCanonical: string;
  homeDirs: string[];
  familySlots: FamilySlot[];
}

function lexicalPath(input: string): string {
  return path.resolve(input);
}

function canonicalize(input: string): string {
  const kernelStyle = resolveKernelStyle(input);
  if (kernelStyle) return kernelStyle;
  const resolved = path.resolve(input);
  try {
    return resolveCanonicalRunPath(resolved);
  } catch {
    return resolved;
  }
}

/**
 * 内核打开文件的语义是「逐组件解析软链，`..` 作用于已解析前缀」；path.resolve
 * 先把 `..` 词法塌缩掉，`<软链>/../x` 会被算进软链的词法父目录、恰好躲开真身
 * 所在的槽（R3①）。含 `..` 的路径改用 realpath 按内核语义定身；解析不了
 * （路径不存在等）返回 null，调用方退回词法解析——读不到的路径没有泄露面。
 */
function resolveKernelStyle(candidate: string): string | null {
  if (!/(^|\/)\.\.(\/|$)/.test(candidate)) return null;
  try {
    return realpathSync.native(candidate);
  } catch {
    return null;
  }
}

function isSameOrChild(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function uniqueLexical(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of paths) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const resolved = lexicalPath(trimmed);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(resolved);
  }
  return result;
}

function unquote(word: string): string {
  const first = word[0];
  if ((first === "'" || first === '"') && word.length >= 2 && word.at(-1) === first) {
    return word.slice(1, -1);
  }
  return word;
}

function expandHomePrefix(raw: string, homeDir: string): string {
  if (raw === '~') return homeDir;
  if (raw.startsWith('~/')) return path.join(homeDir, raw.slice(2));
  if (raw === '$HOME' || raw === '${HOME}') return homeDir;
  if (raw.startsWith('$HOME/')) return path.join(homeDir, raw.slice('$HOME/'.length));
  if (raw.startsWith('${HOME}/')) return path.join(homeDir, raw.slice('${HOME}/'.length));
  return raw;
}

function globLiteralPrefix(pattern: string): string {
  let prefix = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*' || char === '?' || char === '[' || char === '{') break;
    prefix += char;
  }
  return prefix.replace(/\/+$/, '');
}

function isPathLikeParamKey(key: string, toolName: string): boolean {
  const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (normalized.includes('path') || normalized.includes('directory') || normalized.includes('file')) {
    return true;
  }
  return normalizeGlobTool(toolName) && normalized === 'pattern';
}

function normalizeGlobTool(toolName: string): boolean {
  return toolName.trim().toLowerCase() === 'glob';
}

function isGrepTool(toolName: string): boolean {
  return toolName.trim().toLowerCase() === 'grep';
}

function isListDirectoryTool(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  return normalized === 'listdirectory' || normalized === 'ls';
}

function resolveCandidate(raw: string, workingDirectory: string, homeDir: string): string {
  const expanded = expandHomePrefix(raw, homeDir);
  // 不能用 path.join 拼 cwd 与相对路径：它会把 .. 词法塌缩掉，<软链>/../x 提前变成
  // 软链的词法父目录、恰好躲开内核序（先解软链再走 ..）的 realpath 定身（R4①）。
  // 字符串拼接保留 ..，交给 resolveKernelStyle 按内核语义解析；
  // 解析不了（路径不存在等）再退回词法 resolve——读不到的路径没有泄露面。
  const joined = path.isAbsolute(expanded)
    ? expanded
    : `${workingDirectory}/${expanded}`;
  return resolveKernelStyle(joined) ?? lexicalPath(joined);
}

function collectToolPathCandidates(
  toolName: string,
  params: Record<string, unknown>,
  workingDirectory: string,
  homeDir: string = os.homedir(),
): string[] {
  const candidates: string[] = [lexicalPath(workingDirectory)];
  // 工具参数是 JSON 裸串：引号剥离在这一层做。
  const searchPath = typeof params.path === 'string' && params.path.trim()
    ? resolveCandidate(unquote(params.path), workingDirectory, homeDir)
    : lexicalPath(workingDirectory);

  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== 'string' || !value.trim()) continue;
    if (!isPathLikeParamKey(key, toolName)) continue;
    const isGlobPattern = normalizeGlobTool(toolName) && key.toLowerCase() === 'pattern';
    // Glob pattern 的匹配基准是搜索根（params.path），不是会话 cwd。
    // `.code-agent/*.json` 相对 ~ 会变成生产槽路径，先被误拒，后面按 searchPath
    // 补的正确候选也救不回来（evaluateToolSlotDataDirAccess 遇第一个 deny 就返回）。
    if (!isGlobPattern) {
      candidates.push(resolveCandidate(unquote(value), workingDirectory, homeDir));
    } else {
      const literal = globLiteralPrefix(unquote(value));
      if (literal) {
        const expanded = expandHomePrefix(literal, homeDir);
        candidates.push(
          path.isAbsolute(expanded)
            ? resolveCandidate(expanded, workingDirectory, homeDir)
            : lexicalPath(path.resolve(searchPath, expanded)),
        );
      }
    }
  }

  return uniqueLexical(candidates);
}

function isRecursiveDiscoveryTool(toolName: string, params: Record<string, unknown>): boolean {
  if (isGrepTool(toolName)) return true;
  if (normalizeGlobTool(toolName)) {
    const pattern = typeof params.pattern === 'string' ? params.pattern : '';
    return pattern.includes('**') || pattern.includes('*') || pattern.includes('?') || pattern.includes('[');
  }
  if (isListDirectoryTool(toolName)) {
    return params.recursive === true;
  }
  return false;
}

function discoverySearchRoot(
  toolName: string,
  params: Record<string, unknown>,
  workingDirectory: string,
  homeDir: string,
): string {
  if (typeof params.path === 'string' && params.path.trim()) {
    return resolveCandidate(unquote(params.path), workingDirectory, homeDir);
  }
  return lexicalPath(workingDirectory);
}

function crossSlotReadAllowed(slotRoot: string, env: NodeJS.ProcessEnv): boolean {
  if (env[CROSS_SLOT_READ_ALLOW_ENV]?.trim() === '1') return true;
  const raw = env[CROSS_SLOT_READ_ALLOWLIST_ENV]?.trim();
  if (!raw) return false;
  const allowed = raw.split(/[,;]/).map((entry) => entry.trim()).filter(Boolean);
  const resolvedSlot = canonicalize(slotRoot);
  return allowed.some((entry) => canonicalize(entry) === resolvedSlot);
}

function listFamilySlots(homeDirs: string[]): FamilySlot[] {
  const slots: FamilySlot[] = [];
  const seen = new Set<string>();
  for (const home of homeDirs) {
    let names: string[];
    try {
      names = readdirSync(home);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.startsWith(CONFIG_DIR_NEW)) continue;
      const lexicalRoot = path.join(home, name);
      if (seen.has(lexicalRoot)) continue;
      seen.add(lexicalRoot);
      slots.push({
        name,
        lexicalRoot,
        canonicalRoot: canonicalize(lexicalRoot),
      });
    }
  }
  return slots;
}

function inferredFamilySlot(candidateLexical: string, homeDirs: string[]): FamilySlot | null {
  for (const home of homeDirs) {
    if (!isSameOrChild(candidateLexical, home)) continue;
    const relative = path.relative(home, candidateLexical);
    const first = relative.split(path.sep).filter(Boolean)[0];
    if (!first?.startsWith(CONFIG_DIR_NEW)) continue;
    const lexicalRoot = path.join(home, first);
    return {
      name: first,
      lexicalRoot,
      canonicalRoot: canonicalize(lexicalRoot),
    };
  }
  return null;
}

function buildGuardContext(options: SlotDataDirGuardOptions = {}): SlotGuardContext {
  const env = options.env ?? process.env;
  const currentRaw = options.currentDataDir ?? getUserConfigDir();
  // HOME and CODE_AGENT_HOME may both point into an isolated run.
  let passwdHome = '';
  try {
    passwdHome = os.userInfo().homedir;
  } catch {
    // Some containers have no passwd entry for the running uid.
  }
  const homeDirs = uniqueLexical([
    ...(options.homeDirs ?? []),
    getHomeDir(),
    os.homedir(),
    passwdHome,
  ]);
  return {
    env,
    currentLexical: lexicalPath(currentRaw),
    currentCanonical: canonicalize(currentRaw),
    homeDirs,
    familySlots: listFamilySlots(homeDirs),
  };
}

function isCurrentSlot(slot: FamilySlot, ctx: SlotGuardContext): boolean {
  return slot.lexicalRoot === ctx.currentLexical
    || slot.canonicalRoot === ctx.currentCanonical
    || isSameOrChild(ctx.currentLexical, slot.lexicalRoot)
    || isSameOrChild(ctx.currentCanonical, slot.canonicalRoot);
}

/**
 * 字面或真实路径任一落进去的、**非当前槽**且不在白名单的家族槽（最长根优先）。
 * 不能让当前槽参与"谁最像"的挑选：字面路径停在当前槽、真实路径经软链落到别人槽时，
 * 按名字长度选会把别人的槽票投给当前槽，恰好放行最该拒的读取。
 */
function matchingForeignFamilySlot(
  candidateLexical: string,
  candidateCanonical: string,
  ctx: SlotGuardContext,
): FamilySlot | null {
  let best: FamilySlot | null = null;
  let bestLength = -1;
  for (const slot of ctx.familySlots) {
    if (isCurrentSlot(slot, ctx)) continue;
    if (crossSlotReadAllowed(slot.lexicalRoot, ctx.env) || crossSlotReadAllowed(slot.canonicalRoot, ctx.env)) {
      continue;
    }
    const hit = isSameOrChild(candidateLexical, slot.lexicalRoot)
      || isSameOrChild(candidateCanonical, slot.canonicalRoot);
    if (!hit) continue;
    if (slot.lexicalRoot.length >= bestLength) {
      best = slot;
      bestLength = slot.lexicalRoot.length;
    }
  }
  return best;
}

/** 按名字推断的槽也要过同一道"非当前、非白名单"筛；是当前槽就返回 null。 */
function foreignInferredFamilySlot(candidateLexical: string, ctx: SlotGuardContext): FamilySlot | null {
  const slot = inferredFamilySlot(candidateLexical, ctx.homeDirs);
  if (!slot || isCurrentSlot(slot, ctx)) return null;
  if (crossSlotReadAllowed(slot.lexicalRoot, ctx.env) || crossSlotReadAllowed(slot.canonicalRoot, ctx.env)) {
    return null;
  }
  return slot;
}

function isMemoryPath(candidatePaths: string[], slot: FamilySlot): boolean {
  const memoryRoots = [slot.lexicalRoot, slot.canonicalRoot]
    .map((root) => path.join(root, 'memory'));
  return candidatePaths.some((candidate) => memoryRoots.some((memoryRoot) => isSameOrChild(candidate, memoryRoot)));
}

function denyAccess(slot: FamilySlot, candidatePath: string, candidateCanonical: string, writing = false): SlotDataDirAccess {
  const base = `${FOREIGN_SLOT_DENIAL_ZH}（${slot.name}）`;
  const hint = writing
    ? "Use MemoryWrite to save to this session's own memory."
    : 'Use MemoryRead or memory_search instead of reading the memory directory directly; load the tool with ToolSearch if it is not visible.';
  return {
    allowed: false,
    userMessage: FOREIGN_SLOT_DENIAL_ZH,
    reason: isMemoryPath([candidatePath, candidateCanonical], slot) ? `${base}。 ${hint}` : base,
    slotName: slot.name,
    slotRoot: slot.lexicalRoot,
    candidatePath,
  };
}

// Read diagnostics never grant permission to modify another slot's memory.
function foreignMemoryWrite(candidate: string, ctx: SlotGuardContext): SlotDataDirAccess {
  const canonical = canonicalize(candidate);
  const strict = { ...ctx, env: {} };
  const slot = matchingForeignFamilySlot(candidate, canonical, strict)
    ?? foreignInferredFamilySlot(candidate, strict)
    ?? foreignInferredFamilySlot(canonical, strict);
  return slot && isMemoryPath([candidate, canonical], slot)
    ? denyAccess(slot, candidate, canonical, true)
    : { allowed: true };
}

export function evaluateBashMemoryWrites(input: ResolveToolWriteTargetsInput): SlotDataDirAccess {
  const workingDirectory = resolveBashWorkingDirectory(input.workingDirectory, input.params.working_directory);
  // Only known destinations. Dynamic shell targets still require sandbox enforcement.
  const { targets } = resolveToolWriteTargets({ ...input, workingDirectory, declaredOnly: true });
  if (!targets.length) return { allowed: true };
  const ctx = buildGuardContext();
  for (const target of targets) {
    const verdict = foreignMemoryWrite(target, ctx);
    if (!verdict.allowed) return verdict;
  }
  return { allowed: true };
}

/**
 * 默认放行、命中即拒：任一路径（字面或真实）落进非当前、非白名单的家族槽就拒。
 * 没有"先验白名单短路"——当前槽的字面路径救不了真实路径指向别人的读取。
 */
function evaluateCandidate(candidatePath: string, ctx: SlotGuardContext): SlotDataDirAccess {
  const candidateLexical = lexicalPath(candidatePath);
  const candidateCanonical = canonicalize(candidatePath);

  const slot = matchingForeignFamilySlot(candidateLexical, candidateCanonical, ctx)
    ?? foreignInferredFamilySlot(candidateLexical, ctx);
  if (!slot) return { allowed: true };
  return denyAccess(slot, candidateLexical, candidateCanonical);
}

function toPosixRelative(from: string, to: string): string | null {
  const relative = path.relative(from, to);
  if (!relative || relative === '.' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return relative.split(path.sep).join('/');
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * 搜索根覆盖到的、非白名单的别人槽（当前槽不算）。
 * Glob/Grep 的遍历排除与结果过滤共用这一份分类。
 */
function foreignSlotsUnderSearchRoot(
  searchLexical: string,
  searchCanonical: string,
  ctx: SlotGuardContext,
): FamilySlot[] {
  const result: FamilySlot[] = [];
  for (const slot of ctx.familySlots) {
    if (isCurrentSlot(slot, ctx)) continue;
    if (crossSlotReadAllowed(slot.lexicalRoot, ctx.env) || crossSlotReadAllowed(slot.canonicalRoot, ctx.env)) {
      continue;
    }
    const overlapsSearch = isSameOrChild(slot.lexicalRoot, searchLexical)
      || isSameOrChild(slot.canonicalRoot, searchCanonical)
      || isSameOrChild(slot.canonicalRoot, searchLexical)
      || isSameOrChild(slot.lexicalRoot, searchCanonical)
      || isSameOrChild(searchLexical, slot.lexicalRoot)
      || isSameOrChild(searchCanonical, slot.canonicalRoot)
      || isSameOrChild(searchCanonical, slot.lexicalRoot)
      || isSameOrChild(searchLexical, slot.canonicalRoot);
    if (overlapsSearch) result.push(slot);
  }
  return result;
}

// Only nonempty stores participate. Include reference files and their index
// as files, so a sandbox never needs to hide a role's other ordinary memories.
export function collectRoleMaterialProtection(configDir = getUserConfigDir()) {
  const directories: string[] = [];
  const files: string[] = [];
  const entries = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
      throw error;
    }
  };
  // Sandboxes need the real kind: Linux refuses every command when a listed
  // file is not one, and macOS does not cover the children of a listed file.
  // Skip missing names and links that lead nowhere or to an unrelated folder.
  const protect = (item: string) => {
    if (lstatSync(item, { throwIfNoEntry: false })?.isDirectory()) {
      directories.push(item);
      return;
    }
    try {
      if (statSync(item, { throwIfNoEntry: false })?.isFile()) files.push(item);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ELOOP') throw error;
    }
  };
  for (const dir of getRoleFolders(configDir)) {
    const store = path.join(dir, ROLE_ASSETS.MATERIALS_SUBDIR);
    if (!lstatSync(store, { throwIfNoEntry: false })?.isDirectory() || !entries(store).length) continue;
    directories.push(store);
    const memories = path.join(dir, ROLE_ASSETS.MEMORIES_SUBDIR);
    if (!lstatSync(memories, { throwIfNoEntry: false })?.isDirectory()) continue;
    const refs = entries(memories).filter(entry => materialReferenceId(entry.name));
    if (refs.length) [path.join(dir, ROLE_ASSETS.INDEX_FILENAME), ...refs.map(entry => path.join(memories, entry.name))].forEach(protect);
  }
  return { directories, files };
}

/** The records that experts leave behind, as far as they exist. */
function roleRecords(configDir: string): string[] {
  return getRoleRecordPaths(configDir).map(entry => entry.path).filter(entry => existsSync(entry));
}

/** Records that may repeat a material, also one the user deleted: those of every expert that has or had one. */
function materialRecords(configDir: string): string[] {
  const owners = getRoleFolders(configDir).filter(dir => existsSync(path.join(dir, ROLE_ASSETS.MATERIALS_SUBDIR)));
  return owners.length ? roleRecords(configDir).filter(record => !isRoleWakeFile(path.basename(record)) || owners.includes(path.dirname(record))) : [];
}

/** What no file tool may list or open: the materials, and the records that experts leave behind. */
export function collectRoleMaterialRoots(configDir = getUserConfigDir()): string[] {
  const { directories, files } = collectRoleMaterialProtection(configDir);
  return [...directories, ...files, ...roleRecords(configDir)];
}

/** The folders of all experts. While one of them has a material, a command that walks past them runs without them. */
export function collectRoleFolderRoots(configDir = getUserConfigDir()): string[] {
  return [ROLE_ASSETS.ROLES_DIR, ROLE_ASSETS.TRASH_DIR_NAME].map(name => path.join(configDir, name))
    .filter(dir => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory());
}

const EXPERT_FOLDERS_OMITTED = "Experts' private folders were left out of this command. The other results are not affected.";

/**
 * A walk above the data directory reports every folder that the sandbox hides from it as a refusal. No permission
 * opens those, so the refusals become one plain sentence instead of a reason to ask the user for access.
 */
export function summarizeHiddenRoleFolders(stderr: string, configDir = getUserConfigDir()): string {
  const folders = `(?:${[ROLE_ASSETS.ROLES_DIR, ROLE_ASSETS.TRASH_DIR_NAME, ROLE_ASSETS.TASK_LOGS_DIR].join('|')})`;
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The path as it was given: in full, or from the folder in which the search started.
  const dataDir = `(?:${literal(configDir)}|${literal(materialRealPath(configDir))}|(?:[^/\\s'"‘][^:]*/)?${literal(path.basename(configDir))})`;
  // ls names the folder without its path and then reports the data directory itself, which nothing else closes.
  const hidden = new RegExp(`(?:[\\s'"‘]${dataDir}(?:/${folders}(?:/.*)?)?|^[^:]*: ${folders})['"’]?: (?:operation not permitted|permission denied)`, 'i');
  const lines = stderr.split('\n');
  const kept = lines.filter(line => !hidden.test(line));
  return kept.length === lines.length ? stderr : [...kept.filter(line => line.trim()), EXPERT_FOLDERS_OMITTED].join('\n');
}

function materialRealPath(candidate: string): string {
  try {
    return realpathSync.native(candidate);
  } catch {
    return canonicalize(candidate);
  }
}

function isRoleMaterialPath(candidate: string, configDir: string): boolean {
  const roots = [lexicalPath(configDir), canonicalize(configDir)];
  return [lexicalPath(candidate), materialRealPath(candidate)].some(value => roots.some(root => {
    const roles = path.join(root, ROLE_ASSETS.ROLES_DIR);
    if (isSameOrChild(value, path.join(root, ROLE_ASSETS.TASK_LOGS_DIR))) return true;
    if (isSameOrChild(value, path.join(root, ROLE_ASSETS.TRASH_DIR_NAME))) {
      return collectRoleMaterialRoots(configDir).some(item => isSameOrChild(value, item) || isSameOrChild(value, materialRealPath(item)));
    }
    if (!isSameOrChild(value, roles)) return false;
    const [role, child, name] = path.relative(roles, value).split(path.sep);
    if (!role || !child) return false;
    if (child === ROLE_ASSETS.MATERIALS_SUBDIR || (isRoleWakeFile(child) && !name)) return true;
    if (child === ROLE_ASSETS.MEMORIES_SUBDIR && name && materialReferenceId(name)) return true;
    return child === ROLE_ASSETS.INDEX_FILENAME && collectRoleMaterialProtection(configDir).files
      .some(file => file === value || materialRealPath(file) === value);
  }));
}

// A search expression is data, even when it contains a slash or a quoted
// space. Only separate it for known argument forms. Pattern files, unknown
// options, expansion and nested commands keep the full conservative scan.
// The word after these options belongs to them. Taking it for the pattern would turn the pattern into a path.
const VALUE_OPTIONS = new Set(['-A', '-B', '-C', '-m', '--after-context', '--before-context', '--context', '--max-count']);
const RG_VALUE_OPTIONS = new Set(['-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-d', '--max-depth']);

function searchOperands(words: string[]) {
  const name = path.basename(words[0] ?? '');
  const rg = name === 'rg' || name === 'ripgrep';
  if (!rg && !/^[efg]?grep$/.test(name)) return;
  const patterns = new Set<number>();
  let i = 1;
  for (; i < words.length && words[i].startsWith('-'); i++) {
    const arg = words[i];
    if (arg === '--') { i++; break; }
    if (arg === '-e' || arg === '--regexp') {
      patterns.add(++i);
    } else if (VALUE_OPTIONS.has(arg) || (rg && RG_VALUE_OPTIONS.has(arg))) {
      i++;
    } else if (!(rg ? /^-[inHlswFxuv]+$/ : /^-[irRnHhlswFxvE]+$/).test(arg)
        && arg !== '--recursive' && arg !== '--hidden') {
      return;
    }
  }
  if (!patterns.size) patterns.add(i++);
  // Options after a positional argument can change its meaning (e.g. -e).
  if (words.slice(i).some(arg => arg.startsWith('-'))) return;
  return {
    implicit: i >= words.length,
    // Keep the program, paths, option arguments and anything the shell may expand.
    candidates: words.filter((word, index) => !patterns.has(index) || /[$`*?[{~]/.test(word)),
  };
}

// These only start the command that follows them and add no paths of their own.
const PLAIN_LAUNCHERS = new Set(['command', 'exec', 'nice', 'nohup', 'setsid', 'timeout']);

// Words of the shell itself. The parser reports them as a program, with the command they stand before as arguments.
const SHELL_WORDS = new Set(['!', '{', 'coproc', 'do', 'elif', 'else', 'if', 'then', 'time', 'until', 'while']);

const wordParts = (words: Iterable<string>) => [...words].flatMap(word => word.split(/[\s"'=;<>|()]+/));

const MAY_WALK = /^(?:g?find|tree|du|tar|rsync|ls|cp|zip|scp|rm|[efg]?grep|rg|ripgrep|ag|ack|fd|fdfind)$/;

/** What a program walks when it is given these arguments, or nothing when it does not walk directories. */
function walkedBy(program: string, args: string[]) {
  const name = path.basename(program);
  const search = /^(?:[efg]?grep|rg|ripgrep|ag|ack|fd|fdfind)$/.test(name);
  const find = name === 'find' || name === 'gfind';
  const flag = args.some(arg => arg === '--recursive' || /^-[a-zA-Z]*[rR]/.test(arg));
  if (!find && !['tree', 'du', 'tar', 'rsync'].includes(name)
    && !(search && (!name.endsWith('grep') || name === 'ripgrep' || flag))
    && !(name === 'ls' && args.some(arg => arg === '--recursive' || /^-[a-zA-Z]*R/.test(arg)))
    && !(['cp', 'zip', 'scp', 'rm'].includes(name) && flag)) return;
  const searchArgs = search ? searchOperands([program, ...args]) : undefined;
  // Omitted roots (including find -name ... and rg PATTERN) use the
  // resolved working directory. A separate explicit search is still legal.
  const operands = args.filter(arg => !arg.startsWith('-'));
  return {
    candidates: searchArgs?.candidates.slice(1) ?? args,
    implicit: searchArgs?.implicit ?? (find ? !args.length || args[0].startsWith('-') : operands.length <= (search ? 1 : 0)),
  };
}

interface DirectoryWalk {
  words: string[];
  traversal: Set<string>;
  implicit: boolean;
  scanAll: boolean;
  /** Where a walk stands behind another word. That word may start it (time find ~) or merely name it (echo find ~). */
  behind: Set<string>;
  behindImplicit: boolean;
}

// Recursive tools can reach a protected file from above the roles directory.
// Detect directory walks separately so ordinary commands such as ls and
// docker build retain their existing sandbox decisions even in the data dir.
function directoryWalk(command: string): DirectoryWalk {
  const parsed = parseShellCommand(command);
  const searches = parsed.segments.map(segment => searchOperands(segment.words));
  const words = parsed.parsingFailed || !searches.some(Boolean)
    ? lenientCommandWords(command)
    : parsed.segments.flatMap((segment, index) => [
      ...(searches[index]?.candidates ?? segment.words),
      ...segment.reads.map(read => read.path),
      ...segment.redirects.map(redirect => redirect.path),
    ]);
  // Keep direct access checks for the entire command, but associate a walk
  // with its own argv. Splitting an unrelated awk program or status message
  // on spaces can turn an arithmetic slash into a request to traverse /.
  const traversal = new Set(words.filter(word => word.includes('**')));
  const behind = new Set<string>();
  let behindImplicit = false;
  let implicit = false;
  let indirect = parsed.parsingFailed || parsed.uncertain.length > 0;
  for (const { program, args, wrappers } of parsed.executions) {
    const walk = walkedBy(program, args);
    if (!walk) {
      args.forEach((arg, index) => {
        if (!MAY_WALK.test(path.basename(arg))) return;
        // Without anything after it, it is an operand (man find), unless a word of the shell stands before it (time find).
        if (index === args.length - 1 && !(index === 0 && SHELL_WORDS.has(program))) return;
        const later = walkedBy(arg, args.slice(index + 1));
        later?.candidates.forEach(candidate => behind.add(candidate));
        behindImplicit ||= later?.implicit ?? false;
      });
      continue;
    }
    for (const arg of walk.candidates) {
      traversal.add(arg);
      if (arg.startsWith('-') && arg.includes('=')) traversal.add(arg.slice(arg.indexOf('=') + 1));
    }
    // A wrapper, shell expansion or nested command can supply a root from
    // outside this argv. Retain the broader scan when it cannot be isolated.
    indirect ||= wrappers.some(wrapper => !PLAIN_LAUNCHERS.has(path.basename(wrapper))) || walk.candidates.some(arg => /[$`]/.test(arg) || arg === '-exec' || arg === '-execdir');
    implicit ||= walk.implicit;
  }
  if (implicit || traversal.size) {
    for (const { program, args } of parsed.executions) {
      if (['cd', 'pushd'].includes(path.basename(program))) args.forEach(arg => traversal.add(arg));
    }
  }
  // A command inside $(...) or backticks is read on its own.
  for (const [, inBrackets, inBackticks] of command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) {
    const inner = directoryWalk(inBrackets ?? inBackticks);
    [...inner.traversal, ...inner.behind].forEach(word => behind.add(word));
    behindImplicit ||= inner.implicit || inner.behindImplicit;
  }
  if (behindImplicit || behind.size) {
    const moves = parsed.executions.some(({ program, args }) => [program, ...args].some(word => ['cd', 'pushd'].includes(word)));
    if (moves || indirect || [...behind].some(word => /[$`]/.test(word))) [...words, ...wordParts(words)].forEach(word => behind.add(word));
  }
  return { words, traversal, implicit, scanAll: indirect && (implicit || traversal.size > 0), behind, behindImplicit };
}

/**
 * How a command reaches role materials, judged before selecting foreground, background or PTY, including paths in
 * redirections and commands that may later degrade on wrap.
 * 'named': it points at them, or walks the data directory itself while it holds a material. That is refused everywhere.
 * 'passed': it only walks past them, from a folder further up such as the home folder, or past the records that remain
 * after a deletion. The sandbox hides them from that walk, so it is refused only where no sandbox runs.
 * Sandbox masks remain the enforcement mechanism for dynamically computed paths.
 */
export function roleMaterialReach(command: string, cwd: string, protectedPaths: string[]): 'named' | 'passed' | undefined {
  const config = getUserConfigDir();
  const records = roleRecords(config);
  if (!protectedPaths.length && !records.length) return;
  const roots = uniqueStrings([...protectedPaths, ...protectedPaths.map(materialRealPath)]);
  const named = uniqueStrings([...roots, ...records, ...records.map(materialRealPath)]);
  const kept = materialRecords(config);
  const hidden = uniqueStrings([...roots, ...kept, ...kept.map(materialRealPath)]);
  const dataDir = materialRealPath(config);
  const holdsMaterial = (dir: string) => roots.some(root => isSameOrChild(root, dir));
  const isAbove = (dir: string) => dir !== dataDir && isSameOrChild(dataDir, dir);
  let passed = false;
  const { words, traversal, implicit, scanAll, behind, behindImplicit } = directoryWalk(command);
  const paths = new Set([...traversal, ...words, ...wordParts(words)]);
  const roleRoots = [path.join(config, ROLE_ASSETS.ROLES_DIR), path.join(materialRealPath(config), ROLE_ASSETS.ROLES_DIR)];
  const current = materialRealPath(cwd);
  if (named.some(root => isSameOrChild(current, root))) return 'named';
  // A recursive search with no explicit path can start at the data directory.
  if (implicit && hidden.some(root => isSameOrChild(root, current))) {
    if (holdsMaterial(current) && !isAbove(current)) return 'named';
    passed = true;
  }
  const expand = (word: string) => word.replace(/^\$\{?CODE_AGENT_DATA_DIR\}?(?=\/|$)/, config)
    .replace(/^\$\{?CODE_AGENT_HOME\}?(?=\/|$)/, getHomeDir());
  // Such a walk is only suspected, so it is refused only where no sandbox runs.
  passed ||= [...(behindImplicit ? [cwd] : []), ...behind].filter(Boolean).some(word => {
    const start = resolveCandidate(expand(word), cwd, getHomeDir());
    const actual = materialRealPath(start);
    const isGlob = globLiteralPrefix(start) !== start;
    return hidden.some(root => isSameOrChild(root, actual)
      || (isGlob && root.split(path.sep).some((_, depth, names) => path.matchesGlob(names.slice(0, depth + 1).join(path.sep), start))));
  });
  for (const word of paths) {
    if (!word) continue;
    const expanded = expand(word);
    const candidate = resolveCandidate(expanded, cwd, getHomeDir());
    const actual = materialRealPath(candidate);
    if (named.some(root => isSameOrChild(candidate, root) || isSameOrChild(actual, root))) return 'named';
    // Passing a role directory to a recursive utility also targets the store.
    const recursive = scanAll || traversal.has(word);
    if ((recursive || roleRoots.some(root => isSameOrChild(actual, root)))
      && hidden.some(root => isSameOrChild(root, actual))) {
      if (holdsMaterial(actual) && !isAbove(actual)) return 'named';
      passed = true;
    }
    if (globLiteralPrefix(expanded) === expanded) continue;
    // A glob can cross the root before its final component (roles/*/materials/*).
    for (let pattern = candidate; pattern !== path.dirname(pattern); pattern = path.dirname(pattern)) {
      if (named.some(root => path.matchesGlob(root, pattern))) return 'named';
      if (recursive && roleRoots.some(root => path.matchesGlob(root, pattern) || path.matchesGlob(path.dirname(root), pattern))) return 'named';
    }
  }
  return passed ? 'passed' : undefined;
}

/**
 * 递归搜索在遍历前要用的别人槽根。返回与 searchPath 重叠（在其下方或将其包住）的槽，
 * 当前槽和白名单槽不在内。ignore 是相对搜索根的字面路径，不逐文件 realpath。
 */
export function collectForeignSlotTraversalExcludes(
  searchPath: string,
  options: SlotDataDirGuardOptions = {},
): ForeignSlotTraversalExcludes {
  const ctx = buildGuardContext(options);
  const searchLexical = lexicalPath(searchPath);
  const searchCanonical = canonicalize(searchPath);
  const roots: string[] = [];
  const ignoreGlobs: string[] = [];

  for (const slot of foreignSlotsUnderSearchRoot(searchLexical, searchCanonical, ctx)) {
    roots.push(slot.lexicalRoot, slot.canonicalRoot);
    if (isSameOrChild(searchCanonical, slot.canonicalRoot) && !isSameOrChild(searchLexical, slot.lexicalRoot)) {
      roots.push(searchLexical);
    }
    const relative = toPosixRelative(searchLexical, slot.lexicalRoot)
      ?? toPosixRelative(searchCanonical, slot.canonicalRoot)
      ?? toPosixRelative(searchLexical, slot.canonicalRoot);
    if (relative) {
      // Results are listed under the path the search was given, which may be a link or differ in letter case.
      roots.push(path.join(searchLexical, relative));
      ignoreGlobs.push(relative, `${relative}/**`);
    }
  }

  for (const root of collectRoleMaterialRoots(options.currentDataDir)) {
    const canonical = canonicalize(root);
    const relative = toPosixRelative(searchLexical, root) ?? toPosixRelative(searchCanonical, canonical);
    if (relative) {
      roots.push(root, canonical, path.join(searchLexical, relative));
      ignoreGlobs.push(relative, `${relative}/**`);
    } else if (isSameOrChild(searchCanonical, canonical)) {
      roots.push(root, canonical, searchLexical);
    }
  }

  return {
    roots: uniqueStrings(roots),
    ignoreGlobs: uniqueStrings(ignoreGlobs),
  };
}

/** 结果侧前缀过滤：只 path.resolve，不 realpath。 */
export function isListedPathInsideForeignSlot(candidatePath: string, foreignRoots: string[]): boolean {
  if (foreignRoots.length === 0) return false;
  const resolved = lexicalPath(candidatePath);
  return foreignRoots.some((root) => isSameOrChild(resolved, root));
}

export function evaluateToolSlotDataDirAccess(
  toolName: string,
  params: Record<string, unknown>,
  workingDirectory: string,
  options: SlotDataDirGuardOptions & { writing?: boolean; sessionId?: string } = {},
): SlotDataDirAccess {
  try {
    const ctx = buildGuardContext(options);
    const homeDir = options.homeDirs?.[0] ?? getHomeDir();
    const candidates = collectToolPathCandidates(toolName, params, workingDirectory, homeDir);
    if (options.writing) {
      for (const candidate of candidates) {
        const verdict = foreignMemoryWrite(candidate, ctx);
        if (!verdict.allowed) return verdict;
      }
    }
    for (const candidate of candidates) {
      if (isRoleMaterialPath(candidate, options.currentDataDir ?? getUserConfigDir())
        && !(toolName === 'Read' && isOwnRoleTaskLog(candidate, options.sessionId))) {
        return {
          allowed: false,
          reason: MATERIAL_PATH_DENIAL,
          slotName: 'restricted',
          slotRoot: options.currentDataDir ?? getUserConfigDir(),
          candidatePath: candidate,
        };
      }
      const verdict = evaluateCandidate(candidate, ctx);
      if (!verdict.allowed) return verdict;
    }

    // 递归发现不能只判入口。入口是 home 时，真正读到的是下面的槽根。
    // 这里不整次拒掉（否则从 home glob 自己的槽也没了），槽根排除交给遍历/结果过滤。
    if (isRecursiveDiscoveryTool(toolName, params)) {
      const searchRoot = discoverySearchRoot(toolName, params, workingDirectory, homeDir);
      const searchVerdict = evaluateCandidate(searchRoot, ctx);
      if (!searchVerdict.allowed) return searchVerdict;
    }

    return { allowed: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      allowed: false,
      reason: `跨槽数据目录检查失败，已拒绝读取: ${detail}`,
      slotName: 'unknown',
      slotRoot: '',
      candidatePath: workingDirectory,
    };
  }
}
