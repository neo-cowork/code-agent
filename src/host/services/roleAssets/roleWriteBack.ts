// ============================================================================
// Role Write-Back — 实例结束时的记忆写回（设计 §5 步骤 3）
// ============================================================================
//
// 流程：
//   1. 模型自判断：quick model 看任务 + 执行过程 → 候选记忆（含层路由）+ 履历摘要
//   2. write gate：配额（≤3 条）+ 质量门槛（拒流水账）+ 去重（同名更新而非新建）
//   3. 落盘：按层写入（role/project 走 roleAssetService，global 走现有 Light Memory）
//   4. 履历：追加产物清单条目
//
// 质量保障（设计 §11）：
//   - 写回用 quick model，成本可忽略；失败静默降级（只记履历，不写记忆）
//   - 多实例并发写回同一角色 → 串行队列（MVP 阶段）
// ============================================================================

import { roleWakeWriteBackContext } from './roleWakeWriteBackContext';
import { truncateForOutbound } from '../../security/outboundSecretMask';
import * as fs from 'fs/promises';
import * as path from 'path';
import { quickTask } from '../../model/quickModel';
import { withTimeout } from '../infra/timeoutController';
import { createLogger } from '../infra/logger';
import { ROLE_ASSETS, ROLE_PROACTIVITY } from '../../../shared/constants';
import { ensureMemoryDir, getMemoryIndexPath } from '../../lightMemory/indexLoader';
import { reconcileManualMemoryWrite } from '../../lightMemory/manualMemoryGuard';
import { resolveJournalContext } from '../../memory/memoryJournalActor';
import { writeScopedMemoryWithGuard } from '../../memory/scopedManualGuard';
import { getHostUiLocale } from '../../config/hostUiLocale';
import {
  getClosedConflictWriteBackHistorySummary,
  getDivertedWriteBackHistorySummary,
} from '../../../shared/i18n/scopedMemoryHistory';
import {
  appendRoleHistory,
  guardText,
  isPersistentRole,
  listScopedMemories,
  type RoleMemoryEntry,
  type ScopedMemoryTarget,
} from './roleAssetService';

const logger = createLogger('RoleWriteBack');

// ----------------------------------------------------------------------------
// 类型
// ----------------------------------------------------------------------------

export type MemoryLayer = 'global' | 'role' | 'project';

export interface WriteBackInput {
  /** 角色 ID（agent 注册 id） */
  roleId: string;
  /** 工作目录（项目记忆 key）；缺省则候选项目记忆降级为角色记忆 */
  workspacePath?: string;
  /** 实例的任务 prompt */
  taskPrompt: string;
  /** 实例的最终输出 */
  finalOutput: string;
  /** The run opened or changed project memory. Its content must stay out of shared history and automatic notes. */
  usedProjectMemory?: boolean;
  /** 实例产出的产物（履历用） */
  artifacts?: Array<{ label: string; ref?: string }>;
  /** 触发此次写回的会话 ID（记入 journal 以便溯源与判定唤醒 actor） */
  sessionId?: string;
}

export interface WriteBackCandidate extends RoleMemoryEntry {
  layer: MemoryLayer;
}

export interface WriteBackResult {
  /** 是否执行了写回（非持久角色 / 判断失败时为 false） */
  executed: boolean;
  /** 实际写入的记忆条数 */
  written: number;
  /** 冲突转入同域待确认候选的条数 */
  diverted?: number;
  /** 被 write gate 拒绝的条数 */
  rejected: number;
  /** 履历是否已追加 */
  historyAppended: boolean;
}

// ----------------------------------------------------------------------------
// 串行写回队列（设计 §11：MVP 阶段串行写回，避免并发冲突）
// ----------------------------------------------------------------------------

const writeBackQueues = new Map<string, Promise<unknown>>();

function enqueueWriteBack<T>(roleId: string, job: () => Promise<T>): Promise<T> {
  const prev = writeBackQueues.get(roleId) ?? Promise.resolve();
  const next = prev.then(job, job);
  writeBackQueues.set(roleId, next.catch(() => {}));
  return next;
}

// ----------------------------------------------------------------------------
// 写回入口
// ----------------------------------------------------------------------------

