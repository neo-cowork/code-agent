// ============================================================================
// GAP-009: Tool Result Spill — 大工具结果落盘
// ============================================================================

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';

// mock factory 与测试体各自计算同一确定性路径（避免 vi.hoisted 跨作用域引用）
const testRoot = path.join(os.tmpdir(), `neo-spill-test-${process.pid}`);

vi.mock('../../../src/host/config/configPaths', async () => {
  const osMod = await import('os');
  const pathMod = await import('path');
  return {
    getUserConfigDir: () => pathMod.join(osMod.tmpdir(), `neo-spill-test-${process.pid}`),
  };
});

import {
  spillToolResult,
  spillToolResultArchive,
  spillStrictToolResultArchive,
  buildSpillNotice,
  getToolResultSpillDir,
  readToolResultArchive,
  findToolResultArchiveRef,
  resolveAndReadToolResultArchive,
  removeSessionToolResultSpills,
  sweepToolResultSpillArchives,
  SPILL_NOTICE_MARKER,
} from '../../../src/host/utils/toolResultSpill';
import { TOOL_RESULT_SPILL } from '../../../src/shared/constants';

describe('toolResultSpill (GAP-009)', () => {
  beforeEach(() => {
    fs.rmSync(testRoot, { recursive: true, force: true });
  });

  afterAll(() => {
    fs.rmSync(testRoot, { recursive: true, force: true });
  });

  it('allows the scoped reader to recover an ordinary shared archive', () => {
    const archive = spillToolResultArchive({ content: 'ordinary legacy output', toolName: 'Bash' });
    expect(archive).not.toBeNull();
    expect(resolveAndReadToolResultArchive(archive!.archiveRef.artifactId, { sessionId: 'legacy-reader' }))
      .toMatchObject({ ok: true, content: 'ordinary legacy output' });
  });

  it('lets a tool context without a session read back the ordinary archive it wrote', () => {
    const sessionId = 'protocol-unknown';
    const archive = spillToolResultArchive({
      content: 'sessionless full output', toolName: 'Bash', sessionId, toolCallId: 'sessionless-call',
    });
    expect(archive).not.toBeNull();
    const { artifactId } = archive!.archiveRef;

    expect(resolveAndReadToolResultArchive(artifactId, { sessionId }))
      .toMatchObject({ ok: true, content: 'sessionless full output' });
    expect(findToolResultArchiveRef(artifactId, sessionId)).toEqual(archive!.archiveRef);
    // A named session still cannot reach it.
    expect(resolveAndReadToolResultArchive(artifactId, { sessionId: 'named-session' }))
      .toEqual({ ok: false, code: 'ARCHIVE_CROSS_SESSION' });
  });

  it.each(['protocol-unknown', TOOL_RESULT_SPILL.SHARED_SESSION])(
    'still refuses a strict sidecar placed in the %s directory',
    (sessionId) => {
      const access = { sessionId, principalId: 'owner:primary', workspace: '/sample-workspace' };
      const archive = spillToolResultArchive({
        content: 'strict output', toolName: 'run_code', sessionId, toolCallId: 'planted-call',
      });
      expect(archive).not.toBeNull();
      const { archiveRef, filePath } = archive!;
      fs.writeFileSync(
        `${filePath}.archive.json`,
        JSON.stringify({ ...archiveRef, strict: true, principalId: access.principalId }),
        'utf-8',
      );

      expect(resolveAndReadToolResultArchive(archiveRef.artifactId, access))
        .toEqual({ ok: false, code: 'ARCHIVE_SESSION_REQUIRED' });
      expect(findToolResultArchiveRef(archiveRef.artifactId, sessionId)).toBeNull();
    },
  );

  it('keeps a strict archive immutable when a spill is projected again', () => {
    const options = {
      content: 'strict output', toolName: 'run_code', sessionId: 'stable', toolCallId: 'stable-call',
      principalId: 'owner:primary', workspace: '/sample-workspace', now: 1000, ttlMs: 500,
    };
    const original = spillStrictToolResultArchive(options);
    expect(original.ok).toBe(true);
    expect(spillStrictToolResultArchive({ ...options, now: 1200 })).toEqual(original);
    expect(spillStrictToolResultArchive({ ...options, now: 1200, principalId: 'owner:other' })).toMatchObject({ ok: false });
    expect(spillStrictToolResultArchive({ ...options, now: 1500 })).toMatchObject({ ok: false });
  });

  it('does not follow symlinked spill directories during deletion or retention', async () => {
    const outside = path.join(testRoot, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    const marker = path.join(outside, 'keep.txt');
    fs.writeFileSync(marker, 'retain me');
    const linkedDir = getToolResultSpillDir('linked-session');
    fs.mkdirSync(path.dirname(linkedDir), { recursive: true });
    fs.symlinkSync(outside, linkedDir, 'junction');
    expect(await removeSessionToolResultSpills('linked-session')).toEqual({ deletedFiles: 0, removedDir: false });
    expect(await sweepToolResultSpillArchives({ maxAgeMs: 0 })).toMatchObject({ deleted: 0 });
    expect(fs.readFileSync(marker, 'utf-8')).toBe('retain me');
  });

  it('writes full content to the session tool-results directory and returns the path', () => {
    const content = 'line\n'.repeat(10_000);

    const spillPath = spillToolResult({
      content,
      toolName: 'Bash',
      sessionId: 'session-abc',
      toolCallId: 'call-123',
    });

    expect(spillPath).not.toBeNull();
    expect(spillPath).toContain(path.join('tmp', 'session-abc', 'tool-results'));
    expect(spillPath).toContain('Bash-call-123');
    expect(fs.readFileSync(spillPath!, 'utf-8')).toBe(content);
  });

  it('writes an archive ref sidecar with hash and byte metadata', () => {
    const content = 'archive me\n'.repeat(100);

    const result = spillToolResultArchive({
      content,
      toolName: 'Bash',
      sessionId: 'session-abc',
      toolCallId: 'call-123',
      sourceMessageId: 'msg-1',
      reason: 'unit-test',
    });

    expect(result).not.toBeNull();
    expect(result!.archiveRef.artifactId).toContain('tool_result:session-abc:Bash:call-123');
    expect(result!.archiveRef.bytes).toBe(Buffer.byteLength(content, 'utf-8'));
    expect(result!.archiveRef.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result!.archiveRef.reason).toBe('unit-test');
    expect(result!.archiveRef.sourceMessageId).toBe('msg-1');

    const sidecarPath = `${result!.filePath}.archive.json`;
    expect(fs.existsSync(sidecarPath)).toBe(true);
    const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf-8'));
    expect(sidecar).toEqual(result!.archiveRef);
  });

  it('reads archived content only when hash, bytes, and session path match', () => {
    const content = 'verified archive\n'.repeat(100);
    const result = spillToolResultArchive({
      content,
      toolName: 'Bash',
      sessionId: 'session-verify',
      toolCallId: 'call-verify',
    });

    expect(result).not.toBeNull();
    expect(readToolResultArchive(result!.archiveRef)?.content).toBe(content);

    const tamperedHashRef = { ...result!.archiveRef, sha256: '0'.repeat(64) };
    expect(readToolResultArchive(tamperedHashRef)).toBeNull();

    const tamperedBytesRef = { ...result!.archiveRef, bytes: result!.archiveRef.bytes + 1 };
    expect(readToolResultArchive(tamperedBytesRef)).toBeNull();

    const wrongSessionRef = { ...result!.archiveRef, sessionId: 'another-session' };
    expect(readToolResultArchive(wrongSessionRef)).toBeNull();
  });

  it('falls back to the shared directory when sessionId is missing', () => {
    const spillPath = spillToolResult({ content: 'some output', toolName: 'Bash' });

    expect(spillPath).toContain(
      path.join('tmp', TOOL_RESULT_SPILL.SHARED_SESSION, 'tool-results'),
    );
  });

  it('sanitizes unsafe characters in sessionId and toolName', () => {
    const spillPath = spillToolResult({
      content: 'x',
      toolName: 'mcp__github__search/code',
      sessionId: '../escape attempt',
      toolCallId: 'id with spaces',
    });

    expect(spillPath).not.toBeNull();
    // 落盘路径必须仍在 testRoot 下（没有被 ../ 逃逸）
    expect(path.resolve(spillPath!).startsWith(path.resolve(testRoot))).toBe(true);
    expect(spillPath).not.toContain('..');
    expect(path.basename(spillPath!)).not.toContain(' ');
    expect(path.basename(spillPath!)).not.toContain('/');
  });

  it('compresses long tool call IDs into stable, filesystem-safe archive names', () => {
    const toolCallId = `swarm-agent.v1.${'team-id.'.repeat(30)}`;
    const options = {
      content: 'long identifier output',
      toolName: 'Bash',
      sessionId: 'session-long-id',
      toolCallId,
    };

    const first = spillToolResultArchive(options);
    const second = spillToolResultArchive(options);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(Buffer.byteLength(path.basename(first!.filePath), 'utf-8')).toBeLessThan(255);
    expect(Buffer.byteLength(`${path.basename(first!.filePath)}.archive.json`, 'utf-8')).toBeLessThan(255);
    expect(path.basename(second!.filePath)).toBe(path.basename(first!.filePath));
  });

  it('keeps short tool call IDs in their existing filename form', () => {
    const content = 'short identifier output';
    const result = spillToolResultArchive({
      content,
      toolName: 'Bash',
      sessionId: 'session-short-id',
      toolCallId: 'call-123',
    });
    const contentHash = createHash('sha256').update(content, 'utf-8').digest('hex');

    expect(path.basename(result!.filePath)).toBe(`Bash-call-123-${contentHash.slice(0, 12)}.txt`);
  });

  it('skips content that already contains a spill notice (no double spill)', () => {
    const alreadySpilled = `truncated output${buildSpillNotice('/some/earlier/path.txt')}`;

    const spillPath = spillToolResult({
      content: alreadySpilled,
      toolName: 'tool-result',
      sessionId: 's1',
    });

    expect(spillPath).toBeNull();
  });

  it('skips empty content and oversized content', () => {
    expect(spillToolResult({ content: '', toolName: 'Bash' })).toBeNull();

    const oversized = 'x'.repeat(TOOL_RESULT_SPILL.MAX_SPILL_BYTES + 1);
    expect(spillToolResult({ content: oversized, toolName: 'Bash' })).toBeNull();
  });

  it('buildSpillNotice contains the marker and the file path', () => {
    const notice = buildSpillNotice('/tmp/foo/bar.txt');

    expect(notice).toContain(SPILL_NOTICE_MARKER);
    expect(notice).toContain('/tmp/foo/bar.txt');
    expect(notice).toMatch(/Read\/Grep/);
  });

  it('buildSpillNotice includes archive id when given an archive ref', () => {
    const result = spillToolResultArchive({
      content: 'notice archive',
      toolName: 'Bash',
      sessionId: 'session-notice',
      toolCallId: 'call-notice',
    });

    expect(result).not.toBeNull();
    const notice = buildSpillNotice(result!.archiveRef);

    expect(notice).toContain(SPILL_NOTICE_MARKER);
    expect(notice).toContain(result!.filePath);
    expect(notice).toContain(`archive=${result!.archiveRef.artifactId}`);
    expect(notice).toContain(`bytes=${result!.archiveRef.bytes}`);
  });

  it('getToolResultSpillDir builds path under the user config dir', () => {
    const dir = getToolResultSpillDir('my-session');

    expect(dir).toBe(
      path.join(testRoot, TOOL_RESULT_SPILL.TMP_DIR, 'my-session', TOOL_RESULT_SPILL.SUBDIR),
    );
  });

  it('never throws when the target directory is not writable (best-effort)', () => {
    // 把 spill 根目录占成一个普通文件，mkdirSync 必然失败
    fs.mkdirSync(testRoot, { recursive: true });
    fs.writeFileSync(path.join(testRoot, TOOL_RESULT_SPILL.TMP_DIR), 'occupied', 'utf-8');

    const spillPath = spillToolResult({ content: 'data', toolName: 'Bash', sessionId: 's1' });

    expect(spillPath).toBeNull();
  });

  describe('strict scoped archive binding, deletion, and retention', () => {
    it('rejects missing/shared sessionId without writing to shared directory', () => {
      for (const badSession of [undefined, '', 'shared', 'protocol-unknown']) {
        const res = spillStrictToolResultArchive({
          content: 'payload',
          toolName: 'run_code',
          sessionId: badSession,
          principalId: 'owner:primary',
          workspace: testRoot,
        });
        expect(res).toEqual({ ok: false, code: 'ARCHIVE_SESSION_REQUIRED' });
      }
      expect(fs.existsSync(getToolResultSpillDir(TOOL_RESULT_SPILL.SHARED_SESSION))).toBe(false);
    });

    it('rejects cross-session, cross-principal, cross-workspace, revoked, expired, and tampered reads', () => {
      const now = 1_700_000_000_000;
      const wsA = path.join(testRoot, 'ws-a');
      const wsB = path.join(testRoot, 'ws-b');
      fs.mkdirSync(wsA, { recursive: true });
      fs.mkdirSync(wsB, { recursive: true });

      const written = spillStrictToolResultArchive({
        content: '{"tailTotal":1099}',
        toolName: 'run_code',
        sessionId: 'sess-a',
        principalId: 'owner:primary',
        workspace: wsA,
        permissionScope: 'program:read:v1',
        toolCallId: 'call-strict',
        ttlMs: 60_000,
        now,
      });
      expect(written.ok).toBe(true);
      if (!written.ok) return;
      const { artifactId, filePath } = written.archiveRef;

      // Cross-session lookup fails closed.
      expect(findToolResultArchiveRef(artifactId, 'sess-b')).toBeNull();
      expect(findToolResultArchiveRef(artifactId, undefined)).toBeNull();
      expect(readToolResultArchive(written.archiveRef)).toBeNull();

      const validAccess = {
        sessionId: 'sess-a',
        principalId: 'owner:primary',
        workspace: wsA,
        permissionScope: 'program:read:v1',
        now: now + 10_000,
      };
      expect(resolveAndReadToolResultArchive(artifactId, validAccess)).toMatchObject({
        ok: true,
        content: '{"tailTotal":1099}',
      });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, sessionId: 'sess-b' }))
        .toEqual({ ok: false, code: 'ARCHIVE_CROSS_SESSION' });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, principalId: 'owner:sub-1' }))
        .toEqual({ ok: false, code: 'ARCHIVE_CROSS_PRINCIPAL' });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, workspace: wsB }))
        .toEqual({ ok: false, code: 'ARCHIVE_CROSS_WORKSPACE' });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, revoked: true }))
        .toEqual({ ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, deniedToolNames: ['run_code'] }))
        .toEqual({ ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, permissionScope: undefined }))
        .toEqual({ ok: false, code: 'ARCHIVE_PERMISSION_REVOKED' });
      expect(resolveAndReadToolResultArchive(artifactId, { ...validAccess, now: now + 60_000 }))
        .toEqual({ ok: false, code: 'ARCHIVE_EXPIRED' });

      // Corrupt payload fails hash verification.
      fs.writeFileSync(filePath, '{"tailTotal":9999}', 'utf-8');
      expect(resolveAndReadToolResultArchive(artifactId, validAccess))
        .toEqual({ ok: false, code: 'ARCHIVE_INVALID' });
    });

    it('deleting a session keeps the archives of another session that shares its directory', async () => {
      const write = (sessionId: string) => spillToolResultArchive({
        content: `output of ${sessionId}`, toolName: 'Bash', sessionId, toolCallId: `call-${sessionId}`,
      })!.archiveRef;
      const deletedRef = write('team:a');
      const keptRef = write('team_a');
      expect(getToolResultSpillDir('team:a')).toBe(getToolResultSpillDir('team_a'));

      expect(await removeSessionToolResultSpills('team:a')).toEqual({ deletedFiles: 2, removedDir: false });
      expect(fs.existsSync(deletedRef.filePath)).toBe(false);
      expect(resolveAndReadToolResultArchive(keptRef.artifactId, { sessionId: 'team_a' }))
        .toMatchObject({ ok: true, content: 'output of team_a' });
      expect(await removeSessionToolResultSpills('team_a')).toEqual({ deletedFiles: 2, removedDir: true });
    });

    it('supports session deletion and auditable TTL + quota retention sweeps', async () => {
      const now = 1_700_000_000_000;
      const ws = path.join(testRoot, 'ws-ret');
      fs.mkdirSync(ws, { recursive: true });

      const a = spillStrictToolResultArchive({
        content: 'A'.repeat(200),
        toolName: 'run_code',
        sessionId: 'sess-del',
        principalId: 'owner:primary',
        workspace: ws,
        toolCallId: 'c1',
        ttlMs: 100_000,
        now,
      });
      const b = spillStrictToolResultArchive({
        content: 'B'.repeat(200),
        toolName: 'run_code',
        sessionId: 'sess-keep',
        principalId: 'owner:primary',
        workspace: ws,
        toolCallId: 'c2',
        ttlMs: 1_000,
        now,
      });
      const c = spillStrictToolResultArchive({
        content: 'C'.repeat(300),
        toolName: 'run_code',
        sessionId: 'sess-quota',
        principalId: 'owner:primary',
        workspace: ws,
        toolCallId: 'c3',
        ttlMs: 100_000,
        now: now + 100,
      });
      expect(a.ok && b.ok && c.ok).toBe(true);

      const deleted = await removeSessionToolResultSpills('sess-del');
      expect(deleted.deletedFiles).toBe(2);
      expect(deleted.removedDir).toBe(true);

      const sweep = await sweepToolResultSpillArchives({
        now: now + 5_000,
        maxTotalBytes: 100,
      });
      expect(sweep.deletedExpired).toBe(1);
      expect(sweep.deletedOverQuota).toBe(1);
      expect(sweep.failed).toBe(0);
    });
  });
});
