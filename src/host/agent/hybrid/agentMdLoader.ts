// ============================================================================
// Agent Markdown Loader - Parse .md files with YAML frontmatter
// ============================================================================
// Loads custom agent definitions from .code-agent/agents/*.md files.
// Frontmatter defines agent config; body becomes the agent prompt.
// ============================================================================

import * as fs from 'fs/promises';
import * as path from 'path';
import { createLogger } from '../../services/infra/logger';
import { parseExpertConnectors } from '../../../shared/contract/expertConnectors';
import {
  describeUnknownTools,
  findUnknownToolNames,
  getKnownToolNames,
  hasProtocolToolRegistry,
} from '../../tools/knownToolNames';
import type { RoleProactivityLevel, RoleVisual } from '../../../shared/contract/roleAssets';
import type { SkillCategory } from '../../../shared/contract/skillRepository';
import type { AgentEngineKind } from '../../../shared/contract/agentEngine';
import { isManifestBackedAgentEngineKind } from '../../../shared/externalEngineManifest';
import type { CoreAgentConfig, CoreAgentId, ModelTier } from './types';

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function stringArrayValue(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : undefined;
}

function nonEmptyStringArrayValue(value: unknown): string[] | undefined {
  const items = stringArrayValue(value)?.map((item) => item.trim()).filter(Boolean);
  return items && items.length > 0 ? items : undefined;
}

function modelTierValue(value: unknown): ModelTier | undefined {
  return value === 'fast' || value === 'balanced' || value === 'powerful' ? value : undefined;
}

/** 详情页「安全」页可选的三档。刻意不含 'custom'：getPresetConfig 对它返回 strict 拷贝，暴露只会制造困惑。 */
type RolePermissionPreset = 'strict' | 'development' | 'ci';

function permissionPresetValue(value: unknown): RolePermissionPreset | undefined {
  return value === 'strict' || value === 'development' || value === 'ci' ? value : undefined;
}

/**
 * `model-override: <provider>/<model>` → 结构化。按第一个斜杠切分，
 * 因为模型名本身可能带斜杠（如 openrouter 的 `anthropic/claude-x`）。
 */
function modelOverrideValue(value: unknown): { provider: string; model: string } | undefined {
  const raw = stringValue(value);
  const slash = raw ? raw.indexOf('/') : -1;
  if (!raw || slash <= 0 || slash === raw.length - 1) return undefined;
  return { provider: raw.slice(0, slash).trim(), model: raw.slice(slash + 1).trim() };
}

function proactivityLevelValue(value: unknown): RoleProactivityLevel | undefined {
  return value === 'silent' || value === 'daily' || value === 'realtime' ? value : undefined;
}

const SKILL_CATEGORIES: ReadonlySet<SkillCategory> = new Set([
  'docs-office', 'data-analysis', 'design-creative', 'content-marketing',
  'product', 'research', 'automation', 'development',
]);

function roleVisualFromFrontmatter(frontmatter: Record<string, unknown>): RoleVisual {
  const category = stringValue(frontmatter.category);
  return {
    ...(stringValue(frontmatter['display-name']) ? { displayName: stringValue(frontmatter['display-name']) } : {}),
    ...(stringValue(frontmatter.profession) ? { profession: stringValue(frontmatter.profession) } : {}),
    ...(stringValue(frontmatter.icon) ? { icon: stringValue(frontmatter.icon) } : {}),
    ...(category && SKILL_CATEGORIES.has(category as SkillCategory) ? { category: category as SkillCategory } : {}),
    ...(stringArrayValue(frontmatter.tags) ? { tags: stringArrayValue(frontmatter.tags) } : {}),
    ...(stringArrayValue(frontmatter['quick-prompts']) ? { quickPrompts: stringArrayValue(frontmatter['quick-prompts']) } : {}),
  };
}

/** 只读取展示层白名单；未知 frontmatter 对运行时和写回都保持透明。 */
export function parseAgentMdVisual(content: string): RoleVisual {
  const frontmatterMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return frontmatterMatch ? roleVisualFromFrontmatter(parseSimpleYaml(frontmatterMatch[1])) : {};
}

function scalar(value: string): string {
  return value.replace(/[\r\n]/g, ' ').trim();
}

function block(key: string, values: string[], newline: string): string {
  return values.length === 0
    ? ''
    : `${key}:${newline}${values.map((value) => `  - ${scalar(value)}`).join(newline)}`;
}

/**
 * 只改展示层白名单，保留 frontmatter 的顺序、未知 key 和正文原文。
 * tags / quick-prompts 强制块状数组，避免 simple YAML parser 将中文逗号拆断。
 */
