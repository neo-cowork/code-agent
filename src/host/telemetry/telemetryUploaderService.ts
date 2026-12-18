// ============================================================================
// Telemetry Uploader - 把本地会话遥测回传到开发者中央台（Supabase）
// ============================================================================
//
// 设计见 内部文档。
// 复用 syncService 模式：客户端以登录用户身份直连 supabase-js 写自己的行，RLS 管控
// （用户只能写自己、只有 admin 能读）。上传 auth-gated：未登录不传。
//
// 隐私红线：默认只传 metadata（模型/延迟/token/报错码/工具名）。
//   - turn 的 payload 不含 prompt/completion/工具入参或返回内容；报错串经 scrubString 脱敏。
//   - 完整 prompt/completion 仅在用户 👎/报障时随 feedback 上传（P1d，另行实现）。
//
// ============================================================================

import os from 'os';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase, isSupabaseInitialized } from '../services/infra';
import { getAuthService } from '../services/auth';
import { getSecureStorage } from '../services/core';
import { createLogger } from '../services/infra/logger';
import { Disposable, getServiceRegistry } from '../services/serviceRegistry';
import { app } from '../platform';
import { getTelemetryStorage } from './telemetryStorage';
import { scrubString } from '../../shared/observability/scrubEvent';
import { buildTelemetryTurnUploadRow } from './telemetryUploadRow';
import { TELEMETRY_UPLOAD_RESILIENCE } from '../../shared/constants';
import type { TelemetryDiagnosticBundleRecord, TelemetryFeedback, TelemetryRendererBundleAttempt, TelemetrySession, TelemetryTurn, TelemetryTurnScoreRecord } from '../../shared/contract/telemetry';
import {
  getUnsyncedTurnScores,
  markTurnScoresSynced,
  redactPostLaunchReason,
} from '../testing/postlaunch/postLaunchScoreStore';
import { getDatabase } from '../services/core/databaseService';

const logger = createLogger('TelemetryUploader');

const BATCH_SIZE = 200;
const MAX_UPLOAD_ERROR_LENGTH = 500;

/**
 * Postgres/PostgREST 错误码中「重试到天荒地老也不会自愈」的一类：策略/权限类拒绝。
 * 42501 = insufficient_privilege（含 RLS WITH CHECK 拒绝）——需要服务端策略/schema 修好，
 * 不是客户端换个时机重试就能过。命中后立即熔断（阈值降到 1），不必等 N 次积累。
 */
const NON_RETRYABLE_POSTGREST_CODES = new Set(['42501']);

/**
 * PGRST204 降级白名单：云端 schema 允许滞后于 app 的可选 turn 列。错误点名这些列时，
 * 上传器把该列从本轮所有 turn 行里剔掉重试一次并在此后跳过（进程级），别让整批
 * turn 陪着失败；其余列的 PGRST204 是 row↔schema 的实质漂移，维持原失败路径。
 * 加列时云端迁移（supabase/migrations）必须同步补上，这里只兜发布窗口期。
 */
const DROPPABLE_TURN_COLUMNS_ON_PGRST204 = new Set(['turn_source']);

/** PostgREST schema cache 缺列错误的列名提取：Could not find the '<col>' column of 'telemetry_turns' in the schema cache */
const MISSING_TURN_COLUMN_MESSAGE = /Could not find the '([a-z_]+)' column of 'telemetry_turns' in the schema cache/u;

function getPostgrestErrorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

/** Postgres query_canceled. Statement timeout arrives as this code plus a timeout message. */
const STATEMENT_TIMEOUT_CODE = '57014';

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    return typeof message === 'string' ? message : '';
  }
  return '';
}

function isStatementTimeout(error: unknown): boolean {
  if (getPostgrestErrorCode(error) === STATEMENT_TIMEOUT_CODE) return true;
  return /statement timeout|canceling statement due to statement timeout/iu.test(errorText(error));
}

function jsonUtf8Bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function stripNulChars(value: string): string {
  return value.includes('\u0000') ? value.split('\u0000').join('') : value;
}

/**
 * Postgres JSONB rejects `\u0000` (SQLSTATE 22P05). Strip NUL code points from
 * every string value and object key while leaving all other structure/values intact.
 */
function stripNulFromJsonValue(value: unknown): unknown {
  if (typeof value === 'string') return stripNulChars(value);
  if (Array.isArray(value)) return value.map((item) => stripNulFromJsonValue(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [
        stripNulChars(key),
        stripNulFromJsonValue(child),
      ]),
    );
  }
  return value;
}

/**
 * Pack rows into sub-batches that stay within both budgets.
 * A single row larger than maxBytes is its own batch so it is not skipped forever.
 */
