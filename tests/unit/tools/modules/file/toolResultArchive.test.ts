import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import os from 'os';
import type {
  CanUseToolFn,
  Logger,
  ToolContext,
} from '../../../../../src/host/protocol/tools';

const testRoot = path.join(os.tmpdir(), `neo-tool-result-archive-test-${process.pid}`);

vi.mock('../../../../../src/host/config/configPaths', async () => {
  const osMod = await import('os');
  const pathMod = await import('path');
  return {
    getUserConfigDir: () => pathMod.join(osMod.tmpdir(), `neo-tool-result-archive-test-${process.pid}`),
  };
});

import { toolResultArchiveModule } from '../../../../../src/host/tools/modules/file/toolResultArchive';
import { spillStrictToolResultArchive, spillToolResultArchive } from '../../../../../src/host/utils/toolResultSpill';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  };
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

describe('toolResultArchiveModule', () => {
  beforeEach(() => {
    fs.rmSync(testRoot, { recursive: true, force: true });
  });

  afterEach(() => {
    fs.rmSync(testRoot, { recursive: true, force: true });
  });

  it('has read-only schema metadata', () => {
    expect(toolResultArchiveModule.schema.name).toBe('read_tool_result_archive');
    expect(toolResultArchiveModule.schema.readOnly).toBe(true);
    expect(toolResultArchiveModule.schema.allowInPlanMode).toBe(true);
    expect(toolResultArchiveModule.schema.permissionLevel).toBe('read');
    expect(toolResultArchiveModule.schema.inputSchema.required).toContain('artifact_id');
  });

  it('rejects missing artifact_id', async () => {
    const handler = await toolResultArchiveModule.createHandler();
    const result = await handler.execute({}, makeCtx(), allowAll);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
  });

  it('returns PERMISSION_DENIED when canUseTool denies', async () => {
    const handler = await toolResultArchiveModule.createHandler();
    const result = await handler.execute(
      { artifact_id: 'tool_result:test-session:Bash:call:hash' },
      makeCtx(),
      denyAll,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
  });

  it('reads archived tool output by artifact id with line pagination', async () => {
    const content = Array.from({ length: 20 }, (_, index) => `line-${index + 1}`).join('\n');
    const archive = spillToolResultArchive({
      content,
      toolName: 'Bash',
      sessionId: 'test-session',
      toolCallId: 'call-1',
      sourceMessageId: 'msg-1',
      reason: 'unit-test',
    });
    expect(archive).not.toBeNull();

    const handler = await toolResultArchiveModule.createHandler();
    const result = await handler.execute(
      { artifact_id: archive!.archiveRef.artifactId, offset: 5, limit: 3 },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain(`Archive: ${archive!.archiveRef.artifactId}`);
      expect(result.output).toContain('Tool: Bash');
      expect(result.output).toContain('Reason: unit-test');
      expect(result.output).toContain('Source: msg-1');
      expect(result.output).toContain('Lines: 5-7 of 20');
      expect(result.output).toContain('5\tline-5');
      expect(result.output).toContain('7\tline-7');
      expect(result.output).not.toContain('line-8');
      expect(result.output).toContain('more lines');
      expect(result.meta?.archiveRef).toMatchObject({
        artifactId: archive!.archiveRef.artifactId,
        sourceMessageId: 'msg-1',
      });
      expect(result.meta?.artifact).toMatchObject({
        kind: 'process-output',
        sourceTool: 'read_tool_result_archive',
      });
    }
  });

  it('returns ARCHIVE_NOT_FOUND for unknown artifacts', async () => {
    const handler = await toolResultArchiveModule.createHandler();
    const result = await handler.execute(
      { artifact_id: 'tool_result:test-session:Bash:missing:000000000000' },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ARCHIVE_NOT_FOUND');
  });

  it('reports an empty page when offset is beyond the archived output', async () => {
    const archive = spillToolResultArchive({
      content: 'line-1\nline-2',
      toolName: 'Bash',
      sessionId: 'test-session',
      toolCallId: 'call-empty-page',
    });
    expect(archive).not.toBeNull();

    const handler = await toolResultArchiveModule.createHandler();
    const result = await handler.execute(
      { artifact_id: archive!.archiveRef.artifactId, offset: 10, limit: 3 },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain('Lines: none; offset 10 is beyond 2 lines');
      expect(result.output).not.toContain('more lines');
    }
  });

  it('returns ARCHIVE_INVALID when archived content fails hash validation', async () => {
    const archive = spillToolResultArchive({
      content: 'original content',
      toolName: 'Bash',
      sessionId: 'test-session',
      toolCallId: 'call-invalid',
    });
    expect(archive).not.toBeNull();
    fs.writeFileSync(archive!.filePath, 'tampered content', 'utf-8');

    const handler = await toolResultArchiveModule.createHandler();
    const result = await handler.execute(
      { artifact_id: archive!.archiveRef.artifactId },
      makeCtx(),
      allowAll,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('ARCHIVE_INVALID');
  });

  it('reads a 120 KB single-line JSON losslessly via chunk pagination and verifies tailTotal', async () => {
    const payload = JSON.stringify({ longField: 'Z'.repeat(120 * 1024), tailTotal: 1099 });
    expect(payload.includes('\n')).toBe(false);
    const written = spillStrictToolResultArchive({
      content: payload,
      toolName: 'run_code',
      sessionId: 'test-session',
      principalId: 'owner:primary',
      workspace: process.cwd(),
      toolCallId: 'call-120k-json',
    });
    expect(written.ok).toBe(true);
    if (!written.ok) return;

    const handler = await toolResultArchiveModule.createHandler();
    let combined = '';
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const res = await handler.execute(
        { artifact_id: written.archiveRef.artifactId, chunk_offset: offset, chunk_size: 16_384 },
        makeCtx(),
        allowAll,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) break;
      const chunk = res.meta?.chunk as { length: number; hasMore: boolean; nextOffset?: number };
      expect(chunk).not.toHaveProperty('text');
      expect(JSON.stringify(res.meta)).not.toContain('Z'.repeat(100));
      combined += res.output.slice(-chunk.length);
      offset = chunk.hasMore ? chunk.nextOffset : undefined;
      expect(res.output).not.toContain(testRoot);
    }

    expect(combined).toBe(payload);
    expect(JSON.parse(combined).tailTotal).toBe(1099);

    // Cross-session and cross-principal attempts are rejected.
    const crossSession = await handler.execute(
      { artifact_id: written.archiveRef.artifactId, chunk_offset: 0, chunk_size: 100 },
      makeCtx({ sessionId: 'other-session' }),
      allowAll,
    );
    expect(crossSession.ok).toBe(false);
    if (!crossSession.ok) expect(crossSession.code).toBe('ARCHIVE_CROSS_SESSION');

    const crossPrincipal = await handler.execute(
      { artifact_id: written.archiveRef.artifactId, chunk_offset: 0, chunk_size: 100 },
      makeCtx({ agentId: 'sub-agent-2' }),
      allowAll,
    );
    expect(crossPrincipal.ok).toBe(false);
    if (!crossPrincipal.ok) expect(crossPrincipal.code).toBe('ARCHIVE_CROSS_PRINCIPAL');
  });

  it('progresses strictly forward with chunk_size=1 on supplementary-plane emoji characters', async () => {
    const payload = '😀🎉ok';
    const written = spillStrictToolResultArchive({
      content: payload,
      toolName: 'run_code',
      sessionId: 'test-session',
      principalId: 'owner:primary',
      workspace: process.cwd(),
      toolCallId: 'call-emoji-chunk',
    });
    expect(written.ok).toBe(true);
    if (!written.ok) return;

    const handler = await toolResultArchiveModule.createHandler();
    let rebuilt = '';
    let offset: number | undefined = 0;
    let steps = 0;
    while (offset !== undefined) {
      const res = await handler.execute(
        { artifact_id: written.archiveRef.artifactId, chunk_offset: offset, chunk_size: 1 },
        makeCtx(),
        allowAll,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) break;
      const chunk = res.meta?.chunk as { length: number; hasMore: boolean; nextOffset?: number };
      expect(chunk.length).toBeGreaterThan(0);
      if (chunk.hasMore) expect(chunk.nextOffset).toBeGreaterThan(offset);
      rebuilt += res.output.slice(-chunk.length);
      offset = chunk.hasMore ? chunk.nextOffset : undefined;
      steps += 1;
      expect(steps).toBeLessThan(10);
    }
    expect(rebuilt).toBe(payload);
  });

  it.each([
    ['ordinary', (content: string) => spillToolResultArchive({
      content, toolName: 'Bash', sessionId: 'test-session', toolCallId: 'call-split-secret',
    })?.archiveRef],
    ['strict', (content: string) => {
      const written = spillStrictToolResultArchive({
        content, toolName: 'run_code', sessionId: 'test-session', principalId: 'owner:primary',
        workspace: process.cwd(), toolCallId: 'call-split-secret',
      });
      return written.ok ? written.archiveRef : undefined;
    }],
  ] as const)('masks a credential split across two chunks of an %s archive', async (_kind, write) => {
    const credential = `sk-proj-${'x'.repeat(32)}`;
    const archiveRef = write(`${'a'.repeat(90)} ${credential} tail=1099`);
    expect(archiveRef).toBeDefined();

    const handler = await toolResultArchiveModule.createHandler();
    let combined = '';
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const res = await handler.execute(
        { artifact_id: archiveRef!.artifactId, chunk_offset: offset, chunk_size: 100 }, makeCtx(), allowAll,
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const chunk = res.meta?.chunk as { length: number; nextOffset?: number };
      combined += res.output.slice(-chunk.length);
      offset = chunk.nextOffset;
    }

    expect(combined).not.toContain('xxxx');
    expect(combined).toBe(`${'a'.repeat(90)} sk-***REDACTED*** tail=1099`);
  });

  it.each([{ chunk_offset: 0, chunk_size: 4096 }, {}])(
    'keeps every field whose name is a different control token (%o)',
    async (paging) => {
      const written = spillStrictToolResultArchive({
        content: JSON.stringify({ '<|fim_prefix|>': 1, '<|fim_suffix|>': { note: 'a <|endoftext|> b' }, tailTotal: 1099 }),
        toolName: 'run_code',
        sessionId: 'test-session',
        principalId: 'owner:primary',
        workspace: process.cwd(),
        toolCallId: 'call-token-keys',
      });
      expect(written.ok).toBe(true);
      if (!written.ok) return;

      const handler = await toolResultArchiveModule.createHandler();
      const res = await handler.execute({ artifact_id: written.archiveRef.artifactId, ...paging }, makeCtx(), allowAll);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.output).not.toContain('<|');
      const parsed = JSON.parse(res.output.slice(res.output.indexOf('{'))) as Record<string, unknown>;
      expect(Object.values(parsed)).toEqual([1, { note: 'a [llm-special-token] b' }, 1099]);
    },
  );

  it('sanitizes control tokens and marks memoryTainted on strict archive reads', async () => {
    const written = spillStrictToolResultArchive({
      content: 'prefix <|endoftext|> suffix',
      toolName: 'run_code',
      sessionId: 'test-session',
      principalId: 'owner:primary',
      workspace: process.cwd(),
      untrusted: true,
      toolCallId: 'call-tainted-chunk',
    });
    expect(written.ok).toBe(true);
    if (!written.ok) return;

    const handler = await toolResultArchiveModule.createHandler();
    const res = await handler.execute(
      { artifact_id: written.archiveRef.artifactId, chunk_offset: 0, chunk_size: 100 },
      makeCtx(),
      allowAll,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.output).not.toContain('<|endoftext|>');
      expect(res.meta?.memoryTainted).toBe(true);
    }
  });
});
