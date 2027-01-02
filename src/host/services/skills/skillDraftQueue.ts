// ============================================================================
// SkillDraftQueue — skill 蒸馏半自动确认队列（GAP-005）
// learningPipeline 从 telemetry 提取的重复成功模式生成 SKILL.md 草稿，
// 落到 ~/.code-agent/skill-drafts/（与 skills/ 平级，不会被 discovery 扫描）。
// 严禁自动入库：只有用户通过 IPC 确认后才移入 skills 目录。
// ============================================================================

import { createHash } from 'node:crypto';
import { demoReadiness, passedDesktopTrial, type DemoDraft, type DemoTrial } from '../../../shared/contract/demoDraft';
import { demoBody, editDemo } from '../surfaceExecution/demoDraft';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getUserConfigDir, getSkillsDir } from '../../config/configPaths';
import { LEARNING_PIPELINE, SKILL_REVIEW } from '../../../shared/constants';
import type { SkillDraftOrigin } from '../../../shared/contract/agent';
import { splitSkillDraftDescription } from '../../../shared/skillDraftTitle';
import { scanSkillContent } from '../../security/skillContentGuard';
import {
  isLowValueSkillName,
  type ReviewedSkillApplicability,
} from '../../lightMemory/conversationReview';
import { createLogger } from '../infra/logger';
import { parseSkillMd, parseSkillMetadataOnly } from './skillParser';
import { SKILL_DRAFT_NAME_CONFLICT, type SkillDraftBackupConfirmation, type SkillDraftConfirmResult } from '../../../shared/skillDraftConflict';
import { hasSkillApplicabilityBoundary } from './skillApplicability';
import {
  getDistillPositiveEvidenceCount,
  getSkillPromotionEvidenceThreshold,
  registerDistilledSkillPromotion,
} from './distillSignalStore';

const logger = createLogger('SkillDraftQueue');

const DRAFT_META_FILENAME = 'draft.json';
const REJECTED_LEDGER_FILENAME = 'rejected.json';
const ACCEPTED_LEDGER_FILENAME = 'accepted.json';
const enqueuingUserDraftKeys = new Set<string>();

interface RejectedLedgerEntry {
  patternKey: string;
  rejectedAt: number;
}

interface AcceptedLedgerEntry {
  patternKey: string;
  skillName?: string;
  acceptedAt?: number;
  installedSha256?: string;
}

export interface SkillDraftMeta {
  /** 草稿目录名（队列内唯一） */
  id: string;
  /** 建议的 skill 名 */
  name: string;
  /** 给用户看的标题（描述首分句）；name 是 kebab id。旧草稿 draft.json 没有，listSkillDrafts 读出时回退为 name */
  displayName?: string;
  description: string;
  /** 模式去重 key（同一模式不重复入队，被拒绝过的不再入队） */
  patternKey: string;
  /** 模式对应的工具序列（LLM 复盘草稿可为空数组） */
  toolSequence: string[];
  /** 模式在来源 session 中出现的次数（LLM 复盘草稿为 0） */
  occurrences: number;
  /** 草稿来源（缺省视为 telemetry-distilled，兼容旧草稿） */
  origin: SkillDraftOrigin;
  sessionId: string;
  createdAt: number;
  status: 'pending';
}

interface SkillDraftStep {
  toolName: string;
  args: Record<string, unknown>;
}

export function getSkillDraftsDir(): string {
  return path.join(getUserConfigDir(), LEARNING_PIPELINE.DRAFTS_DIR_NAME);
}

function getRejectedLedgerPath(): string {
  return path.join(getSkillDraftsDir(), REJECTED_LEDGER_FILENAME);
}

function getAcceptedLedgerPath(): string {
  return path.join(getSkillDraftsDir(), ACCEPTED_LEDGER_FILENAME);
}

// ----------------------------------------------------------------------------
// 草稿生成
// ----------------------------------------------------------------------------

function sanitizeDraftId(name: string, timestamp: number, maxNameChars: number): string {
  const safe = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxNameChars);
  return `${safe || 'workflow'}-${timestamp}`;
}

function truncateArgValue(value: unknown): unknown {
  if (typeof value === 'string' && value.length > 200) {
    return `${value.substring(0, 200)}...`;
  }
  return value;
}

/** 生成草稿 SKILL.md 内容（模板风格对齐 comboRecorder.generateSkillMd）。
 * 两种来源走两套正文：
 *   - body 提供（LLM 复盘）：直接采用模型提炼的语义正文
 *   - 否则（telemetry 蒸馏）：从工具序列机械还原步骤
 */
