import type { AgentEvent } from '../../../shared/contract';
import { normalizeBrowserComputerCatalogToolName } from '../../../shared/utils/browserComputerActionCatalog';
import { CUA_TOOL_PREFIX } from '../../agent/runtime/doomLoopGuard';
import { parseShellCommand } from '../../security/commandParse';
import { createLogger } from '../infra/logger';
import { recordVoiceWorkEvent } from './voiceTelemetry';

const logger = createLogger('VoiceFirstStepClock');

function observes(action: string): boolean {
  return action === 'screenshot' || action.startsWith('get_') || action.startsWith('list_');
}

/**
 * 首动作的 shell 通道标识。与 CUA 裸工具名同一个 firstAction 字段，但带 shell_ 前缀，
 * 分组时一眼分清「命令行 open 打开的」和「驱动点出来的」——12-18 真机关功能组走的就是
 * 这条，当时计时器完全不记，两组没法比。
 */
const SHELL_OPEN_APP_ACTION = 'shell_open_app';
const BASH_TOOL_NAMES = new Set(['Bash', 'bash']);

/**
 * 这条 shell 命令会不会真的启动一个 macOS 应用（`open -a/-b`）。只认**链首**被执行的
 * open：解析器把 `&&`/`||` 两臂都摊平进 executions，`pgrep -x X || open -a X` 里检查
 * 一旦成功（应用已在跑）open 根本不会执行，`pgrep && open`/`true || open`/`cd /tmp && open`
 * 同理——启动不在链首就不计，宁可漏计不可抢占首个动作的计时位（12-17 预审 Important）。
 * 保留两类计时的：`open -a X` 裸启动，与真机证据链 `open -a X && sleep 2 && pgrep -x X`
 * 这种「启动在前、验证在后」的链——open 在 executions[0]，确实无条件先执行。
 * 复用审批同款的 parseShellCommand——`echo "open -a X"` 里那只是 echo 的字符串参数、
 * `open file` / `open https://…` 没有 -a/-b 旗标，都不算。解析失败宁可不计（遥测的
 * fail 方向是不多记，与审批的 fail-closed 方向相反、各自正确）。命令文本本身不出这个函数。
 */
function commandOpensMacApplicationAtStart(command: string): boolean {
  if (!command.trim()) return false;
  const parsed = parseShellCommand(command);
  if (parsed.parsingFailed) return false;
  const first = parsed.executions[0];
  if (!first) return false;
  // 带壳包装的不计：解析器把 `bash -c 'open -a X'` 的内层命令摊平成 executions[0]，
  // 但 `bash -n -c …`（-n 只读语法不执行）、`sh -n` 这类壳旗标它不留痕迹——分不清
  // 就宁可漏计。模型走 Bash 工具时直接写命令，几乎不会再套一层 bash -c（12-17 二审 Important）。
  if (first.wrappers.length > 0) return false;
  const program = first.program.split('/').pop();
  if (program !== 'open') return false;
  return first.args.some((arg, index) =>
    (arg === '-a' || arg === '-b') && index + 1 < first.args.length && first.args[index + 1] !== ''
  );
}

function resolveTimedBareToolName(name: string, args: unknown): string | null {
  if (name.startsWith(CUA_TOOL_PREFIX)) {
    const bare = name.slice(CUA_TOOL_PREFIX.length);
    return /^[a-zA-Z0-9_-]+$/.test(bare) ? bare : null;
  }
  if (BASH_TOOL_NAMES.has(name)) {
    const command = args && typeof args === 'object'
      ? (args as Record<string, unknown>).command
      : undefined;
    return typeof command === 'string' && commandOpensMacApplicationAtStart(command) ? SHELL_OPEN_APP_ACTION : null;
  }
  const catalogTool = normalizeBrowserComputerCatalogToolName(name);
  const action = args && typeof args === 'object'
    ? (args as Record<string, unknown>).action
    : undefined;
  if (catalogTool === 'computer_use' && action === 'open_application') {
    return 'open_application';
  }
  if (catalogTool === 'browser_action' && action === 'navigate') {
    return 'navigate';
  }
  return null;
}

interface VoiceFirstStepClockOptions {
  utteranceId?: string;
  turnId?: string;
}

interface CompletedActionSnapshot {
  workItemId: string;
  dispatchedAt: number;
  firstCuaAt: number;
  actionName: string;
  actionStart: number;
  actionEnd: number;
  observeMs: number;
  /** 工具回报的成功/失败，原样带上——shell 启动链的成败不许从耗时反推。 */
  success?: boolean;
}

/**
 * One admitted voice task. Only completed observations before the first action count.
 * Supports both post-speech dispatch (speechStoppedAt known at admission) and early
 * first-step dispatch (speechStoppedAt attached when the matching utterance finishes).
 */
export class VoiceFirstStepClock {
  private speechStoppedAt?: number;
  private readonly utteranceId?: string;
  private readonly turnId?: string;
  private firstCuaAt?: number;
  private readonly observations = new Map<string, number>();
  private observeMs = 0;
  private action?: { id: string; name: string; start: number; previousFirstCuaAt?: number };
  private completed?: CompletedActionSnapshot;
  private emitted = false;

  constructor(speechStoppedAt?: number, options: VoiceFirstStepClockOptions = {}) {
    this.speechStoppedAt = speechStoppedAt;
    this.utteranceId = options.utteranceId;
    this.turnId = options.turnId;
  }

