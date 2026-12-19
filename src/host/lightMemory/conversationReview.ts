// ============================================================================
// Conversation Review — 运行时 skill 自沉淀的 LLM 语义复盘链
// 借鉴 Hermes Agent 的 background_review：session 收尾时让可配的记忆模型读对话内容，
// 判断本轮有没有"值得沉淀成一类技能"的可复用学习，产出一份 class-level skill 草稿。
//
// 与 learningPipeline 的 telemetry n-gram 蒸馏并联、互补：
//   - n-gram 蒸馏：只看工具调用序列，机械还原"点了哪几个工具"
//   - LLM 复盘（本模块）：读对话语义，提炼"这一类任务该怎么做 / 踩过什么坑"
// 产出仍走 skill-drafts 队列由用户确认入库（绝不自动入库），并打 origin=llm-review。
//
// 任何失败（模型不可用 / 超时 / 解析失败 / 无可沉淀内容）都返回 null = 本轮不沉淀，
// 静默降级，绝不阻塞会话、绝不污染主对话。
// ============================================================================

import { truncateForOutbound } from '../security/outboundSecretMask';
import { hasMatchingClosingBrace } from './jsonObjectBraces';
import { memoryTask, type QuickModelResult } from '../model/quickModel';
import { runWithQuickModelSignal } from '../model/memoryModelOverrideScope';
import { withTimeout } from '../services/infra/timeoutController';
import { createLogger } from '../services/infra/logger';
import { readUiLanguage } from '../session/sessionTitleHostPrompt';
import { SKILL_REVIEW } from '../../shared/constants';
import { detectMessageLanguage, type SessionTitleLanguage } from '../../shared/sessionTitlePrompt';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../shared/telemetryRecovery';

const logger = createLogger('ConversationReview');

/** LLM 复盘命中的信号类型（决定为什么要沉淀这条 skill） */
export type SkillReviewSignal =
  | 'user_correction' // 用户纠正了助手的做法
  | 'remember_request' // 用户明确说"记住/以后这样"
  | 'reusable_workflow' // 出现了一段可复用的工作流/解法
  | 'none'; // 没有可沉淀的学习

/** 一条经 LLM 复盘提炼出的 class-level skill 草稿（未落盘前的中间结构） */
export interface ReviewedSkill {
  /** 是否值得沉淀（false 时其余字段无意义） */
  shouldCreate: boolean;
  /** 命中的信号 */
  signal: SkillReviewSignal;
  /** 建议的 skill 名（kebab-case，class 级而非一次性实例） */
  name: string;
  /** 一句话描述这个 skill 覆盖的任务类别 */
  description: string;
  /** 生成侧声明的适用边界：语义条件必填，机器可判字段按证据选填 */
  applicability: ReviewedSkillApplicability;
  /** SKILL.md 正文（Markdown：针对这一类任务的可复用步骤/要点/坑） */
  body: string;
}

export interface ReviewedSkillApplicability {
  /** 会被固化为正文开头的 `[IF 条件]`，是所有 LLM 草稿的最低边界 */
  semantic: string;
  requiresTools: string[];
  platforms: string[];
  requiredEnv: string[];
  requiresPaths: string[];
}

/** 把任意字符串规整成 kebab-case 的 skill 名 */
export function toSkillName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SKILL_REVIEW.MAX_NAME_CHARS)
    .replace(/-+$/g, '');
}

/**
 * 判断一个 skill 名是否"低价值"——取不出有意义任务意图、纯泛词或纯工具名拼接。
 * 命中即拒绝沉淀（对齐 Hermes/Anthropic：无法用意图命名 = 不该成为 skill）。
 *   1) 精确命中泛词清单（helper/utils/tools/workflow…）
 *   2) 每一段都是工具/机械 token（bash-bash-bash、grep-read-edit、run-bash…）
 */
export function isLowValueSkillName(name: string): boolean {
  const kebab = toSkillName(name);
  if (!kebab) return true;
  if ((SKILL_REVIEW.NAME_BLOCKLIST as readonly string[]).includes(kebab)) return true;
  const segments = kebab.split('-').filter(Boolean);
  const toolTokens = SKILL_REVIEW.NAME_TOOL_TOKENS as readonly string[];
  if (segments.every((seg) => toolTokens.includes(seg))) return true;
  return false;
}