export function generateDraftSkillMd(input: {
  name: string;
  displayName?: string;
  description: string;
  sessionId: string;
  createdAt: number;
  origin?: SkillDraftOrigin;
  toolSequence?: string[];
  occurrences?: number;
  exampleSteps?: SkillDraftStep[];
  body?: string;
  applicability?: ReviewedSkillApplicability;
}): string {
  const origin: SkillDraftOrigin = input.origin ?? 'telemetry-distilled';
  const descriptionYaml = origin === 'user-described'
    ? JSON.stringify(input.description)
    : `"${input.description.replace(/"/g, "'")}"`;
  const fm: string[] = [
    '---',
    `name: ${origin === 'user-described' ? JSON.stringify(input.name) : input.name}`,
    `description: ${descriptionYaml}`,
    'depends: []',
    `provides: [skill:${input.name}]`,
    ...(origin === 'demonstration' ? ['user-invocable: false', 'disable-model-invocation: true'] : ['user-invocable: true']),
  ];
  // 只有 telemetry 草稿带可执行工具序列才声明 allowed-tools
  if (input.toolSequence && input.toolSequence.length > 0) {
    fm.push(`allowed-tools: "${input.toolSequence.join(',')}"`);
    // telemetry 草稿的工具序列本身就是可判适用边界；转正后缺工具时自动隐藏。
    fm.push(`requires_tools: [${input.toolSequence.join(', ')}]`);
  }
  if (input.applicability) {
    const fields: Array<[string, string[]]> = [
      ['requires_tools', input.applicability.requiresTools],
      ['platforms', input.applicability.platforms],
      ['required_env', input.applicability.requiredEnv],
      ['requires_paths', input.applicability.requiresPaths],
    ];
    for (const [key, values] of fields) {
      if (values.length > 0 && !(key === 'requires_tools' && input.toolSequence?.length)) {
        fm.push(`${key}: ${JSON.stringify(values)}`);
      }
    }
  }
  fm.push('context: inline');
  fm.push('metadata:');
  fm.push(`  source: ${origin}`);
  fm.push(`  distilled-at: "${new Date(input.createdAt).toISOString().split('T')[0]}"`);
  fm.push(`  session: "${input.sessionId}"`);
  if (input.occurrences && input.occurrences > 0) {
    fm.push(`  occurrences: "${input.occurrences}"`);
  }
  fm.push('---');
  const frontmatter = fm.join('\n');
  const heading = input.displayName?.trim() ? ['', `# ${input.displayName.trim()}`] : [];

  if (origin === 'user-described' && input.body) return `${frontmatter}\n\n${input.body.trim()}\n`;

  // LLM 复盘草稿：正文 = 模型提炼的可复用指南
  if (input.body?.trim()) {
    const body = [...heading, '', `> ${input.description}`, '', input.body.trim(), ''].join('\n');
    return `${frontmatter}\n${body}\n`;
  }

  // telemetry 蒸馏草稿：从工具序列机械还原
  const steps = input.exampleSteps ?? [];
  const body: string[] = [
    ...heading,
    '',
    `> ${input.description}`,
    '',
    `本工作流在历史会话中成功重复了 ${input.occurrences ?? 0} 次，由经验沉淀管线自动蒸馏。`,
    '',
    '## 工作流步骤',
    '',
  ];

  steps.forEach((step, idx) => {
    body.push(`${idx + 1}. \`${step.toolName}\``);
    const argEntries = Object.entries(step.args);
    if (argEntries.length > 0) {
      const preview = argEntries
        .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
        .join(', ');
      body.push(`   - 示例参数: ${preview}`);
    }
  });

  body.push('');
  body.push('## 执行指南');
  body.push('');
  body.push('按照上述步骤顺序执行，根据当前任务调整参数。如果某一步失败，先分析原因再重试。');

  return `${frontmatter}\n${body.join('\n')}\n`;
}

// ----------------------------------------------------------------------------
// 队列操作
// ----------------------------------------------------------------------------

