// ============================================================================
// Jev step quick type — the one production writer of typed values, shared by
// the browser step (jevBrowserStep.ts) and the desktop step (jevCuaStep.ts)
// ============================================================================

import type { JevTypeValueMiss } from '../../../shared/constants/jevQuestions';
import type { Logger } from '../../protocol/tools';

/**
 * 生成要输入控件的字面值。literalText：快模型输出被 token 上限截断时判为失败，
 * 半截值不输入表单。三种 miss 各带一条可区分的告警后交回主模型。
 */
export function createJevQuickType(args: {
  logPrefix: 'browser' | 'cua';
  logger: Pick<Logger, 'warn'>;
  abortSignal?: AbortSignal;
}): (prompt: string) => Promise<string | JevTypeValueMiss> {
  const { logPrefix, logger, abortSignal } = args;
  return async (prompt) => {
    const { quickTask } = await import('../../model/quickModel');
    const generated = await quickTask(prompt, 64, abortSignal, { literalText: true });
    if (!generated.success) {
      if (generated.failureReason === 'truncated_response') {
        logger.warn(`${logPrefix} jev step quick type returned truncated content`, {
          failureReason: generated.failureReason,
        });
        return { miss: 'type_value_truncated' };
      }
      logger.warn(`${logPrefix} jev step quick type failed`, {
        failureReason: generated.failureReason,
      });
      return { miss: 'type_value_request_failed' };
    }
    const value = (generated.content || '').trim();
    if (!value) {
      logger.warn(`${logPrefix} jev step quick type returned blank content`);
      return { miss: 'type_value_empty' };
    }
    return value;
  };
}