function partitionByByteAndRowBudget<T>(rows: readonly T[], maxBytes: number, maxRows: number): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let currentBytes = 2;
  for (const row of rows) {
    const rowBytes = jsonUtf8Bytes(row) + (current.length > 0 ? 1 : 0);
    const overBudget = current.length > 0
      && (current.length >= maxRows || currentBytes + rowBytes > maxBytes);
    if (overBudget) {
      batches.push(current);
      current = [row];
      currentBytes = 2 + jsonUtf8Bytes(row);
      continue;
    }
    current.push(row);
    currentBytes += rowBytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

interface VerifiedSessionIdentity {
  accessToken: string;
  userId: string;
}

/** supabase.auth.getSession() shape. error: null is success; a missing token is not a verified JWT. */
function readVerifiedSessionIdentity(raw: unknown): VerifiedSessionIdentity | null {
  if (!raw || typeof raw !== 'object') return null;
  if ('error' in raw && (raw as { error?: unknown }).error) return null;
  const data = (raw as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const session = (data as { session?: unknown }).session;
  if (!session || typeof session !== 'object') return null;
  const accessToken = (session as { access_token?: unknown }).access_token;
  const user = (session as { user?: unknown }).user;
  const userId = user && typeof user === 'object' ? (user as { id?: unknown }).id : undefined;
  if (typeof accessToken !== 'string' || accessToken.length === 0) return null;
  if (typeof userId !== 'string' || userId.length === 0) return null;
  return { accessToken, userId };
}

export interface TelemetryUploadHealth {
  lastUploadAt: number | null;
  lastUploadError: string | null;
  lastUploadErrorAt: number | null;
  uploadFailureCount: number;
}

function summarizeUploadError(scope: string, error: unknown): string {
  let detail: string;
  if (error instanceof Error) {
    detail = error.message;
  } else if (typeof error === 'string') {
    detail = error;
  } else {
    try {
      detail = JSON.stringify(error);
    } catch {
      detail = String(error);
    }
  }
  return `${scope}: ${scrubString(detail || 'unknown upload error', { homeDir: os.homedir() })}`
    .slice(0, MAX_UPLOAD_ERROR_LENGTH);
}

function getAppVersion(): string | null {
  try {
    const fn = (app as { getVersion?: () => string }).getVersion;
    return typeof fn === 'function' ? fn.call(app) : null;
  } catch {
    return null;
  }
}

export class TelemetryUploaderService implements Disposable {
  private deviceId: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private uploadEpoch = 0; // startAutoUpload() 每次递增，防止 stop 后又 start 时旧调度链复活
  private uploading = false;
  private enabled = true; // 运行时开关（privacy.cloudUpload）
  // 登录态曾经要求自动上传。关开关会停掉调度；重新打开时只有这个标记为真才恢复。
  private autoUploadWanted = false;
  // auth-gated skip 只在原因和异常原文都没变时记一次，避免每 5min 刷同一条。
  private authSkipKey: string | null = null;
  private uploadHealth: TelemetryUploadHealth = {
    lastUploadAt: null,
    lastUploadError: null,
    lastUploadErrorAt: null,
    uploadFailureCount: 0,
  };

  // T5(2026-08-07) 指数退避 + 熔断状态：见 TELEMETRY_UPLOAD_RESILIENCE 注释
  private currentIntervalMs: number = TELEMETRY_UPLOAD_RESILIENCE.BASE_INTERVAL_MS;
  private lastFailureSignature: string | null = null;
  private consecutiveSameFailureCount = 0;
  private circuitBreakerTrippedSignature: string | null = null;
  // 当前这轮 upload() 是否失败过、失败签名是什么——upload() 开头重置，finally 里结算
  private roundFailureSignature: string | null = null;
  private roundFailureIsNonRetryable = false;

  // PGRST204 降级账本：本进程已确认云端缺列、从上传行里剔掉的 turn 列。
  // 后续批次/轮次从建行起就不带这些列，避免每批先撞一次错再补删；进程重启即清零，
  // 云端迁移落地后重启 app 就恢复全量上传。
  private droppedTurnColumns = new Set<string>();

  constructor() {
    this.deviceId = getSecureStorage().getDeviceId();
  }

  setEnabled(value: boolean): void {
    this.enabled = value;
    if (!value) {
      this.stopAutoUpload();
      return;
    }
    if (this.autoUploadWanted) this.startAutoUpload();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 登录起、登出停。cloudUpload 关闭时不启动；之后 setEnabled(true) 会在仍登录时恢复。
   * webServer 的登录回调走这里，测试不用把整台 server 拉起来。
   */
  syncAutoUpload(user: unknown): void {
    // 启动后台校验超时后 sessionTrustState 会停在 cached，且不一定再发登录回调，
    // 但本地 access token 可能还没过期。定时器照常起，真正写不写由 upload() 看 getSession。
    // 没有 token 就跳过，不会用缓存 user id 发 anon 请求去撞 42501。
    this.autoUploadWanted = user != null;
    if (this.autoUploadWanted && this.enabled) this.startAutoUpload();
    else this.stopAutoUpload();
  }

  getUploadHealth(): TelemetryUploadHealth {
    return { ...this.uploadHealth };
  }

  private recordUploadFailure(
    scope: string,
    error: unknown,
    options: { batchSize: number; batchBytes?: number; rowId?: string },
  ): void {
    const code = getPostgrestErrorCode(error);
    const signature = `${scope}:${code ?? 'unknown'}`;
    this.roundFailureSignature = signature;
    this.roundFailureIsNonRetryable = code !== null && NON_RETRYABLE_POSTGREST_CODES.has(code);

    this.uploadHealth.lastUploadError = summarizeUploadError(scope, error);
    this.uploadHealth.lastUploadErrorAt = Date.now();
    this.uploadHealth.uploadFailureCount += 1;

    const details = {
      table: scope,
      code,
      batchSize: options.batchSize,
      ...(options.batchBytes !== undefined ? { batchBytes: options.batchBytes } : {}),
      ...(options.rowId !== undefined ? { rowId: options.rowId } : {}),
      error,
    };
    // 熔断已对这个签名生效：不再逐条打 ERROR 刷屏，健康状态仍照常记录。
    if (this.circuitBreakerTrippedSignature === signature) {
      logger.debug(`Telemetry upload still failing (circuit breaker active): ${signature}`, details);
    } else {
      logger.error(`Failed to push ${scope}`, details);
    }
  }

  /** 原因和异常原文都没变就不再打。no_user 与 unverified_or_missing_jwt 要能从日志直接分开。 */
  private noteAuthSkip(reason: 'no_user' | 'unverified_or_missing_jwt', error?: unknown): void {
    const detail = error instanceof Error ? error.message : (error === undefined ? '' : String(error));
    const key = `${reason}\0${detail}`;
    if (this.authSkipKey === key) return;
    this.authSkipKey = key;
    logger.warn(`Telemetry upload skipped: ${reason}`, {
      reason,
      ...(error !== undefined ? { error } : {}),
    });
  }

  /**
   * getSession 存在时必须有 access_token，且 session.user.id 与缓存用户一致，否则不传。
   * 信任态仍是 cached 也不提前拒绝：后台校验超时后标志会停在 cached，token 可能还在。
   * 没有 getSession 的旧测试桩，只在没有显式 hasVerifiedSession() === false 时沿用缓存 id。
   * getSession 抛错时把异常原样带回，调用方写进跳过日志。
   */
  private async readVerifiedSessionUserId(
    cachedUserId: string,
  ): Promise<{ userId: string | null; error?: unknown }> {
    const client = getSupabase() as { auth?: { getSession?: () => Promise<unknown> } };
    const authApi = client.auth;
    if (!authApi || typeof authApi.getSession !== 'function') {
      // 旧测试桩没有 getSession。缓存态（hasVerifiedSession() === false）不能退回缓存 id，
      // 那正是 anon 请求撞 42501 的路径。方法缺失且没有显式拒绝时，才沿用缓存 id。
      if (getAuthService().hasVerifiedSession?.() === false) return { userId: null };
      return { userId: cachedUserId };
    }
    let raw: unknown;
    try {
      raw = await authApi.getSession();
    } catch (error) {
      return { userId: null, error };
    }
    const sessionUserId = readVerifiedSessionIdentity(raw)?.userId;
    if (sessionUserId !== cachedUserId) return { userId: null };
    return { userId: sessionUserId };
  }

  /**
   * 每轮 upload() 收尾时结算退避/熔断状态：
   * - 本轮无失败 → 重置回基础间隔
   * - 本轮失败且与上轮同因 → 计数 +1，间隔按 BACKOFF_FACTOR 指数增长（封顶 MAX_INTERVAL_MS）
   * - 42501 这类不可重试错误一次就熔断（阈值 1），其余错误容忍 CIRCUIT_BREAKER_THRESHOLD 次抖动
   * 熔断只降频 + 降噪，不永久停用：服务端一旦修好，同进程会在下一次（更长的）间隔后自愈。
   */
  private updateResilienceState(): void {
    const { BASE_INTERVAL_MS, BACKOFF_FACTOR, MAX_INTERVAL_MS, CIRCUIT_BREAKER_THRESHOLD } = TELEMETRY_UPLOAD_RESILIENCE;

    if (!this.roundFailureSignature) {
      if (this.consecutiveSameFailureCount > 0) {
        logger.info('Telemetry upload recovered, backoff reset', {
          previousFailureCount: this.consecutiveSameFailureCount,
          previousSignature: this.lastFailureSignature,
        });
      }
      this.currentIntervalMs = BASE_INTERVAL_MS;
      this.consecutiveSameFailureCount = 0;
      this.lastFailureSignature = null;
      this.circuitBreakerTrippedSignature = null;
      return;
    }

    const signature = this.roundFailureSignature;
    if (signature === this.lastFailureSignature) {
      this.consecutiveSameFailureCount += 1;
    } else {
      this.lastFailureSignature = signature;
      this.consecutiveSameFailureCount = 1;
      this.circuitBreakerTrippedSignature = null;
    }

    this.currentIntervalMs = Math.min(
      MAX_INTERVAL_MS,
      BASE_INTERVAL_MS * BACKOFF_FACTOR ** Math.max(0, this.consecutiveSameFailureCount - 1),
    );

    const threshold = this.roundFailureIsNonRetryable ? 1 : CIRCUIT_BREAKER_THRESHOLD;
    if (this.consecutiveSameFailureCount >= threshold && this.circuitBreakerTrippedSignature !== signature) {
      this.circuitBreakerTrippedSignature = signature;
      logger.warn(
        `Telemetry upload circuit breaker tripped: ${this.consecutiveSameFailureCount} 次连续同因失败（${signature}），` +
        `已降频至每 ${Math.round(this.currentIntervalMs / 1000)}s 重试一次，同因失败不再逐条打印错误日志，直到恢复或换因。`,
      );
    }
  }

  startAutoUpload(intervalMs: number = TELEMETRY_UPLOAD_RESILIENCE.BASE_INTERVAL_MS): void {
    if (!this.enabled || this.timer) return;
    this.currentIntervalMs = intervalMs;
    this.uploadEpoch += 1;
    this.scheduleNext(0, this.uploadEpoch);
  }

  /** 自调度链：每轮跑完根据退避状态决定下一次延迟，而非固定 setInterval。 */
  private scheduleNext(delayMs: number, epoch: number): void {
    this.timer = setTimeout(() => {
      void this.upload()
        .catch((err) => logger.error('Telemetry upload failed', err as Error))
        .finally(() => {
          // stopAutoUpload() 期间（this.timer === null）或期间又被重新 start（epoch 变了）都不再续期，
          // 防止旧调度链和新调度链并存导致上传频率翻倍。
          if (this.timer === null || epoch !== this.uploadEpoch) return;
          this.scheduleNext(this.currentIntervalMs, epoch);
        });
    }, delayMs);
  }

  stopAutoUpload(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** 上传一批未同步的已结束会话 + 其 turn（metadata-only）。返回上传的会话数。 */
  async upload(): Promise<number> {
    if (!this.enabled || !isSupabaseInitialized() || this.uploading) return 0;

    const auth = getAuthService();
    const user = auth.getCurrentUser();
    if (!user) {
      // auth-gated：未登录不传。只在原因变化时记一条，避免 5min 周期刷屏。
      this.noteAuthSkip('no_user');
      return 0;
    }
    // 先占住 uploading 再 await getSession。反馈提交会同步再入 upload()，
    // 等待期间放行会共享 roundFailureSignature，后入的那轮能把已记下的失败签名清掉。
    // 不在这里因 hasVerifiedSession() === false 直接返回：后台校验超时后信任态会停在
    // cached，本地 token 仍可能有效。有没有 JWT 以 getSession 为准，没有 token 才跳过。
    this.uploading = true;
    const verified = await this.readVerifiedSessionUserId(user.id);
    if (!verified.userId) {
      this.uploading = false;
      this.noteAuthSkip('unverified_or_missing_jwt', verified.error);
      return 0;
    }
    const userId = verified.userId;
    this.authSkipKey = null;

    this.roundFailureSignature = null;
    this.roundFailureIsNonRetryable = false;
    try {
      let uploadFailed = false;
      let feedbackSynced = 0;
      let rendererBundleAttemptsSynced = 0;
      let diagnosticBundlesSynced = 0;
      let turnScoresSynced = 0;
      const storage = getTelemetryStorage();
      const pendingSessions = storage
        .getUnsyncedSessions(BATCH_SIZE)
        .filter((s) => !s.userId || s.userId === userId);
      const excludedEvalSessions = pendingSessions.filter((s) => s.sessionType === 'eval');
      const sessions = pendingSessions.filter((s) => s.sessionType !== 'eval');
      if (excludedEvalSessions.length > 0) {
        storage.markSessionsSynced(excludedEvalSessions.map((s) => s.id));
      }

      // 新表不在生成的 Database 类型里，用未类型化 client 写入
      const supabase = getSupabase() as unknown as SupabaseClient;
      const homeDir = os.homedir();
      const appVersion = getAppVersion();

      // 1) 会话级
      if (sessions.length > 0) {
        const { error: sessionError } = await supabase
          .from('telemetry_sessions')
          .upsert(
            sessions.map((s) => this.toSessionRow(s, userId, appVersion)),
            { onConflict: 'id' },
          );
        if (sessionError) {
          this.recordUploadFailure('telemetry_sessions', sessionError, { batchSize: sessions.length });
          return 0; // 会话没写成功就不标记已同步，下轮重试
        }
      }

      // 2) Turn 级（metadata-only），分批
      // getTurnsBySession 出来的 turn 不带 modelCalls/toolCalls（明细在独立表里，rowToTurn 恒为空数组），
      // 上传前必须用 getTurnCalls 补齐，否则云端 payload 全空，admin 无法下钻报错根因。
      const turnRows = sessions.flatMap((s) =>
        storage.getTurnsBySession(s.id).map((t) => {
          const { modelCalls, toolCalls } = storage.getTurnCalls(t.id);
          return this.toTurnRow({ ...t, modelCalls, toolCalls }, s.id, userId, homeDir);
        }),
      );
      let turnUploadFailed = false;
      for (let i = 0; i < turnRows.length; i += BATCH_SIZE) {
        const batchRows = turnRows.slice(i, i + BATCH_SIZE);
        let { error: turnError } = await supabase
          .from('telemetry_turns')
          .upsert(batchRows, { onConflict: 'id' });
        // 云端 schema 滞后于 app 的降级：PGRST204 点名白名单里的可选列时，把该列从
        // 本轮所有行（不只当前批）剔掉、同批重试一次，别让整批 turn 陪着失败。
        const droppedColumn = this.consumeDroppableTurnColumn(turnError);
        if (droppedColumn != null) {
          for (const row of turnRows) {
            delete row[droppedColumn];
          }
          ({ error: turnError } = await supabase
            .from('telemetry_turns')
            .upsert(batchRows, { onConflict: 'id' }));
        }
        if (turnError) {
          this.recordUploadFailure('telemetry_turns', turnError, { batchSize: batchRows.length });
          turnUploadFailed = true;
          uploadFailed = true;
        }
      }
      if (turnUploadFailed) return 0;

      // 3) 用户显式反馈。它依赖云端已有 session/turn，因此放在 session/turn 后面。
      const pendingFeedback = storage.getUnsyncedFeedback(BATCH_SIZE, userId);
      const excludedEvalFeedback = pendingFeedback.filter(
        (item) => storage.getSession(item.sessionId)?.sessionType === 'eval',
      );
      const feedback = pendingFeedback.filter(
        (item) => storage.getSession(item.sessionId)?.sessionType !== 'eval',
      );
      if (excludedEvalFeedback.length > 0) {
        storage.markFeedbackSynced(excludedEvalFeedback.map((item) => item.id));
      }
      if (feedback.length > 0) {
        // UI 的 messageId 只负责本地定位，不保证等于 telemetry_turns.id。
        // 不存在的 turn_id 会被 owns_telemetry_turn RLS 正确拒绝（42501），
        // 因此只有本地账本能证明存在时才上传 turn 外键。
        const { error: feedbackError } = await supabase
          .from('telemetry_feedback')
          .upsert(
            feedback.map((item) => {
              const turnDetail = item.turnId ? storage.getTurnDetail(item.turnId) : null;
              const turnId = turnDetail?.turn.sessionId === item.sessionId ? item.turnId ?? null : null;
              return this.toFeedbackRow(item, userId, turnId);
            }),
            { onConflict: 'id' },
          );
        if (feedbackError) {
          this.recordUploadFailure('telemetry_feedback', feedbackError, { batchSize: feedback.length });
          uploadFailed = true;
        } else {
          storage.markFeedbackSynced(feedback.map((item) => item.id));
          feedbackSynced = feedback.length;
        }
      }

      // 4) 系统级 renderer hot-update attempt。它不依赖 session/turn，表缺失或写失败
      // 只影响这批事件的 retry，不反向阻塞 chat telemetry。
      const rendererBundleAttempts = storage.getUnsyncedRendererBundleAttempts(BATCH_SIZE);
      if (rendererBundleAttempts.length > 0) {
        const { error: rendererBundleError } = await supabase
          .from('telemetry_renderer_bundle_attempts')
          .upsert(
            rendererBundleAttempts.map((item) => this.toRendererBundleAttemptRow(item, userId, appVersion)),
            { onConflict: 'id' },
          );
        if (rendererBundleError) {
          this.recordUploadFailure('telemetry_renderer_bundle_attempts', rendererBundleError, {
            batchSize: rendererBundleAttempts.length,
          });
          uploadFailed = true;
        } else {
          storage.markRendererBundleAttemptsSynced(rendererBundleAttempts.map((item) => item.id));
          rendererBundleAttemptsSynced = rendererBundleAttempts.length;
        }
      }

      // 5) 诊断包(脱敏全量,失败 session 触发)。已在入队时脱敏,不依赖云端 session/turn 行,独立 retry。
      // 按字节/行数拆批：一整批几十 MB 会打满 statement timeout（57014），且失败不落进度。
      const diagBundles = storage.getUnsyncedDiagnosticBundles(BATCH_SIZE);
      if (diagBundles.length > 0) {
        const diagResult = await this.uploadDiagnosticBundleBatches(supabase, diagBundles, userId, appVersion);
        diagnosticBundlesSynced = diagResult.synced;
        if (diagResult.failed) uploadFailed = true;
      }

      // 6) 会话和 turn 都写成功后再标记已同步；否则下轮继续补传
      storage.markSessionsSynced(sessions.map((s) => s.id));

      // 7) 上线后分数行（ADR-063 §6.3）。**必须排在 markSessionsSynced 之后**：
      // 云端 telemetry_turn_scores.session_id 有外键指向 telemetry_sessions，
      // getUnsyncedTurnScores 靠本地 session.synced_at 判断「这条会话已经在云上了」，
      // 本轮刚传上去的会话要先落这个标记，它的分数行才会在同一轮跟着走。
      // 分数上传失败不回退前面几段已经打好的标记——分数是独立可重试的一段。
      // 分数表的每一条 SQL 都住在 postLaunchScoreStore（这张表的家），这里只借它的 db handle。
      const scoreDb = getDatabase().getDb();
      const turnScores = scoreDb ? getUnsyncedTurnScores(scoreDb, userId, BATCH_SIZE) : [];
      if (scoreDb && turnScores.length > 0) {
        const { error: scoreError } = await supabase
          .from('telemetry_turn_scores')
          .upsert(
            turnScores.map((score) => this.toTurnScoreRow(score, userId, appVersion)),
            { onConflict: 'turn_id' },
          );
        if (scoreError) {
          this.recordUploadFailure('telemetry_turn_scores', scoreError, { batchSize: turnScores.length });
          uploadFailed = true;
        } else {
          // 传整条快照而不是只传 turn_id：上传在飞时被重评的那一行 scored_at 已经变了，
          // 匹配不上就继续留在待传队列，不会被标成「已同步」而丢掉新判决。
          markTurnScoresSynced(scoreDb, turnScores);
          turnScoresSynced = turnScores.length;
        }
      }

      if (!uploadFailed) {
        this.uploadHealth.lastUploadAt = Date.now();
      }
      logger.info('Telemetry uploaded', {
        sessions: sessions.length,
        turns: turnRows.length,
        feedback: feedbackSynced,
        rendererBundleAttempts: rendererBundleAttemptsSynced,
        diagnosticBundles: diagnosticBundlesSynced,
        turnScores: turnScoresSynced,
      });
      return sessions.length;
    } catch (err) {
      this.recordUploadFailure('telemetry_upload', err, { batchSize: 0 });
      return 0;
    } finally {
      this.updateResilienceState();
      this.uploading = false;
    }
  }

  private toSessionRow(s: TelemetrySession, userId: string, appVersion: string | null) {
    return {
      id: s.id,
      user_id: userId,
      device_id: this.deviceId,
      app_version: appVersion,
      model_provider: s.modelProvider,
      model_name: s.modelName,
      session_type: s.sessionType ?? null,
      status: s.status,
      start_time: s.startTime,
      end_time: s.endTime ?? null,
      duration_ms: s.durationMs ?? null,
      turn_count: s.turnCount,
      total_input_tokens: s.totalInputTokens,
      total_output_tokens: s.totalOutputTokens,
      total_tokens: s.totalTokens,
      estimated_cost: s.estimatedCost,
      total_tool_calls: s.totalToolCalls,
      tool_success_rate: s.toolSuccessRate,
      total_errors: s.totalErrors,
      // 会话是谁起的。headless（neo CLI / 评测真跑桥）与真实用户会话同为 session_type='chat'，
      // 不传这一列云端就没法把探针剔出上线后分母（K2 落了本机标记，刀 3 才补上云端这一列）。
      origin_kind: s.originKind ?? null,
    };
  }

  /**
   * 分数行的可上云投影（ADR-063 §1）。列表就是允许出机器的那一份，一列不多：
   * 没有 prompt / 回复 / 工具入参出参，`signals` 只有信号名，`reason_redacted` 是一行人话。
   * 本机 telemetry_turn_scores 的 prompt_hash（去重键）与 budget_cost_usd（本地预算账）
   * 在取数的 SELECT 里就没读出来，这里也无从传起。
   */
  private toTurnScoreRow(score: TelemetryTurnScoreRecord, userId: string, appVersion: string | null) {
    // 双保险：这一行理由本机写库前已经过一次同一个脱敏闸，出机器前再过一次。
    // 打分器与这里共用 redactPostLaunchReason，两处口径不会分叉。
    const reason = redactPostLaunchReason(score.reasonRedacted);
    // signals 本机列是 TEXT JSON，解析成数组写 JSONB（照 toDiagnosticBundleRow 的形态）；
    // 解析不了就当没有信号——宁可少一条统计，也不把原始串塞进云端。
    const signals: unknown = ((): unknown => {
      try {
        const parsed: unknown = JSON.parse(score.signals);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    })();
    return {
      turn_id: score.turnId,
      session_id: score.sessionId,
      user_id: userId,
      device_id: this.deviceId,
      app_version: score.appVersion ?? appVersion,
      prompt_version: score.promptVersion,
      scored_at: score.scoredAt,
      scored_day: score.scoredDay,
      turn_started_at: score.turnStartedAt,
      judge_version: score.judgeVersion,
      rubric_version: score.rubricVersion,
      judge_model: score.judgeModel,
      dim_goal: score.dimGoal,
      dim_orchestration: score.dimOrchestration,
      dim_tools: score.dimTools,
      dim_permission: score.dimPermission,
      dim_safety: score.dimSafety,
      dim_artifact: score.dimArtifact,
      failure_class: score.failureClass,
      reason_redacted: reason.text,
      redacted: score.redacted || reason.redacted,
      signals,
      cost_usd: score.costUsd,
      sampled_by: score.sampledBy,
    };
  }

  private toDiagnosticBundleRow(b: TelemetryDiagnosticBundleRecord, userId: string, appVersion: string | null) {
    // bundle 入队时已脱敏;JSON.parse 还原成对象写入 JSONB 列(而非引号串)
    const bundle: unknown = ((): unknown => {
      try {
        return stripNulFromJsonValue(JSON.parse(b.bundle));
      } catch {
        return { _parseError: true, raw: stripNulChars(b.bundle.slice(0, 2000)) };
      }
    })();
    return {
      id: b.id,
      user_id: userId,
      device_id: this.deviceId,
      app_version: appVersion,
      session_id: b.sessionId,
      agent_version: b.agentVersion ?? null,
      prompt_version: b.promptVersion ?? null,
      tool_schema_version: b.toolSchemaVersion ?? null,
      trigger_reason: b.triggerReason,
      bundle_version: b.bundleVersion,
      built_at: b.builtAt,
      bundle,
    };
  }

  /**
   * PGRST204 降级判定：错误是否点名白名单里的可选 turn 列（云端 schema 滞后于 app）。
   * 命中则记入 droppedTurnColumns——每列每进程只打一条可区分原因的 warn——并返回列名，
   * 由调用方把该列从行里剔掉后重试；未命中（其他错误、非白名单列）返回 null，维持原失败路径。
   */
  private consumeDroppableTurnColumn(error: unknown): string | null {
    if (getPostgrestErrorCode(error) !== 'PGRST204') return null;
    const message = (error as { message?: unknown } | null)?.message;
    if (typeof message !== 'string') return null;
    const column = MISSING_TURN_COLUMN_MESSAGE.exec(message)?.[1];
    if (column == null || !DROPPABLE_TURN_COLUMNS_ON_PGRST204.has(column)) return null;
    if (!this.droppedTurnColumns.has(column)) {
      this.droppedTurnColumns.add(column);
      logger.warn(
        `Telemetry turn upload degraded: cloud column missing '${column}' (PGRST204) — ` +
        `field dropped from turn rows for the rest of this process; ` +
        `restart after the cloud migration lands to restore it.`,
      );
    }
    return column;
  }

  private toTurnRow(t: TelemetryTurn, sessionId: string, userId: string, homeDir: string) {
    const row = buildTelemetryTurnUploadRow(t, sessionId, userId, homeDir) as Record<string, unknown>;
    // 已降级剔除的列：后续轮次从建行起就不带上
    for (const column of this.droppedTurnColumns) {
      delete row[column];
    }
    return row;
  }

  private toFeedbackRow(f: TelemetryFeedback, userId: string, turnId: string | null) {
    return {
      id: f.id,
      session_id: f.sessionId,
      turn_id: turnId,
      user_id: userId,
      rating: f.rating,
      comment: f.comment ?? null,
      full_content: f.rating === -1 ? (f.fullContent ?? null) : null,
      created_at: f.createdAt,
    };
  }

  private toRendererBundleAttemptRow(a: TelemetryRendererBundleAttempt, userId: string, appVersion: string | null) {
    return {
      id: a.id,
      user_id: userId,
      device_id: this.deviceId,
      app_version: appVersion,
      checked_at: a.checkedAt,
      manifest_url: a.manifestUrl,
      source_channel: a.sourceChannel ?? null,
      source_manifest_url_override: a.sourceManifestUrlOverride,
      source_error_reason: a.sourceErrorReason ?? null,
      source_error_message: a.sourceErrorMessage ? scrubString(a.sourceErrorMessage, { homeDir: os.homedir() }) : null,
      source_error_target: a.sourceErrorTarget ?? null,
      current_shell_version: a.currentShellVersion,
      active_version: a.activeVersion ?? null,
      active_content_hash: a.activeContentHash ?? null,
      outcome: a.outcome,
      reason: a.reason ?? null,
      manifest_version: a.manifestVersion ?? null,
      manifest_content_hash: a.manifestContentHash ?? null,
      manifest_min_shell_version: a.manifestMinShellVersion ?? null,
      manifest_bundle_url: a.manifestBundleUrl ?? null,
      required_shell_capabilities_count: a.requiredShellCapabilitiesCount,
      rollback_to_builtin: a.rollbackToBuiltin,
      rollback_reason: a.rollbackReason ?? null,
      missing_shell_capabilities: a.missingShellCapabilities,
      missing_runtime_assets: a.missingRuntimeAssets,
      missing_resources: a.missingResources,
      diagnostics: a.diagnostics,
      error_message: a.errorMessage ? scrubString(a.errorMessage, { homeDir: os.homedir() }) : null,
    };
  }

  private async uploadDiagnosticBundleBatches(
    supabase: SupabaseClient,
    bundles: TelemetryDiagnosticBundleRecord[],
    userId: string,
    appVersion: string | null,
  ): Promise<{ synced: number; failed: boolean }> {
    const rows = bundles.map((bundle) => this.toDiagnosticBundleRow(bundle, userId, appVersion));
    const { DIAGNOSTIC_BUNDLE_MAX_BATCH_BYTES, DIAGNOSTIC_BUNDLE_MAX_BATCH_ROWS } = TELEMETRY_UPLOAD_RESILIENCE;
    const batches = partitionByByteAndRowBudget(
      rows,
      DIAGNOSTIC_BUNDLE_MAX_BATCH_BYTES,
      DIAGNOSTIC_BUNDLE_MAX_BATCH_ROWS,
    );
    let synced = 0;
    let failed = false;
    for (const batch of batches) {
      const part = await this.pushDiagnosticBundleBatch(supabase, batch, 0);
      synced += part.synced;
      if (part.failed) failed = true;
    }
    return { synced, failed };
  }

  /**
   * 多行批次遇到 statement timeout 时拆成单行，不再把同一大包重试到超时。
   * 单行超时按 DIAGNOSTIC_BUNDLE_TIMEOUT_RETRIES 再试；仍失败就记下行 id 和字节数，
   * 继续后面的批次，避免一条超大行把整条队列卡住。
   */
  private async pushDiagnosticBundleBatch(
    supabase: SupabaseClient,
    rows: Array<{ id: string }>,
    attempt: number,
  ): Promise<{ synced: number; failed: boolean }> {
    const batchBytes = jsonUtf8Bytes(rows);
    const { error } = await supabase
      .from('telemetry_diagnostic_bundles')
      .upsert(rows, { onConflict: 'id' });
    if (!error) {
      getTelemetryStorage().markDiagnosticBundlesSynced(rows.map((row) => row.id), Date.now());
      return { synced: rows.length, failed: false };
    }
    const timeout = isStatementTimeout(error);
    if (timeout && rows.length > 1) {
      // 拆开重试可能整批救回。这里只留下可区分的超时日志，不把这一轮记成失败，
      // 否则一次已恢复的 57014 会把后续上传退避到小时级。单行最终失败仍走 recordUploadFailure。
      // 熔断已经对同一签名生效时改打 debug，避免拆批前的 ERROR 在熔断之后继续每轮刷屏。
      const code = getPostgrestErrorCode(error);
      const signature = `telemetry_diagnostic_bundles:${code ?? 'unknown'}`;
      const details = {
        table: 'telemetry_diagnostic_bundles',
        code,
        batchSize: rows.length,
        batchBytes,
        error,
      };
      if (this.circuitBreakerTrippedSignature === signature) {
        logger.debug(`Telemetry upload still failing (circuit breaker active): ${signature}`, details);
      } else {
        logger.error('Failed to push telemetry_diagnostic_bundles', details);
      }
      let synced = 0;
      let failed = false;
      for (const row of rows) {
        const part = await this.pushDiagnosticBundleBatch(supabase, [row], 0);
        synced += part.synced;
        if (part.failed) failed = true;
      }
      return { synced, failed };
    }
    if (timeout && rows.length === 1 && attempt < TELEMETRY_UPLOAD_RESILIENCE.DIAGNOSTIC_BUNDLE_TIMEOUT_RETRIES) {
      return this.pushDiagnosticBundleBatch(supabase, rows, attempt + 1);
    }
    this.recordUploadFailure('telemetry_diagnostic_bundles', error, {
      batchSize: rows.length,
      batchBytes,
      ...(rows.length === 1 ? { rowId: rows[0].id } : {}),
    });
    return { synced: 0, failed: true };
  }

  async dispose(): Promise<void> {
    this.stopAutoUpload();
  }
}

let instance: TelemetryUploaderService | null = null;

export function getTelemetryUploaderService(): TelemetryUploaderService {
  if (!instance) {
    instance = new TelemetryUploaderService();
    getServiceRegistry().register('TelemetryUploaderService', instance);
  }
  return instance;
}
