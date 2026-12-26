// ============================================================================
// 改向作废登记（FB-3497）
// ============================================================================
//
// 用户中途改向（steer）时，被作废的交互审批卡按会话记一份：改向时刻 + 每张卡的操作指纹
// （工具名 + toolExecutor 算好的账本形参数 sha256，即 hashLedgerFormArgs；命令类再按「命令 + 执行位置」
// 记一份，模型重试时常只换一句步骤说明 description，命令本身不变，仍是同一个操作）。直到这个会话的
// 下一条用户消息到来之前：
//   - 同指纹的再次请求不出卡，按「已被你的新消息取代」机器取消，并告诉模型别再原样重试
//     （同 openai/codex 的做法：改向后到达的审批按 Abort 处理，不把一个「被拒」交给模型去重试）；
//   - 锚在改向之前那句话上的新卡，不再把那句话当「来自你的消息」引用。
// 下一条用户消息（再次改向或新一轮）清掉整条记录，用户说「还是删吧」之后同样的操作照常出卡。
// ============================================================================

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AgentEvent, PermissionAskResult, PermissionRequest } from '../../shared/contract';
import { PRINTF_STATE_WRITE_WORD } from '../security/approvedRmCommandMatch';
import { parseShellCommand, type SegmentTerminator } from '../security/commandParse';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { isBashToolName } from '../tools/toolNames';
import { hashLedgerFormArgs } from './parkedApprovalSurvival';

const logger = createLogger('SteerSupersede');

/** 给模型的工具结果：这一步被用户的新消息取代、没有执行，不要原样再要。 */
const SUPERSEDED_RE_REQUEST_MODEL_TEXT = 'This action was not run: the user sent a newer message that replaced it. '
  + 'Do not request this same action again. Follow the user\'s latest message; if they still want it done, they will say so.';

