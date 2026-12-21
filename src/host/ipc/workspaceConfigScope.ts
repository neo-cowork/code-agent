// ============================================================================
// Workspace config-scope / safety-scan 分析 — 从 workspace.ipc.ts 拆出（零行为改动）
// CLAUDE.md 等配置层级汇总 + 安全扫描；registerWorkspaceHandlers 调 handleGetConfigScope。
// ============================================================================

import path from 'path';
import { app } from '../platform';
import type {
  ConfigSafetyRiskKind,
  ConfigSafetyScanFinding,
  ConfigSafetyScanSummary,
  ConfigSafetyScanTarget,
  ConfigSafetySeverity,
  ConfigScopeItem,
  ConfigScopeItemKind,
  ConfigScopeItemStatus,
  ConfigScopeLayer,
  ConfigScopeLayerId,
  ConfigScopeSummary,
  ConfigWriteRecommendation,
} from '../../shared/contract/configScope';
import type { AgentApplicationService } from '../../shared/contract/appService';
import {
  getAgentsMdDir,
  getMcpScopedConfigPaths,
  getProjectConfigDir,
  getSkillsDir,
  getUserConfigDir,
} from '../config/configPaths';
import { workspaceScopeLabels } from '../../shared/i18n/workspaceScopeLabels';
import { getHostUiLocale } from '../config/hostUiLocale';
import { toEnglishConfigScope } from './workspaceConfigScopeEn';
import { hasRmRecursiveOrForce } from '../../shared/rmDangerFlags';

interface BuildConfigScopeOptions {
  userConfigDir?: string;
  userDataDir?: string;
}

interface ConfigScopeItemInput {
  id: string;
  label: string;
  description: string;
  path: string;
  kind: ConfigScopeItemKind;
  active?: boolean;
  private?: boolean;
  detail?: string;
  warning?: string;
}

interface SafetyScanTargetInput {
  id: string;
  label: string;
  path: string;
  kind: 'file' | 'directory';
}

interface SafetyPatternRule {
  kind: ConfigSafetyRiskKind;
  severity: ConfigSafetySeverity;
  label: string;
  regexes: RegExp[];
  lineTest?: (line: string) => boolean;
  detail: (count: number) => string;
  recommendation: string;
}

const CONFIG_WRITE_RECOMMENDATIONS: ConfigWriteRecommendation[] = [
  {
    id: 'identity-memory',
    label: '称呼、习惯和记忆',
    description: '你希望 Neo 怎么称呼你、记住哪些事，以及在各个项目里都要遵循的习惯。',
    recommendedLayer: 'user',
    shareability: 'private',
    teamShareable: false,
    guidance: '存到「用户级」，不要放进团队共享的文件或模板。',
  },
  {
    id: 'project-profile-rules',
    label: '项目说明和团队约定',
    description: '项目要做什么、用哪些工具、怎样检查成果，以及团队如何协作。',
    recommendedLayer: 'project',
    shareability: 'team-shareable',
    teamShareable: true,
    guidance: '存到「项目级」，共享前删掉自己的文件路径、账号和密钥。',
  },
  {
    id: 'mcp-shared-template',
    label: '团队共用的连接器模板',
    description: '团队都需要的连接器名称、启动方式、通用设置和暂未启用的草稿。',
    recommendedLayer: 'project',
    shareability: 'team-shareable',
    teamShareable: true,
    guidance: '模板存到「项目级」，密钥、私人地址和端口留在「本机私有」或「用户级」。',
  },
  {
    id: 'mcp-private-overrides',
    label: '连接器的私人设置',
    description: '你的登录凭证、文件路径、这台电脑或内网的地址和端口。',
    recommendedLayer: 'local',
    shareability: 'local-only',
    teamShareable: false,
    guidance: '存到「本机私有」，多个项目共用的存到「用户级」，都不要随文件夹发给别人。',
  },
  {
    id: 'hooks-automation',
    label: '自动化规则',
    description: '自动检查文件、整理格式或在这台电脑上执行的其他操作。',
    recommendedLayer: 'project',
    shareability: 'team-shareable',
    teamShareable: true,
    guidance: '团队共用的规则存到「项目级」，自己的规则存到「用户级」，这台电脑的路径留在「本机私有」。',
  },
  {
    id: 'skills-agents',
    label: '技能、助手和工作流模板',
    description: '可以重复使用的技能、自定义助手和团队工作流程。',
    recommendedLayer: 'project',
    shareability: 'team-shareable',
    teamShareable: true,
    guidance: '共用模板存到「项目级」，自己的做法和账号留在「用户级」，这台电脑的路径留在「本机私有」。',
  },
  {
    id: 'ui-preferences',
    label: '界面偏好和最近打开的文件夹',
    description: '窗口设置、最近打开的工作文件夹、浏览器资料和应用保存的数据。',
    recommendedLayer: 'runtime',
    shareability: 'runtime-private',
    teamShareable: false,
    guidance: 'Neo 会自动存到「运行态」，无需复制到项目文件夹。',
  },
];

