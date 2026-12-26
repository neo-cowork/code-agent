// ============================================================================
// Skill Catalog - 推荐 Skill 目录（分类 / 条目 / 角色场景包 / 推荐仓库）
// ============================================================================
// 纯静态数据，main 与 renderer 共用。
// 后续运营化时由 cloudConfigService 云端下发覆盖，此处作为离线兜底默认值。
// 所有 skill 名称均与来源仓库的 skill 目录名核实一致（2026-06-02）。
// ============================================================================

import type {
  RecommendedSkillEntry,
  SkillCatalogPayload,
  SkillCategoryMeta,
  SkillRepository,
  SkillRoleBundle,
} from '../contract/skillRepository';
import { BUILTIN_REPO_ID } from '../contract/skillRepository';
import {
  BUNDLE_ONLY_SKILL_COPY,
  RECOMMENDED_SKILL_COPY,
  SKILL_CATEGORY_COPY,
  SKILL_REPOSITORY_COPY,
  SKILL_ROLE_BUNDLE_COPY,
} from '../i18n/skillCatalogCopy';
import { ALMA_SKILL_RATIONALES, SKILL_CATALOG_KEYWORDS } from '../i18n/skillCatalogMatchingData';

// ----------------------------------------------------------------------------
// 推荐仓库（安装来源）
// ----------------------------------------------------------------------------

export const RECOMMENDED_REPOSITORIES: SkillRepository[] = ([
  {
    id: 'anthropic-skills',
    url: 'https://github.com/baochipham942-eng/skills',
    branch: 'main',
    skillsPath: 'skills',
    category: 'core',
    recommended: true,
  },
  {
    id: 'superpowers',
    url: 'https://github.com/obra/superpowers',
    branch: 'main',
    skillsPath: 'skills',
    category: 'workflow',
    recommended: true,
  },
  {
    id: 'composio-skills',
    url: 'https://github.com/ComposioHQ/awesome-claude-skills',
    branch: 'master',
    skillsPath: '.', // skills 在根目录
    category: 'productivity',
    recommended: true,
  },
  {
    id: 'pm-claude-skills',
    url: 'https://github.com/mohitagw15856/pm-claude-skills',
    branch: 'main',
    skillsPath: 'skills',
    category: 'productivity',
    recommended: true,
  },
  {
    id: 'marketing-skills',
    url: 'https://github.com/coreyhaines31/marketingskills',
    branch: 'main',
    skillsPath: 'skills',
    category: 'productivity',
    recommended: true,
  },
  {
    id: 'second-brain-skills',
    url: 'https://github.com/coleam00/second-brain-skills',
    branch: 'main',
    skillsPath: '.claude/skills',
    category: 'productivity',
    recommended: true,
  },
  {
    id: 'archify',
    url: 'https://github.com/tt-a1i/archify',
    branch: 'main',
    skillsPath: '.',
    category: 'community',
    recommended: true,
  },
] satisfies Array<Omit<SkillRepository, 'id' | 'name'> & { id: keyof typeof SKILL_REPOSITORY_COPY }>).map(({ id, ...source }) => {
  const { name, description, author } = SKILL_REPOSITORY_COPY[id];
  return { id, name: name.zh, ...source, description: description.zh, author: author.zh };
});

// ----------------------------------------------------------------------------
// 产物分类
// ----------------------------------------------------------------------------

export const SKILL_CATEGORIES: SkillCategoryMeta[] = ([
  'docs-office',
  'data-analysis',
  'design-creative',
  'content-marketing',
  'product',
  'research',
  'automation',
  'development',
] satisfies SkillCategoryMeta['id'][]).map((id) => {
  const { label, description } = SKILL_CATEGORY_COPY[id];
  return { id, label: label.zh, description: description.zh };
});

export type AlmaBundledSkillRecommendation =
  | 'covered'
  | 'default_visible'
  | 'conditional'
  | 'unsupported';

export interface AlmaBundledSkillMapping {
  name: string;
  displayName: string;
  recommendation: AlmaBundledSkillRecommendation;
  codeAgentSurface: string;
  rationale: string;
}

