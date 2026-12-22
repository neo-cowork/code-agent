import { homedir } from 'node:os';

import type { ModelConfig } from '../../../shared/contract';
import type { DatabaseService } from '../core/databaseService';
import { shouldKeepLocalTitleOverCloud } from '../../../shared/sessionTitlePlaceholder';
import { guardSensitiveText } from '../../security/sensitiveDataGuard';
import { isBackgroundWakeMessage } from '../../agent/runtime/backgroundWakeMessage';
import {
  DELEGATED_TASK_PLAN_TAG,
  delegatedPlanText,
  isDelegatedTaskPrompt,
} from '../commandCenter/delegationGuidance';

const TELEMETRY_PROMPT_CORRELATION_WINDOW_MS = 60_000;
const DELEGATED_PREFIX_MATCH_MIN_CHARS = 80;

const INTERNAL_TELEMETRY_PROMPT_MARKER_RE = /<(?:drafted_task_plan|original_user_request\b|background_task_hidden_wake|failed-run-continuation-context)>/i;
const REDACTION_TOKEN_RE = /\[[^\]]*(?:hidden|redacted)[^\]]*\]/gi;
const POSIX_USER_HOME_PREFIX_RE = /\/(?:Users|home)\/[^/\s"'`<>]+\//g;
const WINDOWS_USER_HOME_PREFIX_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>]+\\/g;

function isInternalNonUserTelemetryPrompt(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return true;
  if (isBackgroundWakeMessage({ content: trimmed })) return true;
  if (isDelegatedTaskPrompt(trimmed)) return true;
  if (trimmed.includes(DELEGATED_TASK_PLAN_TAG)) return true;
  return INTERNAL_TELEMETRY_PROMPT_MARKER_RE.test(trimmed);
}

function isSameTurnByTimestamp(
  messageTimestamp: number | string | undefined,
  telemetryStartTime: number | string,
  windowMs: number = TELEMETRY_PROMPT_CORRELATION_WINDOW_MS,
): boolean {
  const messageTime = Number(messageTimestamp);
  const telemetryTime = Number(telemetryStartTime);
  return Number.isFinite(messageTime)
    && Number.isFinite(telemetryTime)
    && messageTime <= telemetryTime
    && telemetryTime - messageTime <= windowMs;
}

/**
 * 仅在 telemetry 副本含脱敏占位符且未脱敏字面片段按顺序覆盖原消息时视为同一条消息的脱敏副本，
 * 禁止仅凭时间窗口无视正文差异吞掉真实用户消息。
 */
function matchesRedactedPromptSkeleton(existingNormalized: string, telemetryNormalized: string): boolean {
  if (!REDACTION_TOKEN_RE.test(telemetryNormalized)) return false;
  REDACTION_TOKEN_RE.lastIndex = 0;
  const literalParts = telemetryNormalized.split(REDACTION_TOKEN_RE).filter((part) => part.length > 0);
  if (literalParts.length === 0) return false;
  const literalChars = literalParts.reduce((sum, part) => sum + part.length, 0);
  if (literalChars < Math.max(8, Math.floor(telemetryNormalized.length * 0.4))) return false;
  let cursor = 0;
  for (const part of literalParts) {
    const found = existingNormalized.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return true;
}

function buildDelegatedPromptIndex(prompts: readonly string[] | undefined): {
  exactKeys: Set<string>;
  truncatedPrefixes: string[];
} {
  const exactKeys = new Set<string>();
  const truncatedPrefixes: string[] = [];
  if (!prompts?.length) return { exactKeys, truncatedPrefixes };

  const addCandidate = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const normalized = normalizePromptForBackfill(trimmed);
    if (normalized) exactKeys.add(normalized);
    const guarded = normalizePromptForBackfill(
      guardSensitiveText(trimmed, { surface: 'telemetry', mode: 'diagnostic' }),
    );
    if (guarded) exactKeys.add(guarded);
  };

  for (const prompt of prompts) {
    const trimmed = prompt.trim();
    if (!trimmed) continue;
    if (trimmed.endsWith('...[truncated]') || trimmed.endsWith('…')) {
      const stripped = trimmed.replace(/(?:\.\.\.\[truncated\]|…)+$/, '').trim();
      const normalizedPrefix = normalizePromptForBackfill(delegatedPlanText(stripped));
      if (normalizedPrefix.length >= DELEGATED_PREFIX_MATCH_MIN_CHARS) {
        truncatedPrefixes.push(normalizedPrefix);
      }
      continue;
    }
    addCandidate(trimmed);
    const plan = delegatedPlanText(trimmed);
    if (plan !== trimmed) addCandidate(plan);
  }
  return { exactKeys, truncatedPrefixes };
}

export interface FindMissingTelemetryPromptOptions {
  /** 同会话内通过 delegate_task / spawn_task / steer_task 派发过的内部指令正文（用于 R3 turn_source IS NULL 遗留库去重）。 */
  delegatedPrompts?: readonly string[];
  /** 已通过关联表明确识别为非用户/后台 run 产出的 turn_id 集合。 */
  nonUserTurnIds?: ReadonlySet<string>;
}

export function findMissingTelemetryPromptRows<
  T extends { id?: string; user_prompt: string; start_time: number | string; turn_source?: string | null },