async function loadRejectedEntries(now = Date.now()): Promise<RejectedLedgerEntry[]> {
  try {
    const raw = await fs.readFile(getRejectedLedgerPath(), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const entries = new Map<string, RejectedLedgerEntry>();
    for (const entry of parsed) {
      // v1 ledger stored bare pattern keys. Keep them safely in cooldown from
      // the first read rather than corrupting or permanently blocking them.
      if (typeof entry === 'string' && entry.trim()) {
        entries.set(entry, { patternKey: entry, rejectedAt: now });
        continue;
      }
      if (
        typeof entry === 'object'
        && entry !== null
        && typeof (entry as { patternKey?: unknown }).patternKey === 'string'
        && typeof (entry as { rejectedAt?: unknown }).rejectedAt === 'number'
      ) {
        const value = entry as RejectedLedgerEntry;
        if (value.patternKey.trim() && Number.isFinite(value.rejectedAt)) {
          entries.set(value.patternKey, value);
        }
      }
    }
    return Array.from(entries.values());
  } catch {
    return [];
  }
}

function isRejectionCoolingDown(entry: RejectedLedgerEntry, now: number): boolean {
  return now < entry.rejectedAt + SKILL_REVIEW.REJECTION_COOLDOWN_MS;
}

async function saveRejectedEntries(entries: RejectedLedgerEntry[]): Promise<void> {
  await fs.mkdir(getSkillDraftsDir(), { recursive: true });
  await fs.writeFile(getRejectedLedgerPath(), JSON.stringify(entries, null, 2), 'utf-8');
}

// accepted ledger：草稿确认入库后记账，避免同一 pattern 跨会话反复蒸馏打扰用户。
// 同名更新还需核对上次采纳的原文。账本丢失、损坏或没有摘要时保留现有文件。
async function loadAcceptedEntries(): Promise<Map<string, AcceptedLedgerEntry>> {
  let raw: string;
  try {
    raw = await fs.readFile(getAcceptedLedgerPath(), 'utf-8');
  } catch {
    return new Map(); // 文件不存在属正常
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Map();
    const entries = new Map<string, AcceptedLedgerEntry>();
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim()) {
        entries.set(item, { patternKey: item });
        continue;
      }
      if (
        typeof item === 'object'
        && item !== null
        && typeof (item as { patternKey?: unknown }).patternKey === 'string'
      ) {
        const entry = item as AcceptedLedgerEntry;
        if (entry.patternKey.trim()) entries.set(entry.patternKey, entry);
      }
    }
    return entries;
  } catch {
    logger.warn('Accepted ledger corrupted, treating as empty (may re-prompt previously accepted skills)');
    return new Map();
  }
}

async function loadAcceptedKeys(): Promise<Set<string>> {
  return new Set((await loadAcceptedEntries()).keys());
}

async function recordAcceptedKey(meta: SkillDraftMeta, acceptedAt: number, content: string): Promise<void> {
  const { patternKey, name: skillName } = meta;
  if (!patternKey) return;
  const accepted = await loadAcceptedEntries();
  // Preserve acceptance order even if a queued key already exists in the ledger.
  accepted.delete(patternKey);
  accepted.set(patternKey, {
    patternKey, skillName, acceptedAt,
    installedSha256: requiresSkillUsageEvidence(meta) ? sha256(content) : undefined,
  });
  await fs.mkdir(getSkillDraftsDir(), { recursive: true });
  await fs.writeFile(getAcceptedLedgerPath(), JSON.stringify(Array.from(accepted.values()), null, 2), 'utf-8');
}

function requiresSkillUsageEvidence(meta: SkillDraftMeta): boolean {
  return meta.origin !== 'user-described' && meta.origin !== 'demonstration';
}

function isFileError(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}

interface InstalledRevision {
  revision: string;
  backupRequired: boolean;
}

async function installedSkillState(targetDir: string, meta: SkillDraftMeta): Promise<'missing' | 'conflict' | InstalledRevision> {
  const stat = await fs.lstat(path.join(targetDir, 'SKILL.md')).catch((error: unknown) => {
    if (isFileError(error, 'ENOENT')) return null;
    throw error;
  });
  if (!stat) return 'missing';
  if (!stat.isFile() || !requiresSkillUsageEvidence(meta)) return 'conflict';

  // Soft retirement leaves the file intact. A user edit can retain the entire header.
  const installed = await parseSkillMetadataOnly(targetDir, 'user').catch(() => null);
  const metadata = installed?.metadata;
  if (installed?.name !== meta.name || metadata?.source !== (meta.origin ?? 'telemetry-distilled')
    || !metadata['distilled-at'] || !metadata.session) return 'conflict';

  const accepted = await loadAcceptedEntries();
  const last = Array.from(accepted.values()).findLast(entry => entry.skillName === meta.name);
  if (!last || !Number.isFinite(last.acceptedAt)) return 'conflict';
  const bytes = await fs.readFile(path.join(targetDir, 'SKILL.md')).catch(() => null);
  if (!bytes) return 'conflict';
  const revision = sha256(bytes);
  // Without an original digest the current bytes identify only the version to back up.
  if (last.installedSha256 === undefined) return { revision, backupRequired: true };
  return revision === last.installedSha256 ? { revision, backupRequired: false } : 'conflict';
}

