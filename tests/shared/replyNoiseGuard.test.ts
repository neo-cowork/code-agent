import { describe, expect, it } from 'vitest';
import {
  DUPLICATE_REPLY_WINDOW_MS,
  couldBecomeNoOutputSentinel,
  isNearDuplicateReply,
  isNoOutputSentinel,
  isWholeNoOutputSentinel,
} from '../../src/shared/utils/replyNoiseGuard';

describe('replyNoiseGuard — no-output sentinel & streaming lookahead', () => {
  it('recognizes bare, decorated, bracketed, CJK, and stray-token sentinels', () => {
    for (const sample of [
      'NO_OUTPUT',
      'no_output',
      'no output',
      '(no output)',
      'nothing to report.',
      '（无输出）',
      '**无输出**',
      '「没有输出」',
      '无内容',
      '（出力なし）',
      '(no output京)',
      '(no output dying)',
    ]) {
      expect(isWholeNoOutputSentinel(sample), sample).toBe(true);
      expect(isNoOutputSentinel(sample), sample).toBe(true);
    }
  });

  it('distinguishes trailing bracketed sentinel from whole sentinel and ignores real prose', () => {
    expect(isWholeNoOutputSentinel('Checked everything. (no output)')).toBe(false);
    expect(isNoOutputSentinel('Checked everything. (no output)')).toBe(true);
    expect(isNoOutputSentinel('Ran the checks and got (no output from the linter).')).toBe(false);
    expect(isNoOutputSentinel('')).toBe(false);
    expect(isNoOutputSentinel('   \n  ')).toBe(false);
  });

  it('holds streaming prefixes that could still become a no-output sentinel', () => {
    for (const partial of [
      '(',
      '（',
      '(no',
      '(no out',
      'NO_',
      'NO_OUT',
      'nothing to r',
      '（无',
      '（无输',
      '（无输出',
      '（无输出）',
      '（没有输',
      '(no output x',
    ]) {
      expect(couldBecomeNoOutputSentinel(partial), partial).toBe(true);
    }

    for (const real of [
      '',
      '   ',
      'hello world',
      '(note: fixed the bug)',
      '（好的，我这就处理）',
      'no output from the linter was unexpected',
    ]) {
      expect(couldBecomeNoOutputSentinel(real), real).toBe(false);
    }
  });
});

describe('replyNoiseGuard — near-duplicate reply detection', () => {
  it('detects exact and near-duplicate English and CJK replies within window', () => {
    const now = 1_700_000_000_000;
    expect(isNearDuplicateReply(
      'I have updated the configuration file and restarted the local server for you.',
      'I updated the configuration file and restarted the local server for you!',
      { candidateTimestampMs: now, previousTimestampMs: now - 30_000 },
    )).toBe(true);

    expect(isNearDuplicateReply(
      '我已经更新了配置文件，并且重新启动了本地服务，你可以直接验证了。',
      '我已经更新了配置文件，并重新启动了本地服务，你可以直接验证！',
      { candidateTimestampMs: now, previousTimestampMs: now - 60_000 },
    )).toBe(true);
  });

  it('does not flag repeats outside the configured time window', () => {
    const now = 1_700_000_000_000;
    const text = 'I have updated the configuration file and restarted the local server.';
    expect(isNearDuplicateReply(text, text, {
      candidateTimestampMs: now,
      previousTimestampMs: now - DUPLICATE_REPLY_WINDOW_MS - 1,
    })).toBe(false);
    expect(isNearDuplicateReply(text, text, {
      windowMs: 5_000,
      candidateTimestampMs: now,
      previousTimestampMs: now - 6_000,
    })).toBe(false);
  });

  it('never flags short confirmations like ok or 好的', () => {
    expect(isNearDuplicateReply('ok', 'ok')).toBe(false);
    expect(isNearDuplicateReply('好的', '好的')).toBe(false);
    expect(isNearDuplicateReply('收到，谢谢', '收到，谢谢')).toBe(false);
    expect(isNearDuplicateReply('Got it!', 'Got it!')).toBe(false);
  });

  it('does not flag a follow-up that quotes previous content and adds substantial new text', () => {
    const previous = 'The build failed on the migration script due to a missing column index.';
    const candidate = `${previous} After checking the schema history, I added the index in migration 042, ran the full integration suite across all three database drivers, verified query latency dropped from 480ms to 19ms, and opened a follow-up note for staging verification.`;
    expect(isNearDuplicateReply(candidate, previous)).toBe(false);
  });

  it('supports configurable overlapThreshold and dice/jaccard metrics', () => {
    const previous = 'The deployment completed successfully on staging cluster alpha.';
    const candidate = 'The deployment completed successfully on staging cluster beta now.';
    expect(isNearDuplicateReply(candidate, previous, {
      similarityMetric: 'dice',
      overlapThreshold: 0.7,
    })).toBe(true);
    expect(isNearDuplicateReply(candidate, previous, {
      similarityMetric: 'jaccard',
      overlapThreshold: 0.95,
    })).toBe(false);
  });
});
