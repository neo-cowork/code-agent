import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MemoryRecord } from '../../../src/host/services/core/repositories';

const mocks = vi.hoisted(() => ({
  configDir: '',
  memoryTask: vi.fn(),
  warn: vi.fn(),
  failAppendOnCall: 0,
  appendCallCount: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    appendFile: async (...args: Parameters<typeof actual.appendFile>) => {
      mocks.appendCallCount += 1;
      if (mocks.failAppendOnCall > 0 && mocks.appendCallCount === mocks.failAppendOnCall) {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return actual.appendFile(...args);
    },
  };
});

vi.mock('../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mocks.configDir,
}));

vi.mock('../../../src/host/model/quickModel', () => ({
  memoryTask: mocks.memoryTask,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: mocks.warn,
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { consolidateLightMemory } from '../../../src/host/lightMemory/consolidation';
import { canMarkConsolidated, evaluateExtractionWatermark } from '../../../src/host/lightMemory/extractionGuard';
import { MEMORY_CONSOLIDATION } from '../../../src/shared/constants/memory';

class FakeMemoryDb {
  records: MemoryRecord[] = [];
  listMemories(): MemoryRecord[] { return this.records; }
  createMemory(data: Omit<MemoryRecord, 'id' | 'accessCount' | 'createdAt' | 'updatedAt'>): MemoryRecord {
    const rec: MemoryRecord = { id: `db-${this.records.length + 1}`, ...data, accessCount: 0, createdAt: Date.now(), updatedAt: Date.now() };
    this.records.push(rec);
    return rec;
  }
  findMemoryByEntryId(entryId: string): MemoryRecord | null {
    return this.records.find((r) => (r.metadata as { memoryEntry?: { id?: string } } | null)?.memoryEntry?.id === entryId) ?? null;
  }
  listMemoriesWithInjectionFeedback(): MemoryRecord[] { return []; }
  updateMemory(id: string, updates: Partial<MemoryRecord>): MemoryRecord | null {
    const idx = this.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    this.records[idx] = { ...this.records[idx], ...updates, updatedAt: Date.now() };
    return this.records[idx];
  }
}

function memoryFile(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${description}\ntype: project\nstatus: active\n---\n\n${body}\n`;
}

describe('LightMemory extractionGuard (PM-474)', () => {
  it('never advances watermark on missing model, empty run, abort, disabled, or error', () => {
    expect(evaluateExtractionWatermark({ ranModel: false, missingModel: true })).toMatchObject({
      outcome: 'skipped_missing_model',
      shouldAdvanceWatermark: false,
    });
    expect(evaluateExtractionWatermark({ ranModel: false, disabled: true })).toMatchObject({
      outcome: 'skipped_disabled',
      shouldAdvanceWatermark: false,
    });
    expect(evaluateExtractionWatermark({ ranModel: true, aborted: true })).toMatchObject({
      outcome: 'skipped_aborted',
      shouldAdvanceWatermark: false,
    });
    expect(evaluateExtractionWatermark({ ranModel: false })).toMatchObject({
      outcome: 'skipped_empty_run',
      shouldAdvanceWatermark: false,
    });
    expect(evaluateExtractionWatermark({ ranModel: true, emptyRun: true })).toMatchObject({
      outcome: 'skipped_empty_run',
      shouldAdvanceWatermark: false,
    });
    expect(evaluateExtractionWatermark({ ranModel: true, error: new Error('timeout') })).toMatchObject({
      outcome: 'failed',
      shouldAdvanceWatermark: false,
    });

    expect(evaluateExtractionWatermark({ ranModel: true, extractedCount: 2 })).toMatchObject({
      outcome: 'extracted',
      shouldAdvanceWatermark: true,
    });
    expect(evaluateExtractionWatermark({ ranModel: true, extractedCount: 0 })).toMatchObject({
      outcome: 'no_new_memories',
      shouldAdvanceWatermark: true,
    });
  });

  it('canMarkConsolidated allows only clean live applied reports', () => {
    expect(canMarkConsolidated({ applied: true, dryRun: false, outcome: 'applied' })).toBe(true);
    expect(canMarkConsolidated({ applied: true, dryRun: true, outcome: 'applied' })).toBe(false);
    expect(canMarkConsolidated({ applied: false, dryRun: false, outcome: 'no-op' })).toBe(false);
    expect(canMarkConsolidated({ applied: true, dryRun: false, outcome: 'aborted' })).toBe(false);
    expect(canMarkConsolidated({ applied: true, dryRun: false, outcome: 'failed' })).toBe(false);
    expect(canMarkConsolidated({ applied: true, dryRun: false, error: 'mirror mismatch' })).toBe(false);
    expect(canMarkConsolidated({ applied: true, dryRun: false, skipReason: 'missing_model' })).toBe(false);
  });
});

describe('consolidateLightMemory silent-degradation guard (PM-474)', () => {
  let root: string;
  let memoryDir: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'lm-guard-'));
    mocks.configDir = path.join(root, 'data');
    memoryDir = path.join(mocks.configDir, 'memory');
    await fs.mkdir(memoryDir, { recursive: true });
    await fs.writeFile(path.join(root, 'AGENTS.md'), '# Rules\n\n- Never push.\n', 'utf-8');
    await fs.writeFile(path.join(memoryDir, 'a.md'), memoryFile('Topic A', 'Desc', 'Fact A stays intact.'), 'utf-8');
    await fs.writeFile(path.join(memoryDir, 'b.md'), memoryFile('Topic A', 'Desc', 'Fact B stays intact.'), 'utf-8');
    await fs.writeFile(path.join(memoryDir, 'INDEX.md'), '# Memory Index\n\n- [a.md](a.md) — Desc\n- [b.md](b.md) — Desc\n', 'utf-8');
    mocks.memoryTask.mockReset();
    mocks.warn.mockReset();
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function readAuditLines(): Promise<Array<Record<string, unknown>>> {
    const raw = await fs.readFile(path.join(memoryDir, MEMORY_CONSOLIDATION.AUDIT_FILENAME), 'utf-8');
    return raw.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it('does not mark consolidated and emits diagnostic reason when memory model is missing', async () => {
    mocks.memoryTask.mockResolvedValueOnce({
      success: false,
      failureReason: 'not_configured',
      error: 'No memory model configured',
    });

    const report = await consolidateLightMemory({ force: true, workingDirectory: root, db: new FakeMemoryDb() });
    expect(report.applied).toBe(false);
    expect(report.outcome).toBe('skipped');
    expect(report.skipReason).toBe('missing_model');
    expect(report.markedConsolidated).toBe(false);
    expect(report.diagnosticReason).toContain('not marked consolidated');
    expect(mocks.warn).toHaveBeenCalled();

    const audit = await readAuditLines();
    expect(audit.at(-1)?.outcome).toBe('skipped');
    expect(audit.at(-1)?.skipReason).toBe('missing_model');
    expect(audit.at(-1)?.markedConsolidated).toBe(false);
  });

  it('treats whitespace-only model output as empty_response and does not mark consolidated', async () => {
    mocks.memoryTask.mockResolvedValueOnce({ success: true, content: '   \n\t  ' });

    const report = await consolidateLightMemory({ force: true, workingDirectory: root, db: new FakeMemoryDb() });
    expect(report.applied).toBe(false);
    expect(report.outcome).toBe('failed');
    expect(report.skipReason).toBe('empty_response');
    expect(report.markedConsolidated).toBe(false);
    expect(report.diagnosticReason).toContain('empty output');
    expect(mocks.warn).toHaveBeenCalled();
  });

  it('does not invoke model or mark consolidated when caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const report = await consolidateLightMemory({
      force: true,
      workingDirectory: root,
      db: new FakeMemoryDb(),
      signal: controller.signal,
    });
    expect(report.applied).toBe(false);
    expect(report.outcome).toBe('aborted');
    expect(report.skipReason).toBe('aborted');
    expect(report.markedConsolidated).toBe(false);
    expect(mocks.memoryTask).not.toHaveBeenCalled();

    const audit = await readAuditLines();
    expect(audit.at(-1)?.outcome).toBe('skipped');
    expect(audit.at(-1)?.skipReason).toBe('aborted');
    expect(audit.at(-1)?.markedConsolidated).toBe(false);
  });

  it('does not mark consolidated or overwrite preview when aborted mid-flight', async () => {
    const previewPath = path.join(memoryDir, MEMORY_CONSOLIDATION.PREVIEW_FILENAME);
    await fs.writeFile(previewPath, '{"sentinel":true}', 'utf-8');
    const controller = new AbortController();
    mocks.memoryTask.mockImplementationOnce(async () => {
      controller.abort();
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    });

    const report = await consolidateLightMemory({
      force: true,
      dryRun: true,
      workingDirectory: root,
      db: new FakeMemoryDb(),
      signal: controller.signal,
    });
    expect(report.applied).toBe(false);
    expect(report.outcome).toBe('aborted');
    expect(report.markedConsolidated).toBe(false);
    expect(await fs.readFile(previewPath, 'utf-8')).toBe('{"sentinel":true}');
  });

  it('marks consolidated true only after a clean live apply', async () => {
    mocks.memoryTask.mockResolvedValueOnce({
      success: true,
      content: JSON.stringify({
        actions: [{
          kind: 'merge',
          sources: ['a.md', 'b.md'],
          result: {
            filename: 'merged-topic-ab',
            name: 'Merged Topic',
            description: 'Merged facts',
            type: 'project',
            content: 'Fact A stays intact and Fact B stays intact with full context preserved.',
          },
          reason: 'Identical topic.',
        }],
        conflicts: [],
      }),
    });

    const report = await consolidateLightMemory({ force: true, workingDirectory: root, db: new FakeMemoryDb() });
    expect(report.applied).toBe(true);
    expect(report.outcome).toBe('applied');
    expect(report.markedConsolidated).toBe(true);
  });

  it('redacts raw upstream error text from persisted audit diagnosticReason', async () => {
    mocks.memoryTask.mockResolvedValueOnce({
      success: false,
      failureReason: 'http_error',
      error: 'Bearer sk-secret-should-not-persist upstream body echo',
    });

    const report = await consolidateLightMemory({ force: true, workingDirectory: root, db: new FakeMemoryDb() });
    expect(report.outcome).toBe('failed');
    expect(report.markedConsolidated).toBe(false);
    expect(report.diagnosticReason).not.toContain('sk-secret-should-not-persist');
    expect(report.diagnosticReason).toContain('http_error');

    const audit = await readAuditLines();
    expect(JSON.stringify(audit.at(-1))).not.toContain('sk-secret-should-not-persist');
  });

  it('marks failure and markedConsolidated=false when final or pending audit append fails', async () => {
    const auditPath = path.join(memoryDir, MEMORY_CONSOLIDATION.AUDIT_FILENAME);
    await fs.rm(auditPath, { force: true });
    await fs.mkdir(auditPath, { recursive: true });
    mocks.memoryTask.mockResolvedValueOnce({
      success: true,
      content: JSON.stringify({
        actions: [{
          kind: 'merge',
          sources: ['a.md', 'b.md'],
          result: {
            filename: 'merged-topic-ab',
            name: 'Merged Topic',
            description: 'Merged facts',
            type: 'project',
            content: 'Fact A stays intact and Fact B stays intact with full context preserved.',
          },
          reason: 'Identical topic.',
        }],
        conflicts: [],
      }),
    });

    const report = await consolidateLightMemory({ force: true, workingDirectory: root, db: new FakeMemoryDb() });
    expect(report.applied).toBe(false);
    expect(report.outcome).toBe('failed');
    expect(report.skipReason).toBe('pending_audit_append_failed');
    expect(report.markedConsolidated).toBe(false);
  });

  it('marks failure and markedConsolidated=false when final audit append fails after apply', async () => {
    mocks.appendCallCount = 0;
    mocks.failAppendOnCall = 2;
    try {
      mocks.memoryTask.mockResolvedValueOnce({
        success: true,
        content: JSON.stringify({
          actions: [{
            kind: 'merge',
            sources: ['a.md', 'b.md'],
            result: {
              filename: 'merged-topic-ab',
              name: 'Merged Topic',
              description: 'Merged facts',
              type: 'project',
              content: 'Fact A stays intact and Fact B stays intact with full context preserved.',
            },
            reason: 'Identical topic.',
          }],
          conflicts: [],
        }),
      });

      const report = await consolidateLightMemory({ force: true, workingDirectory: root, db: new FakeMemoryDb() });
      expect(report.applied).toBe(false);
      expect(report.outcome).toBe('failed');
      expect(report.skipReason).toBe('audit_append_failed');
      expect(report.markedConsolidated).toBe(false);
      expect(report.diagnosticReason).toContain('ENOSPC');
    } finally {
      mocks.failAppendOnCall = 0;
      mocks.appendCallCount = 0;
    }
  });
});