export const ALMA_BUNDLED_SKILL_MAPPINGS: AlmaBundledSkillMapping[] = ([
  { name: 'browser', displayName: 'Browser', recommendation: 'covered', codeAgentSurface: 'Browser / Playwright / Live Preview' },
  { name: 'computer-use', displayName: 'Computer Use', recommendation: 'default_visible', codeAgentSurface: 'cua-driver / Computer Use Panel' },
  { name: 'daily-report', displayName: 'Daily Report', recommendation: 'conditional', codeAgentSurface: 'Cron / Summary workflow' },
  { name: 'discord', displayName: 'Discord', recommendation: 'conditional', codeAgentSurface: 'Plugin / connector backlog' },
  { name: 'file-manager', displayName: 'File Manager', recommendation: 'covered', codeAgentSurface: 'Workspace files / native file tools' },
  { name: 'image-gen', displayName: 'Image Gen', recommendation: 'conditional', codeAgentSurface: 'Media generation service' },
  { name: 'memory-management', displayName: 'Memory Management', recommendation: 'default_visible', codeAgentSurface: 'Memory settings / context memory' },
  { name: 'music-gen', displayName: 'Music Gen', recommendation: 'conditional', codeAgentSurface: 'Media plugin backlog' },
  { name: 'music-listener', displayName: 'Music Listener', recommendation: 'conditional', codeAgentSurface: 'Media plugin backlog' },
  { name: 'notebook', displayName: 'Notebook', recommendation: 'default_visible', codeAgentSurface: 'Workspace / notes / docs' },
  { name: 'plan-mode', displayName: 'Plan Mode', recommendation: 'default_visible', codeAgentSurface: 'Plan mode / todos' },
  { name: 'programmatic-tools', displayName: 'Programmatic Tools', recommendation: 'covered', codeAgentSurface: 'Tool runtime / MCP / shell' },
  { name: 'reactions', displayName: 'Reactions', recommendation: 'unsupported', codeAgentSurface: 'No primary surface' },
  { name: 'scheduler', displayName: 'Scheduler', recommendation: 'default_visible', codeAgentSurface: 'Cron / /schedule' },
  { name: 'screenshot', displayName: 'Screenshot', recommendation: 'covered', codeAgentSurface: 'Appshots / desktop capture' },
  { name: 'self-management', displayName: 'Self Management', recommendation: 'unsupported', codeAgentSurface: 'No primary surface' },
  { name: 'self-reflection', displayName: 'Self Reflection', recommendation: 'unsupported', codeAgentSurface: 'No primary surface' },
  { name: 'selfie', displayName: 'Selfie', recommendation: 'unsupported', codeAgentSurface: 'No primary surface' },
  { name: 'send-file', displayName: 'Send File', recommendation: 'covered', codeAgentSurface: 'Attachments / file sharing' },
  { name: 'skill-hub', displayName: 'Skill Hub', recommendation: 'covered', codeAgentSurface: 'Skills settings / discover' },
  { name: 'skill-search', displayName: 'Skill Search', recommendation: 'covered', codeAgentSurface: 'SkillsMP search / skill catalog' },
  { name: 'system-info', displayName: 'System Info', recommendation: 'covered', codeAgentSurface: 'Diagnostics / shell / native status' },
  { name: 'tasks', displayName: 'Tasks', recommendation: 'covered', codeAgentSurface: 'Todos / Task panel / Goal mode' },
  { name: 'telegram', displayName: 'Telegram', recommendation: 'conditional', codeAgentSurface: 'Channel connector' },
  { name: 'thread-management', displayName: 'Thread Management', recommendation: 'covered', codeAgentSurface: 'Session / thread commands' },
  { name: 'todo', displayName: 'Todo', recommendation: 'covered', codeAgentSurface: 'Todos / task panel' },
  { name: 'travel', displayName: 'Travel', recommendation: 'conditional', codeAgentSurface: 'Research / calendar / map MCP' },
  { name: 'twitter-media', displayName: 'Twitter Media', recommendation: 'conditional', codeAgentSurface: 'OpenCLI / social connector' },
  { name: 'video-reader', displayName: 'Video Reader', recommendation: 'conditional', codeAgentSurface: 'Media analysis backlog' },
  { name: 'voice', displayName: 'Voice', recommendation: 'conditional', codeAgentSurface: 'Voice input / audio services' },
  { name: 'web-fetch', displayName: 'Web Fetch', recommendation: 'covered', codeAgentSurface: 'Native web fetch / browser tools' },
  { name: 'web-search', displayName: 'Web Search', recommendation: 'covered', codeAgentSurface: 'Search tools / MCP search catalog' },
  { name: 'xiaohongshu-cli', displayName: 'Xiaohongshu CLI', recommendation: 'conditional', codeAgentSurface: 'OpenCLI / social connector' },
] satisfies Array<Omit<AlmaBundledSkillMapping, 'name' | 'rationale'> & { name: keyof typeof ALMA_SKILL_RATIONALES }>).map(
  (mapping) => ({ ...mapping, rationale: ALMA_SKILL_RATIONALES[mapping.name] }),
);

