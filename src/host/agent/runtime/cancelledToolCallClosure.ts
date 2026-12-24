import type { Message, ToolCall, ToolResult } from '../../../shared/contract';
import { ASK_USER_QUESTION_TOOL_NAMES } from '../../../shared/constants/tools';
import { SCRIPT_RUNTIME } from '../../../shared/constants/scriptRuntime';
import { buildProgramOutcome } from '../scriptRuntime/programOutcome';
import { serializeToolResultsForModel } from '../../tools/toolResultMessageContent';
import { consumeCancelledProgramOutcome } from './toolResultLifecycle';

const CANCELLED_TOOL_CALL_PLACEHOLDER =
  '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]';

/**
 * 崩溃清算占位（逐字保持历史串，renderer/e2e 按文本识别，不得改写）。
 * 不分层：begin 写入链路全层 fail-safe 吞错（toolExecutionLedger.begin 的 catch →
 * databaseService.appendToolExecutionBegin 未就绪/只读静默、BUSY/磁盘满仅 warn），
 * 「账本无 begin 行」推不出「从未执行」，只能一律按结果未知处理（N-CRASH-OUTCOME-TIERS 返修 r1）。
 */
const INTERRUPTED_TOOL_CALL_PLACEHOLDER =
  'interrupted: process crashed before a result was recorded; do not assume it ran or succeeded';

/**
 * 提问卡（AskUserQuestion）被崩溃清算时追加给模型的一句。只看占位句，续跑的模型会读成
 * 「提问卡本身崩了、再调还会崩」，再加上 Bash 描述里「不要原样重跑命令」，于是改在正文里
 * 用 (!send) 链接提问（N-FIX-RESUMED-RUN-CRASH-SETTLE-TEXT-MISLEADS-QUESTION-CARD）。
 * 占位句原样保留为前缀：renderer 按 includes 识别「已中断」不受影响。
 */
const INTERRUPTED_QUESTION_CALL_NOTE =
  'It was the previous app process that stopped, not this question card, so the question was never answered; '
  + 'if you still need the answer, call this same tool again with the same question (that is not a rerun of a failed command), '
  + 'and do not ask it in your reply text or as (!send) links instead.';

/** 崩溃清算写给某个工具调用的结果文本：提问工具追加上面那句，其余工具仍是原占位句。 */
export function interruptedToolCallSettleText(toolName: string): string {
  return ASK_USER_QUESTION_TOOL_NAMES.some((name) => name === toolName)
    ? `${INTERRUPTED_TOOL_CALL_PLACEHOLDER}. ${INTERRUPTED_QUESTION_CALL_NOTE}`
    : INTERRUPTED_TOOL_CALL_PLACEHOLDER;
}

interface ToolCallClosureInput<TPersistResult extends void | Promise<void>> {
  messages: readonly Message[];
  assistantMessage: Message;
  toolCalls: readonly ToolCall[];
  persistMessage: (message: Message) => TPersistResult;
  /** 每个未闭合调用的结果文本；缺省为取消占位句。 */
  placeholderFor?: (toolCall: ToolCall) => string;
  messageIdSuffix?: string;
}

export function persistCancelledToolCallClosures<TPersistResult extends void | Promise<void>>(
  input: ToolCallClosureInput<TPersistResult>,
): TPersistResult | void {
  const completedToolCallIds = new Set(
    input.messages
      .filter((message) => message.role === 'tool')
      .flatMap((message) => message.toolResults ?? [])
      .map((result) => result.toolCallId),
  );
  const missingToolCalls = input.toolCalls.filter(
    (toolCall) => !completedToolCallIds.has(toolCall.id),
  );
  if (missingToolCalls.length === 0) return;

  const closureResults: ToolResult[] = missingToolCalls.map((toolCall) => {
    const isProgram = toolCall.name.trim().toLowerCase() === SCRIPT_RUNTIME.PROGRAMMATIC_PARENT;
    if (isProgram) {
      const recorded = consumeCancelledProgramOutcome(toolCall.id);
      const isInterrupted = input.messageIdSuffix === 'interrupted-tool-results';
      const programOutcome = recorded ?? buildProgramOutcome({
        ok: false,
        errorCode: isInterrupted ? 'INTERRUPTED' : 'CANCELLED',
        terminal: isInterrupted ? 'PROCESS_EXIT' : 'STOPPED',
        settled: !isInterrupted,
        cancelled: !isInterrupted,
      });
      return {
        toolCallId: toolCall.id,
        success: false,
        error: input.placeholderFor?.(toolCall) ?? CANCELLED_TOOL_CALL_PLACEHOLDER,
        duration: 0,
        metadata: {
          programOutcome,
          ...(programOutcome.untrusted ? { memoryTainted: true } : {}),
        },
      };
    }
    return {
      toolCallId: toolCall.id,
      success: false,
      error: input.placeholderFor?.(toolCall) ?? CANCELLED_TOOL_CALL_PLACEHOLDER,
      duration: 0,
    };
  });
  return input.persistMessage({
    id: `${input.assistantMessage.id}:${input.messageIdSuffix ?? 'cancelled-tool-results'}`,
    role: 'tool',
    content: closureResults.some((r) => r.metadata?.programOutcome)
      ? serializeToolResultsForModel(closureResults)
      : JSON.stringify(closureResults),
    timestamp: Date.now(),
    toolResults: closureResults,
    ...(input.assistantMessage.isMeta ? { isMeta: true } : {}),
  });
}