export function updateAgentMdVisual(content: string, visual: RoleVisual): string {
  const match = content.match(/^(---)(\r?\n)([\s\S]*?)(\r?\n---)([\s\S]*)$/);
  if (!match) throw new Error('Invalid agent definition: missing frontmatter');
  const [, opening, newline, rawFrontmatter, closing, body] = match;
  let frontmatter = rawFrontmatter;
  const replacements: Array<[string, string]> = [
    ['display-name', visual.displayName ? `display-name: ${scalar(visual.displayName)}` : ''],
    ['profession', visual.profession ? `profession: ${scalar(visual.profession)}` : ''],
    ['icon', visual.icon ? `icon: ${scalar(visual.icon)}` : ''],
    ['category', visual.category ? `category: ${visual.category}` : ''],
    ['tags', block('tags', visual.tags ?? [], newline)],
    ['quick-prompts', block('quick-prompts', visual.quickPrompts ?? [], newline)],
  ];
  for (const [key, replacement] of replacements) {
    const expression = new RegExp(`(^|\\r?\\n)${key}:.*(?:\\r?\\n[ \\t]+-.*)*`, 'm');
    if (expression.test(frontmatter)) {
      frontmatter = frontmatter.replace(expression, (_matched, prefix: string) => replacement ? `${prefix}${replacement}` : '');
    } else if (replacement) {
      frontmatter += `${frontmatter ? newline : ''}${replacement}`;
    }
  }
  // 删除字段后留下的空白行只限于刚才删掉的位置，不触碰其它字段顺序或正文。
  frontmatter = frontmatter.replace(/(?:\r?\n){3,}/g, `${newline}${newline}`);
  return `${opening}${newline}${frontmatter}${closing}${body}`;
}

export interface AgentMdEquipment {
  skills: string[];
  tools: string[];
  model: ModelTier;
  /** 子代理执行引擎；缺省、null 或 native 写回时删除该行。 */
  engine?: AgentEngineKind | null;
  /** 指定具体模型；缺省或留空表示跟随 model 档位（写回时会删掉这行）。 */
  modelOverride?: { provider: string; model: string } | null;
  maxIterations: number;
  /** 审批松紧档；缺省或 null 表示跟随通用设置（写回时会删掉这行）。 */
  permissionPreset?: RolePermissionPreset | null;
}

/** 只改装备层白名单，保留其它 frontmatter 字段的顺序、未知 key 和正文原文。 */
export function updateAgentMdEquipment(content: string, equipment: AgentMdEquipment): string {
  const match = content.match(/^(---)(\r?\n)([\s\S]*?)(\r?\n---)([\s\S]*)$/);
  if (!match) throw new Error('Invalid agent definition: missing frontmatter');
  const [, opening, newline, rawFrontmatter, closing, body] = match;
  let frontmatter = rawFrontmatter;
  const replacements: Array<[string, string]> = [
    ['skills', block('skills', equipment.skills, newline)],
    ['tools', block('tools', equipment.tools, newline)],
    ['model', `model: ${equipment.model}`],
    ['engine', equipment.engine && equipment.engine !== 'native' ? `engine: ${equipment.engine}` : ''],
    // 空串会让下面的替换逻辑删掉这一行 —— 取消指定模型即回到档位。
    ['model-override', equipment.modelOverride
      ? `model-override: ${scalar(equipment.modelOverride.provider)}/${scalar(equipment.modelOverride.model)}`
      : ''],
    ['max-iterations', `max-iterations: ${equipment.maxIterations}`],
    ['permission-override', equipment.permissionPreset ? `permission-override: ${equipment.permissionPreset}` : ''],
  ];
  for (const [key, replacement] of replacements) {
    const expression = new RegExp(`(^|\\r?\\n)${key}:.*(?:\\r?\\n[ \\t]+-.*)*`, 'm');
    if (expression.test(frontmatter)) {
      frontmatter = frontmatter.replace(expression, (_matched, prefix: string) => replacement ? `${prefix}${replacement}` : '');
    } else if (replacement) {
      frontmatter += `${frontmatter ? newline : ''}${replacement}`;
    }
  }
  frontmatter = frontmatter.replace(/(?:\r?\n){3,}/g, `${newline}${newline}`);
  return `${opening}${newline}${frontmatter}${closing}${body}`;
}

/** 只替换 frontmatter 之后的正文，frontmatter（含换行风格）逐字保留。 */
export function updateAgentMdBody(content: string, body: string): string {
  const match = content.match(/^(---\r?\n[\s\S]*?\r?\n---)(\r?\n)[\s\S]*$/);
  if (!match) throw new Error('Invalid agent definition: missing frontmatter');
  return `${match[1]}${match[2]}${body}`;
}