/**
 * 执行一次实例写回。非持久角色直接跳过（零成本）。
 * 设计上是 fire-and-forget 调用：失败只记日志，绝不影响实例返回。
 */
export async function runRoleWriteBack(input: WriteBackInput): Promise<WriteBackResult> {
  const skipped: WriteBackResult = { executed: false, written: 0, rejected: 0, historyAppended: false };

  if (!(await isPersistentRole(input.roleId))) {
    return skipped;
  }

  const wake = roleWakeWriteBackContext.getStore();
  const fromWake = wake?.roleId === input.roleId && wake.sessionId === input.sessionId && !input.artifacts?.length;
  // The cadence runner already appends its own proposal decision to history.
  if (fromWake && wake.kind === 'firstWeekProposal') return skipped;

  return enqueueWriteBack(input.roleId, async () => {
    try {
      return await doWriteBack(input, fromWake && wake.kind === 'introduction' && isFirstWakeTaskPrompt(input.taskPrompt));
    } catch (err) {
      logger.warn('Role write-back failed (non-blocking)', { roleId: input.roleId, error: String(err) });
      return skipped;
    }
  });
}

async function doWriteBack(input: WriteBackInput, firstWakeIntro: boolean): Promise<WriteBackResult> {
  // 1. 模型自判断（quick model）
  // A note inferred from a project rule is a second copy. Correcting or deleting the rule never reaches it,
  // so the old rule returns in the next session. Explicit MemoryWrite calls still save what the user asked for.
  const judgment = input.usedProjectMemory ? null : await judgeWriteBack(input);

  // 2. write gate
  const existingRole = await listScopedMemories({ scope: 'role', roleId: input.roleId });
  const existingFilenames = new Set(existingRole.map((m) => m.filename));
  const { accepted, rejected } = applyWriteGate(judgment?.candidates ?? [], existingFilenames);

  // 3. 按层落盘
  let written = 0;
  let diverted = 0;
  let conflictPending = 0;
  let conflictClosed = 0;
  for (const candidate of accepted) {
    try {
      const outcome = await writeCandidate(candidate, input);
      if (outcome === 'written') written++;
      else if (outcome === 'diverted') diverted++;
      else if (outcome === 'conflict-pending') conflictPending++;
      else if (outcome === 'conflict-closed') conflictClosed++;
    } catch (err) {
      logger.warn('Failed to write memory candidate', { filename: candidate.filename, error: String(err) });
    }
  }

  // 4. 履历（产物清单）—— 即使没有记忆值得写，工作过就要记履历
  // 若有候选因手写保护被转入待确认（或命中已有待确认/已关闭冲突），绝不采用判断器在落盘前
  // 预写的 historySummary（它可能把未采纳的建议写成「已更新/已覆盖」并注入下一轮上下文）。
  let historyAppended = false;
  try {
    const date = new Date().toISOString().slice(0, 10);
    const hasPendingConflict = diverted > 0 || conflictPending > 0;
    const hasClosedConflict = !hasPendingConflict && conflictClosed > 0;
    const suppressJudgeSummary = hasPendingConflict || hasClosedConflict;
    // 履历摘要回落：用户原话可截断；内部合成指令（首次醒来 / 巡检醒来）绝不外显，回落固定短句
    //（2026-11-12 owner 裁决：专家列表的最近工作行不得出现首次醒来的提示词文本）。
    const summary = isFirstWakeTaskPrompt(input.taskPrompt)
      ? (suppressJudgeSummary ? ROLE_ASSETS.FIRST_WAKE_HISTORY_FALLBACK_SUMMARY : judgment?.historySummary || ROLE_ASSETS.FIRST_WAKE_HISTORY_FALLBACK_SUMMARY)
      : ROLE_ASSETS.WAKE_TASK_PROMPT_PATTERN.test(input.taskPrompt)
        ? (suppressJudgeSummary ? ROLE_ASSETS.WAKE_HISTORY_FALLBACK_SUMMARY : judgment?.historySummary || ROLE_ASSETS.WAKE_HISTORY_FALLBACK_SUMMARY)
        : hasPendingConflict
          ? getDivertedWriteBackHistorySummary(getHostUiLocale(), { hasWritten: written > 0 })
          : hasClosedConflict
            ? getClosedConflictWriteBackHistorySummary(getHostUiLocale())
            : judgment?.historySummary || truncate(input.taskPrompt.replace(/\s+/g, ' '), 60);
    // Both a successful summary and the raw prompt fallback can echo a private rule.
    const historySummary = input.usedProjectMemory
      ? (getHostUiLocale() === 'en' ? 'Handled a project memory request.' : '已处理项目记忆请求。')
      : summary;
    const primaryArtifact = input.usedProjectMemory ? undefined : input.artifacts?.[0];
    await appendRoleHistory(input.roleId, {
      ...(firstWakeIntro ? { firstWakeIntro: true } : {}),
      date,
      artifactLabel: primaryArtifact?.label || historySummary,
      artifactRef: primaryArtifact?.ref || '-',
      summary: historySummary,
    });
    historyAppended = true;
  } catch (err) {
    logger.warn('Failed to append role history', { roleId: input.roleId, error: String(err) });
  }

  logger.info('Role write-back completed', {
    roleId: input.roleId,
    written,
    diverted,
    rejected: rejected.length,
    historyAppended,
  });

  return { executed: true, written, ...(diverted > 0 ? { diverted } : {}), rejected: rejected.length, historyAppended };
}