/**
 * 列出待确认的草稿。
 */
export async function listSkillDrafts(): Promise<Array<SkillDraftMeta & { nameConflict?: boolean; backupRevision?: string }>> {
  const dir = getSkillDraftsDir();
  const drafts: SkillDraftMeta[] = [];
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }

  for (const entry of entries) {
    const metaPath = path.join(dir, entry, DRAFT_META_FILENAME);
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as SkillDraftMeta;
      // 旧草稿 draft.json 没有 displayName：读出时回退到 slug（文件不改写）；
      // 确认卡把「displayName === name」视为没有可读标题，改用描述首分句。
      drafts.push({ ...meta, displayName: meta.displayName || meta.name });
    } catch {
      // 不是草稿目录（如 rejected.json），跳过
    }
  }

  const skillsDir = getSkillsDir().user.new;
  return Promise.all(drafts.sort((a, b) => b.createdAt - a.createdAt).map(async (meta) => {
    const state = await installedSkillState(path.join(skillsDir, meta.name), meta).catch(() => undefined);
    if (typeof state === 'object' && state.backupRequired) {
      return { ...meta, nameConflict: true, backupRevision: state.revision };
    }
    return state === 'conflict' ? { ...meta, nameConflict: true } : meta;
  }));
}

/**
 * 草稿入队所需的描述、来源与正文。
 */
type SkillDraftInput = {
  demonstration?: DemoDraft;
  name: string;
  description: string;
  patternKey: string;
  sessionId: string;
  /** 草稿来源，缺省 telemetry-distilled（兼容旧调用） */
  origin?: SkillDraftOrigin;
  /** telemetry 蒸馏路径用：成功工具序列 */
  toolSequence?: string[];
  occurrences?: number;
  exampleSteps?: SkillDraftStep[];
  /** LLM 复盘或用户描述路径用：直接采用的 skill 正文（Markdown） */
  body?: string;
  /** LLM 复盘生成的机器可判适用字段；语义 [IF] 已固化在 body */
  applicability?: ReviewedSkillApplicability;
  timestamp?: number;
};

export async function enqueueSkillDraft(input: SkillDraftInput): Promise<SkillDraftMeta | null> {
  if (input.origin === 'demonstration' && !input.demonstration) throw new Error('DEMO_REQUIRED');
  if (input.origin !== 'user-described' && input.origin !== 'demonstration') return writePendingDraft(input);
  if (enqueuingUserDraftKeys.has(input.patternKey)) return null;
  enqueuingUserDraftKeys.add(input.patternKey);
  try {
    return await writePendingDraft(input);
  } finally {
    enqueuingUserDraftKeys.delete(input.patternKey);
  }
}