const SAFETY_SCAN_RULES: SafetyPatternRule[] = [
  {
    kind: 'absolute_path',
    severity: 'warning',
    label: '这台电脑上的完整路径',
    regexes: [
      /(^|[\s"'=:[{(,])(?:~\/|\/(?:Users|home|var|tmp|opt|etc|Volumes|Applications)\b|[A-Za-z]:\\)/,
    ],
    detail: (count) => `发现 ${count} 处路径指向这台电脑上的文件或文件夹。`,
    recommendation: '共享前改成从项目文件夹开始的路径，或把完整路径移到「本机私有」或「用户级」。',
  },
  {
    kind: 'secret',
    severity: 'critical',
    label: '可能含有密码或密钥',
    regexes: [
      /\b(api[_-]?key|token|secret|password|passwd|credential|authorization|cookie|private[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token)\b["']?\s*[:=]/i,
      /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
      /\b(sk|rk|pk|ghp|gho|github_pat|xox[baprs])[_-][A-Za-z0-9_=-]{12,}/i,
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    ],
    detail: (count) => `发现 ${count} 处内容可能含有密码或密钥。`,
    recommendation: '共享前删掉密码或密钥，只在「本机私有」保存。',
  },
  {
    kind: 'private_endpoint',
    severity: 'warning',
    label: '仅这台电脑或内网可用的地址',
    regexes: [
      /https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|[^/\s"']+\.local)(?::\d+)?/i,
    ],
    detail: (count) => `发现 ${count} 处地址仅这台电脑或内网可用。`,
    recommendation: '共享模板中留空，实际地址填在「本机私有」。',
  },
  {
    kind: 'dangerous_shell',
    severity: 'critical',
    label: '可能造成损失的操作',
    regexes: [
      /\bsudo\b/i,
      /\bchmod\s+777\b/i,
      /\bcurl\b[^|;\n]*\|\s*(sh|bash)\b/i,
      /\bwget\b[^|;\n]*\|\s*(sh|bash)\b/i,
      /\bgit\s+reset\s+--hard\b/i,
      /\bdd\s+if=/i,
      /\bmkfs\b/i,
      /\bdiskutil\s+erase\b/i,
      /\blaunchctl\b/i,
      /\bkillall\b/i,
      /\bpkill\b/i,
      /\bdocker\s+system\s+prune\b/i,
    ],
    lineTest: hasRmRecursiveOrForce,
    detail: (count) => `发现 ${count} 处操作可能造成损失。`,
    recommendation: '共享前限制操作范围或要求执行前确认，也可以只把规则留在「用户级」。',
  },
];

const SAFETY_SCAN_TEXT_EXTENSIONS = new Set([
  '.json',
  '.md',
  '.markdown',
  '.yml',
  '.yaml',
  '.toml',
  '.js',
  '.ts',
  '.sh',
  '.txt',
]);
const MAX_SAFETY_SCAN_FILES = 60;
const MAX_SAFETY_SCAN_BYTES = 128 * 1024;

async function pathStatus(targetPath: string, kind: ConfigScopeItemKind): Promise<{
  exists: boolean;
  detail?: string;
}> {
  if (kind === 'runtime') {
    return { exists: true };
  }

  try {
    const stat = await import('fs/promises').then((fs) => fs.stat(targetPath));
    if (kind === 'directory') {
      if (!stat.isDirectory()) return { exists: false };
      try {
        const fs = await import('fs/promises');
        const entries = await fs.readdir(targetPath);
        return { exists: true, detail: `${entries.length} 项` };
      } catch {
        return { exists: true };
      }
    }
    return { exists: stat.isFile() };
  } catch {
    return { exists: false };
  }
}

async function hasJsonKey(filePath: string, key: string): Promise<boolean> {
  try {
    const fs = await import('fs/promises');
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.prototype.hasOwnProperty.call(parsed, key);
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Error('CONFIG_SCOPE_READ_FAILED', { cause: error });
  }
}

function resolveStatus(exists: boolean, active: boolean, warning?: string): ConfigScopeItemStatus {
  if (warning) return 'warning';
  if (!exists) return 'missing';
  return active ? 'active' : 'present';
}

async function statOrNull(targetPath: string): Promise<Awaited<ReturnType<typeof import('fs/promises').stat>> | null> {
  try {
    const fs = await import('fs/promises');
    return await fs.stat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('CONFIG_SCOPE_READ_FAILED', { cause: error });
  }
}

function normalizeScanPath(workingDirectory: string, targetPath: string): string {
  const relativePath = path.relative(workingDirectory, targetPath);
  if (!relativePath || relativePath === '') return '.';
  if (!relativePath.startsWith('..') && !path.isAbsolute(relativePath)) return relativePath;
  return targetPath;
}

function shouldScanSafetyFile(filePath: string): boolean {
  const basename = path.basename(filePath).toLowerCase();
  if (basename === 'skill.md' || basename === 'agents.md' || basename === 'claude.md') return true;
  return SAFETY_SCAN_TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

async function collectSafetyFiles(
  directoryPath: string,
  files: string[] = [],
  depth = 0,
): Promise<string[]> {
  if (files.length >= MAX_SAFETY_SCAN_FILES || depth > 2) {
    return files;
  }

  try {
    const fs = await import('fs/promises');
    const entries = await fs.readdir(directoryPath, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= MAX_SAFETY_SCAN_FILES) break;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const entryPath = path.join(directoryPath, entry.name);
      if (entry.isDirectory()) {
        await collectSafetyFiles(entryPath, files, depth + 1);
      } else if (entry.isFile() && shouldScanSafetyFile(entryPath)) {
        files.push(entryPath);
      }
    }
  } catch (error) {
    throw new Error('CONFIG_SCOPE_READ_FAILED', { cause: error });
  }

  return files;
}

function findMatchingLines(content: string, rule: SafetyPatternRule): number[] {
  const hits: number[] = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (rule.regexes.some((regex) => regex.test(line)) || rule.lineTest?.(line)) {
      hits.push(index + 1);
    }
  });
  return hits;
}

function buildSafetyFinding(
  rule: SafetyPatternRule,
  workingDirectory: string,
  filePath: string,
  targetLabel: string,
  lineNumbers: number[],
): ConfigSafetyScanFinding {
  const target = normalizeScanPath(workingDirectory, filePath);
  const visibleLocations = lineNumbers.slice(0, 6).map((line) => `${target}:${line}`);
  if (lineNumbers.length > visibleLocations.length) {
    visibleLocations.push(`+${lineNumbers.length - visibleLocations.length} more`);
  }

  return {
    id: `${rule.kind}:${target}:${lineNumbers.slice(0, 3).join(',')}`,
    kind: rule.kind,
    severity: rule.severity,
    label: rule.label,
    target,
    targetLabel,
    locations: visibleLocations,
    detail: rule.detail(lineNumbers.length),
    recommendation: rule.recommendation,
  };
}

async function scanSafetyFile(
  workingDirectory: string,
  filePath: string,
  targetLabel: string,
): Promise<ConfigSafetyScanFinding[]> {
  const fileStat = await statOrNull(filePath);
  if (!fileStat?.isFile()) throw new Error('CONFIG_SCOPE_READ_FAILED');

  try {
    const fs = await import('fs/promises');
    const raw = await fs.readFile(filePath, 'utf-8');
    const content = raw.length > MAX_SAFETY_SCAN_BYTES
      ? raw.slice(0, MAX_SAFETY_SCAN_BYTES)
      : raw;
    return SAFETY_SCAN_RULES
      .map((rule) => {
        const lineNumbers = findMatchingLines(content, rule);
        return lineNumbers.length > 0
          ? buildSafetyFinding(rule, workingDirectory, filePath, targetLabel, lineNumbers)
          : null;
      })
      .filter((finding): finding is ConfigSafetyScanFinding => finding !== null);
  } catch (error) {
    throw new Error('CONFIG_SCOPE_READ_FAILED', { cause: error });
  }
}

async function scanSafetyTarget(
  workingDirectory: string,
  target: SafetyScanTargetInput,
): Promise<{ target: ConfigSafetyScanTarget; findings: ConfigSafetyScanFinding[] }> {
  const targetStat = await statOrNull(target.path);
  const exists = target.kind === 'directory'
    ? Boolean(targetStat?.isDirectory())
    : Boolean(targetStat?.isFile());
  const files = exists
    ? target.kind === 'directory'
      ? await collectSafetyFiles(target.path)
      : [target.path]
    : [];

  const findings: ConfigSafetyScanFinding[] = [];
  for (const filePath of files) {
    findings.push(...await scanSafetyFile(workingDirectory, filePath, target.label));
  }

  return {
    target: {
      id: target.id,
      label: target.label,
      path: target.path,
      relativePath: normalizeScanPath(workingDirectory, target.path),
      kind: target.kind,
      exists,
      scannedFiles: files.length,
    },
    findings,
  };
}

async function buildHooksLocationFindings(
  workingDirectory: string,
  projectConfigDir: string,
): Promise<ConfigSafetyScanFinding[]> {
  const findings: ConfigSafetyScanFinding[] = [];
  const settingsPath = path.join(projectConfigDir, 'settings.json');
  if (await hasJsonKey(settingsPath, 'hooks')) {
    const target = normalizeScanPath(workingDirectory, settingsPath);
    findings.push({
      id: `hooks_location:${target}:settings`,
      kind: 'hooks_location',
      severity: 'warning',
      label: '自动化规则写在了 settings.json 里',
      target,
      targetLabel: 'Project settings',
      locations: [target],
      detail: 'Neo 不会从 settings.json 读取自动化规则，只会从 hooks/hooks.json 读取。',
      recommendation: '请把自动化规则移到 .code-agent/hooks/hooks.json，其他设置留在 settings.json。',
    });
  }

  const rootHooksPath = path.join(projectConfigDir, 'hooks.json');
  const rootHooksStat = await statOrNull(rootHooksPath);
  if (rootHooksStat?.isFile()) {
    const target = normalizeScanPath(workingDirectory, rootHooksPath);
    findings.push({
      id: `hooks_location:${target}:root`,
      kind: 'hooks_location',
      severity: 'warning',
      label: 'hooks.json 放错了位置',
      target,
      targetLabel: 'Project hooks',
      locations: [target],
      detail: '发现 .code-agent/hooks.json，项目的自动化规则应放在 .code-agent/hooks/hooks.json。',
      recommendation: '请把文件移到 .code-agent/hooks/hooks.json，否则这些规则不会生效。',
    });
  }

  return findings;
}

async function buildConfigSafetyScanSummary(
  workingDirectory: string | null,
  projectConfigDir: string | null,
): Promise<ConfigSafetyScanSummary> {
  if (!workingDirectory || !projectConfigDir) {
    return {
      status: 'no_workspace',
      scannedAt: Date.now(),
      workingDirectory,
      totalFindings: 0,
      criticalCount: 0,
      warningCount: 0,
      infoCount: 0,
      targets: [],
      findings: [],
    };
  }

  const scanTargets: SafetyScanTargetInput[] = [
    { id: 'project-mcp', label: 'Project MCP', path: path.join(projectConfigDir, 'mcp.json'), kind: 'file' },
    { id: 'project-hooks', label: 'Project hooks', path: path.join(projectConfigDir, 'hooks', 'hooks.json'), kind: 'file' },
    { id: 'project-settings', label: 'Project settings', path: path.join(projectConfigDir, 'settings.json'), kind: 'file' },
    { id: 'project-skills', label: 'Project skills', path: path.join(projectConfigDir, 'skills'), kind: 'directory' },
    { id: 'misplaced-hooks', label: 'Misplaced hooks', path: path.join(projectConfigDir, 'hooks.json'), kind: 'file' },
  ];

  const targets: ConfigSafetyScanTarget[] = [];
  const findings: ConfigSafetyScanFinding[] = [];
  for (const target of scanTargets) {
    const result = await scanSafetyTarget(workingDirectory, target);
    targets.push(result.target);
    findings.push(...result.findings);
  }
  findings.push(...await buildHooksLocationFindings(workingDirectory, projectConfigDir));

  const criticalCount = findings.filter((finding) => finding.severity === 'critical').length;
  const warningCount = findings.filter((finding) => finding.severity === 'warning').length;
  const infoCount = findings.filter((finding) => finding.severity === 'info').length;

  return {
    status: findings.length > 0 ? 'needs_review' : 'clear',
    scannedAt: Date.now(),
    workingDirectory,
    totalFindings: findings.length,
    criticalCount,
    warningCount,
    infoCount,
    targets,
    findings,
  };
}

async function buildItem(input: ConfigScopeItemInput): Promise<ConfigScopeItem> {
  const { exists, detail } = await pathStatus(input.path, input.kind);
  const active = input.active ?? exists;
  return {
    id: input.id,
    label: input.label,
    description: input.description,
    path: input.path,
    kind: input.kind,
    exists,
    active,
    private: input.private ?? false,
    status: resolveStatus(exists, active, input.warning),
    detail: detail ?? input.detail,
    warning: input.warning,
  };
}

function buildLayer(
  id: ConfigScopeLayerId,
  label: string,
  description: string,
  pathLabel: string,
  items: ConfigScopeItem[],
): ConfigScopeLayer {
  return {
    id,
    label,
    description,
    pathLabel,
    items,
    presentCount: items.filter((item) => item.exists).length,
    activeCount: items.filter((item) => item.exists && item.active).length,
    warningCount: items.filter((item) => item.status === 'warning').length,
  };
}

export async function buildConfigScopeSummary(
  workingDirectory: string | null,
  options: BuildConfigScopeOptions = {},
): Promise<ConfigScopeSummary> {
  const userConfigDir = options.userConfigDir ?? getUserConfigDir();
  const userDataDir = options.userDataDir ?? app.getPath('userData');
  const projectConfigDir = workingDirectory ? getProjectConfigDir(workingDirectory) : null;
  const mcpPaths = getMcpScopedConfigPaths(workingDirectory ?? undefined);
  const skillsDirs = getSkillsDir(workingDirectory ?? undefined);
  const agentDirs = getAgentsMdDir(workingDirectory ?? undefined);
  const safetyScan = await buildConfigSafetyScanSummary(workingDirectory, projectConfigDir);

  const userItems = await Promise.all([
    buildItem({
      id: 'user-soul',
      label: 'SOUL.md',
      description: '你希望 Neo 在所有项目里使用的称呼和沟通方式。',
      path: path.join(userConfigDir, 'SOUL.md'),
      kind: 'file',
      private: true,
    }),
    buildItem({
      id: 'user-hooks',
      label: '个人自动化规则',
      description: '你在所有工作文件夹中都会用到的自动操作。',
      path: path.join(userConfigDir, 'hooks', 'hooks.json'),
      kind: 'file',
      private: true,
    }),
    buildItem({
      id: 'user-mcp',
      label: '个人连接器',
      description: '你在各个项目中都能使用的连接器。',
      path: mcpPaths.user,
      kind: 'file',
      private: true,
    }),
    buildItem({
      id: 'user-skills',
      label: '你安装的技能',
      description: '只有你自己可以使用的技能。',
      path: skillsDirs.user.new,
      kind: 'directory',
      private: true,
    }),
    buildItem({
      id: 'user-agents',
      label: '个人助手',
      description: '你为自己创建的助手。',
      path: agentDirs.user,
      kind: 'directory',
      private: true,
    }),
    buildItem({
      id: 'user-memory',
      label: workspaceScopeLabels.memory.zh,
      description: 'Neo 记住的个人偏好、你做过的纠正和最近的对话记录。',
      path: path.join(userConfigDir, 'memory'),
      kind: 'directory',
      private: true,
    }),
  ]);

  const projectSettingsPath = projectConfigDir ? path.join(projectConfigDir, 'settings.json') : '';
  const projectSettingsHasHooks = projectSettingsPath
    ? await hasJsonKey(projectSettingsPath, 'hooks')
    : false;
  const projectSettingsWarning = projectSettingsHasHooks
    ? '这里的自动化规则不会生效，请移到 .code-agent/hooks/hooks.json。'
    : undefined;

  const projectItems = workingDirectory && projectConfigDir ? await Promise.all([
    buildItem({
      id: 'project-profile',
      label: 'PROFILE.md',
      description: '项目目标、工具使用限制、检查方法和团队约定。',
      path: path.join(projectConfigDir, 'PROFILE.md'),
      kind: 'file',
    }),
    buildItem({
      id: 'project-hooks',
      label: '项目自动化规则',
      description: '团队统一执行的格式检查、内容核对和审核操作。',
      path: path.join(projectConfigDir, 'hooks', 'hooks.json'),
      kind: 'file',
    }),
    buildItem({
      id: 'project-settings',
      label: '项目设置',
      description: '团队共用的设置，自动化规则请另存到 hooks/hooks.json。',
      path: projectSettingsPath,
      kind: 'file',
      active: !projectSettingsWarning,
      warning: projectSettingsWarning,
    }),
    buildItem({
      id: 'project-mcp',
      label: '项目连接器',
      description: '团队共用的连接器模板。',
      path: mcpPaths.project ?? path.join(projectConfigDir, 'mcp.json'),
      kind: 'file',
    }),
    buildItem({
      id: 'project-skills',
      label: '项目自带的技能',
      description: '随项目文件夹一起共享的技能模板。',
      path: skillsDirs.project?.new ?? path.join(projectConfigDir, 'skills'),
      kind: 'directory',
    }),
    buildItem({
      id: 'project-agents',
      label: '项目助手',
      description: '随项目文件夹一起共享的自定义助手。',
      path: agentDirs.project ?? path.join(projectConfigDir, 'agents'),
      kind: 'directory',
    }),
    buildItem({
      id: 'project-agents-md',
      label: 'AGENTS.md',
      description: 'Neo 在这个工作文件夹里要遵循的说明。',
      path: path.join(workingDirectory, 'AGENTS.md'),
      kind: 'file',
    }),
    buildItem({
      id: 'project-claude-md',
      label: 'CLAUDE.md',
      description: '这个工作文件夹里供 Claude 使用的说明，Neo 也能读取。',
      path: path.join(workingDirectory, 'CLAUDE.md'),
      kind: 'file',
    }),
  ]) : [];

  const localItems = workingDirectory && projectConfigDir ? await Promise.all([
    buildItem({
      id: 'local-mcp',
      label: workspaceScopeLabels.localConnector.zh,
      description: '仅供你在这个项目中使用的连接器密钥、端口和私人地址。',
      path: mcpPaths.local ?? path.join(projectConfigDir, 'mcp.local.json'),
      kind: 'file',
      private: true,
    }),
    buildItem({
      id: 'local-claude-settings',
      label: workspaceScopeLabels.localClaude.zh,
      description: 'Neo 只能使用其中一部分 Claude 设置。',
      path: path.join(workingDirectory, '.claude', 'settings.local.json'),
      kind: 'file',
      private: true,
      active: false,
      detail: '仅用于兼容 Claude，其他本机设置请分开保存。',
    }),
  ]) : [];

  const runtimeItems = await Promise.all([
    buildItem({
      id: 'runtime-app-settings',
      label: '应用设置',
      description: '你在设置页面查看和修改的内容。',
      path: path.join(userDataDir, 'config.json'),
      kind: 'file',
      private: true,
    }),
    buildItem({
      id: 'runtime-db',
      label: '应用记录',
      description: '这台电脑上保存的对话、消息、记忆和工具使用记录。',
      path: path.join(userDataDir, 'code-agent.db'),
      kind: 'file',
      private: true,
    }),
    buildItem({
      id: 'runtime-browser-profile',
      label: '浏览器资料',
      description: '托管浏览器保存的登录信息、浏览记录和临时文件。',
      path: path.join(userDataDir, 'managed-browser-profile'),
      kind: 'directory',
      private: true,
    }),
    buildItem({
      id: 'runtime-builtins',
      label: '内置设置',
      description: '没有相应设置文件时，Neo 使用的默认指令、自动化规则和功能。',
      path: 'app bundle',
      kind: 'runtime',
      active: true,
    }),
  ]);

  return {
    workingDirectory,
    generatedAt: Date.now(),
    layers: [
      buildLayer('user', 'User', '只对你自己生效，这台电脑上的所有项目都会用到，不会随项目发给别人。', userConfigDir, userItems),
      buildLayer('project', 'Project', '存在当前工作文件夹里，拿到这个文件夹的人都会用到；共享前先看下方检查结果。', projectConfigDir ?? '尚未选择工作文件夹', projectItems),
      buildLayer('local', 'Local', '只对你自己、只在这台电脑的这个项目里生效，不要发给别人。', projectConfigDir ?? '尚未选择工作文件夹', localItems),
      buildLayer('runtime', 'Runtime', 'Neo 在这台电脑上自动保存的设置和数据，不用手动修改。', userDataDir, runtimeItems),
    ],
    writeRecommendations: CONFIG_WRITE_RECOMMENDATIONS,
    safetyScan,
  };
}

export async function handleGetConfigScope(
  payload: { workingDirectory?: string | null } | undefined,
  getAppService: () => AgentApplicationService | null,
): Promise<ConfigScopeSummary> {
  const workingDirectory = payload?.workingDirectory?.trim()
    || getAppService()?.getWorkingDirectory()
    || null;
  const summary = await buildConfigScopeSummary(workingDirectory);
  // 摘要本身用中文拼；英文界面在这个唯一的 IPC 出口整体换成英文（FB-1290）
  return getHostUiLocale() === 'en' ? toEnglishConfigScope(summary) : summary;
}
