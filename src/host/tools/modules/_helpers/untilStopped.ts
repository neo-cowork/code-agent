import type { ToolResult } from '../../../protocol/tools';

/**
 * 只读的慢活（抓网页、提炼正文）用：用户点停止就立刻返回 ABORTED，不等它跑完。
 * 活儿本身可能还在收尾，结果直接丢弃，所以不能拿来包会改动东西的操作。
 */
export async function untilStopped<T>(
  signal: AbortSignal,
  work: () => Promise<ToolResult<T>>,
): Promise<ToolResult<T>> {
  let onAbort!: () => void;
  const stopped = new Promise<ToolResult<T>>((resolve) => {
    onAbort = () => resolve({ ok: false, error: 'aborted', code: 'ABORTED' });
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([stopped, work()]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