type ArtifactSkillFamily = 'presentation' | 'poster' | 'html-presentation';

const ARTIFACT_FAMILY_KEYWORDS: Record<ArtifactSkillFamily, readonly string[]> = {
  presentation: ['presentation', 'ppt', 'powerpoint', 'slide', 'slides', 'deck'],
  poster: ['poster', 'infographic'],
  'html-presentation': ['html-presentation', 'html-demo', 'html-slides'],
};

const ARTIFACT_GENERIC_TOKENS = new Set([
  'a', 'an', 'the',
  'create', 'creating', 'generate', 'generating', 'make', 'making', 'build', 'building',
  'design', 'designing', 'draft', 'drafting', 'produce', 'producing',
  'from', 'for', 'with', 'using', 'to', 'into',
  'professional', 'interactive', 'visual', 'structured', 'content', 'theme', 'topic',
  'html', 'demo', 'presentation', 'ppt', 'powerpoint', 'slide', 'slides', 'deck',
  'poster', 'infographic', 'outline', 'brief', 'style', 'layout', 'page', 'pages',
]);

const ARTIFACT_METHOD_PATTERNS: readonly RegExp[] = [
  /\bslides\.json\b/i,
  /\bpptx?\b/i,
  /\bpdf\b/i,
  /\bhtml\b/i,
  /\bcss\b/i,
  /\bbrowser\b/i,
  /\bplaywright\b/i,
  /\bscreenshot\b/i,
  /\bpage prompts?\b/i,
  /\bbackground images?\b/i,
  /\bsynthesi[sz]e\b/i,
  /\bmerge\b/i,
  /\bexport\b/i,
  /\brender\b/i,
  /\btemplate\b/i,
  /\bresponsive\b/i,
  /\bvisual review\b/i,
  /页面提示词/,
  /背景图/,
  /合成/,
  /导出/,
  /截图/,
  /浏览器/,
  /验收/,
];

type ArtifactCanonicalName =
  | 'generating-presentation-from-outline'
  | 'generating-presentation-from-brief'
  | 'generating-poster-from-brief'
  | 'creating-interactive-html-presentation';

const ARTIFACT_CANONICAL_DESCRIPTIONS: Record<ArtifactCanonicalName, Record<SessionTitleLanguage, string>> = {
  'generating-presentation-from-outline': {
    zh: '按结构化大纲制作演示稿的通用方法，含每页内容、配图提示、合成和成稿检查。',
    en: 'Create a reusable presentation workflow from a structured outline, including slide data, visual prompts, synthesis, and verification.',
  },
  'generating-presentation-from-brief': {
    zh: '按需求说明或主题制作演示稿的通用方法，含结构、视觉方向、合成和成稿检查。',
    en: 'Create a reusable presentation workflow from a brief or topic, including structure, visual direction, synthesis, and verification.',
  },
  'generating-poster-from-brief': {
    zh: '按需求说明制作海报或信息图的通用方法，含版式、素材生成、导出和成稿检查。',
    en: 'Create a reusable poster or infographic workflow from a brief, including layout direction, asset generation, export, and verification.',
  },
  'creating-interactive-html-presentation': {
    zh: '制作可交互网页演示稿的通用方法，含页面结构、自适应排版、浏览器展示和成稿检查。',
    en: 'Create a reusable interactive HTML presentation workflow, including page structure, responsive layout, browser delivery, and verification.',
  },
};

function detectArtifactFamily(name: string, description: string, body: string): ArtifactSkillFamily | null {
  const haystack = `${name} ${description} ${body}`.toLowerCase();
  if (/\bhtml\b/.test(haystack) && /\b(presentation|slides?|demo)\b/.test(haystack)) {
    return 'html-presentation';
  }
  for (const [family, keywords] of Object.entries(ARTIFACT_FAMILY_KEYWORDS) as Array<[ArtifactSkillFamily, readonly string[]]>) {
    if (keywords.some((keyword) => haystack.includes(keyword))) return family;
  }
  return null;
}

function countTopicTokens(name: string): number {
  return name
    .split('-')
    .filter(Boolean)
    .filter((token) => token.length > 1)
    .filter((token) => !ARTIFACT_GENERIC_TOKENS.has(token))
    .filter((token) => !(SKILL_REVIEW.NAME_TOOL_TOKENS as readonly string[]).includes(token))
    .length;
}