async function writePendingDraft(input: SkillDraftInput): Promise<SkillDraftMeta | null> {
  const createdAt = input.timestamp ?? Date.now();
  const origin: SkillDraftOrigin = input.origin ?? 'telemetry-distilled';

  // 空 patternKey 无法去重（确认/拒绝后还会反复入队），直接拒绝入队
  if (!input.patternKey?.trim()) {
    logger.warn('Skill draft rejected: empty patternKey', { name: input.name });
    return null;
  }

  // 防御性命名闸：泛词 / 纯工具名拼接（bash-bash-bash 这类）一律不入队。
  // 上游 conversationReview 已先过一道，这里兜底，杜绝低价值草稿落盘。
  if (isLowValueSkillName(input.name)) {
    logger.debug('Skill draft rejected: low-value name', { name: input.name });
    return null;
  }

  const [existing, rejected, accepted] = await Promise.all([
    listSkillDrafts(),
    loadRejectedEntries(),
    loadAcceptedKeys(),
  ]);
  if (rejected.some((entry) => entry.patternKey === input.patternKey && isRejectionCoolingDown(entry, Date.now()))) {
    logger.debug('Skill draft skipped (rejection cooldown active)', { patternKey: input.patternKey });
    return null;
  }
  if (accepted.has(input.patternKey)) {
    logger.debug('Skill draft skipped (already accepted/installed)', { patternKey: input.patternKey });
    return null;
  }
  if (existing.some((draft) => draft.patternKey === input.patternKey)) {
    logger.debug('Skill draft skipped (already pending)', { patternKey: input.patternKey });
    return null;
  }

  const id = sanitizeDraftId(input.name, createdAt, origin === 'user-described' ? 64 : 48);
  const draftDir = path.join(getSkillDraftsDir(), id);
  await fs.mkdir(draftDir, { recursive: true });

  const displayName = deriveDisplayName(input.description);
  const meta: SkillDraftMeta = {
    id,
    name: input.name,
    displayName,
    description: input.description,
    patternKey: input.patternKey,
    toolSequence: input.toolSequence ?? [],
    occurrences: input.occurrences ?? 0,
    origin,
    sessionId: input.sessionId,
    createdAt,
    status: 'pending',
  };

  if (origin === 'demonstration' && input.demonstration) {
    await writeDemoFiles(draftDir, meta, input.demonstration);
    return meta;
  }

  const skillMd = generateDraftSkillMd({
    name: input.name,
    displayName,
    description: input.description,
    origin,
    sessionId: input.sessionId,
    toolSequence: input.toolSequence,
    occurrences: input.occurrences,
    exampleSteps: (input.exampleSteps ?? []).map((step) => ({
      toolName: step.toolName,
      args: Object.fromEntries(
        Object.entries(step.args).map(([key, value]) => [key, truncateArgValue(value)]),
      ),
    })),
    body: input.body,
    applicability: input.applicability,
    createdAt,
  });

  await fs.writeFile(path.join(draftDir, 'SKILL.md'), skillMd, 'utf-8');
  await fs.writeFile(path.join(draftDir, DRAFT_META_FILENAME), JSON.stringify(meta, null, 2), 'utf-8');

  logger.info('Skill draft enqueued (pending user confirmation)', { id, name: input.name, displayName });
  return meta;
}

const demoFile = 'steps.json';
const updating = new Set<string>();

function demoMarkdown(meta: SkillDraftMeta, draft: DemoDraft) {
  const boundary = draft.siteOrigin ? '[IF page origin = ' + draft.siteOrigin + ']'
    // Only a copy of a local .xlsx workbook, changed in Microsoft Excel.
    : draft.desktopSource ? '[IF app = Microsoft Excel · file = a copy of a local .xlsx workbook]'
    : '';
  return generateDraftSkillMd({ ...meta, body: boundary ? boundary + '\n\n' + demoBody(draft) : demoBody(draft) });
}

async function writeDemoFiles(dir: string, meta: SkillDraftMeta, draft: DemoDraft) {
  const skill = demoMarkdown(meta, draft);
  const data = JSON.stringify({ ...draft, readiness: demoReadiness(draft) }, null, 2);
  // Publish metadata last so the queue never lists a half-created draft.
  await fs.writeFile(path.join(dir, demoFile + '.tmp'), data);
  await fs.writeFile(path.join(dir, 'SKILL.md.tmp'), skill);
  await fs.rename(path.join(dir, 'SKILL.md.tmp'), path.join(dir, 'SKILL.md'));
  await fs.rename(path.join(dir, demoFile + '.tmp'), path.join(dir, demoFile));
  if (draft.revision === 1) await fs.writeFile(path.join(dir, DRAFT_META_FILENAME), JSON.stringify(meta, null, 2));
}

export async function pendingDemo(id: string, sessionId: string, edits?: DemoDraft): Promise<DemoDraft> {
  return withPendingDemo(id, sessionId, async (current, dir, meta) => {
    if (!edits) return current;
    const draft = editDemo(current, edits);
    draft.revision++;
    await writeDemoFiles(dir, meta, draft);
    return draft;
  });
}

function sha256(raw: string | Buffer) {
  return createHash('sha256').update(raw).digest('hex');
}

export function trialPendingDemo(id: string, sessionId: string,
  run: (draft: DemoDraft, dir: string) => Promise<DemoTrial>) {
  return withPendingDemo(id, sessionId, async (draft, dir, _meta, raw) => {
    const file = path.join(dir, 'trial.json');
    await fs.rm(file, { force: true });
    const result: DemoTrial = demoReadiness(draft).trialReady
      ? await run(draft, dir)
      : { passed: false, results: [], intercepted: 0, error: 'DEMO_NOT_READY' };
    const receipt = { ...result, revision: draft.revision, hash: sha256(raw), trialTime: Date.now() };
    await fs.writeFile(file + '.tmp', JSON.stringify(receipt, null, 2));
    await fs.rename(file + '.tmp', file);
    return result;
  });
}

