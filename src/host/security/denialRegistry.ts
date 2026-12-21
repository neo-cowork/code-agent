// ============================================================================
// Denial Registry - 跨 agent 否认登记与权限洗白匹配（ADR-067 D4）
// ----------------------------------------------------------------------------
// 场景：agent A 的写/执行动作被人在审批卡上拒绝（ask-denied）后，同会话内任何
// agent 再以同一动作指纹出现——peer 消息转述 = 权限洗白，直接 BLOCK；用户本人
// 重试 = 同一条用户消息内 sticky 拒绝（不出卡），下一条用户消息起恢复出卡
// （走既有审批记忆，批准即清登记）。
//
// 键 = (sessionId, 动作指纹)：同 session 跨 agent 共享（这正是洗白面），
// 跨 session 不共享。指纹规范化复用现成真源，不造第二套：
// - bash 命令：canonicalizeCommand（命令策略/拒绝匹配的唯一文本形），分词后单空格
//   拼接——引号/空白等同义改写同指纹，改参异形不同指纹；静态不可解析不登记
//   （该路径本来就 agent 无关地 fail-closed）。
// - external 出站（邮件/IM）：extractStandingGrantTarget 的收件人集合规范化。
// - 文件路径类：path.resolve(cwd, raw) 归一；cwd 不同的相对路径天然不同指纹
//   （保守方向：漏匹配 > 误伤）。
//
// 用户拒绝 sticky 的作用域（refuseIfGoalDenied）：(sessionId, `message:<sourceMessageId>`, 工具族)，
// 外加一个「改文件」效果类（Write/Edit/删除请求 + 非已知只读的 Bash，fail-closed）：同一条消息里
// 用户拒绝过任一改文件动作，换工具（Write→Bash 重定向/rm）也同样拦；只读 Bash 与新用户消息照常出卡。
// boundary.id 为 connector.external_write 的请求不算改文件：连接器写回的 type 仍是 file_write，
// 若算进效果类，取消一张提醒卡会把同消息的日历/邮件卡直接拒掉。登记仍按 type 武装效果类，
// 所以这次拒绝之后同消息的 Write / 改文件 Bash 继续被拒；同工具粘性不变。
// 静态不可解析的命令（analysisFailed）只拒不登记——用户没拒绝过它。
// 子代理（含后台/workflow/skill）沿 spawn 链继承父的 sourceMessageId，所以主聊天里的一次
// 拒绝同样拦同一条用户消息派出的子代理；无用户消息起点的 run（cron/心跳/恢复）退回
// `run:<runId>`，只在该 run 内生效。新用户消息即新作用域。
// ============================================================================

import { AsyncLocalStorage } from 'node:async_hooks';
import nodePath from 'path';
import type { PermissionAskResult, PermissionDenialSource } from '../../shared/contract/permission';
import { permissionDenialError, userDenialGuidance, userDeniedGoalStickyError } from '../tools/toolPermissionClassification';
import { createLogger } from '../services/infra/logger';
import { canonicalizeCommand } from './canonicalizeCommand';
import { canonicalToolName, isBashToolName } from '../tools/toolNames';
import { isKnownSafeCommand } from './commandSafety';
import { extractStandingGrantTarget } from '../tools/externalSideEffect';

/** 计算动作指纹；无法规范化的工具形状返回 null（不进登记、不进匹配）。 */
export function computeActionFingerprint(
  toolName: string,
  params: Record<string, unknown>,
  workingDirectory: string,
): string | null {
  if (isBashToolName(toolName) && typeof params.command === 'string') {
    const canonical = canonicalizeCommand(params.command);
    if (canonical.parsingFailed) return null;
    const words = canonical.command.split(/\s+/).filter(Boolean).join(' ');
    return words ? `bash:${words}` : null;
  }
  const rawPath = params.file_path ?? params.path;
  if (typeof rawPath === 'string' && rawPath) {
    return `file:${toolName}:${nodePath.resolve(workingDirectory, rawPath)}`;
  }
  const target = extractStandingGrantTarget(toolName, params);
  if (target) return `external:${toolName}:${target}`;
  return null;
}

/**
 * 登记条目形状。不导出（knip 生产档只追具名 import，toolExecutor 与测试都是
 * 结构消费——record 对象字面量 / find 返回值的属性访问，无需按名引用类型）。
 */
interface DenialRecord {
  sessionId: string;
  fingerprint: string;
  toolName: string;
  summary: string;
  reason: string;
  timestamp: number;
  /** 登记当时生效的权限策略哈希。 */
  policyHash?: string;
  /** 被拒时正在处理的那条 user 消息 id（sticky 判据：同一条消息内不再二次出卡）。 */
  userMessageId?: string;
  /** 真人拒绝（denialSource === 'user'）才 sticky；超时/fail-closed/机器拒绝照旧 ask。 */
  byUser: boolean;
}

/**
 * 容量有界：每 session FIFO 50 条（沿用 decisionHistory 50 环的既有证明容量），
 * session 表本身 FIFO 20 个——桌面长进程里跨 session 内存有界；跨 session 不共享
 * 是 ADR 的键设计，不是容量妥协。
 */
