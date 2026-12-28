// ============================================================================
// L1: Tool Result Budget Tests
// ============================================================================

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  applyToolResultBudget,
  resolveToolResultBudget,
} from '../../../../src/host/context/layers/toolResultBudget';
import { CompressionState } from '../../../../src/host/context/compressionState';
import { estimateTokens } from '../../../../src/host/context/tokenEstimator';
import { SPILL_NOTICE_MARKER, readToolResultArchive } from '../../../../src/host/utils/toolResultSpill';
import { buildProgramOutcome } from '../../../../src/host/agent/scriptRuntime/programOutcome';
import { parseProgramOutcome } from '../../../../src/host/agent/scriptRuntime/programOutcomePure';

// mock factory 与测试体各自计算同一确定性路径（避免 vi.hoisted 跨作用域引用）
const spillTestRoot = path.join(os.tmpdir(), `neo-budget-spill-test-${process.pid}`);

vi.mock('../../../../src/host/config/configPaths', async () => {
  const osMod = await import('os');
  const pathMod = await import('path');
  return {
    getUserConfigDir: () => pathMod.join(osMod.tmpdir(), `neo-budget-spill-test-${process.pid}`),
  };
});

type TestMessage = {
  id: string;
  role: string;
  content: string;
  toolCallId?: string;
  toolName?: string;
  resultBudgetTokens?: number;
};

function makeToolMsg(id: string, content: string): TestMessage {
  return { id, role: 'tool', content };
}

function makeAssistantMsg(id: string, content: string, toolCallId?: string): TestMessage {
  return { id, role: 'assistant', content, toolCallId };
}

function makeUserMsg(id: string, content: string): TestMessage {
  return { id, role: 'user', content };
}

/** Generate text of approximately `targetTokens` tokens. */
function makeText(targetTokens: number): string {
  // ~4 chars per token for English text
  return 'word '.repeat(targetTokens);
}