const DELETE_RM_PROGRAMS = new Set(['rm', '/bin/rm', '/usr/bin/rm']);
const DELETE_UNLINK_PROGRAMS = new Set(['unlink', '/bin/unlink', '/usr/bin/unlink']);
const READ_ONLY_CHECK_PROGRAMS = new Set(['test', '[', 'ls', 'stat', 'echo', 'printf', 'true', ':', 'pwd']);
const SAFE_RM_SHORT_FLAGS = /^-[fviIrRd]+$/;
const SAFE_RM_LONG_FLAGS = new Set(['--force', '--verbose', '--interactive', '--recursive', '--dir']);
const UNSAFE_PATH_CHARS = /[$`*?[\]{}]/;

interface SteerEntry {
  steeredAt: number;
  /** 无活跃 run 时改向会以这条消息起新一轮；新一轮的「下一条用户消息」清理认得它，不把自己清掉。 */
  steerMessageId?: string;
  /** 改向自己起的新一轮还未走到清理点（无 clientMessageId 时也能免清一次）。 */
  skipNextClear?: boolean;
  fingerprints: Set<string>;
}

const steers = new Map<string, SteerEntry>();
/** 记录每个 Bash 工具调用的实际工作目录（不污染 PermissionRequest.origin，也不进事件/DB），按上限 FIFO 淘汰。 */
const MAX_TRACKED_TOOL_CALL_DIRS = 512;
const toolCallWorkingDirs = new Map<string, string>();

export function rememberSteerWorkingDirectory(
  toolCallId: string | undefined,
  workingDirectory: string | undefined,
): void {
  if (!toolCallId || !workingDirectory || !path.isAbsolute(workingDirectory)) return;
  if (toolCallWorkingDirs.has(toolCallId)) toolCallWorkingDirs.delete(toolCallId);
  toolCallWorkingDirs.set(toolCallId, workingDirectory);
  if (toolCallWorkingDirs.size > MAX_TRACKED_TOOL_CALL_DIRS) {
    const oldest = toolCallWorkingDirs.keys().next().value;
    if (oldest !== undefined) toolCallWorkingDirs.delete(oldest);
  }
}

function sessionWorkingDirectory(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  try {
    const db = getDatabase() as { getSession?: (id: string) => { workingDirectory?: string } | null | undefined };
    const dir = db.getSession?.(sessionId)?.workingDirectory;
    return typeof dir === 'string' && path.isAbsolute(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

function effectiveWorkingDirectory(
  request: Pick<PermissionRequest, 'sessionId' | 'parentToolUseId' | 'details'>,
): string | undefined {
  const direct = request.parentToolUseId ? toolCallWorkingDirs.get(request.parentToolUseId) : undefined;
  if (typeof direct === 'string' && path.isAbsolute(direct)) return direct;
  const details = request.details as Record<string, unknown> | undefined;
  const rel = details?.relativePathWithinSource;
  if (typeof rel === 'string' && rel !== '' && rel !== '.') return undefined;
  return sessionWorkingDirectory(request.sessionId);
}

function expandLeadingHome(word: string): string | undefined {
  if (word === '~' || word.startsWith('~/')) {
    const home = os.homedir();
    if (!home || !path.isAbsolute(home)) return undefined;
    return word === '~' ? home : path.join(home, word.slice(2));
  }
  if (word.startsWith('~')) return undefined;
  if (word === '${HOME}' || word.startsWith('${HOME}/')) {
    const envHome = process.env.HOME;
    if (!envHome || !path.isAbsolute(envHome)) return undefined;
    return word === '${HOME}' ? envHome : path.join(envHome, word.slice('${HOME}/'.length));
  }
  return word;
}

function canonicalizeTargetPath(resolved: string): string {
  const dir = path.dirname(resolved);
  const base = path.basename(resolved);
  if (!base || base === '.' || base === '..') return resolved;
  try {
    return path.join(fs.realpathSync.native(dir), base);
  } catch {
    return resolved;
  }
}

function resolveShellPath(word: string, cwd: string | undefined, canonicalizeSelf: boolean): string | undefined {
  if (!word) return undefined;
  const expanded = expandLeadingHome(word);
  if (!expanded || UNSAFE_PATH_CHARS.test(expanded)) return undefined;
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : (cwd && path.isAbsolute(cwd) ? path.resolve(cwd, expanded) : undefined);
  if (!resolved) return undefined;
  if (canonicalizeSelf) {
    try {
      return fs.realpathSync.native(resolved);
    } catch {
      return resolved;
    }
  }
  return canonicalizeTargetPath(resolved);
}

type PureDeleteOperation = {
  recursive: boolean;
  dirFlag: boolean;
  targets: string[];
};

/**
 * 识别「纯删指定文件（可带前置 cd 与只读事后校验 test/[/ls/stat/echo/printf/true/:）」的 Bash 命令，
 * 把目标规范成解析后的绝对路径集合。
 * 基线 base6 实证：被撤回的后台任务写的是 `cd "<dir>" && rm -v 旧草稿2.md && test ! -e 旧草稿2.md && echo "…"`，
 * 兄弟后台任务重试只写 `rm -v 旧草稿2.md`——两者的实际操作都是非递归删除同一个已解析文件，必须命中同一指纹。
 * 只要混入其他写/变更命令、写重定向、管道、通配/变量、或换了目录/文件/递归语义，一律返回 undefined 或不同指纹，不误拦。
 */
function extractPureDeleteOperation(
  command: string,
  workingDirectory: string | undefined,
): PureDeleteOperation | undefined {
  const parsed = parseShellCommand(command);
  if (
    parsed.parsingFailed
    || parsed.trailingOperator
    || parsed.uncertain.length > 0
    || parsed.writeTargets.length > 0
    || parsed.segments.length === 0
  ) {
    return undefined;
  }

  let currentDir = workingDirectory && path.isAbsolute(workingDirectory)
    ? resolveShellPath(workingDirectory, undefined, true)
    : undefined;
  const targets = new Set<string>();
  let recursive = false;
  let dirFlag = false;
  let prevTerminator: SegmentTerminator = null;
  let sawConditional = false;

  for (const segment of parsed.segments) {
    if (
      segment.reads.length > 0
      || segment.redirects.some((redirect) => redirect.path !== '/dev/null' || redirect.uncertain)
      || (segment.terminator !== null && ![';', '&&', '||', '\n'].includes(segment.terminator))
    ) {
      return undefined;
    }

    let words = segment.words;
    if (words.length === 0) return undefined;
    if (words.length === 1 && ['then', 'else', 'fi'].includes(words[0] ?? '')) {
      sawConditional = true;
      prevTerminator = segment.terminator;
      continue;
    }
    while (words.length > 0 && ['if', 'then', 'else'].includes(words[0] ?? '')) {
      sawConditional = true;
      words = words.slice(1);
    }
    const [prog = '', ...args] = words;
    if (!prog || prog.includes('=')) return undefined;

    if (prog === 'cd') {
      if (sawConditional || prevTerminator === '||' || segment.terminator === '||') return undefined;
      let dashDash = false;
      const operands: string[] = [];
      for (const word of args) {
        if (!dashDash && word === '--') { dashDash = true; continue; }
        if (!dashDash && (word === '-L' || word === '-P')) continue;
        if (!dashDash && word.startsWith('-')) return undefined;
        operands.push(word);
      }
      if (operands.length > 1) return undefined;
      const target = operands[0];
      const nextDir = target === undefined
        ? resolveShellPath('~', undefined, true)
        : resolveShellPath(target, currentDir, true);
      if (!nextDir) return undefined;
      currentDir = nextDir;
    } else if (DELETE_RM_PROGRAMS.has(prog) || DELETE_UNLINK_PROGRAMS.has(prog)) {
      if (prevTerminator === '||') return undefined;
      const isUnlink = DELETE_UNLINK_PROGRAMS.has(prog);
      let dashDash = false;
      let operandCount = 0;
      for (const word of args) {
        if (!dashDash && word === '--') { dashDash = true; continue; }
        if (!isUnlink && !dashDash && operandCount === 0 && word !== '-' && word.startsWith('-')) {
          if (SAFE_RM_SHORT_FLAGS.test(word)) {
            if (/[rR]/.test(word)) recursive = true;
            if (/d/.test(word)) dirFlag = true;
            continue;
          }
          if (SAFE_RM_LONG_FLAGS.has(word)) {
            if (word === '--recursive') recursive = true;
            if (word === '--dir') dirFlag = true;
            continue;
          }
          return undefined;
        }
        if (!dashDash && operandCount > 0 && word !== '-' && word.startsWith('-')) return undefined;
        if (isUnlink && !dashDash && word !== '-' && word.startsWith('-')) return undefined;
        const resolved = resolveShellPath(word, currentDir, false);
        if (!resolved) return undefined;
        targets.add(resolved);
        operandCount += 1;
      }
      if (operandCount === 0 || (isUnlink && operandCount !== 1)) return undefined;
    } else if (READ_ONLY_CHECK_PROGRAMS.has(prog)) {
      if (prog === 'printf' && args.some((word) => PRINTF_STATE_WRITE_WORD.test(word))) return undefined;
      if (prog === '[' && args.at(-1) !== ']') return undefined;
    } else {
      return undefined;
    }

    prevTerminator = segment.terminator;
  }

  if (targets.size === 0) return undefined;
  return { recursive, dirFlag, targets: [...targets].sort() };
}

/**
 * 一个操作的指纹：工具名 + 账本形参数指纹；命令类另加「工具名 + 命令原文 + 执行位置」，
 * 以及纯文件删除命令的「已解析删除目标集合」指纹（跨 cd 与事后校验写法仍识得同一删除操作）。
 * 两样都没有的请求（工具体内直发、无 tool call id）不参与。
 */
function fingerprintsOf(
  request: Pick<PermissionRequest, 'tool' | 'argsFingerprint' | 'details' | 'sessionId' | 'parentToolUseId'>,
): string[] {
  const details = request.details as Record<string, unknown> | undefined;
  const command = typeof details?.command === 'string' ? details.command.trim() : '';
  const cwd = command && isBashToolName(request.tool)
    ? effectiveWorkingDirectory(request)
    : undefined;
  const deleteOp = command && isBashToolName(request.tool)
    ? extractPureDeleteOperation(command, cwd)
    : undefined;
  return [
    ...(request.argsFingerprint ? [`${request.tool}:args:${request.argsFingerprint}`] : []),
    ...(command ? [`${request.tool}:command:${hashLedgerFormArgs({ command, sourceId: details?.sourceId, at: details?.relativePathWithinSource })}`] : []),
    ...(deleteOp ? [`Bash:delete:${hashLedgerFormArgs(deleteOp)}`] : []),
  ];
}

/** 一次改向开始：这个会话上一次改向的记录作废，从此刻重新记。后台任务内 steer（如 steer_task 转发）保留会话已有的改向指纹。 */
export function beginSteerSupersede(
  sessionId: string | null | undefined,
  steerMessageId?: string,
  options?: { startsNewTurn?: boolean; preserveExisting?: boolean },
): void {
  if (!sessionId) return;
  const existing = options?.preserveExisting ? steers.get(sessionId) : undefined;
  if (existing) {
    logger.info('Steer recorded: preserving active steer fingerprints for background task steer', {
      sessionId,
      steerMessageId: steerMessageId ?? null,
      preservedFingerprints: existing.fingerprints.size,
    });
    return;
  }
  steers.set(sessionId, {
    steeredAt: Date.now(),
    ...(steerMessageId ? { steerMessageId } : {}),
    ...(options?.startsNewTurn ? { skipNextClear: true } : {}),
    fingerprints: new Set(),
  });
  logger.info('Steer recorded: approvals it voids are remembered until the next user message', { sessionId, steerMessageId: steerMessageId ?? null });
}

/** 当前会话是否正处在改向作废窗口内（用于无活跃前台轮次时同步作废并登记被撤回后台审批的指纹）。 */
export function hasActiveSteerSupersede(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId && steers.has(sessionId));
}

/** 这一轮是不是改向自己起的（同一条消息，或改向没带消息 id 时紧跟着的那一轮）。 */
export function isSteerStartedTurn(sessionId: string | null | undefined, userMessageId?: string): boolean {
  const entry = sessionId ? steers.get(sessionId) : undefined;
  if (!entry) return false;
  return userMessageId === undefined ? entry.skipNextClear === true : entry.steerMessageId === userMessageId;
}

/**
 * 改向作废了一张卡：记下它的操作指纹。各审批岛在作废时逐张调用。
 * 只记进已开始的改向（改向入口先 beginSteerSupersede）；没有改向在场的作废不留记录。
 */
export function noteSteerSuperseded(request: PermissionRequest): void {
  const entry = request.sessionId ? steers.get(request.sessionId) : undefined;
  if (!entry) return;
  const fingerprints = fingerprintsOf(request);
  for (const fingerprint of fingerprints) entry.fingerprints.add(fingerprint);
  if (fingerprints.length > 0) {
    logger.info('Steer superseded approval fingerprint recorded', {
      requestId: request.id,
      sessionId: request.sessionId,
      tool: request.tool,
      fingerprintCount: fingerprints.length,
    });
  }
}

/** 这个会话来了下一条用户消息：改向记录作废。改向本身起的那一轮（同一条消息）不算。 */
export function clearSteerSupersede(
  sessionId: string | null | undefined,
  userMessageId?: string,
  options?: { fromNewUserTurn?: boolean },
): void {
  if (!sessionId) return;
  const entry = steers.get(sessionId);
  if (!entry) return;
  if (entry.steerMessageId !== undefined && entry.steerMessageId === userMessageId) {
    entry.skipNextClear = false;
    return;
  }
  if (options?.fromNewUserTurn && entry.skipNextClear && userMessageId === undefined) {
    entry.skipNextClear = false;
    return;
  }
  steers.delete(sessionId);
}

/**
 * 改向之后同一操作又来要审批：不出卡，发一条已结算的 superseded 事件（步骤上显示「已被你的新消息
 * 取代」），按机器取消返回，并把「别原样再要」交给模型。
 */
export function refuseSupersededReRequest(
  request: PermissionRequest,
  emit: (event: AgentEvent) => void,
): PermissionAskResult | undefined {
  const entry = request.sessionId ? steers.get(request.sessionId) : undefined;
  const matched = entry
    ? fingerprintsOf(request).find((fingerprint) => entry.fingerprints.has(fingerprint))
    : undefined;
  if (!entry || !matched) return undefined;
  logger.info('Re-request after steer blocked as superseded', {
    requestId: request.id,
    sessionId: request.sessionId,
    tool: request.tool,
    parentToolUseId: request.parentToolUseId ?? null,
    matchKind: matched.split(':')[1] ?? 'unknown',
    msSinceSteer: Date.now() - entry.steeredAt,
  });
  try {
    emit({ type: 'permission_request', data: { ...request, resolved: true, decision: 'superseded' } });
  } catch (error) {
    logger.warn('Superseded re-request event could not be emitted; denying anyway', error);
  }
  return { approved: false, denialSource: 'cancelled', message: SUPERSEDED_RE_REQUEST_MODEL_TEXT };
}

/** 审批卡引用用户原话的锚点：锚在改向之前那句话上就不引用（那句话已被改向取代）。 */
export function quoteAnchorAfterSteer(sessionId: string | undefined, anchorMessageId: string | undefined): string | undefined {
  const entry = sessionId ? steers.get(sessionId) : undefined;
  if (!sessionId || !entry || !anchorMessageId || anchorMessageId === entry.steerMessageId) return anchorMessageId;
  try {
    const anchor = getDatabase().getMessageById(sessionId, anchorMessageId);
    if (anchor && anchor.timestamp < entry.steeredAt) {
      logger.info('Approval card quote dropped: its message predates a steer', { sessionId, anchorMessageId });
      return undefined;
    }
  } catch (error) {
    logger.warn('Steer quote check unavailable; keeping the anchor', { sessionId, error: String(error) });
  }
  return anchorMessageId;
}