function countMethodEvidence(text: string): number {
  return ARTIFACT_METHOD_PATTERNS.reduce((score, pattern) => score + (pattern.test(text) ? 1 : 0), 0);
}

function canonicalArtifactName(family: ArtifactSkillFamily, text: string): ArtifactCanonicalName {
  if (family === 'html-presentation') return 'creating-interactive-html-presentation';
  if (family === 'poster') return 'generating-poster-from-brief';
  if (/\boutline\b/i.test(text) || /大纲/.test(text)) return 'generating-presentation-from-outline';
  return 'generating-presentation-from-brief';
}

function refineArtifactSkillCandidate(skill: ReviewedSkill, language: SessionTitleLanguage): ReviewedSkill | null {
  const family = detectArtifactFamily(skill.name, skill.description, skill.body);
  if (!family) return skill;

  const text = `${skill.name}\n${skill.description}\n${skill.body}`;
  const topicTokens = countTopicTokens(skill.name);
  const methodEvidence = countMethodEvidence(text);

  // A subject-heavy artifact candidate with only generic "structure/style/delivery" advice is a one-off output.
  if (topicTokens >= 2 && methodEvidence < 2) {
    logger.debug('Skill review rejected: artifact candidate is topic-specific without reusable method evidence', {
      topicTokens,
      methodEvidence,
    });
    return null;
  }

  if (topicTokens < 2) return skill;

  const canonicalName = canonicalArtifactName(family, text);
  logger.info('Skill review canonicalized artifact candidate', { from: skill.name, to: canonicalName, language });
  return {
    ...skill,
    name: canonicalName,
    description: ARTIFACT_CANONICAL_DESCRIPTIONS[canonicalName][language],
  };
}

function truncateForPrompt(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? truncateForOutbound(trimmed, max).trim() : trimmed;
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? trimmed.slice(0, max).trim() : trimmed;
}

// Hermes background_review 决策逻辑的本地化移植：要 ACTIVE，但只在有真正可复用学习时建，
// 目标是 class-level umbrella skill（这一类任务怎么做），不是流水账式一次性记录。
const REVIEW_PROMPT = `你是技能沉淀复盘器。阅读下面这段刚结束的会话，判断其中有没有"值得沉淀成一类可复用技能"的学习。

判断"值不值得"（对齐 Hermes / Anthropic Agent Skills）：
- 目标是 CLASS-LEVEL 技能：抽象出"这一类任务该怎么做"，而不是记录这次的具体实例（别把具体文件名/数值写死成技能）。
- 非平凡：必须是"换个新人需要被教"的程序性知识。闲聊、单纯问答、一两个命令就完成、模型本来就会的常识 → shouldCreate=false。
- 主动但克制：只在确实学到可复用东西时才建。拿不准就 false。
- 触发信号（命中其一才考虑）：
  - user_correction：用户纠正了你的做法 / 指出更好的方式
  - remember_request：用户明确说"记住""以后都这样""下次要这样"
  - reusable_workflow：出现一段清晰、可复用到同类任务的解法或工作流

命名（关键，命不出好名字就说明不该沉淀）：
- 用「动名词 + 领域宾语」的 kebab-case，从【任务意图】取名，例：deploying-tauri-macos、extracting-pdf-tables、migrating-database-schema。
- 严禁用泛词：helper / utils / tools / data / files / documents / workflow / general / common。
- 严禁拿工具名拼名字：bash-bash-bash、grep-read-edit、run-bash 这类一律不行——这说明你在记"点了哪几个工具"而不是"完成了什么任务"。
- 产物生成类任务要区分"可复用方法"和"一次性题目"：PPT/HTML 演示稿/海报可以沉淀通用流程，但不要把具体主题写进 skill 名。
- 例如 creating-ai-product-manager-presentation、generating-ai-agent-architecture-ppt 这种主题级名字通常应 false；若确有可迁移方法，应改成 generating-presentation-from-brief / generating-presentation-from-outline / creating-interactive-html-presentation 这类跨主题名字。
- 如果只能想出上面这类名字 → 直接 shouldCreate=false。

body 用 Markdown，针对这一类任务写【可复用指南】，按以下结构（没有的小节可省，但不要灌水），不超过 ${SKILL_REVIEW.MAX_BODY_CHARS} 字：
## 何时使用
（这个技能适用于哪一类任务 / 触发场景）
## 步骤
（有序步骤；命令/参数用占位符，别写死具体实例值）
## 坑
（这一类任务里踩过的坑、易错点）
## 验证
（怎么确认这一类任务真的做成了）

适用条件（必填，缺失则整条草稿作废）：
- applicability.semantic 必须是一句可判断的任务条件，只写 [IF ...] 里的条件正文，例如“当前任务需要在 macOS 上部署 Tauri 桌面应用”。不得写空话“需要时使用”。
- 能从会话证据确定时，补充机器可判数组：requires_tools（所需注册工具）、platforms（darwin/linux/win32）、required_env（所需环境变量）、requires_paths（工作目录所需相对路径）；不能确定就给空数组，严禁猜测。

只返回一个 JSON 对象，不要任何额外文字、不要 markdown 代码块：
{
  "shouldCreate": true 或 false,
  "signal": "user_correction" | "remember_request" | "reusable_workflow" | "none",
  "name": "动名词+领域宾语的 kebab-case 技能名，如 deploying-tauri-macos",
  "description": "不超过${SKILL_REVIEW.MAX_DESCRIPTION_CHARS}字、第三人称说明这个技能覆盖哪一类任务、何时该用",
  "applicability": {
    "semantic": "当前任务满足什么条件",
    "requires_tools": [],
    "platforms": [],
    "required_env": [],
    "requires_paths": []
  },
  "body": "Markdown 正文：何时使用 / 步骤 / 坑 / 验证"
}

若没有任何可沉淀的学习，返回 {"shouldCreate": false, "signal": "none", "name": "", "description": "", "applicability": {"semantic": "", "requires_tools": [], "platforms": [], "required_env": [], "requires_paths": []}, "body": ""}。`;