describe('applyToolResultBudget', () => {
  let state: CompressionState;

  beforeEach(() => {
    state = new CompressionState();
  });

  // --------------------------------------------------------------------------
  // Short messages — should not be truncated
  // --------------------------------------------------------------------------
  describe('messages within budget', () => {
    it('should not truncate tool result under 2000 tokens', () => {
      const msg = makeToolMsg('t1', 'short result');
      applyToolResultBudget([msg], state);
      expect(msg.content).toBe('short result');
      expect(state.getCommitLog()).toHaveLength(0);
    });

    it('should not truncate user messages', () => {
      const content = makeText(3000);
      const msg = makeUserMsg('u1', content);
      applyToolResultBudget([msg], state);
      expect(msg.content).toBe(content);
      expect(state.getCommitLog()).toHaveLength(0);
    });

    it('should not truncate assistant messages without toolCallId', () => {
      const content = makeText(3000);
      const msg = makeAssistantMsg('a1', content);
      applyToolResultBudget([msg], state);
      expect(msg.content).toBe(content);
      expect(state.getCommitLog()).toHaveLength(0);
    });
  });

  // --------------------------------------------------------------------------
  // Messages that exceed budget — should be truncated
  // --------------------------------------------------------------------------
  describe('truncation', () => {
    it('should truncate tool result over 2000 tokens', () => {
      const bigContent = makeText(3000);
      const originalTokens = estimateTokens(bigContent);
      expect(originalTokens).toBeGreaterThan(2000);

      const msg = makeToolMsg('t1', bigContent);
      applyToolResultBudget([msg], state);

      const truncatedTokens = estimateTokens(msg.content);
      expect(truncatedTokens).toBeLessThanOrEqual(2200); // some flex for markers
      expect(msg.content).not.toBe(bigContent);
    });

    it('should truncate assistant message with toolCallId', () => {
      const bigContent = makeText(3000);
      const msg = makeAssistantMsg('a1', bigContent, 'call_123');
      applyToolResultBudget([msg], state);
      expect(estimateTokens(msg.content)).toBeLessThan(estimateTokens(bigContent));
    });

    it('should write a commit with correct layer and operation', () => {
      const msg = makeToolMsg('t1', makeText(3000));
      applyToolResultBudget([msg], state);

      const commits = state.getCommitLog();
      expect(commits).toHaveLength(1);
      expect(commits[0].layer).toBe('tool-result-budget');
      expect(commits[0].operation).toBe('truncate');
      expect(commits[0].targetMessageIds).toEqual(['t1']);
    });

    it('should record originalTokens and truncatedTokens in metadata', () => {
      const bigContent = makeText(3000);
      const originalTokens = estimateTokens(bigContent);

      const msg = makeToolMsg('t1', bigContent);
      applyToolResultBudget([msg], state);

      const commit = state.getCommitLog()[0];
      expect(commit.metadata?.originalTokens).toBeGreaterThan(2000);
      expect(commit.metadata?.truncatedTokens).toBeLessThan(originalTokens);
      expect(typeof commit.metadata?.originalTokens).toBe('number');
      expect(typeof commit.metadata?.truncatedTokens).toBe('number');
    });

    it('should write one commit per truncated message', () => {
      const msgs = [
        makeToolMsg('t1', makeText(3000)),
        makeToolMsg('t2', 'small'),
        makeToolMsg('t3', makeText(2500)),
      ];
      applyToolResultBudget(msgs, state);

      const commits = state.getCommitLog();
      expect(commits).toHaveLength(2);
      expect(commits[0].targetMessageIds).toEqual(['t1']);
      expect(commits[1].targetMessageIds).toEqual(['t3']);
    });
  });

  // --------------------------------------------------------------------------
  // Cross-evaluation idempotency — pipeline 每轮从原始 transcript 重建全文浅拷贝，
  // state 跨轮复用。此前 alreadyBudgeted 命中即跳过，导致截断只对当轮生效，
  // 次轮全文原样回流 API view。
  // --------------------------------------------------------------------------
  describe('cross-evaluation re-truncation', () => {
    it('re-truncates a previously budgeted result when fresh full content reappears', () => {
      const bigContent = makeText(3000);
      const turn1Msg = makeToolMsg('t1', bigContent);
      applyToolResultBudget([turn1Msg], state);
      expect(estimateTokens(turn1Msg.content)).toBeLessThanOrEqual(2200);

      // 下一轮：同 id、全文内容的新对象 + 复用同一 state
      const turn2Msg = makeToolMsg('t1', bigContent);
      applyToolResultBudget([turn2Msg], state);
      expect(estimateTokens(turn2Msg.content)).toBeLessThanOrEqual(2200);
    });

    it('does not write duplicate commits for the same message across evaluations', () => {
      const bigContent = makeText(3000);
      applyToolResultBudget([makeToolMsg('t1', bigContent)], state);
      applyToolResultBudget([makeToolMsg('t1', bigContent)], state);
      expect(state.getCommitLog()).toHaveLength(1);
    });

    it('leaves already-truncated (under-budget) content untouched on re-evaluation', () => {
      const msg = makeToolMsg('t1', makeText(3000));
      applyToolResultBudget([msg], state);
      const truncated = msg.content;
      applyToolResultBudget([msg], state);
      expect(msg.content).toBe(truncated);
    });
  });

  // --------------------------------------------------------------------------
  // Code block preservation
  // --------------------------------------------------------------------------
  describe('code block preservation', () => {
    it('should preserve code block when truncating', () => {
      const codeBlock = '```typescript\nconst x = 1;\nconst y = 2;\n```';
      const preamble = 'Here is the result:\n';
      const padding = makeText(2500);
      const content = preamble + codeBlock + '\n' + padding;

      const msg = makeToolMsg('t1', content);
      applyToolResultBudget([msg], state);

      expect(msg.content).toContain('```typescript');
      expect(msg.content).toContain('const x = 1;');
    });
  });

  // --------------------------------------------------------------------------
  // Custom config
  // --------------------------------------------------------------------------
  describe('custom config', () => {
    it('should respect custom maxTokensPerResult', () => {
      const content = makeText(600); // ~600 tokens — over 500, under 2000
      const msg = makeToolMsg('t1', content);

      applyToolResultBudget([msg], state, { maxTokensPerResult: 500 });

      expect(state.getCommitLog()).toHaveLength(1);
      expect(estimateTokens(msg.content)).toBeLessThanOrEqual(600);
    });

    it('should not truncate when content is under custom threshold', () => {
      const content = 'small result';
      const msg = makeToolMsg('t1', content);
      applyToolResultBudget([msg], state, { maxTokensPerResult: 100 });
      expect(msg.content).toBe(content);
    });
  });

  // --------------------------------------------------------------------------
  // G24: key error line preservation
  // --------------------------------------------------------------------------
  describe('key error line preservation (G24)', () => {
    const padBlock = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${prefix} line ${i} with several filler words here`).join('\n');

    it('preserves error-signal lines buried in the dropped middle', () => {
      const errorBand = [
        'AssertionError: expected 200 but got 500',
        '    at Object.<anonymous> (/app/test.js:42:10)',
        'error TS2345: Argument of type string is not assignable to number',
      ].join('\n');
      const content = padBlock('head', 500) + '\n' + errorBand + '\n' + padBlock('tail', 500);

      const msg = makeToolMsg('t1', content);
      applyToolResultBudget([msg], state);

      // error lines survive even though they sit in the truncated-away middle
      expect(msg.content).toContain('AssertionError: expected 200 but got 500');
      expect(msg.content).toContain('error TS2345');
      expect(msg.content).toContain('at Object.<anonymous>');
      expect(msg.content).toContain('key line(s) preserved');
      // still within budget
      expect(estimateTokens(msg.content)).toBeLessThanOrEqual(2200);
    });

    it('falls back to plain head+tail when the middle has no error signals', () => {
      const content = padBlock('plain', 1200); // no error-signal lines anywhere
      const msg = makeToolMsg('t1', content);
      applyToolResultBudget([msg], state);

      expect(msg.content).toContain('...[truncated]...');
      expect(msg.content).not.toContain('key line(s) preserved');
    });
  });

  // --------------------------------------------------------------------------
  // GAP-009: spill to disk before truncation
  // --------------------------------------------------------------------------
  describe('spill to disk (GAP-009)', () => {
    afterAll(() => {
      fs.rmSync(spillTestRoot, { recursive: true, force: true });
    });

    it('spills full content to disk and appends a path notice when spillSessionId is provided', () => {
      const bigContent = makeText(3000);
      const msg = makeToolMsg('t1', bigContent);

      applyToolResultBudget([msg], state, { maxTokensPerResult: 2000, spillSessionId: 'sess-1' });

      // 截断后的内容带落盘提示
      expect(msg.content).toContain(SPILL_NOTICE_MARKER);
      // 提示里的文件路径真实存在且内容是完整原文
      const match = msg.content.match(/\[Full output saved to: (.+?) — /);
      expect(match).not.toBeNull();
      const spillFile = match![1];
      expect(fs.existsSync(spillFile)).toBe(true);
      expect(fs.readFileSync(spillFile, 'utf-8')).toBe(bigContent);
      // 落盘目录按 session 隔离
      expect(spillFile).toContain(path.join('tmp', 'sess-1', 'tool-results'));

      const archiveRef = state.getSnapshot().budgetedResults.get('t1')?.archiveRef;
      expect(archiveRef).toBeDefined();
      expect(archiveRef?.artifactId).toContain('tool_result:sess-1:tool-result:t1');
      expect(archiveRef?.sourceMessageId).toBe('t1');
      expect(archiveRef?.reason).toBe('tool-result-budget');
      expect(readToolResultArchive(archiveRef!)?.content).toBe(bigContent);
    });

    it('shortens a MemoryRead result without a copy on disk and says how to get it back', () => {
      const msg = { ...makeToolMsg('memory-1', makeText(3000)), toolName: 'MemoryRead' };

      applyToolResultBudget([msg], state, { maxTokensPerResult: 2000, spillSessionId: 'sess-memory' });

      expect(msg.content).not.toContain(SPILL_NOTICE_MARKER);
      expect(msg.content).toContain('call MemoryRead again with the same arguments');
      expect(state.getSnapshot().budgetedResults.get('memory-1')?.archiveRef).toBeUndefined();
      expect(fs.existsSync(path.join(spillTestRoot, 'tmp', 'sess-memory'))).toBe(false);
    });

    it('keeps plain truncation behavior when spillSessionId is not provided', () => {
      const msg = makeToolMsg('t1', makeText(3000));

      applyToolResultBudget([msg], state);

      expect(msg.content).not.toContain(SPILL_NOTICE_MARKER);
    });

    it('does not spill results that are within budget', () => {
      const msg = makeToolMsg('t1', 'small result');

      applyToolResultBudget([msg], state, { maxTokensPerResult: 2000, spillSessionId: 'sess-2' });

      expect(msg.content).toBe('small result');
      const sessDir = path.join(spillTestRoot, 'tmp', 'sess-2', 'tool-results');
      expect(fs.existsSync(sessDir)).toBe(false);
    });

    it('does not re-spill content that already carries a spill notice', () => {
      // 模拟 bash 层已落盘过的结果再次进入 L1 budget
      const alreadySpilled = makeText(3000) + `\n${SPILL_NOTICE_MARKER} /earlier/path.txt — use Read/Grep on this file to inspect the full output.]`;
      const msg = makeToolMsg('t1', alreadySpilled);

      applyToolResultBudget([msg], state, { maxTokensPerResult: 2000, spillSessionId: 'sess-3' });

      // 内容被截断但没有第二个落盘提示指向 sess-3
      expect(msg.content).not.toContain(path.join('tmp', 'sess-3'));
    });
  });

  // --------------------------------------------------------------------------
  // Snapshot state
  // --------------------------------------------------------------------------
  describe('snapshot state', () => {
    it('should record in budgetedResults snapshot', () => {
      const msg = makeToolMsg('t1', makeText(3000));
      applyToolResultBudget([msg], state);

      const snapshot = state.getSnapshot();
      expect(snapshot.budgetedResults.has('t1')).toBe(true);
      const result = snapshot.budgetedResults.get('t1')!;
      expect(result.originalTokens).toBeGreaterThan(2000);
      expect(result.truncatedTokens).toBeLessThan(result.originalTokens);
    });
  });
});

describe('resolveToolResultBudget', () => {
  it.each([
    [32_000, { l1MaxTokens: 1_000, l0MaxTokens: 2_000, maxOutputChars: 6_000 }],
    [200_000, { l1MaxTokens: 3_125, l0MaxTokens: 6_250, maxOutputChars: 18_750 }],
    [1_000_000, { l1MaxTokens: 15_625, l0MaxTokens: 31_250, maxOutputChars: 93_750 }],
    [2_000_000, { l1MaxTokens: 16_000, l0MaxTokens: 32_000, maxOutputChars: 96_000 }],
  ])('derives thresholds for %d-token windows', (window, expected) => {
    expect(resolveToolResultBudget(window)).toEqual(expected);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'uses legacy fallbacks for unknown window %s',
    (window) => {
      expect(resolveToolResultBudget(window)).toEqual({ l1MaxTokens: 2_000, l0MaxTokens: 4_096, maxOutputChars: 30_000 });
    },
  );

  it('lets a per-tool override replace L1 and derives L0 from it', () => {
    expect(resolveToolResultBudget(200_000, 'large-output-tool', 7_500)).toEqual({
      l1MaxTokens: 7_500,
      l0MaxTokens: 15_000,
      maxOutputChars: 45_000,
    });
  });

  it('truncates the same 50KB result differently for 200K and 1M windows', () => {
    const content = 'word '.repeat(10_240); // 51,200 bytes
    const smallWindow = resolveToolResultBudget(200_000);
    const largeWindow = resolveToolResultBudget(1_000_000);
    const small = { id: 'small', role: 'tool', content };
    const large = { id: 'large', role: 'tool', content };

    applyToolResultBudget([small], new CompressionState(), {
      maxTokensPerResult: smallWindow.l1MaxTokens,
    });
    applyToolResultBudget([large], new CompressionState(), {
      maxTokensPerResult: largeWindow.l1MaxTokens,
    });

    expect(small.content).not.toBe(content);
    expect(large.content).toBe(content);
    expect(estimateTokens(small.content)).toBeLessThanOrEqual(smallWindow.l1MaxTokens + 40);
    expect(small.content.length).toBeLessThan(large.content.length);
  });

  it('applies a schema override through the per-message resolver callback', () => {
    const message = { id: 'override', role: 'tool', content: 'word '.repeat(1_500), toolName: 'custom', resultBudgetTokens: 700 };
    const state = new CompressionState();
    applyToolResultBudget([message], state, {
      maxTokensPerResult: resolveToolResultBudget(200_000).l1MaxTokens,
      resolveMaxTokens: (entry) => resolveToolResultBudget(
        200_000,
        entry.toolName,
        entry.resultBudgetTokens,
      ).l1MaxTokens,
    });

    expect(estimateTokens(message.content)).toBeLessThanOrEqual(740);
    expect(state.getCommitLog()).toHaveLength(1);
  });

  it('compresses ProgramOutcome while preserving status, key stats, unresolved gaps, sourceRefs, and no host paths', () => {
    const outcome = buildProgramOutcome({
      ok: true,
      rawValue: { longField: 'X'.repeat(16_000), tailTotal: 1099, tokenCount: 42 },
      settled: true,
      cancelled: false,
      evidence: {
        state: 'partial',
        calls: 3,
        sourceRefs: ['ref-glob', 'ref-a', 'ref-b'],
        checked: [{ ref: 'ref-a', kind: 'text', ranges: [[1, 10]], total: 10, complete: true }],
        unresolved: [{ code: 'UNREAD_RANGE', ref: 'ref-b', ranges: [[11, null]] }],
      },
      trust: { untrusted: true, untrustedSourceRefs: ['ref-a'], unknownExecution: false },
      budgetBytes: 32 * 1024,
    });
    expect(outcome.delivery).toBe('full');

    const msg = {
      id: 'prog-budget-1',
      role: 'tool',
      toolCallId: 'call-prog-1',
      toolName: 'run_code',
      content: JSON.stringify(outcome),
    };
    const state = new CompressionState();
    applyToolResultBudget([msg], state, {
      maxTokensPerResult: 400,
      // Missing strict scope -> must NOT write to shared or promise artifactId.
    });

    const compressed = parseProgramOutcome(msg.content);
    expect(compressed).not.toBeNull();
    expect(compressed!.status).toBe('partial');
    expect(compressed!.delivery).toBe('preview');
    expect(compressed!.artifactId).toBeUndefined();
    expect(compressed!.previewMeta?.archiveAvailable).toBe(false);
    expect(compressed!.previewMeta?.summaryStats).toMatchObject({ tailTotal: 1099, tokenCount: 42 });
    expect(compressed!.evidence.sourceRefs).toEqual(['ref-glob', 'ref-a', 'ref-b']);
    expect(compressed!.evidence.unresolved).toEqual(['UNREAD_RANGE']);
    expect(compressed!.untrusted).toBe(true);
    expect(msg.content).not.toContain(SPILL_NOTICE_MARKER);
  });

  it('never re-spills a truncated preview ProgramOutcome and claims archiveAvailable=true', () => {
    const failedArchivePreview = {
      kind: 'program_outcome' as const,
      version: 1 as const,
      status: 'complete' as const,
      value: { truncatedBlob: 'A'.repeat(6_000), tailTotal: 1099 },
      evidence: { sourceRefs: ['ref-1'], unresolved: [], calls: 2 },
      redacted: false,
      delivery: 'preview' as const,
      untrusted: false,
      previewMeta: {
        originalBytes: 120_000,
        deliveredBytes: 6_200,
        budgetBytes: 8_000,
        archiveAvailable: false,
        archiveFailureCode: 'ARCHIVE_WRITE_FAILED',
        summaryStats: { tailTotal: 1099 },
      },
    };
    const msg = {
      id: 'prog-preview-no-respill',
      role: 'tool',
      toolCallId: 'call-preview-1',
      toolName: 'run_code',
      content: JSON.stringify(failedArchivePreview),
    };
    applyToolResultBudget([msg], new CompressionState(), {
      maxTokensPerResult: 300,
      spillSessionId: 'sess-valid',
      spillScope: { principalId: 'owner:primary', workspace: process.cwd() },
    });
    const post = parseProgramOutcome(msg.content);
    expect(post).not.toBeNull();
    expect(post!.artifactId).toBeUndefined();
    expect(post!.previewMeta?.archiveAvailable).toBe(false);
    expect(post!.previewMeta?.archiveFailureCode).toBe('ARCHIVE_WRITE_FAILED');
    expect(post!.previewMeta?.summaryStats).toMatchObject({ tailTotal: 1099 });
  });

  it('fails closed without issuing a readable archive when host sourceTools are missing on ProgramOutcome', () => {
    const missingToolsOutcome = {
      kind: 'program_outcome' as const,
      version: 1 as const,
      status: 'complete' as const,
      value: { blob: 'W'.repeat(10_000), tailTotal: 88 },
      evidence: { sourceRefs: ['ref-1'], unresolved: [], calls: 1 },
      redacted: false,
      delivery: 'full' as const,
      untrusted: false,
    };
    const msg = {
      id: 'prog-no-source-tools',
      role: 'tool',
      toolCallId: 'call-no-tools',
      toolName: 'run_code',
      content: JSON.stringify(missingToolsOutcome),
    };
    applyToolResultBudget([msg], new CompressionState(), {
      maxTokensPerResult: 300,
      spillSessionId: 'sess-valid',
      spillScope: { principalId: 'owner:primary', workspace: process.cwd() },
    });
    const post = parseProgramOutcome(msg.content);
    expect(post).not.toBeNull();
    expect(post!.artifactId).toBeUndefined();
    expect(post!.previewMeta?.archiveAvailable).toBe(false);
    expect(post!.previewMeta?.archiveFailureCode).toBe('ARCHIVE_SCOPE_UNAVAILABLE');
  });
});