async function withPendingDemo<T>(id: string, sessionId: string,
  use: (draft: DemoDraft, dir: string, meta: SkillDraftMeta, raw: string) => Promise<T>) {
  if (!/^[a-z0-9-]+$/.test(id) || updating.has(id)) throw new Error('DEMO_UNAVAILABLE');
  updating.add(id);
  try {
    const dir = path.join(getSkillDraftsDir(), id);
    const meta = JSON.parse(await fs.readFile(path.join(dir, DRAFT_META_FILENAME), 'utf8')) as SkillDraftMeta;
    if (meta.id !== id || meta.sessionId !== sessionId || meta.origin !== 'demonstration' ||
        meta.status !== 'pending') throw new Error('DEMO_UNAVAILABLE');
    const raw = await fs.readFile(path.join(dir, demoFile), 'utf8');
    const stored = JSON.parse(raw) as DemoDraft;
    // Readiness is a derived disk snapshot, never a second source of truth in an edit.
    const { language, revision, steps, success, downloadEvent, siteOrigin, desktopSource, copyEvent, hasGaps } = stored;
    const current: DemoDraft = {
      language, revision, steps, success, downloadEvent, siteOrigin, desktopSource, copyEvent,
      ...(hasGaps ? { hasGaps: true } : {}),
    };
    return await use(current, dir, meta, raw);
  } finally {
    updating.delete(id);
  }
}

function deriveDisplayName(description: string): string | undefined {
  return splitSkillDraftDescription(description).title.replace(/\s+/g, ' ') || undefined;
}

// 升级前入队的复盘/蒸馏草稿，SKILL.md 首行 H1 是 slug：预览时换成可读标题（无标题则去掉），文件不改。
function replaceLegacySlugHeading(body: string, meta: SkillDraftMeta | null): string {
  if (!meta || meta.origin === 'user-described') return body;
  const heading = /^# (.+)(?:\r?\n|$)/.exec(body);
  if (!heading) return body;
  if (heading[1].trim() !== meta.name) return body;
  const rest = body.slice(heading[0].length);
  const title = meta.displayName && meta.displayName !== meta.name ? meta.displayName : deriveDisplayName(meta.description);
  return title ? `# ${title}\n${rest}` : rest.trimStart();
}

export async function readSkillDraftBody(id: string): Promise<string | null> {
  if (typeof id !== 'string' || !id || id === '.' || id === '..' || id !== path.basename(id)) return null;
  const draftDir = path.join(getSkillDraftsDir(), id);
  try {
    const draft = await parseSkillMd(draftDir, 'user');
    const meta = await fs.readFile(path.join(draftDir, DRAFT_META_FILENAME), 'utf-8')
      .then((raw) => JSON.parse(raw) as SkillDraftMeta)
      .catch(() => null);
    return replaceLegacySlugHeading(draft.promptContent, meta);
  } catch {
    return null;
  }
}

async function publishExclusive(source: string, target: string): Promise<void> {
  try {
    await fs.link(source, target);
  } catch (error) {
    if (!isFileError(error, 'ENOTSUP') && !isFileError(error, 'EPERM')) throw error;
    if (!(await fs.lstat(source)).isFile()) throw error;
    await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  }
}

// Claim the actual file before checking it. Neither publish nor rollback may
// overwrite a save that appeared at the original path during the operation.
async function updateInstalledSkill(skillPath: string, content: string, expected: InstalledRevision): Promise<SkillDraftConfirmResult> {
  const conflict = { success: false, error: SKILL_DRAFT_NAME_CONFLICT };
  const dir = await fs.mkdtemp(path.join(path.dirname(skillPath), 'backup-'));
  const original = path.join(dir, 'original.md');
  const replacement = path.join(dir, 'replacement.tmp');
  let held = false;
  let published = false;
  try {
    await fs.writeFile(replacement, content, { flag: 'wx' });
    await fs.rename(skillPath, original);
    held = true;
    if (!(await fs.lstat(original)).isFile() || sha256(await fs.readFile(original)) !== expected.revision) {
      return conflict;
    }
    await publishExclusive(replacement, skillPath);
    published = true;
    return expected.backupRequired ? { success: true, skillPath, backupPath: original } : { success: true, skillPath };
  } catch (error) {
    if (isFileError(error, 'EEXIST') || isFileError(error, 'ENOENT')) return conflict;
    throw error;
  } finally {
    if (held && !published) {
      // A second save wins the path. Keep the displaced version in the backup
      // directory in that case, and on any other failure to restore it.
      try {
        await publishExclusive(original, skillPath);
        held = false;
      } catch (error) {
        if (!isFileError(error, 'EEXIST')) logger.error('Could not restore skill, backup retained', { error });
      }
    }
    await fs.rm(replacement, { force: true });
    if (!held || (published && !expected.backupRequired)) {
      await fs.rm(original, { force: true });
      await fs.rmdir(dir);
    }
  }
}