const REVIEW_RETRY_BREVITY_LINE =
  '补充要求：上一轮复盘输出被截断或为空。本次请大幅精简 body 篇幅（只写核心步骤与关键坑点，省略背景铺垫），确保返回完整闭合的 JSON 对象。';

const ENGLISH_REVIEW_RULE = `For a skill candidate, write "description" and "applicability.semantic" in English.
Start "description" with a short noun phrase (at most 6 words) naming the task type, followed by a period and one concise sentence explaining when to use the skill.
Keep the complete description within ${SKILL_REVIEW.MAX_DESCRIPTION_CHARS} characters, including spaces and punctuation.
Keep "name" in kebab-case.`;

function cleanReviewUserMessages(userMessages: string[]): string[] {
  return userMessages
    .map((message) => stripTelemetryRecoveryNoticeOrResidue(message))
    .filter((message) => message.trim().length > 0);
}

function recentReviewUserMessages(userMessages: string[]): string[] {
  return cleanReviewUserMessages(userMessages)
    .slice(-SKILL_REVIEW.RECENT_USER_TURNS)
    .map((message) => message.trim());
}

/** 构造投喂给复盘器的会话片段（最近 N 轮用户消息 + 最后助手回复）；用户消息先过恢复提示清洗入口。 */
export function buildReviewSnippet(input: {
  userMessages: string[];
  lastAssistant?: string;
}): string {
  const recent = recentReviewUserMessages(input.userMessages);
  const lines = recent.map((msg, i) => `用户消息${i + 1}：${msg}`);
  if (input.lastAssistant?.trim()) {
    lines.push(`助手最后回复：${truncateForPrompt(input.lastAssistant, SKILL_REVIEW.ASSISTANT_SNIPPET_CHARS)}`);
  }
  return lines.join('\n');
}

/** 组装完整复盘 prompt */
export function buildReviewPrompt(input: {
  userMessages: string[];
  lastAssistant?: string;
  language?: SessionTitleLanguage;
}): string {
  const languageRule = input.language === 'en' ? `\n\n${ENGLISH_REVIEW_RULE}` : '';
  return `${REVIEW_PROMPT}${languageRule}\n\n会话内容：\n${buildReviewSnippet(input)}`;
}

function parseStringArray(value: unknown, accept: (item: string) => boolean = () => true): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 200 && accept(item)))]
    .slice(0, 32);
}

