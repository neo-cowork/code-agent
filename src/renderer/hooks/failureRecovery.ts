import type { Message } from '@shared/contract';
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { isDelegationTool } from '../utils/agentActivity';
import { classifyToolCall } from '../utils/humanizeToolStep';

type ToolCallNode = NonNullable<TraceNode['toolCall']>;

/** 联网检索类工具：换搜索源/换抓取方式重试是常态恢复模式。 */
function isRetrievalTool(name: string | undefined): boolean {
  if (!name) return false;
  return /web|search|fetch|tavily|exa|perplexity|brave/i.test(name);
}

/**
 * 系统关卡拦下的调用（host 封口行带 metadata.bounced）：用户无法对它采取任何动作，
 * 之后只要这一轮给出了答案就不该再顶红。判据主要是 bounced 标记（真实的 Bash 失败不受影响），
 * 但派发/委托步骤（isDelegationTool）从未真正启动子任务，后续正文或其它成功不能算已恢复。
 */
function isGateBounce(toolCall: ToolCallNode): boolean {
  // A call handed to a background task is not a failure a later success fixed: its state comes from that task.
  // A bounced hand-off tool never ran its delegated work, so later text or other successes do not recover it.
  return toolCall.metadata?.bounced === true
    && toolCall.metadata.code !== 'HANDED_OFF_TO_BACKGROUND'
    && toolCall.metadata.code !== 'GOAL_COMPLETION_BATCH_SKIPPED'
    && !(toolCall.name && isDelegationTool(toolCall.name));
}

/** 失败的工具调用在「之后出现成功标志」时是否可降级为已恢复。 */
export function isRecoverableAfterLaterSuccess(toolCall: ToolCallNode): boolean {
  return toolCall.metadata?.code !== 'GOAL_COMPLETION_BATCH_SKIPPED'
    && (isRetrievalTool(toolCall.name) || isGateBounce(toolCall));
}

/** 只读查看：读文件、列文件夹、搜索、看文件信息。 */
const READ_STEP_CATEGORIES = new Set<string>(['read', 'listDir', 'search', 'fileStat']);

function isSuccessfulReadStep(node: TraceNode): boolean {
  const call = node.toolCall;
  return node.type === 'tool_call' && call?.success === true
    && READ_STEP_CATEGORIES.has(classifyToolCall(call.name, call.args));
}

function isRecoveredWakeBounce(node: TraceNode): boolean {
  const call = node.toolCall;
  return node.type === 'tool_call' && call?.recovered === true
    && call.metadata?.backgroundWake === true && isGateBounce(call);
}

/**
 * 后台任务结束后的隐藏汇报轮（host 在被拦下的那批调用上标 metadata.backgroundWake）：模型先试了这一轮
 * 工具面以外的动作，随即用只读查看核对了结果并给出答案——那条「没有执行」不是用户交代的事，整行不投影，
 * 连折叠行也不留。只在同一汇报轮里、封口行之后先有成功的只读查看、再有非空答案时才去掉；缺一样照旧显示。
 * 每条 user 消息（含隐藏的汇报输入）开一段 run：别的汇报轮的成功不替这一轮作证。真实失败不受影响。
 * 须在 markRecoveredFailures 之后调用。
 */
export function dropSelfCorrectedWakeBounces(turns: TraceTurn[], messages: readonly Message[]): void {
  const runByMessageId = new Map<string, number>();
  let run = 0;
  for (const message of messages) {
    if (message.role === 'user') run += 1;
    runByMessageId.set(message.id, run);
  }
  for (const turn of turns) {
    const answeredRuns = new Set<number | undefined>();
    const checkedRuns = new Set<number | undefined>();
    const dropped = new Set<TraceNode>();
    // 从后往前扫：到达封口行时，checkedRuns 已表示它之后是否有「只读查看成功 → 非空答案」。
    for (let index = turn.nodes.length - 1; index >= 0; index -= 1) {
      const node = turn.nodes[index];
      const nodeRun = node.messageId === undefined ? undefined : runByMessageId.get(node.messageId);
      if (node.type === 'assistant_text' && node.content.trim()) answeredRuns.add(nodeRun);
      else if (answeredRuns.has(nodeRun) && isSuccessfulReadStep(node)) checkedRuns.add(nodeRun);
      else if (checkedRuns.has(nodeRun) && isRecoveredWakeBounce(node)) dropped.add(node);
    }
    if (dropped.size > 0) turn.nodes = turn.nodes.filter((node) => !dropped.has(node));
  }
}
