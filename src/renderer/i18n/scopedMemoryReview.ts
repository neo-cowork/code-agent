// 作用域记忆（专家 / 项目）手动编辑冲突审阅文案（与 memoryConfirm.ts 同口径，独立文件避免与并行单据冲突）。
import type { Language } from './index';

interface ScopedMemoryReviewCopy {
  pendingTitle: string;
  approve: string;
  reject: string;
  staleHint: string;
  reviewFailed: string;
  staleError: string;
  alreadyHandledError: string;
  skippedReasons: Record<string, string>;
}

const ZH: ScopedMemoryReviewCopy = {
  pendingTitle: '待确认的更新建议',
  approve: '采纳新内容',
  reject: '保留当前版本',
  staleHint: '原记忆此后已被修改，这条建议已过期，不能直接覆盖。',
  reviewFailed: '处理失败，请重试',
  staleError: '原记忆已经更新，这条建议已过期，不能直接覆盖。',
  alreadyHandledError: '这条建议已经处理过了。',
  skippedReasons: {
    'stale-base': '原记忆已更新，建议已过期',
    'not-candidate': '该建议已处理',
  },
};

const EN: ScopedMemoryReviewCopy = {
  pendingTitle: 'Pending update suggestion',
  approve: 'Accept change',
  reject: 'Keep current version',
  staleHint: 'The active entry changed after this suggestion was created, so it can no longer replace it.',
  reviewFailed: 'Could not complete review. Please try again.',
  staleError: 'The active entry has already changed, so this suggestion is stale and cannot overwrite it.',
  alreadyHandledError: 'This suggestion has already been reviewed.',
  skippedReasons: {
    'stale-base': 'the active entry changed; suggestion is stale',
    'not-candidate': 'already reviewed',
  },
};

export function getScopedMemoryReviewCopy(language: Language): ScopedMemoryReviewCopy {
  return language === 'en' ? EN : ZH;
}
