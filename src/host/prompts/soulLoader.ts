import type { SessionMemoryMode } from '../../shared/contract/session';
// ============================================================================
// Soul Loader - 文件化人格加载
// ============================================================================
// 组合语义（对标 Hermes 四层记忆的 identity 层）：
//   - ~/.code-agent/SOUL.md（用户级）替换内置 IDENTITY 核心自我块
//   - <workingDir>/.code-agent/PROFILE.md（项目级）作为 project extension 追加
//   - 工程层规则（CONCISENESS / TASK / TOOL / MEMORY）始终保留，不被覆盖
// 首次运行若都不存在，记录一次提示引导用户运行 `code-agent init-soul`。
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { createLogger } from '../services/infra/logger';
import { getUserConfigDir, getProjectConfigDir } from '../config/configPaths';
import {
  IDENTITY,
  IDENTITY_PROMPT,
  SAFETY_RULES,
  CONCISENESS_RULES,
  OBJECTIVITY_RULES,
  TASK_GUIDELINES,
  TOOL_DISCIPLINE,
  MEMORY_SYSTEM,
} from './identity';
import { readPromptLanguage } from './communication';
import { isProjectConfigTrustedSync } from '../security/folderTrustService';

const logger = createLogger('SoulLoader');

// ----------------------------------------------------------------------------
// State
// ----------------------------------------------------------------------------

// Cache only file contents. The session policy and registry overrides are per assembly.
let cachedSoul: { core: string | null; profile: string | null } | null = null;
let currentWorkingDirectory: string | undefined;
const watchers: fs.FSWatcher[] = [];
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let hasLoggedFirstTimeHint = false;

// ----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------

/**
 * 加载人格定义 — 组合 SOUL.md / PROFILE.md / 内置工程层
 */
function readSoul(workingDirectory?: string) {
  currentWorkingDirectory = workingDirectory;

  // 用户级 SOUL.md — 替换 IDENTITY 核心自我块
  const soulPath = path.join(getUserConfigDir(), 'SOUL.md');
  const soulContent = readFileIfExists(soulPath);

  // 项目级 PROFILE.md — 作为项目扩展追加
  let profileContent: string | null = null;
  let profilePath: string | null = null;
  if (workingDirectory && isProjectConfigTrustedSync(workingDirectory, 'project-profile')) {
    profilePath = path.join(getProjectConfigDir(workingDirectory), 'PROFILE.md');
    profileContent = readFileIfExists(profilePath);
  }

  // 快路径：完全使用内置默认
  if (!soulContent && !profileContent) {
    if (!hasLoggedFirstTimeHint) {
      logger.info(
        'No SOUL.md / PROFILE.md found — using built-in identity. ' +
          'Run `code-agent init-soul` to customize Agent identity.',
      );
      hasLoggedFirstTimeHint = true;
    }
  }

  if (soulContent) {
    logger.info('Loaded user SOUL.md', { path: soulPath });
  }
  if (profileContent && profilePath) {
    logger.info('Loaded project PROFILE.md', { path: profilePath });
  }

  return { core: soulContent, profile: profileContent };
}

export function loadSoul(workingDirectory?: string): string {
  cachedSoul = readSoul(workingDirectory);
  return getSoul();
}

export function getSoul(memoryMode: SessionMemoryMode = 'auto'): string {
  const { core, profile } = cachedSoul ??= readSoul(currentWorkingDirectory);
  if (!core && !profile && memoryMode === 'auto') return neutralizeLegacyLanguageLine(IDENTITY_PROMPT);
  const parts = [
    core ?? IDENTITY,
    SAFETY_RULES,
    CONCISENESS_RULES,
    OBJECTIVITY_RULES,
    TASK_GUIDELINES,
    TOOL_DISCIPLINE,
  ];
  if (memoryMode !== 'off') parts.push(MEMORY_SYSTEM);
  if (profile) parts.push(`<project_profile>\n${profile}\n</project_profile>`);
  return neutralizeLegacyLanguageLine(parts.join('\n\n').trim());
}

/**
 * 监听人格文件变更，自动热重载
 */
export function watchSoulFiles(workingDirectory?: string): void {
  unwatchSoulFiles();

  const pathsToWatch: string[] = [];

  if (workingDirectory && isProjectConfigTrustedSync(workingDirectory, 'project-profile')) {
    pathsToWatch.push(path.join(getProjectConfigDir(workingDirectory), 'PROFILE.md'));
  }
  pathsToWatch.push(path.join(getUserConfigDir(), 'SOUL.md'));

  for (const filePath of pathsToWatch) {
    // 确保父目录存在才能 watch
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) continue;

    try {
      const watcher = fs.watch(dir, (eventType, filename) => {
        if (filename === path.basename(filePath)) {
          // debounce 500ms
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            logger.info('Soul file changed, reloading', { path: filePath });
            cachedSoul = null; // 清除缓存，下次 getSoul() 时重新加载
            loadSoul(currentWorkingDirectory);
          }, 500);
        }
      });
      watcher.on('error', (error) => {
        logger.warn('Soul file watcher error (non-fatal)', {
          path: filePath,
          error: String(error),
        });
      });
      watchers.push(watcher);
    } catch (error) {
      logger.warn('Failed to watch soul file directory', { dir, error });
    }
  }
}

/**
 * 停止监听
 */
export function unwatchSoulFiles(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  for (const watcher of watchers) {
    watcher.close();
  }
  watchers.length = 0;
}

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

// 旧版 init-soul 模板把「用中文沟通」写进了用户的 SOUL.md；UI 为 en 时在加载期换成语言中立句，
// 不改用户文件。zh 路径原样返回（字节不变）。
const LEGACY_ZH_LANGUAGE_LINE = '用中文沟通';
const NEUTRAL_LANGUAGE_LINE = "Reply in the user's language";

let hasLoggedNeutralized = false;

// 每次取用时按当前 UI 语言判断（缓存里存原文），运行中切换语言也不会残留中立句。
function neutralizeLegacyLanguageLine(content: string): string {
  if (!content.includes(LEGACY_ZH_LANGUAGE_LINE) || readPromptLanguage() !== 'en') {
    return content;
  }
  if (!hasLoggedNeutralized) {
    logger.info('SOUL.md contains legacy Chinese-only language line; neutralized for en UI at load time');
    hasLoggedNeutralized = true;
  }
  return content.split(LEGACY_ZH_LANGUAGE_LINE).join(NEUTRAL_LANGUAGE_LINE);
}

function readFileIfExists(filePath: string): string | null {
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8').trim();
      return content || null;
    }
  } catch (error) {
    logger.warn('Failed to read soul file', { path: filePath, error });
  }
  return null;
}