function parseApplicability(value: unknown): ReviewedSkillApplicability | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.semantic !== 'string') return null;

  let semantic = obj.semantic.trim();
  const wrapped = /^\[IF\s+([^\]\r\n]+)\](?:\s*适用[。.]?)?$/i.exec(semantic);
  if (wrapped) semantic = wrapped[1].trim();
  if (!semantic || semantic.length > 300 || /[\]\r\n]/.test(semantic)) return null;

  return {
    semantic,
    requiresTools: parseStringArray(obj.requires_tools),
    platforms: parseStringArray(obj.platforms, (item) => ['darwin', 'linux', 'win32'].includes(item)),
    requiredEnv: parseStringArray(obj.required_env, (item) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(item)),
    requiresPaths: parseStringArray(obj.requires_paths, (item) => (
      !item.startsWith('/')
      && !item.startsWith('\\')
      && !item.split(/[\\/]+/).includes('..')
    )),
  };
}

type SkillReviewDropReason =
  | 'empty_response'
  | 'model_unavailable'
  | 'no_json'
  | 'truncated_json'
  | 'invalid_json'
  | 'missing_fields'
  | 'low_value_name'
  | 'timeout';

type SkillReviewClassifyReason = SkillReviewDropReason | 'declined';

interface SkillReviewClassifyDetail {
  rawLength: number;
  truncated: boolean;
  failureReason?: string;
  missingFields?: string[];
}

type SkillReviewClassification =
  | ReviewedSkill
  | {
      reason: SkillReviewClassifyReason;
      detail: SkillReviewClassifyDetail;
    };

