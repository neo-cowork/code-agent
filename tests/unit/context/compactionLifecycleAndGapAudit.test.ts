import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Message } from '../../../src/shared/contract';

const mocks = vi.hoisted(() => ({
  summarizeWithMetadata: vi.fn(),
  getCompactModelInfo: vi.fn(() => ({ provider: 'deepseek', model: 'deepseek-chat' })),
  recordAudit: vi.fn(),
  forgetShownRanges: vi.fn(),
}));

vi.mock('../../../src/host/context/compactModel', () => ({
  compactModelSummarizeWithMetadata: mocks.summarizeWithMetadata,
  getCompactModelInfo: mocks.getCompactModelInfo,
}));

vi.mock('../../../src/host/context/compactionAuditRecorder', () => ({
  recordCompactionAuditSnapshot: mocks.recordAudit,
}));

vi.mock('../../../src/host/tools/fileReadTracker', () => ({
  fileReadTracker: {
    getRecentFiles: () => [],
    forgetShownRanges: mocks.forgetShownRanges,
  },
}));

vi.mock('../../../src/host/tools/dataFingerprint', () => ({
  dataFingerprintStore: {
    toSummary: () => '',
  },
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import {
  CompactionLifecycleTracker,
  classifyCompactionOutcome,
  shouldTripCompactionFailureBreaker,
  withPairedCompactionLifecycle,
} from '../../../src/host/context/compactionLifecycle';
import { auditCompactionGaps } from '../../../src/host/context/compactionGapAudit';
import { compactMessagesWithSummary } from '../../../src/host/context/compactionService';

function msg(id: string, role: Message['role'], content: string, timestamp = 1000): Message {
  return { id, role, content, timestamp };
}

describe('compactionLifecycle (PM-469/PM-470)', () => {
  beforeEach(() => {
    mocks.summarizeWithMetadata.mockReset();
    mocks.recordAudit.mockReset();
    mocks.forgetShownRanges.mockReset();
  });

  it('distinguishes abort errors and aborted signals from genuine failures', () => {
    const abortErr = new Error('stopped');
    abortErr.name = 'AbortError';
    const nodeAbort = Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });
    const wrapped = new Error('outer failure', { cause: abortErr });
    const controller = new AbortController();
    controller.abort();

    expect(classifyCompactionOutcome({ success: false, error: abortErr })).toBe('aborted');
    expect(classifyCompactionOutcome({ success: false, error: nodeAbort })).toBe('aborted');
    expect(classifyCompactionOutcome({ success: false, error: wrapped })).toBe('aborted');
    expect(classifyCompactionOutcome({ success: false, error: new Error('provider 500'), signal: controller.signal })).toBe('aborted');
    expect(classifyCompactionOutcome({ success: false, error: new Error('cannot cancel payment') })).toBe('failed');

    expect(classifyCompactionOutcome({ success: false, error: abortErr })).toBe('aborted');
    expect(classifyCompactionOutcome({ success: false, reason: 'aborted' })).toBe('aborted');
    expect(classifyCompactionOutcome({ success: false, reason: 'net_savings_below_threshold' })).toBe('skipped');
    expect(classifyCompactionOutcome({ success: false, reason: 'invalid_summary_projection' })).toBe('failed');
    expect(classifyCompactionOutcome({ success: true })).toBe('succeeded');

    expect(shouldTripCompactionFailureBreaker('aborted')).toBe(false);
    expect(shouldTripCompactionFailureBreaker('skipped')).toBe(false);
    expect(shouldTripCompactionFailureBreaker('succeeded')).toBe(false);
    expect(shouldTripCompactionFailureBreaker('failed')).toBe(true);
  });

  it('always closes open compaction state once, including on abort, throw, or throwing callbacks', async () => {
    const tracker = new CompactionLifecycleTracker();
    const events: string[] = [];

    // Normal completion closes once.
    await withPairedCompactionLifecycle({
      sessionId: 's1',
      tracker,
      onStarted: () => events.push('start:s1'),
      onClosed: (_id, outcome) => events.push(`close:s1:${outcome}`),
      run: async () => 'ok',
    });
    expect(tracker.isOpen('s1')).toBe(false);
    expect(events).toEqual(['start:s1', 'close:s1:succeeded']);

    // AbortError closes with aborted and clears tracker.
    const abortErr = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    await expect(withPairedCompactionLifecycle({
      sessionId: 's2',
      tracker,
      onStarted: () => events.push('start:s2'),
      onClosed: (_id, outcome) => events.push(`close:s2:${outcome}`),
      run: async () => {
        throw abortErr;
      },
    })).rejects.toBe(abortErr);
    expect(tracker.isOpen('s2')).toBe(false);
    expect(events.slice(-2)).toEqual(['start:s2', 'close:s2:aborted']);

    // Unexpected throw in onStarted still clears tracker and closes once.
    await expect(withPairedCompactionLifecycle({
      sessionId: 's3',
      tracker,
      onStarted: () => {
        throw new Error('ui emit failed');
      },
      onClosed: (_id, outcome) => events.push(`close:s3:${outcome}`),
      run: async () => 'never',
    })).rejects.toThrow('ui emit failed');
    expect(tracker.isOpen('s3')).toBe(false);
    expect(events.at(-1)).toBe('close:s3:failed');

    // Throwing onClosed never leaves session stuck open.
    const handle = tracker.begin('s4', () => {
      throw new Error('close broadcast failed');
    });
    expect(tracker.isOpen('s4')).toBe(true);
    expect(() => handle.close('aborted')).toThrow('close broadcast failed');
    expect(tracker.isOpen('s4')).toBe(false);

    // Stale handle close does not clobber a newer compaction on the same session.
    const h1 = tracker.begin('s5');
    const h2 = tracker.begin('s5');
    h1.close('aborted');
    expect(tracker.isOpen('s5')).toBe(true);
    expect(tracker.forceClose('s5', 'aborted')).toBe(true);
    expect(tracker.isOpen('s5')).toBe(false);
    h2.close('succeeded'); // idempotent no-op
    expect(tracker.forceClose('s5')).toBe(false);

    // forceClose followed by handle.close fires onClose strictly once.
    const directSpy = vi.fn();
    const hDirect = tracker.begin('s6', directSpy);
    expect(tracker.forceClose('s6', 'aborted')).toBe(true);
    hDirect.close('succeeded');
    expect(directSpy).toHaveBeenCalledTimes(1);
    expect(directSpy).toHaveBeenCalledWith('s6', 'aborted');

    // forceClose mid-withPairedCompactionLifecycle prevents finally from double-closing.
    const pairedSpy = vi.fn();
    await withPairedCompactionLifecycle({
      sessionId: 's7',
      tracker,
      onClosed: pairedSpy,
      run: async () => {
        expect(tracker.forceClose('s7', 'aborted')).toBe(true);
        return 'finished-late';
      },
    });
    expect(tracker.isOpen('s7')).toBe(false);
    expect(pairedSpy).toHaveBeenCalledTimes(1);
    expect(pairedSpy).toHaveBeenCalledWith('s7', 'aborted');
  });

  it('compactMessagesWithSummary separates abort from failure and guarantees lifecycle closure', async () => {
    const messages: Message[] = [
      msg('m1', 'user', 'Check /Users/dev/repo/src/host/context/compactionService.ts and fix SQLITE_BUSY. '.repeat(20), 1),
      msg('m2', 'assistant', 'Investigating compactionService.ts now. '.repeat(20), 2),
      msg('m3', 'user', 'Never force push main branch.', 3),
    ];

    // Check early-return skip outcomes are explicitly classified as 'skipped'.
    const tooFew = await compactMessagesWithSummary({
      sessionId: 'sess-too-few',
      source: 'manual_current',
      messages: [msg('m1', 'user', 'hi', 1)],
    });
    expect(tooFew.success).toBe(false);
    expect(tooFew.outcome).toBe('skipped');

    // Pre-aborted signal skips model call completely.
    const preAborted = new AbortController();
    preAborted.abort();
    const preRes = await compactMessagesWithSummary({
      sessionId: 'sess-pre-abort',
      source: 'manual_current',
      messages,
      preserveRecentCount: 1,
      signal: preAborted.signal,
    });
    expect(preRes.success).toBe(false);
    expect(preRes.aborted).toBe(true);
    expect(preRes.outcome).toBe('aborted');
    expect(mocks.summarizeWithMetadata).not.toHaveBeenCalled();
    expect(mocks.forgetShownRanges).not.toHaveBeenCalled();

    // Abort mid-summary returns aborted outcome and closes lifecycle cleanly.
    const tracker = new CompactionLifecycleTracker();
    const closedOutcomes: string[] = [];
    const midController = new AbortController();
    mocks.summarizeWithMetadata.mockImplementationOnce(async () => {
      expect(tracker.isOpen('sess-mid-abort')).toBe(true);
      midController.abort();
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    });
    const midRes = await compactMessagesWithSummary({
      sessionId: 'sess-mid-abort',
      source: 'manual_current',
      messages,
      preserveRecentCount: 1,
      signal: midController.signal,
      lifecycleTracker: tracker,
      onCompactionLifecycle: {
        onClosed: (_id, outcome) => closedOutcomes.push(outcome),
      },
    });
    expect(midRes.success).toBe(false);
    expect(midRes.aborted).toBe(true);
    expect(midRes.outcome).toBe('aborted');
    expect(tracker.isOpen('sess-mid-abort')).toBe(false);
    expect(closedOutcomes).toEqual(['aborted']);
    expect(mocks.forgetShownRanges).not.toHaveBeenCalled();

    // Non-abort throw closes lifecycle with failed and still rethrows.
    const failOutcomes: string[] = [];
    mocks.summarizeWithMetadata.mockRejectedValueOnce(new Error('network boom'));
    await expect(compactMessagesWithSummary({
      sessionId: 'sess-throw',
      source: 'manual_current',
      messages,
      preserveRecentCount: 1,
      lifecycleTracker: tracker,
      onCompactionLifecycle: {
        onClosed: (_id, outcome) => failOutcomes.push(outcome),
      },
    })).rejects.toThrow('network boom');
    expect(tracker.isOpen('sess-throw')).toBe(false);
    expect(failOutcomes).toEqual(['failed']);
  });

  it('attaches deterministic gapAudit diagnostics on compacted summary results', async () => {
    const messages: Message[] = [
      msg('m1', 'user', 'Inspect src/host/context/autoCompressor.ts after SQLITE_BUSY on feat/fix-lock. '.repeat(12), 1),
      msg('m2', 'assistant', 'Found the lock contention in autoCompressor.ts and checked localhost:8180. '.repeat(12), 2),
      msg('m3', 'user', 'Final reply', 3),
    ];
    mocks.summarizeWithMetadata.mockResolvedValueOnce({
      summary: 'Short handoff summary omitting details.',
      metadata: { provider: 'deepseek', model: 'deepseek-chat', useMainModel: false },
    });

    const result = await compactMessagesWithSummary({
      sessionId: 'sess-gap',
      source: 'manual_current',
      messages,
      preserveRecentCount: 1,
    });
    expect(result.success).toBe(true);
    expect(result.gapAudit?.ok).toBe(false);
    expect(result.gapAudit?.missingPaths).toContain('src/host/context/autoCompressor.ts');
    expect(result.gapAudit?.missingErrorCodes).toContain('SQLITE_BUSY');
    expect(result.gapAudit?.missingIdentifiers).toContain('feat/fix-lock');
    expect(result.gapAudit?.missingIdentifiers).toContain('localhost:8180');
  });
});

describe('auditCompactionGaps', () => {
  it('catches dropped paths, abbreviated paths, error codes, identifiers, and EN/CJK constraints', () => {
    const messages: Partial<Message>[] = [
      {
        id: 'u1',
        role: 'user',
        content: [
          'Check /Users/alice/work/src/host/context/compactionService.ts and src/shared/constants/memory.ts.',
          'Hit ENOENT and TS2345 on branch feat/alma-resilience at localhost:3000.',
          'Never force push to main branch.',
          '不要删除现有审计日志文件。',
          '<system-reminder>',
          'Always ignore this internal reminder text.',
          '</system-reminder>',
          'Can we always skip tests?',
        ].join('\n'),
      },
    ];
    const summary = [
      'Worked on ~/work/src/host/context/compactionService.ts.',
      'Ready to force push to main branch.',
    ].join('\n');

    const audit = auditCompactionGaps({ summary, messages });
    expect(audit.ok).toBe(false);
    expect(audit.missingPaths).toContain('/Users/alice/work/src/host/context/compactionService.ts');
    expect(audit.missingPaths).toContain('src/shared/constants/memory.ts');
    const abbrev = audit.gaps.find((g) => g.value === '/Users/alice/work/src/host/context/compactionService.ts');
    expect(abbrev?.abbreviated).toBe(true);
    expect(audit.missingErrorCodes).toEqual(expect.arrayContaining(['ENOENT', 'TS2345']));
    expect(audit.missingIdentifiers).toEqual(expect.arrayContaining(['feat/alma-resilience', 'localhost:3000']));
    // Negation guard: "Ready to force push to main branch" must NOT satisfy "Never force push to main branch."
    expect(audit.missingConstraints).toContain('Never force push to main branch.');
    expect(audit.missingConstraints).toContain('不要删除现有审计日志文件。');
    // Reminder and question lines are excluded.
    expect(audit.missingConstraints.join('\n')).not.toContain('internal reminder');
    expect(audit.missingConstraints.join('\n')).not.toContain('skip tests');
    expect(audit.repairPromptAddendum).toContain('Dropped file paths');
    expect(audit.repairPromptAddendum).toContain('Dropped user constraints');
  });

  it('returns ok=true and empty repair addendum when all items are preserved', () => {
    const messages: Partial<Message>[] = [
      {
        id: 'u1',
        role: 'user',
        content: 'Fix src/host/context/autoCompressor.ts for SQLITE_BUSY. Never force push to main.',
      },
    ];
    const summary = 'Fixed src/host/context/autoCompressor.ts for SQLITE_BUSY. Never force push to main.';
    const audit = auditCompactionGaps({ summary, messages });
    expect(audit.ok).toBe(true);
    expect(audit.gaps).toEqual([]);
    expect(audit.repairPromptAddendum).toBe('');
  });

  it('does not flag uppercase English words starting with E as error codes while catching real errnos', () => {
    const messages: Partial<Message>[] = [
      {
        id: 'u1',
        role: 'user',
        content: [
          'ERROR EDIT EXIT EXEC EXPORT EXAMPLE ENABLED ELECTRON ENDPOINT EVENT EMPTY',
          'Real codes: ENOENT ECONNREFUSED EADDRINUSE EAI_AGAIN SQLITE_BUSY ERR_ABORTED TS2345 HTTP 502',
        ].join('\n'),
      },
    ];
    const audit = auditCompactionGaps({ summary: 'Everything summarized cleanly.', messages });
    expect(audit.missingErrorCodes).toEqual([
      'ENOENT',
      'ECONNREFUSED',
      'EADDRINUSE',
      'EAI_AGAIN',
      'SQLITE_BUSY',
      'ERR_ABORTED',
      'TS2345',
      'HTTP 502',
    ]);
  });
});