// ----------------------------------------------------------------------------
// 推荐 Skill 条目（skill 粒度，按产物分类）
// ----------------------------------------------------------------------------

type RecommendedSkillId = keyof typeof RECOMMENDED_SKILL_COPY;
type RecommendedSkillSource = Pick<RecommendedSkillEntry, 'category' | 'repoId'> & { name: RecommendedSkillId };
const catalogKeywords: Partial<Record<RecommendedSkillId, string[]>> = SKILL_CATALOG_KEYWORDS;

// Keep literal name fields here: the internal-text gate reads these IDs from the source.
export const RECOMMENDED_SKILLS: RecommendedSkillEntry[] = ([
  // ---- 文档办公 ----
  { name: 'pptx', category: 'docs-office', repoId: 'anthropic-skills' },
  { name: 'docx', category: 'docs-office', repoId: 'anthropic-skills' },
  { name: 'pdf', category: 'docs-office', repoId: 'anthropic-skills' },
  { name: 'xlsx', category: 'docs-office', repoId: BUILTIN_REPO_ID },
  { name: 'meeting-summary', category: 'docs-office', repoId: BUILTIN_REPO_ID },
  { name: 'doc-coauthoring', category: 'docs-office', repoId: 'anthropic-skills' },
  { name: 'internal-comms', category: 'docs-office', repoId: 'anthropic-skills' },
  { name: 'reviewer-facing-delivery', category: 'docs-office', repoId: BUILTIN_REPO_ID },

  // ---- 数据分析 ----
  { name: 'data-cleaning', category: 'data-analysis', repoId: BUILTIN_REPO_ID },
  { name: 'data-analysis-helper', category: 'data-analysis', repoId: BUILTIN_REPO_ID },
  { name: 'chart-data-extractor', category: 'data-analysis', repoId: 'pm-claude-skills' },
  { name: 'cohort-analysis', category: 'data-analysis', repoId: 'pm-claude-skills' },
  { name: 'sql-query-explainer', category: 'data-analysis', repoId: 'pm-claude-skills' },
  { name: 'dashboard-brief', category: 'data-analysis', repoId: 'pm-claude-skills' },

  // ---- 设计创意 ----
  { name: 'frontend-design', category: 'design-creative', repoId: 'anthropic-skills' },
  { name: 'canvas-design', category: 'design-creative', repoId: 'anthropic-skills' },
  { name: 'theme-factory', category: 'design-creative', repoId: 'anthropic-skills' },
  { name: 'brand-voice-generator', category: 'design-creative', repoId: 'second-brain-skills' },
  { name: 'remotion', category: 'design-creative', repoId: 'second-brain-skills' },
  { name: 'slack-gif-creator', category: 'design-creative', repoId: 'anthropic-skills' },

  // ---- 内容营销 ----
  { name: 'copywriting', category: 'content-marketing', repoId: 'marketing-skills' },
  { name: 'content-strategy', category: 'content-marketing', repoId: 'marketing-skills' },
  { name: 'seo-audit', category: 'content-marketing', repoId: 'marketing-skills' },
  { name: 'social-media-strategy', category: 'content-marketing', repoId: 'pm-claude-skills' },
  { name: 'notes-humanizer', category: 'content-marketing', repoId: 'pm-claude-skills' },
  { name: 'competitor-profiling', category: 'content-marketing', repoId: 'marketing-skills' },
  { name: 'topic-to-draft', category: 'content-marketing', repoId: BUILTIN_REPO_ID },
  { name: 'xhs-post-crafting', category: 'content-marketing', repoId: BUILTIN_REPO_ID },
  { name: 'deck-outline', category: 'content-marketing', repoId: BUILTIN_REPO_ID },

  // ---- 产品管理（E1 内置专家包·牧之） ----
  { name: 'requirement-elicitation', category: 'product', repoId: BUILTIN_REPO_ID },
  { name: 'prd-authoring', category: 'product', repoId: BUILTIN_REPO_ID },
  { name: 'review-prep', category: 'product', repoId: BUILTIN_REPO_ID },

  // ---- 研究调研 ----
  { name: 'competitor-teardown', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'multi-source-verification', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'industry-scan', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'literature-review', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'paper-distillation', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'research-monitor', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'research-brief-and-split', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'opencli-search', category: 'research', repoId: BUILTIN_REPO_ID },
  { name: 'competitive-analysis', category: 'research', repoId: 'pm-claude-skills' },
  { name: 'user-research-synthesis', category: 'research', repoId: 'pm-claude-skills' },
  { name: 'customer-research', category: 'research', repoId: 'marketing-skills' },

  // ---- 效率自动化 ----
  { name: 'weekly-report-synthesis', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'project-retro', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'monthly-review', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'computer-housekeeper', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'photo-archive', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'image-ocr-search', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'contract-review', category: 'automation', repoId: BUILTIN_REPO_ID },
  { name: 'sop-creator', category: 'automation', repoId: 'second-brain-skills' },
  { name: 'project-status-report', category: 'automation', repoId: 'pm-claude-skills' },
  { name: 'task-brief-builder', category: 'automation', repoId: BUILTIN_REPO_ID },

  // ---- 开发工程 ----
  { name: 'archify', category: 'development', repoId: 'archify' },
  { name: 'systematic-debugging', category: 'development', repoId: 'superpowers' },
  { name: 'test-driven-development', category: 'development', repoId: 'superpowers' },
  { name: 'implementation-closure', category: 'development', repoId: BUILTIN_REPO_ID },
  { name: 'brainstorming', category: 'development', repoId: 'superpowers' },
  { name: 'writing-plans', category: 'development', repoId: 'superpowers' },
  { name: 'webapp-testing', category: 'development', repoId: 'anthropic-skills' },
  { name: 'mcp-builder', category: 'development', repoId: 'anthropic-skills' },
  { name: 'skill-creator', category: 'development', repoId: 'anthropic-skills' },
] satisfies RecommendedSkillSource[]).map(({ name, category, repoId }) => {
  const copy = RECOMMENDED_SKILL_COPY[name];
  const keywords = catalogKeywords[name];
  return {
    name,
    displayName: copy.displayName.zh,
    description: copy.description.zh,
    category,
    repoId,
    ...('badge' in copy ? { badge: copy.badge.zh } : {}),
    ...(keywords ? { keywords } : {}),
  };
});