/**
 * 改已有角色：草稿只拥有简介、工具与正文。其余 frontmatter（技能、档位、引擎、指定模型、
 * 权限、展示字段、未知 key）沿用旧定义逐字保留，不让「只加一个工具」顺手冲掉它们。
 */
export function applyAgentMdDraft(previous: string, draft: string): string {
  const parts = /^(---)(\r?\n)([\s\S]*?)(\r?\n---)([\s\S]*)$/;
  const old = previous.match(parts);
  const next = draft.match(parts);
  if (!old || !next) throw new Error('Invalid agent definition: missing frontmatter');
  const [, opening, newline, rawFrontmatter, closing] = old;
  let frontmatter = rawFrontmatter;
  for (const key of ['description', 'tools']) {
    const expression = new RegExp(`(^|\\r?\\n)${key}:.*(?:\\r?\\n[ \\t]+-.*)*`, 'm');
    const replacement = next[3].match(expression)?.[0].replace(/^\r?\n/, '') ?? '';
    if (expression.test(frontmatter)) {
      frontmatter = frontmatter.replace(expression, (_matched, prefix: string) => replacement ? `${prefix}${replacement}` : '');
    } else if (replacement) {
      frontmatter += `${frontmatter ? newline : ''}${replacement}`;
    }
  }
  return `${opening}${newline}${frontmatter}${closing}${next[5]}`;
}

/**
 * Parse a single agent .md file.
 * Returns null if the file has no valid frontmatter.
 */
export function parseAgentMd(content: string, filename: string): CoreAgentConfig | null {
  const frontmatterMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!frontmatterMatch) return null;

  const frontmatter = parseSimpleYaml(frontmatterMatch[1]);
  const prompt = frontmatterMatch[2].trim();

  const name = stringValue(frontmatter.name) || path.basename(filename, '.md');
  const description = stringValue(frontmatter.description);

  // 角色主动性（内部文档 §4）：扁平 key 适配 simple YAML parser
  const proactivityLevel = proactivityLevelValue(frontmatter['proactivity-level']);
  const proactivityCadence = stringValue(frontmatter['proactivity-cadence']);
  const connectors = parseExpertConnectors(stringArrayValue(frontmatter.connectors));
  const rawEngine = frontmatter.engine;
  const engine = isManifestBackedAgentEngineKind(rawEngine) ? rawEngine : undefined;
  if (rawEngine !== undefined && !engine) {
    logger.warn('忽略 agent.md 中不受 manifest 支持的 engine', {
      file: filename,
      engine: rawEngine,
    });
  }

  return {
    id: name as CoreAgentId,
    name,
    description: description || `Custom agent: ${name}`,
    prompt,
    tools: stringArrayValue(frontmatter.tools) || ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'],
    // GAP-011：skills 字段（课程"方向 A"）——预装 skill 全文注入子代理 system prompt
    skills: stringArrayValue(frontmatter.skills),
    inputs: nonEmptyStringArrayValue(frontmatter.inputs),
    outputs: nonEmptyStringArrayValue(frontmatter.outputs),
    model: modelTierValue(frontmatter.model) || 'balanced',
    ...(engine ? { engine } : {}),
    ...(modelOverrideValue(frontmatter['model-override'])
      ? { modelOverride: modelOverrideValue(frontmatter['model-override']) }
      : {}),
    ...(connectors.length > 0 ? { connectors } : {}),
    maxIterations: numberValue(frontmatter['max-iterations']) || 30,
    readonly: booleanValue(frontmatter.readonly) ?? false,
    ...(permissionPresetValue(frontmatter['permission-override'])
      ? { permissionPreset: permissionPresetValue(frontmatter['permission-override']) }
      : {}),
    ...(proactivityLevel
      ? { proactivity: { level: proactivityLevel, ...(proactivityCadence ? { cadence: proactivityCadence } : {}) } }
      : {}),
    visual: roleVisualFromFrontmatter(frontmatter),
  };
}

/**
 * Simple YAML parser for frontmatter.
 * Handles key: value pairs and key: [array] / key:\n  - item syntax.
 */