// ----------------------------------------------------------------------------
// 1. 模型自判断（quick model，设计 §3.2 路由规则）
// ----------------------------------------------------------------------------

interface WriteBackJudgment {
  candidates: WriteBackCandidate[];
  historySummary: string;
}

function buildJudgePrompt(input: WriteBackInput, existingIndex: string): string {
  const transcript = [
    `任务：${truncateForPrompt(input.taskPrompt, 2000)}`,
    `最终输出：${truncateForPrompt(input.finalOutput, ROLE_ASSETS.WRITE_BACK_TRANSCRIPT_MAX_CHARS)}`,
  ].join('\n\n');

  return `你是角色记忆写回判断器。持久化角色"${input.roleId}"刚完成一次任务，请判断有哪些"下次还有用"的知识值得写入它的长期记忆。

只返回一个 JSON 对象，不要任何额外文字、不要 markdown 代码块：
{
  "memories": [
    {
      "layer": "role" 或 "project" 或 "global",
      "filename": "kebab-case-slug.md",
      "name": "记忆名",
      "description": "一句话描述，用于索引检索",
      "content": "记忆正文（markdown）"
    }
  ],
  "historySummary": "本次工作产出的一句话总结（不超过60字）"
}

判断规则：
- 最多 ${ROLE_ASSETS.WRITE_BACK_MAX_ENTRIES} 条，没有值得记的就返回空数组 []。宁缺毋滥。
- 拒绝流水账："完成了某任务"不是记忆（履历会单独记录）。只收下次执行同类任务还有用的知识：业务口径、用户偏好、踩过的坑、有效的方法。
- layer 路由：
  - 这个角色的专业积累，换个项目还有用 → "role"
  - 只在当前项目/工作目录有意义 → "project"
  - 和角色无关、和项目无关的用户级事实 → "global"
  - 不确定时选更窄的层（project 优先于 role，role 优先于 global）
- 该角色已有的 role 层记忆索引如下，相关的内容用相同 filename 且保持 layer 为 "role" 更新（合并新旧信息），不要新建重复条目：
${existingIndex || '（暂无）'}

${transcript}`;
}

async function judgeWriteBack(input: WriteBackInput): Promise<WriteBackJudgment | null> {
  const existingRole = await listScopedMemories({ scope: 'role', roleId: input.roleId });
  const existingIndex = existingRole.map((m) => `- [${m.filename}] ${m.description}`).join('\n');
  const controller = new AbortController();

  try {
    const result = await withTimeout(
      quickTask(
        buildJudgePrompt(input, existingIndex),
        ROLE_ASSETS.WRITE_BACK_MAX_TOKENS,
        controller.signal,
        { lane: 'background' },
      ),
      ROLE_ASSETS.WRITE_BACK_TIMEOUT_MS,
      'Role write-back judgment timed out',
    );
    if (!result.success || !result.content) {
      logger.warn('Quick model unavailable for write-back judgment', { error: result.error });
      return null;
    }
    return parseJudgment(result.content);
  } catch (err) {
    logger.warn('Write-back judgment failed', { error: String(err) });
    return null;
  } finally {
    // withTimeout 只结束调用方等待；必须主动 abort 才能把 limiter 排队项移除，
    // 或中止在途 fetch 并由 quickTask 的 finally 释放 provider 槽。
    controller.abort();
  }
}

