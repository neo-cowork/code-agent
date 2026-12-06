import type { MessageMetadata } from '../../../shared/contract';

type RelayedInputSource = NonNullable<MessageMetadata['relayedInput']>['source'];

/**
 * 宿主替模型转交的输入（后台任务说明、回写通知）落库时带的来源标记。
 * 只进存档元数据：模型收到的正文与请求一字不变，读「用户原话」的地方据此跳过。
 */
export function relayedInputMetadata(
  source: RelayedInputSource,
  task: { id: string; title?: string },
): MessageMetadata {
  return { relayedInput: { source, taskId: task.id, ...(task.title ? { title: task.title } : {}) } };
}
