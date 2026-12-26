import { describe, expect, it } from 'vitest';
import { lookupParkedApprovalClosureKey } from '../../../src/shared/parkedApprovalClosure';

/** Sentences stored before the table moved. Matching stays on these exact bytes. */
const STORED_SENTENCES = {
  expiredAfterRestart24h: '这一步等你确认超过 24 小时，已自动作废，没有执行。',
  workingDirectoryUnavailable: '这次对话没有工作目录，重启后无法安全执行，没有执行。',
  runEndedAfterRestart: '所属运行已结束，没有执行；下次触发会重新询问你。',
  argsUnavailable: '应用重启后找不到这一步的完整信息，为安全起见没有执行。',
} as const;

describe('lookupParkedApprovalClosureKey', () => {
  it('maps each pre-change Chinese sentence and rejects a one-character drift', () => {
    for (const [key, sentence] of Object.entries(STORED_SENTENCES)) {
      expect(lookupParkedApprovalClosureKey(sentence)).toBe(key);
      expect(lookupParkedApprovalClosureKey(`${sentence} `)).toBeNull();
    }
    expect(lookupParkedApprovalClosureKey(null)).toBeNull();
  });
});
