// 后台任务结果交给前台模型的文本：预算内整段送达；超预算 = 开头 + 存档指针（模型用
// read_tool_result_archive 读全文）。存档失败不静默：warn 可区分原因并保留旧的截断标记。
import type { Message } from '../../../shared/contract';
import { CUA_HAND_BACK_REMAINING_WORK, CUA_HAND_BACK_REPLY_ID_PREFIX } from '../../../shared/constants/cuaSensitiveStep';
import { createLogger } from '../infra/logger';
import { buildSpillNotice, spillToolResultArchive } from '../../utils/toolResultSpill';
import {
  SESSION_COMMAND_TASK_RESULT_CARD_MAX_CHARS,
  SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS,
  composeSessionCommandTaskResultText,
  normalizeSessionCommandTaskResultText,
} from '../../../shared/constants/sessionCommandCenter';

const logger = createLogger('TaskResultHandback');

export function composeTaskResultForModel(
  task: { id: string; sessionId: string },
  detail: string | undefined,
): string | undefined {
  const text = composeSessionCommandTaskResultText(detail);
  const normalized = normalizeSessionCommandTaskResultText(detail);
  if (!text || !normalized || !detail) return text;
  const chars = Array.from(normalized);
  if (chars.length <= SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS) return text;

  const archive = spillToolResultArchive({
    content: detail,
    toolName: 'background_task_result',
    sessionId: task.sessionId,
    toolCallId: task.id,
    reason: 'background-task-result',
  });
  if (!archive) {
    logger.warn('Background task result exceeded the model budget and could not be archived; kept truncated text', {
      taskId: task.id,
      reason: 'task_result_spill_failed',
      chars: chars.length,
    });
    return text;
  }
  const head = chars.slice(0, SESSION_COMMAND_TASK_RESULT_MODEL_MAX_CHARS).join('');
  return `${head}${buildSpillNotice(archive.archiveRef)}\n${handbackSentence(chars.length)}`;
}

/** The recorded hand-back is the automatic user-facing reply, including on projection retry. */
export function buildSensitiveStepTaskReply(
  taskId: string,
  report: string,
  status: 'completed' | 'failed' | 'cancelled',
  locale: 'zh' | 'en',
): Message {
  return {
    id: `${CUA_HAND_BACK_REPLY_ID_PREFIX}${taskId}`,
    role: 'assistant',
    content: status === 'failed' ? `${report}\n\n${CUA_HAND_BACK_REMAINING_WORK[locale]}` : report,
    timestamp: Date.now(),
  };
}

const TASK_RESULT_NO_APPROVAL_CLAIM_RULE = '本条不含审批次数统计；除上方已明确写出的停止原因外，汇报时不要对是否弹过确认卡、是否获批或由谁批准做任何说法。';

/**
 * 模型读到的一条消息正文。[任务结果] 行（metadata.backgroundTaskResult）落库只放结果本身——会话搜索与导出读的
 * 就是落库正文；「审批不下结论」这句只在投给模型时接在末尾。后续轮追问任务状态时模型读的是这一行：隐藏唤醒
 * 提示是 isMeta 消息，会话重载后不进模型历史，重启补投的结果行也没有唤醒轮。
 */
export function modelVisibleTaskResultContent(message: Pick<Message, 'role' | 'content' | 'metadata'>): string {
  if (message.role !== 'system' || !message.metadata?.backgroundTaskResult) return message.content;
  return `${message.content}\n${TASK_RESULT_NO_APPROVAL_CLAIM_RULE}`;
}

function handbackSentence(total: number): string {
  return `以上只是结果的开头（共 ${total} 字），完整结果已存档。如果用户需要全部内容，回答前先用 read_tool_result_archive 读取（artifact_id 填上面 archive= 后面的值）；不要把存档路径或编号原样告诉用户。`;
}

const HANDBACK_TAIL = /\n\[[^\n]*\]\n以上只是结果的开头（共 (\d+) 字），完整结果已存档。[^\n]*$/;

/** 卡片摘要：只剥掉末尾的存档提示（保留换行与其余正文），超 1500 封顶，total 报真实总长。 */
export function clampTaskResultCardSummary(text: string): string {
  const tail = HANDBACK_TAIL.exec(text);
  const body = tail ? text.slice(0, tail.index) : text;
  const prior = /…\(truncated, (\d+) chars total\)$/.exec(body);
  const total = tail ? Number(tail[1]) : prior ? Number(prior[1]) : Array.from(body).length;
  const chars = Array.from(body);
  if (chars.length <= SESSION_COMMAND_TASK_RESULT_CARD_MAX_CHARS && !tail) return body;
  return `${chars.slice(0, SESSION_COMMAND_TASK_RESULT_CARD_MAX_CHARS).join('')}…(truncated, ${total} chars total)`;
}