function parseJudgment(raw: string): WriteBackJudgment | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const obj = parsed as Record<string, unknown>;
  const candidates: WriteBackCandidate[] = [];

  if (Array.isArray(obj.memories)) {
    for (const item of obj.memories) {
      if (typeof item !== 'object' || item === null) continue;
      const m = item as Record<string, unknown>;
      const layer = m.layer === 'global' || m.layer === 'project' ? m.layer : 'role';
      const filename = typeof m.filename === 'string' ? m.filename.trim() : '';
      const name = typeof m.name === 'string' ? m.name.trim() : '';
      const description = typeof m.description === 'string' ? m.description.trim() : '';
      const content = typeof m.content === 'string' ? m.content.trim() : '';
      if (!filename || !name || !description || !content) continue;
      candidates.push({
        layer,
        filename: filename.endsWith('.md') ? filename : `${filename}.md`,
        name,
        description,
        content,
      });
    }
  }

  return {
    candidates,
    historySummary: typeof obj.historySummary === 'string' ? obj.historySummary.trim() : '',
  };
}

// ----------------------------------------------------------------------------
// 2. Write Gate（设计 §5.1：去重 + 质量门槛 + 配额）
// ----------------------------------------------------------------------------

/** 流水账模式：纯"做了什么"的描述，没有可复用的知识 */
const LOG_LIKE_PATTERNS = [
  /^(成功|已经?)?(完成|执行|处理)了?.{0,20}(任务|工作|请求)/,
  /^(本次|这次)(任务|工作|会话)/,
];

export function applyWriteGate(
  candidates: WriteBackCandidate[],
  existingFilenames: Set<string>,
): { accepted: WriteBackCandidate[]; rejected: WriteBackCandidate[] } {
  const accepted: WriteBackCandidate[] = [];
  const rejected: WriteBackCandidate[] = [];
  const seenInBatch = new Set<string>();

  for (const candidate of candidates) {
    // 配额闸（设计 §5.1 #3）
    if (accepted.length >= ROLE_ASSETS.WRITE_BACK_MAX_ENTRIES) {
      rejected.push(candidate);
      continue;
    }
    // 质量闸（设计 §5.1 #2）：拒流水账、拒超长、拒过短
    const isLogLike = LOG_LIKE_PATTERNS.some((p) => p.test(candidate.content)) &&
      candidate.content.length < 100;
    if (isLogLike || candidate.content.length < 10) {
      rejected.push(candidate);
      continue;
    }
    if (candidate.content.length > ROLE_ASSETS.WRITE_BACK_CONTENT_MAX_CHARS) {
      candidate.content = candidate.content.slice(0, ROLE_ASSETS.WRITE_BACK_CONTENT_MAX_CHARS) + '\n\n<!-- truncated by write gate -->';
    }
    // 批内去重闸（设计 §5.1 #1）：同名只取第一条；与现有记忆同名 = 更新（放行）
    if (seenInBatch.has(candidate.filename)) {
      rejected.push(candidate);
      continue;
    }
    seenInBatch.add(candidate.filename);
    accepted.push(candidate);
  }

  // existingFilenames 用于观测日志（同名 = 更新而非新建）
  const updates = accepted.filter((c) => existingFilenames.has(c.filename)).length;
  if (updates > 0) {
    logger.info('Write gate: candidates updating existing memories', { updates });
  }

  return { accepted, rejected };
}

// ----------------------------------------------------------------------------
// 3. 按层落盘
// ----------------------------------------------------------------------------