function classifyReviewedSkill(raw: string, language: SessionTitleLanguage): SkillReviewClassification {
  const rawLength = raw.length;
  const trimmed = raw.trim();
  if (!trimmed) {
    return { reason: 'empty_response', detail: { rawLength, truncated: false } };
  }

  const firstBrace = raw.indexOf('{');
  if (firstBrace === -1) {
    return { reason: 'no_json', detail: { rawLength, truncated: false } };
  }

  const match = raw.match(/\{[\s\S]*\}/);
  if (!match || !hasMatchingClosingBrace(raw, firstBrace)) {
    return { reason: 'truncated_json', detail: { rawLength, truncated: true } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    const truncated = !trimmed.endsWith('}');
    return {
      reason: truncated ? 'truncated_json' : 'invalid_json',
      detail: { rawLength, truncated },
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { reason: 'invalid_json', detail: { rawLength, truncated: false } };
  }
  const obj = parsed as Record<string, unknown>;

  if (obj.shouldCreate !== true) {
    return { reason: 'declined', detail: { rawLength, truncated: false } };
  }

  const name = typeof obj.name === 'string' ? toSkillName(obj.name) : '';
  const description = typeof obj.description === 'string'
    ? truncate(obj.description, SKILL_REVIEW.MAX_DESCRIPTION_CHARS)
    : '';
  const body = typeof obj.body === 'string' ? truncate(obj.body, SKILL_REVIEW.MAX_BODY_CHARS) : '';
  const applicability = parseApplicability(obj.applicability);

  const missingFields: string[] = [];
  if (!name) missingFields.push('name');
  if (!description) missingFields.push('description');
  if (!body) missingFields.push('body');
  if (!applicability) missingFields.push('applicability');
  if (missingFields.length > 0 || !applicability) {
    return {
      reason: 'missing_fields',
      detail: { rawLength, truncated: false, missingFields },
    };
  }

  // 命名低价值（泛词 / 纯工具名拼接）→ 取不出真实意图，不该沉淀
  if (isLowValueSkillName(name)) {
    return { reason: 'low_value_name', detail: { rawLength, truncated: false } };
  }

  const signal: SkillReviewSignal =
    obj.signal === 'user_correction' ||
    obj.signal === 'remember_request' ||
    obj.signal === 'reusable_workflow'
      ? obj.signal
      : 'reusable_workflow';

  const refined = refineArtifactSkillCandidate({
    shouldCreate: true,
    signal,
    name,
    description,
    applicability,
    body: `[IF ${applicability.semantic}] 适用。\n\n${body}`,
  }, language);
  if (!refined) {
    return { reason: 'low_value_name', detail: { rawLength, truncated: false } };
  }
  return refined;
}

function classifyReviewResult(result: QuickModelResult, language: SessionTitleLanguage): SkillReviewClassification {
  if (!result.success) {
    if (result.failureReason === 'empty_response') {
      return {
        reason: 'empty_response',
        detail: {
          rawLength: 0,
          truncated: false,
          failureReason: result.failureReason,
        },
      };
    }
    return {
      reason: 'model_unavailable',
      detail: {
        rawLength: 0,
        truncated: false,
        failureReason: result.failureReason ?? 'unknown',
      },
    };
  }
  if (!result.content) {
    return {
      reason: 'empty_response',
      detail: {
        rawLength: 0,
        truncated: false,
        ...(result.failureReason ? { failureReason: result.failureReason } : {}),
      },
    };
  }
  return classifyReviewedSkill(result.content, language);
}

function logDroppedReview(
  reason: SkillReviewDropReason,
  attempt: number,
  maxTokens: number,
  detail: SkillReviewClassifyDetail,
): void {
  logger.warn('skill review dropped', {
    reason,
    attempt,
    maxTokens,
    rawLength: detail.rawLength,
    truncated: detail.truncated,
    ...(detail.failureReason ? { failureReason: detail.failureReason } : {}),
    ...(detail.missingFields ? { missingFields: detail.missingFields } : {}),
  });
}

/**
 * 解析复盘器返回的 JSON。任何不合格（无 JSON / 缺字段 / 名字或正文为空）都返回 null。
 * 注意：shouldCreate=false 时也返回 null —— 上层无需关心"不沉淀"的细节。
 */
export function parseReviewedSkill(raw: string, language: SessionTitleLanguage = 'zh'): ReviewedSkill | null {
  const classified = classifyReviewedSkill(raw, language);
  return 'shouldCreate' in classified ? classified : null;
}

/**
 * 对一段会话做 LLM 语义复盘，返回一条值得沉淀的 class-level skill，或 null（本轮不沉淀）。
 * 用可配的记忆整理模型 + 硬超时；任何失败都返回 null，绝不抛错、绝不阻塞会话。
 */
export async function reviewConversationForSkill(input: {
  userMessages: string[];
  lastAssistant?: string;
}): Promise<ReviewedSkill | null> {
  // 复盘共用入口：剥旧恢复提示、丢弃只剩提示的消息；清洗后不足门槛即视为没有可复盘的用户轮次。
  const userMessages = cleanReviewUserMessages(input.userMessages);
  if (userMessages.length < SKILL_REVIEW.MIN_USER_TURNS) return null;

  const recentUserMessages = recentReviewUserMessages(userMessages);
  const language = detectMessageLanguage(recentUserMessages.join('\n')) ?? readUiLanguage();
  const basePrompt = buildReviewPrompt({ userMessages, lastAssistant: input.lastAssistant, language });
  const plans = [
    { prompt: basePrompt, maxTokens: SKILL_REVIEW.MAX_TOKENS },
    { prompt: `${basePrompt}\n\n${REVIEW_RETRY_BREVITY_LINE}`, maxTokens: SKILL_REVIEW.RETRY_MAX_TOKENS },
  ];

  for (const [index, plan] of plans.entries()) {
    const attempt = index + 1;
    let classified: SkillReviewClassification;
    const controller = new AbortController();
    try {
      const result = await withTimeout(
        runWithQuickModelSignal(controller.signal, () => memoryTask(plan.prompt, plan.maxTokens)),
        SKILL_REVIEW.TIMEOUT_MS,
        'Skill review timed out',
      );
      classified = classifyReviewResult(result, language);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      classified = /timed?\s*out/i.test(message)
        ? { reason: 'timeout', detail: { rawLength: 0, truncated: false } }
        : {
            reason: 'model_unavailable',
            detail: { rawLength: 0, truncated: false, failureReason: 'transport_error' },
          };
    } finally {
      controller.abort();
    }

    if ('shouldCreate' in classified) {
      logger.info('Conversation review distilled a skill candidate', {
        name: classified.name,
        signal: classified.signal,
      });
      return classified;
    }

    if (classified.reason === 'declined') {
      logger.info('skill review declined', {
        reason: 'declined',
        attempt,
        maxTokens: plan.maxTokens,
        rawLength: classified.detail.rawLength,
      });
      return null;
    }

    logDroppedReview(classified.reason, attempt, plan.maxTokens, classified.detail);
    const shouldRetry =
      index === 0 &&
      (classified.reason === 'empty_response' || classified.reason === 'truncated_json');
    if (!shouldRetry) {
      return null;
    }
  }

  return null;
}