const MAX_SESSIONS = 20;
const MAX_PER_SESSION = 50;

export interface GoalApprovalScope {
  sessionId?: string;
  sourceMessageId?: string;
  runId?: string;
  /** false = CUA 敏感步骤：既不登记也不拒绝。 */
  enabled: boolean;
  /** 命令静态不可解析：照常被 sticky 拒绝，但绝不登记为用户拒绝。 */
  analysisFailed?: boolean;
}

interface EffectRequest {
  tool: string;
  type?: string;
  details?: { sensitiveStep?: unknown; command?: unknown; [key: string]: unknown };
  boundary?: { id?: string };
}

const FILE_CHANGING_TYPES = new Set(['file_write', 'file_edit', 'file_delete']);
const FILE_CHANGING_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const EFFECT_FILE_CHANGING = '@effect:file-changing';

/** 「会改文件」效果类。拿不准一律算改文件（fail-closed）：Bash 只有已知只读白名单才排除。
 *  连接器对外写与改文件共用 file_write 类型，靠 boundary 把它们排出这一类。 */
function isFileChanging(request: EffectRequest, analysisFailed?: boolean): boolean {
  if (request.boundary?.id === 'connector.external_write') return false;
  if (analysisFailed) return true;
  if (request.type && FILE_CHANGING_TYPES.has(request.type)) return true;
  if (isBashToolName(request.tool)) {
    const command = request.details?.command;
    return !(typeof command === 'string' && isKnownSafeCommand(command));
  }
  return FILE_CHANGING_TOOLS.has(canonicalToolName(request.tool));
}

// Registration and a synchronous sibling check must derive exactly the same keys.
// Connector writes arm the file effect on registration, but are exempt as candidates.
function denialKeys(entry: { key: string; effectKey: string }, request: EffectRequest): string[] {
  const effectSource = request.boundary?.id === 'connector.external_write'
    ? { tool: request.tool, type: request.type, details: request.details }
    : request;
  return isFileChanging(effectSource) ? [entry.key, entry.effectKey] : [entry.key];
}

class DenialRegistry {
  // Separate from exact fingerprints: record even for tools whose arguments cannot be canonicalized.
  private goals = new Map<string, Set<string>>();
  private goalScope = new AsyncLocalStorage<GoalApprovalScope>();

  /** The response arrives in a different async context from the tool that asked. */
  currentGoalScope(): Readonly<GoalApprovalScope> | undefined {
    return this.goalScope.getStore();
  }

  private resolveGoalEntry(
    toolName: string,
    fallback?: {
      sessionId?: string;
      sourceMessageId?: string;
      runId?: string;
      turnOrigin?: ReadonlyArray<{ runId?: string }>;
      details?: { sensitiveStep?: unknown };
    },
    active: GoalApprovalScope | null | undefined = this.goalScope.getStore(),
  ): { sessionId: string; scope: string; toolFamily: string; key: string; effectKey: string } | null {
    const enabled = active ? active.enabled : !fallback?.details?.sensitiveStep;
    if (!enabled) return null;
    const sourceMessageId = active?.sourceMessageId ?? fallback?.sourceMessageId;
    const runId = active?.runId ?? fallback?.runId ?? fallback?.turnOrigin?.find((o) => o.runId)?.runId;
    const scope = sourceMessageId ? `message:${sourceMessageId}` : runId ? `run:${runId}` : undefined;
    if (!scope) return null;
    const sessionId = (active?.sessionId ?? fallback?.sessionId) ?? `scope:${scope}`;
    const toolFamily = isBashToolName(toolName) ? 'Bash' : toolName;
    return {
      sessionId, scope, toolFamily,
      key: JSON.stringify([scope, toolFamily]),
      effectKey: JSON.stringify([scope, EFFECT_FILE_CHANGING]),
    };
  }