/** 用户确认草稿：把 SKILL.md 移入用户 skills 目录并刷新 discovery。 */
export async function confirmSkillDraft(
  id: string,
  workingDirectory?: string,
  backup?: SkillDraftBackupConfirmation,
): Promise<SkillDraftConfirmResult> {
  const draftDir = path.join(getSkillDraftsDir(), path.basename(id));
  const metaPath = path.join(draftDir, DRAFT_META_FILENAME);

  let meta: SkillDraftMeta;
  try {
    meta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as SkillDraftMeta;
  } catch {
    return { success: false, error: `Draft not found: ${id}` };
  }

  const demonstration = meta.origin === 'demonstration';
  const required = { success: false, error: 'DEMO_TRIAL_REQUIRED' };
  if (demonstration) {
    if (id !== meta.id || meta.status !== 'pending' || updating.has(id)) return required;
    updating.add(id);
  }

  try {
    const skillContent = await fs.readFile(path.join(draftDir, 'SKILL.md'), 'utf-8');

    let promotion;
    if (demonstration) {
      try {
        const raw = await fs.readFile(path.join(draftDir, demoFile), 'utf8');
        const draft = JSON.parse(raw) as DemoDraft;
        if (draft.hasGaps) return { success: false, error: 'DEMO_RECORDING_GAPS' };
        const receipt = JSON.parse(await fs.readFile(path.join(draftDir, 'trial.json'), 'utf8')) as
          DemoTrial & { hash: string; revision: number; trialTime: number };
        const { passed, hash, revision, trialTime } = receipt;
        // An Excel trial must pass every step and its readback of the saved copy.
        const desktop = !!draft.desktopSource;
        if (passed !== true || receipt.error || !Array.isArray(receipt.results) ||
            receipt.results.length !== draft.steps.length || receipt.results.some((r, index) =>
              r.step !== index + 1 || (r.verdict !== 'ok' && !(r.verdict === 'intercepted' && !desktop))) ||
            (desktop && !passedDesktopTrial(draft, hash, receipt)) ||
            revision !== draft.revision || hash !== sha256(raw) ||
            !Number.isFinite(trialTime) || !demoReadiness(draft).trialReady ||
            skillContent !== demoMarkdown(meta, draft)) return required;
        promotion = { raw, version: { version: 1, revision, hash, trialTime, ...(desktop ? { trial: receipt } : {}) } };
      } catch {
        return required;
      }
    }

    const skillsDir = getSkillsDir(workingDirectory);
    const targetDir = path.join(skillsDir.user.new, meta.name);
    const skillPath = path.join(targetDir, 'SKILL.md');
    const conflict = { success: false, error: SKILL_DRAFT_NAME_CONFLICT };
    const installed = await installedSkillState(targetDir, meta);
    if (installed === 'conflict') return conflict;
    if (typeof installed === 'object' && installed.backupRequired) {
      if (backup?.backupAndReplace !== installed.revision) return conflict;
    } else if (backup !== undefined) {
      return conflict;
    }

    // ADR-034 层③：没有机器元数据，也没有语义 [IF] 边界的草稿不得转正。
    // 在确认时检查，允许用户先在待确认目录补写边界再重试。
    const parsedDraft = await parseSkillMd(draftDir, 'user');
    if (!hasSkillApplicabilityBoundary(parsedDraft)) {
      logger.warn('Skill draft blocked: missing applicability boundary', { id, name: meta.name });
      return {
        success: false,
        error: '草稿缺少适用条件：请声明机器可判 frontmatter，或在正文补充 [IF 条件]。',
      };
    }

    // 2026-12-02 owner decision A1: a user-described draft relies on explicit confirmation.
    const requiresUsageEvidence = requiresSkillUsageEvidence(meta);
    if (requiresUsageEvidence) {
      // ADR-034 层④：草稿照常生成和保留，但转正必须拿到 N 个不同真实会话的正向证据。
      // DB 不可用时 fail-closed，不能把“无法核验”当成“证据足够”。
      const positiveEvidence = getDistillPositiveEvidenceCount(meta.patternKey);
      const requiredEvidence = getSkillPromotionEvidenceThreshold();
      if (positiveEvidence === null || positiveEvidence < requiredEvidence) {
        logger.info('Skill draft promotion blocked: insufficient positive usage evidence', {
          id,
          name: meta.name,
          positiveEvidence,
          requiredEvidence,
        });
        return {
          success: false,
          error: positiveEvidence === null
            ? '使用证据账本不可用，无法安全转正。'
            : `真实使用正向证据不足：当前 ${positiveEvidence} 次，至少需要 ${requiredEvidence} 次。`,
        };
      }
    }

    // fail-closed 安全闸：草稿入库前过内容扫描，命中 critical 危险命令 / 明文密钥则拒绝。
    // 反超 Hermes（其 agent-created skill 默认不扫描）；草稿留在队列，用户可查看后删除。
    const guard = scanSkillContent(skillContent);
    if (guard.verdict === 'block') {
      logger.warn('Skill draft blocked by content guard', {
        id,
        findings: guard.findings.map((f) => f.kind),
      });
      return {
        success: false,
        error: `安全扫描未通过，已拒绝入库：${guard.findings.map((f) => f.detail).join('；')}`,
      };
    }

    const acceptedAt = Date.now();
    if (requiresUsageEvidence) {
      const lifecycle = registerDistilledSkillPromotion({
        skillName: meta.name,
        patternKey: meta.patternKey,
        promotedAt: acceptedAt,
      });
      if (!lifecycle) {
        return { success: false, error: '使用证据账本写入失败，草稿未转正。' };
      }
    }

    if (promotion) {
      await fs.mkdir(skillsDir.user.new, { recursive: true });
      await fs.mkdir(targetDir);
      await fs.writeFile(path.join(targetDir, demoFile), promotion.raw, { flag: 'wx' });
      await fs.writeFile(path.join(targetDir, 'version.json'), JSON.stringify(promotion.version, null, 2), { flag: 'wx' });
    } else {
      await fs.mkdir(targetDir, { recursive: true });
    }

    let result: SkillDraftConfirmResult = { success: true, skillPath };
    if (typeof installed === 'object') {
      result = await updateInstalledSkill(skillPath, skillContent, installed);
      if (!result.success) return result;
    } else {
      try {
        await fs.writeFile(skillPath, skillContent, { flag: 'wx' });
      } catch (error) {
        if (isFileError(error, 'EEXIST')) return conflict;
        throw error;
      }
    }
    await fs.rm(draftDir, { recursive: true, force: true });
    // 记入 accepted ledger：同一 pattern 已采纳后不再跨会话重复蒸馏打扰
    await recordAcceptedKey(meta, acceptedAt, skillContent);

    logger.info('Skill draft confirmed and installed', { id, name: meta.name, skillPath });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Failed to confirm skill draft', { id, error: message });
    return { success: false, error: message };
  } finally {
    if (demonstration) updating.delete(id);
  }
}

/**
 * 用户拒绝草稿：删除草稿并记入 rejected ledger，30 天内不重复打扰。
 */
export async function rejectSkillDraft(id: string): Promise<{ success: boolean; error?: string }> {
  const draftDir = path.join(getSkillDraftsDir(), path.basename(id));
  const metaPath = path.join(draftDir, DRAFT_META_FILENAME);

  let patternKey: string;
  try {
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as SkillDraftMeta;
    patternKey = meta.patternKey;
  } catch {
    return { success: false, error: `Draft not found: ${id}` };
  }

  try {
    await fs.rm(draftDir, { recursive: true, force: true });
    if (patternKey) {
      const rejectedAt = Date.now();
      const rejected = await loadRejectedEntries(rejectedAt);
      const entries = rejected.filter((entry) => entry.patternKey !== patternKey);
      entries.push({ patternKey, rejectedAt });
      await saveRejectedEntries(entries);
    }
    logger.info('Skill draft rejected', { id, patternKey });
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { success: false, error: message };
  }
}