  get reason(): 'no_cua_call' | 'observation_only' {
    return this.firstCuaAt === undefined ? 'no_cua_call' : 'observation_only';
  }

  get hasCompletedAction(): boolean {
    return this.completed !== undefined;
  }

  get awaitingSpeechEnd(): boolean {
    return !this.emitted && this.completed !== undefined && this.speechStoppedAt === undefined;
  }

  matchesUtterance(utteranceId: string | undefined): boolean {
    return Boolean(this.utteranceId && utteranceId && this.utteranceId === utteranceId);
  }

  /**
   * Bind the matching utterance's speech-end timestamp.
   * Returns true if this flushed and emitted the buffered first-action event.
   */
  attachSpeechStoppedAt(speechStoppedAt: number): boolean {
    if (this.emitted || this.speechStoppedAt !== undefined) return false;
    this.speechStoppedAt = speechStoppedAt;
    if (!this.completed) return false;
    this.emitCompleted(this.completed, speechStoppedAt);
    return true;
  }

  /** Return true when the first action has ended and has been emitted so the ledger can release this clock. */
  record(workItemId: string, dispatchedAt: number, event: AgentEvent): boolean {
    if (this.emitted || this.completed) return false;
    if (event.type === 'tool_call_start' && !this.action) {
      const { id, name } = event.data;
      const bare = resolveTimedBareToolName(name, event.data.arguments);
      if (!bare) return false;
      const now = Date.now();
      const previousFirstCuaAt = this.firstCuaAt;
      this.firstCuaAt ??= now;
      if (observes(bare)) this.observations.set(id, now);
      else this.action = { id, name: bare, start: now, previousFirstCuaAt };
      return false;
    }
    if (event.type !== 'tool_call_end' || this.firstCuaAt === undefined) return false;
    const id = event.data.toolCallId;
    if (!this.action) {
      const start = this.observations.get(id);
      if (start !== undefined) {
        this.observeMs += Date.now() - start;
        this.observations.delete(id);
      }
      return false;
    }
    if (this.action.id !== id) return false;
    // 显式 run_in_background、尾 `&` 改写、以及前台超时收养，tool_call_end 的 success 都只是
    // 「后台任务已经受理」，不是这条 shell 命令已经完成；命令随后失败时这里仍会是 success。
    // 这种候选没有可比的起止边界，撤销占位并交还给后续真正的首个动作——宁可漏计，也不许
    // 把受理成功写成启动成功、用提前结束的耗时释放时钟（PR #5018 I1）。
    if (this.action.name === SHELL_OPEN_APP_ACTION && event.data.metadata?.background === true) {
      this.firstCuaAt = this.action.previousFirstCuaAt;
      this.action = undefined;
      return false;
    }
    const snapshot: CompletedActionSnapshot = {
      workItemId,
      dispatchedAt,
      firstCuaAt: this.firstCuaAt,
      actionName: this.action.name,
      actionStart: this.action.start,
      actionEnd: Date.now(),
      observeMs: this.observeMs,
      success: event.data.success === true,
    };
    this.completed = snapshot;
    if (this.speechStoppedAt === undefined) {
      // Buffer until the matching utterance's speech end arrives.
      return false;
    }
    this.emitCompleted(snapshot, this.speechStoppedAt);
    return true;
  }

  private emitCompleted(snapshot: CompletedActionSnapshot, speechStoppedAt: number): void {
    if (this.emitted) return;
    this.emitted = true;
    const speechToDispatchMs = snapshot.dispatchedAt - speechStoppedAt;
    const speechToFirstCuaMs = snapshot.firstCuaAt - speechStoppedAt;
    const speechToFirstActionMs = snapshot.actionStart - speechStoppedAt;
    const thinkMs = speechToFirstActionMs - snapshot.observeMs;
    const actMs = snapshot.actionEnd - snapshot.actionStart;
    const shellLaunch = snapshot.actionName === SHELL_OPEN_APP_ACTION
      ? { firstActionOutcome: snapshot.success ? ('success' as const) : ('failure' as const) }
      : {};
    recordVoiceWorkEvent({
      phase: 'first_cua_action',
      workItemId: snapshot.workItemId,
      ...(this.turnId ? { turnId: this.turnId } : {}),
      speechStoppedAt,
      firstCuaAt: snapshot.firstCuaAt,
      speechToDispatchMs,
      speechToFirstCuaMs,
      speechToFirstActionMs,
      observeMs: snapshot.observeMs,
      thinkMs,
      actMs,
      firstAction: snapshot.actionName,
      ...shellLaunch,
    });
    logger.info('voice first step timed', {
      workItemId: snapshot.workItemId,
      ...(this.utteranceId ? { utteranceId: this.utteranceId } : {}),
      ...(this.turnId ? { turnId: this.turnId } : {}),
      firstAction: snapshot.actionName,
      ...(shellLaunch.firstActionOutcome ? { firstActionOutcome: shellLaunch.firstActionOutcome } : {}),
      actionStartedAt: snapshot.actionStart,
      actionEndedAt: snapshot.actionEnd,
      speechStoppedAt,
      speechToDispatchMs,
      speechToFirstCuaMs,
      speechToFirstActionMs,
      observeMs: snapshot.observeMs,
      thinkMs,
      actMs,
    });
  }
}