>(
  telemetryRows: T[],
  existingRows: Array<{ content: string; timestamp?: number | string; isMeta?: boolean }>,
  options?: FindMissingTelemetryPromptOptions,
): T[] {
  const unmatchedExistingRows = existingRows.map((row) => ({
    ...row,
    normalizedContent: normalizePromptForBackfill(row.content),
    guardedNormalizedContent: normalizePromptForBackfill(
      guardSensitiveText(row.content, { surface: 'telemetry', mode: 'diagnostic' }),
    ),
  }));
  const delegatedIndex = buildDelegatedPromptIndex(options?.delegatedPrompts);
  // Prompts already paired to a persisted user message. A later telemetry row
  // with the same normalized text is a resumed attempt, not a missing message.
  const matchedPromptKeys = new Set<string>();

  return telemetryRows.filter((row) => {
    const turnSource = typeof row.turn_source === 'string' ? row.turn_source.trim() : '';
    if (turnSource && turnSource !== 'user') return false;
    if (row.id && options?.nonUserTurnIds?.has(row.id)) return false;
    if (isInternalNonUserTelemetryPrompt(row.user_prompt)) return false;

    const key = normalizePromptForBackfill(row.user_prompt);
    if (!turnSource) {
      if (delegatedIndex.exactKeys.has(key)) return false;
      if (delegatedIndex.truncatedPrefixes.some((prefix) => key.startsWith(prefix))) return false;
    }

    const exactMatchIndex = unmatchedExistingRows.findIndex(
      (existing) => existing.normalizedContent === key || existing.guardedNormalizedContent === key,
    );
    if (exactMatchIndex >= 0) {
      unmatchedExistingRows.splice(exactMatchIndex, 1);
      matchedPromptKeys.add(key);
      return false;
    }

    if (matchedPromptKeys.has(key)) {
      return false;
    }

    // 脱敏规则跨版本微调兜底：仅在 60s 同轮窗且未脱敏字面骨架一致时配对，绝不盲按时间吞消息。
    const redactedMatchIndex = unmatchedExistingRows.findIndex(
      (existing) =>
        isSameTurnByTimestamp(existing.timestamp, row.start_time, TELEMETRY_PROMPT_CORRELATION_WINDOW_MS)
        && matchesRedactedPromptSkeleton(existing.normalizedContent, key),
    );
    if (redactedMatchIndex >= 0) {
      unmatchedExistingRows.splice(redactedMatchIndex, 1);
      matchedPromptKeys.add(key);
      return false;
    }
    return true;
  });
}

// SessionRepository 持久化只存 provider+model（apiKey 不入库）；剥离后让
// SessionManager 返回的内存 session 与 DB 读回（fromRow）语义一致。
export function sanitizeModelConfigForSession(config: ModelConfig): ModelConfig {
  const { apiKey: _omitted, ...rest } = config;
  void _omitted;
  return rest;
}

// 仅本模块内部使用：对外只暴露 findMissingTelemetryPromptRows（导出它会被 knip 死导出棘轮判红）
function normalizePromptForBackfill(content: string): string {
  const currentHome = homedir().replace(/[\\/]+$/, '');
  const escapedHome = currentHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return content
    .replace(/\r\n/g, '\n')
    .trim()
    // 统一将本机主目录与跨环境/隔离 HOME 下的 /Users/<name>/、/home/<name>/ 折叠为 ~/，
    // 防止隔离 HOME 下 telemetry 脱敏后的 ~/ 与原消息绝对路径失配而把内部指令回灌成用户气泡。
    .replace(new RegExp(`${escapedHome}/`, 'g'), '~/')
    .replace(POSIX_USER_HOME_PREFIX_RE, '~/')
    .replace(WINDOWS_USER_HOME_PREFIX_RE, '~/')
    .replace(/\bhttps?:\/\/[^\s<>"'`]+/giu, (rawUrl) => {
      // 两侧统一走 WHATWG URL canonicalization；解析失败则保持原文。
      try {
        return new URL(rawUrl).toString();
      } catch {
        return rawUrl;
      }
    });
}

// ============================================================================
// 云端 sessions 行标题回灌取值（FB-1089 / N-FIX-SESSION-TITLE-REVERTS-TO-RAW-MESSAGE）
// 云端行的 title 只在新会话时由 web 首轮写入过自动档（syncSupabaseSessionRow 只在
// isNewSession 写 title，此后每轮只顶 updated_at），本地智能标题/用户命名一旦定档，
// 回灌时不能被时间戳更新的自动档顶回。判定细节在 shared 的
// shouldKeepLocalTitleOverCloud；这里只负责从本地库取参（现标题 + 首条用户消息）。
// ============================================================================

/** 首条用户消息在消息表头部的扫描窗口；用户消息总在会话头部，超窗视为无源文本。 */
const TITLE_SOURCE_SCAN_MESSAGES = 12;

function firstVisibleUserMessage(db: DatabaseService, sessionId: string): string {
  const first = db
    .getMessages(sessionId, TITLE_SOURCE_SCAN_MESSAGES)
    .find((message) => message.role === 'user' && !message.isMeta && message.content.trim().length > 0);
  return first?.content ?? '';
}

/**
 * 云端会话行回灌本地时 title 列的取值：本地已定档且云端是自动临时档时保留本地
 * 标题，其余（本地无行、本地未定档、云端是真改名）照旧用云端值。
 * 查询不按 owner 过滤——create 分支按 owner 过滤查不到的行（user_id NULL/异主）
 * 同样可能有已定档标题。
 */
export function resolveCloudSessionTitle(db: DatabaseService, sessionId: string, cloudTitle: string): string {
  const local = db.getSession(sessionId, { includeDeleted: true });
  if (!local) return cloudTitle;
  return shouldKeepLocalTitleOverCloud(local.title, cloudTitle, firstVisibleUserMessage(db, sessionId))
    ? local.title
    : cloudTitle;
}