function parseSimpleYaml(yaml: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = yaml.split(/\r?\n/);
  let currentKey: string | null = null;
  let currentArray: string[] | null = null;

  for (const line of lines) {
    // Array item: "  - value"
    const arrayItemMatch = line.match(/^\s+-\s+(.+)$/);
    if (arrayItemMatch && currentKey) {
      if (!currentArray) {
        currentArray = [];
        result[currentKey] = currentArray;
      }
      // Strip surrounding quotes
      const val = arrayItemMatch[1].replace(/^["']|["']$/g, '');
      currentArray.push(val);
      continue;
    }

    // Key: value pair
    const kvMatch = line.match(/^([a-zA-Z_-]+):\s*(.*)$/);
    if (kvMatch) {
      currentKey = kvMatch[1];
      const value = kvMatch[2].trim();
      currentArray = null;

      if (value === '' || value === '[]') {
        // Value will come from subsequent array items, or is empty array
        if (value === '[]') {
          result[currentKey] = [];
          currentKey = null;
        }
        continue;
      }

      // Inline array: [a, b, c]
      const inlineArrayMatch = value.match(/^\[(.+)\]$/);
      if (inlineArrayMatch) {
        result[currentKey] = inlineArrayMatch[1]
          .split(',')
          .map((s) => s.trim().replace(/^["']|["']$/g, ''));
        currentKey = null;
        continue;
      }

      // Number
      if (/^\d+$/.test(value)) {
        result[currentKey] = parseInt(value, 10);
        currentKey = null;
        continue;
      }

      // Boolean
      if (value === 'true' || value === 'false') {
        result[currentKey] = value === 'true';
        currentKey = null;
        continue;
      }

      // String (strip quotes)
      result[currentKey] = value.replace(/^["']|["']$/g, '');
      currentKey = null;
    }
  }

  return result;
}

const logger = createLogger('AgentMdLoader');
const LEGACY_TOOL_NAMES = new Map([
  ['tmeetCalendarList', 'calendar'],
  ['tmeetCalendarRead', 'calendar'],
]);
const reportedUnknownTools = new Set<string>();
const reportedMigrations = new Set<string>();

/** Repair only the tools field; every other frontmatter byte and the body stay intact. */
async function migrateLegacyTools(agent: CoreAgentConfig, file: string, content: string): Promise<void> {
  const oldNames = [...new Set(agent.tools.filter((name) => LEGACY_TOOL_NAMES.has(name)))];
  if (oldNames.length === 0) return;
  agent.tools = [...new Set(agent.tools.map((name) => LEGACY_TOOL_NAMES.get(name) ?? name))];
  const match = content.match(/^(---\r?\n)([\s\S]*?)(\r?\n---[\s\S]*)$/);
  if (!match) return;
  const newline = match[1].endsWith('\r\n') ? '\r\n' : '\n';
  const frontmatter = match[2].replace(
    /(^|\r?\n)tools:[^\r\n]*(?:\r?\n[ \t]+-[^\r\n]*)*/,
    (_field, prefix: string) => `${prefix}${block('tools', agent.tools, newline)}`,
  );
  const rewritten = `${match[1]}${frontmatter}${match[3]}`;
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  try {
    // Exclusive creation preserves the first original, including on watcher re-entry.
    try {
      await fs.writeFile(`${file}.bak-${date}`, content, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await fs.writeFile(file, rewritten, 'utf-8');
  } catch (error) {
    logger.warn('Legacy agent tools migration could not be saved; using migrated tools in memory', {
      role: agent.name,
      file,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  if (!reportedMigrations.has(file)) {
    reportedMigrations.add(file);
    logger.info(`Agent tools migrated: ${agent.name}: ${oldNames.join(', ')} -> calendar`, {
      file,
      oldNames,
      tools: agent.tools,
    });
  }
}

/**
 * 启动期工具名校验：agent.md 写错工具名此前静默丢弃（模型永远拿不到这件工具，
 * 用户也看不出为什么），这里按文件与未知名组合仅警告一次。
 *
 * 注册表没起来时**不校验**并明说跳过了——空注册表下校验会把所有工具判成不存在。
 */
function reportUnknownAgentTools(agent: CoreAgentConfig, file: string): void {
  if (!hasProtocolToolRegistry()) {
    logger.debug('工具注册表未就绪，跳过 agent.md 工具名校验', { file });
    return;
  }
  const unknown = findUnknownToolNames(agent.tools, getKnownToolNames());
  if (unknown.length === 0) return;
  const key = JSON.stringify([path.resolve(file), [...new Set(unknown.map((item) => item.name))].sort()]);
  if (reportedUnknownTools.has(key)) return;
  reportedUnknownTools.add(key);
  logger.warn(describeUnknownTools(agent.name, unknown), {
    file,
    unknownTools: unknown.map((item) => item.name),
  });
}

/**
 * Load all agent .md files from a directory.
 */
export async function loadAgentMdFiles(dir: string): Promise<CoreAgentConfig[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const agents: CoreAgentConfig[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const filePath = path.join(dir, entry.name);
    const content = await fs.readFile(filePath, 'utf-8');
    const agent = parseAgentMd(content, entry.name);
    if (agent) {
      await migrateLegacyTools(agent, filePath, content);
      reportUnknownAgentTools(agent, filePath);
      agents.push(agent);
    }
  }

  return agents;
}