// ----------------------------------------------------------------------------
// 角色场景包
// ----------------------------------------------------------------------------

const bundleSkillCopy = { ...RECOMMENDED_SKILL_COPY, ...BUNDLE_ONLY_SKILL_COPY };
type RoleBundleSource = {
  id: keyof typeof SKILL_ROLE_BUNDLE_COPY;
  skills: Array<{ name: keyof typeof bundleSkillCopy; repoId: string }>;
};

export const SKILL_ROLE_BUNDLES: SkillRoleBundle[] = ([
  {
    id: 'product-manager',
    skills: [
      { name: 'prd-template', repoId: 'pm-claude-skills' },
      { name: 'competitive-analysis', repoId: 'pm-claude-skills' },
      { name: 'user-research-synthesis', repoId: 'pm-claude-skills' },
      { name: 'okr-builder', repoId: 'pm-claude-skills' },
      { name: 'roadmap-narrative', repoId: 'pm-claude-skills' },
      { name: 'rice-prioritisation', repoId: 'pm-claude-skills' },
      { name: 'meeting-summary', repoId: BUILTIN_REPO_ID },
    ],
  },
  {
    id: 'growth-ops',
    skills: [
      { name: 'content-strategy', repoId: 'marketing-skills' },
      { name: 'seo-audit', repoId: 'marketing-skills' },
      { name: 'copywriting', repoId: 'marketing-skills' },
      { name: 'ab-testing', repoId: 'marketing-skills' },
      { name: 'social-media-strategy', repoId: 'pm-claude-skills' },
      { name: 'data-analysis-helper', repoId: BUILTIN_REPO_ID },
    ],
  },
  {
    id: 'office-worker',
    skills: [
      { name: 'pptx', repoId: 'anthropic-skills' },
      { name: 'docx', repoId: 'anthropic-skills' },
      { name: 'xlsx', repoId: BUILTIN_REPO_ID },
      { name: 'meeting-summary', repoId: BUILTIN_REPO_ID },
      { name: 'internal-comms', repoId: 'anthropic-skills' },
      { name: 'project-status-report', repoId: 'pm-claude-skills' },
    ],
  },
  {
    id: 'researcher',
    skills: [
      { name: 'literature-review', repoId: BUILTIN_REPO_ID },
      { name: 'paper-distillation', repoId: BUILTIN_REPO_ID },
      { name: 'research-monitor', repoId: BUILTIN_REPO_ID },
      { name: 'opencli-search', repoId: BUILTIN_REPO_ID },
      { name: 'competitive-analysis', repoId: 'pm-claude-skills' },
      { name: 'customer-research', repoId: 'marketing-skills' },
    ],
  },
] satisfies RoleBundleSource[]).map(({ id, skills }) => {
  const { name, description } = SKILL_ROLE_BUNDLE_COPY[id];
  return {
    id,
    name: name.zh,
    description: description.zh,
    skills: skills.map(({ name, repoId }) => ({
      name,
      displayName: bundleSkillCopy[name].displayName.zh,
      repoId,
    })),
  };
});