async function writeCandidate(
  candidate: WriteBackCandidate,
  input: WriteBackInput,
): Promise<'written' | 'diverted' | 'conflict-pending' | 'conflict-closed' | 'skipped'> {
  const entry: RoleMemoryEntry = {
    filename: candidate.filename,
    name: candidate.name,
    description: candidate.description,
    content: candidate.content,
  };

  if (candidate.layer === 'project' || candidate.layer === 'role') {
    const target: ScopedMemoryTarget = candidate.layer === 'project' && input.workspacePath
      ? { scope: 'project', workspacePath: input.workspacePath }
      // 没有 workspace 时降级到角色层（路由规则：不确定降级到更窄的层不可行时取相邻层）
      : { scope: 'role', roleId: input.roleId };
    const fallbackActor = isFirstWakeTaskPrompt(input.taskPrompt) || isSyntheticWakeTask(input.taskPrompt)
      ? 'role_wake'
      : 'auto_review';
    const result = await writeScopedMemoryWithGuard({
      target,
      entry,
      journal: resolveJournalContext(input.sessionId, fallbackActor),
    });
    if (result.outcome === 'written') return 'written';
    if (result.outcome === 'diverted-to-candidate') return 'diverted';
    if (result.outcome === 'skipped-known') return 'conflict-pending';
    if (result.outcome === 'skipped-closed') return 'conflict-closed';
    return 'skipped';
  }

  // global 层：写入现有 Light Memory（~/.code-agent/memory/ + INDEX.md）
  return (await writeGlobalMemory(entry)) ? 'written' : 'skipped';
}

/** 全局层写入：复用 Light Memory 的文件格式和 INDEX.md 维护逻辑 */
async function writeGlobalMemory(entry: RoleMemoryEntry): Promise<boolean> {
  const memDir = await ensureMemoryDir();
  const filename = path.basename(entry.filename);
  const safeName = guardText(entry.name, 1_000);
  const safeDescription = guardText(entry.description, 2_000);
  const safeContent = guardText(entry.content, 50_000);
  const outcome = await reconcileManualMemoryWrite({
    filename,
    name: safeName,
    description: safeDescription,
    content: safeContent,
    type: 'reference',
    source: 'role-writeback',
  });
  if (outcome !== 'proceed') return false;
  const fileContent = `---
name: ${safeName}
description: ${safeDescription}
type: reference
source: role-writeback
---

${safeContent}
`;
  await fs.writeFile(path.join(memDir, filename), fileContent, 'utf-8');

  // INDEX.md 维护（与 memoryWrite.ts updateIndex 同一格式）
  const indexPath = getMemoryIndexPath();
  let lines: string[];
  try {
    lines = (await fs.readFile(indexPath, 'utf-8')).split('\n');
  } catch {
    lines = ['# Memory Index', ''];
  }
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const entryPattern = new RegExp(`^- \\[${escaped}\\]`);
  lines = lines.filter((line) => !entryPattern.test(line));
  lines.push(`- [${filename}](${filename}) — ${safeDescription}`);
  await fs.writeFile(indexPath, lines.join('\n'), 'utf-8');
  return true;
}

// ----------------------------------------------------------------------------
// helpers
// ----------------------------------------------------------------------------

function truncateForPrompt(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? truncateForOutbound(trimmed, max).trim() + '...' : trimmed;
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? trimmed.slice(0, max).trim() + '...' : trimmed;
}

/** 判断一段文本是否首次醒来的内部合成指令。includes 而非 startsWith：会话脚手架可能包裹前缀。 */
function isFirstWakeTaskPrompt(text: string): boolean {
  return text.includes(ROLE_ASSETS.FIRST_WAKE_PROMPT_HEAD);
}

/**
 * 判断一段文本是否巡检醒来（cadence / event）的内部合成指令或触发标签。
 * 与 roleProactivity.buildWakePrompt 及 WAKE_SESSION_TITLE_PREFIX 共享唯一真源，
 * 供写回层去重和 roles IPC 履历清洗共同调用。
 */
export function isSyntheticWakeTask(text: string): boolean {
  const trimmed = text.trim();
  if (
    trimmed.includes(ROLE_ASSETS.WAKE_PROMPT_HEAD_CADENCE)
    || trimmed.includes(ROLE_ASSETS.WAKE_PROMPT_HEAD_EVENT)
  ) {
    return true;
  }
  if (!trimmed.startsWith(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX)) {
    return false;
  }
  const rest = trimmed.slice(ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX.length);
  return /^[（(](?:cadence|event)\b/.test(rest);
}