  /**
   * In-handler goal-sticky guard: called inside a permission handler AFTER its
   * automatic approvals (unattended read-only MCP, schedule write grant, dev mode,
   * configured auto-approve level) and right before creating a human ask/park/card.
   */
  refuseIfGoalDenied(
    request: {
      sessionId?: string;
      sourceMessageId?: string;
      runId?: string;
      turnOrigin?: ReadonlyArray<{ runId?: string }>;
      tool: string;
      type?: string;
      details?: { sensitiveStep?: unknown; command?: unknown; [key: string]: unknown };
      boundary?: { id?: string };
    },
    options?: {
      log?: boolean;
      /** Evaluate only this winning answer, without mutating the observer's registry. */
      afterDenial?: EffectRequest & { sessionId: string; sourceMessageId?: string; runId: string };
      analysisFailed?: boolean;
    },
  ): (PermissionAskResult & { denialSource: 'goal-sticky-host' }) | null {
    const denied = options?.afterDenial;
    const entry = this.resolveGoalEntry(request.tool, request, denied ? null : this.goalScope.getStore());
    if (!entry) return null;
    let bucket = this.goals.get(entry.sessionId);
    if (denied) {
      const source = this.resolveGoalEntry(denied.tool, denied, null);
      if (entry.sessionId !== source?.sessionId) return null;
      bucket = new Set(denialKeys(source, denied));
    }
    if (!bucket) return null;
    const analysisFailed = denied ? options?.analysisFailed : this.goalScope.getStore()?.analysisFailed;
    const sameTool = bucket.has(entry.key);
    const crossTool = !sameTool && bucket.has(entry.effectKey) && isFileChanging(request, analysisFailed);
    if (!sameTool && !crossTool) return null;
    if (options?.log !== false) {
      createLogger('DenialRegistry').warn('user-denied-goal-sticky: refusing approval before ask/park', {
        sessionId: entry.sessionId,
        scope: entry.scope,
        toolFamily: entry.toolFamily,
        reason: analysisFailed ? 'analysis-failed' : crossTool ? 'cross-tool' : 'same-tool',
      });
    }
    return {
      approved: false,
      denialSource: 'goal-sticky-host',
      message: userDeniedGoalStickyError(request.tool).modelText,
    };
  }

  /**
   * Binds message/run scope for in-handler `refuseIfGoalDenied` and records real-user
   * denials after the handler resolves. Does NOT refuse before `ask()`, so handler-level
   * automatic approvals run first. No session-wide lock.
   */
  async observeApproval(input: {
    sessionId?: string; sourceMessageId?: string; runId?: string;
    toolName: string; enabled: boolean; analysisFailed?: boolean; request?: EffectRequest;
    app?: { name: string } | null;
    ask: () => Promise<PermissionAskResult & { denialSource: PermissionDenialSource | undefined }>;
  }): Promise<PermissionAskResult & { denialSource: PermissionDenialSource | undefined }> {
    const scopeState: GoalApprovalScope = {
      sessionId: input.sessionId,
      sourceMessageId: input.sourceMessageId,
      runId: input.runId,
      enabled: input.enabled,
      analysisFailed: input.analysisFailed,
    };
    const result = await this.goalScope.run(scopeState, input.ask);
    if (input.enabled && !input.analysisFailed && !result.approved && result.denialSource === 'user') {
      const entry = this.resolveGoalEntry(input.toolName, scopeState);
      if (entry) {
        let bucket = this.goals.get(entry.sessionId);
        if (!bucket) {
          bucket = new Set();
          this.goals.set(entry.sessionId, bucket);
          if (this.goals.size > MAX_SESSIONS) {
            const oldest = this.goals.keys().next().value;
            if (oldest !== undefined) this.goals.delete(oldest);
          }
        }
        const keys = denialKeys(entry, input.request ?? { tool: input.toolName });
        for (const key of keys) {
          bucket.delete(key);
          bucket.add(key);
          if (bucket.size > MAX_PER_SESSION) {
            const oldest = bucket.values().next().value;
            if (oldest !== undefined) bucket.delete(oldest);
          }
        }
      }
      const guidance = userDenialGuidance;
      // A responder-supplied reason must not hide the instruction to end the turn without a question;
      // an in-handler sticky refusal already carries `guidance` verbatim.
      result.message = !result.message
        ? permissionDenialError(input.toolName, 'user', input.app).modelText
        : result.message.includes(guidance)
          ? result.message
          : `${result.message} ${guidance}`;
    }
    return result;
  }

  private sessions = new Map<string, Map<string, DenialRecord>>();

  record(entry: DenialRecord): void {
    let bucket = this.sessions.get(entry.sessionId);
    if (!bucket) {
      bucket = new Map();
      this.sessions.set(entry.sessionId, bucket);
      if (this.sessions.size > MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
    }
    // 重插刷新 FIFO 序（同指纹重复被拒 = 最新一条有效）
    bucket.delete(entry.fingerprint);
    bucket.set(entry.fingerprint, entry);
    if (bucket.size > MAX_PER_SESSION) {
      const oldest = bucket.keys().next().value;
      if (oldest !== undefined) bucket.delete(oldest);
    }
  }

  find(sessionId: string, fingerprint: string): DenialRecord | undefined {
    return this.sessions.get(sessionId)?.get(fingerprint);
  }

  /** 同一指纹其后被人批准（ask-approved）时调用：洗白信号复位，恢复正常判定。 */
  clear(sessionId: string, fingerprint: string): void {
    const bucket = this.sessions.get(sessionId);
    if (!bucket) return;
    bucket.delete(fingerprint);
    if (bucket.size === 0) this.sessions.delete(sessionId);
  }

  clearAll(): void {
    this.sessions.clear();
    this.goals.clear();
  }
}

let instance: DenialRegistry | null = null;

export function getDenialRegistry(): DenialRegistry {
  if (!instance) {
    instance = new DenialRegistry();
  }
  return instance;
}

// 测试隔离不走导出钩子（knip 生产档 entry 不含 tests，测试专用导出必成 dead
// export）：用例间复位调 getDenialRegistry().clearAll()，语义等价。