// ----------------------------------------------------------------------------
// Helper
// ----------------------------------------------------------------------------

/** 内置 skill 推荐目录载荷（云端未下发时的兜底） */
export function getBuiltinSkillCatalogPayload(): SkillCatalogPayload {
  return {
    categories: SKILL_CATEGORIES,
    skills: RECOMMENDED_SKILLS,
    bundles: SKILL_ROLE_BUNDLES,
    repositories: RECOMMENDED_REPOSITORIES,
  };
}

/**
 * 把可能半截的 catalog 补成完整 payload：缺哪个数组就用内置目录顶上。
 *
 * 默认参数只在 `catalog === undefined` 时生效，挡不住云端返回一个缺字段的对象——
 * 而「发现」现在是技能页的默认落地 tab，任何一次拉取抖动都会让整页白屏。
 * 消费方一律先过这个归一化，别在各个 `.map` 处逐个打 `?.` 补丁。
 */
export function normalizeSkillCatalogPayload(
  catalog?: Partial<SkillCatalogPayload> | null,
): SkillCatalogPayload {
  const builtin = getBuiltinSkillCatalogPayload();
  return {
    categories: catalog?.categories ?? builtin.categories,
    skills: catalog?.skills ?? builtin.skills,
    bundles: catalog?.bundles ?? builtin.bundles,
    repositories: catalog?.repositories ?? builtin.repositories,
  };
}

/** 按分类分组推荐 skill（保持分类顺序）；不传 catalog 时用内置目录 */
export function groupRecommendedSkillsByCategory(
  catalog: SkillCatalogPayload = getBuiltinSkillCatalogPayload()
): Array<{
  category: SkillCategoryMeta;
  skills: RecommendedSkillEntry[];
}> {
  const { categories, skills } = normalizeSkillCatalogPayload(catalog);
  return categories.map((category) => ({
    category,
    skills: skills.filter((skill) => skill.category === category.id),
  })).filter((group) => group.skills.length > 0);
}

/** 根据 ID 查找推荐仓库；不传 repositories 时在内置目录中查找 */
export function findRecommendedRepository(
  repoId: string,
  repositories: SkillRepository[] = RECOMMENDED_REPOSITORIES
): SkillRepository | undefined {
  return repositories.find((r) => r.id === repoId);
}
