// ============================================================================
// Glob (native ToolModule) Tests — P0-6.3 Batch 1
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fsCallbacks from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
  ProgramPort,
} from '../../../../../src/host/protocol/tools';

vi.mock('fs', { spy: true });
vi.mock('fs/promises', { spy: true });
vi.mock('../../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { globModule } from '../../../../../src/host/tools/modules/file/glob';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  };
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

describe('globModule (native)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'glob-native-'));
    // seed: a.ts, b.ts, sub/c.ts, sub/d.md
    await fs.writeFile(path.join(tmpDir, 'a.ts'), 'x', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'b.ts'), 'x', 'utf-8');
    await fs.mkdir(path.join(tmpDir, 'sub'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'sub', 'c.ts'), 'x', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'sub', 'd.md'), 'x', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('schema', () => {
    it('has correct metadata', () => {
      expect(globModule.schema.name).toBe('Glob');
      expect(globModule.schema.readOnly).toBe(true);
      expect(globModule.schema.allowInPlanMode).toBe(true);
      expect(globModule.schema.permissionLevel).toBe('read');
      expect(globModule.schema.inputSchema.required).toContain('pattern');
    });
  });

  describe('validation', () => {
    it('rejects missing pattern', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute({}, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects non-string pattern', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute({ pattern: 123 }, makeCtx(), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });
  });

  describe('canUseTool gate', () => {
    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir },
        makeCtx(),
        denyAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when abortSignal fired', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir },
        makeCtx({ abortSignal: ctrl.signal }),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });
  });

  describe('matching files', () => {
    it('finds files by recursive pattern', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('a.ts');
        expect(result.output).toContain('b.ts');
        expect(result.output).toContain('c.ts');
        expect(result.output).not.toContain('d.md');
        expect(result.meta).toMatchObject({
          pattern: '**/*.ts',
          searchPath: tmpDir,
          totalMatches: 3,
          returned: 3,
          truncated: false,
          matches: expect.arrayContaining(['a.ts', 'b.ts', 'sub/c.ts']),
          artifact: expect.objectContaining({
            kind: 'search',
            sourceTool: 'Glob',
          }),
        });
      }
    });

    it('finds files by simple glob', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '*.ts', path: tmpDir },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('a.ts');
        expect(result.output).toContain('b.ts');
        expect(result.output).not.toContain('c.ts');
      }
    });

    it('paginates sorted results with nextOffset', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir, sort: 'name', offset: 1, limit: 1 },
        makeCtx(),
        allowAll,
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('b.ts');
        expect(result.output).not.toContain('a.ts');
        expect(result.output).toContain('nextOffset: 2');
        expect(result.output).toContain('[next-read]');
        expect(result.meta).toMatchObject({
          offset: 1,
          limit: 1,
          nextOffset: 2,
          returned: 1,
          truncated: true,
          archiveRef: expect.objectContaining({ reason: 'discovery-full-results' }),
        });
      }
    });

    it('respects top-level .gitignore by default and can opt out', async () => {
      await fs.writeFile(path.join(tmpDir, '.gitignore'), 'ignored/\n', 'utf-8');
      await fs.mkdir(path.join(tmpDir, 'ignored'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'ignored', 'hidden.ts'), 'x', 'utf-8');

      const handler = await globModule.createHandler();
      const respected = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir },
        makeCtx(),
        allowAll,
      );
      const ignored = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir, respect_gitignore: false },
        makeCtx(),
        allowAll,
      );

      expect(respected.ok).toBe(true);
      if (respected.ok) expect(respected.output).not.toContain('hidden.ts');
      expect(ignored.ok).toBe(true);
      if (ignored.ok) expect(ignored.output).toContain('hidden.ts');
    });

    it('returns "No files matched" on empty results', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.nonexistent', path: tmpDir },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('No files matched the pattern');
        expect(result.meta).toMatchObject({
          totalMatches: 0,
          returned: 0,
          matches: [],
          artifact: expect.objectContaining({
            kind: 'search',
            sourceTool: 'Glob',
          }),
        });
      }
    });

    it('defaults path to ctx.workingDir', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts' },
        makeCtx({ workingDir: tmpDir }),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('a.ts');
      }
    });

    it('ignores node_modules by default', async () => {
      await fs.mkdir(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'node_modules', 'pkg', 'hidden.ts'), 'x', 'utf-8');

      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.output).not.toContain('hidden.ts');
    });
  });

  describe('progress events', () => {
    it('emits starting and completing stages on success', async () => {
      const events: string[] = [];
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '*.ts', path: tmpDir },
        makeCtx(),
        allowAll,
        (p) => events.push(p.stage),
      );
      expect(result.ok).toBe(true);
      expect(events).toContain('starting');
      expect(events).toContain('completing');
    });
  });

  // ---------------------------------------------------------------------------
  // N-SEARCH-PARTIAL-RESULTS: an unreadable directory inside the walk must not
  // be silently skipped — the result carries a [partial] block + meta marker so
  // existence judgements ("does X exist?") cannot turn into confident wrong
  // answers. chmod cases are skipped when running as root (chmod is a no-op).
  // ---------------------------------------------------------------------------
  describe('partial traversal results (N-SEARCH-PARTIAL-RESULTS)', () => {
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

    it.skipIf(isRoot)('returns readable matches plus a [partial] block naming the unreadable dir', async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glob-partial-'));
      try {
        await fs.mkdir(path.join(root, 'okdir'), { recursive: true });
        await fs.mkdir(path.join(root, 'lockdir'), { recursive: true });
        await fs.writeFile(path.join(root, 'okdir', 'a.ts'), 'x', 'utf-8');
        await fs.writeFile(path.join(root, 'lockdir', 'b.ts'), 'x', 'utf-8');
        await fs.chmod(path.join(root, 'lockdir'), 0o000);

        const handler = await globModule.createHandler();
        const result = await handler.execute(
          { pattern: '**/*.ts', path: root },
          makeCtx(),
          allowAll,
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
          // readable matches still delivered; locked dir skipped as before
          expect(result.output).toContain('a.ts');
          expect(result.output).not.toContain('b.ts');
          // honest incompleteness marker reaches the model
          expect(result.output).toContain('[partial]');
          expect(result.output).toContain('1 path could not be searched');
          expect(result.output).toContain('lockdir');
          const meta = result.meta as {
            partial?: boolean;
            unreadablePaths?: string[];
          } | undefined;
          expect(meta?.partial).toBe(true);
          expect(meta?.unreadablePaths?.join('\n')).toContain('lockdir');
        }
      } finally {
        await fs.chmod(path.join(root, 'lockdir'), 0o755);
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    it.skipIf(isRoot)('empty result over an unreadable dir still reports the partial marker', async () => {
      // the existence-judgement case: without the marker the model would read
      // "No files matched" as "the file does not exist anywhere".
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glob-partial-empty-'));
      try {
        await fs.mkdir(path.join(root, 'lockdir'), { recursive: true });
        await fs.writeFile(path.join(root, 'lockdir', 'secret.bin'), 'x', 'utf-8');
        await fs.chmod(path.join(root, 'lockdir'), 0o000);

        const handler = await globModule.createHandler();
        const result = await handler.execute(
          { pattern: '**/*.bin', path: root },
          makeCtx(),
          allowAll,
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.output).toContain('No files matched the pattern');
          expect(result.output).toContain('[partial]');
          expect(result.output).toContain('lockdir');
          const meta = result.meta as {
            partial?: boolean;
            unreadablePaths?: string[];
          } | undefined;
          expect(meta?.partial).toBe(true);
          expect(meta?.unreadablePaths?.join('\n')).toContain('lockdir');
        }
      } finally {
        await fs.chmod(path.join(root, 'lockdir'), 0o755);
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    it('no unreadable dirs → no [partial] block and meta.partial falsy', async () => {
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: tmpDir },
        makeCtx(),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('a.ts');
        expect(result.output).not.toContain('[partial]');
        const meta = result.meta as { partial?: boolean } | undefined;
        expect(meta?.partial).toBeFalsy();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // N-FIX-LAZY-WORKDIR-READONLY-SEARCH-ENOENT：懒创建的会话产出目录（任务_/Task_ 形状，
  // 尚未落盘）按空目录处理——返回零匹配形状、不建目录、不跑 glob；其余缺失路径报
  // ENOENT（glob 库会吞掉缺失 cwd 的 readdir 错误静默返回空，必须在进引擎前拦下）。
  // ---------------------------------------------------------------------------
  describe('missing search path: planned work directory vs ordinary ENOENT', () => {
    const setWorkRootEnv = (dataDir: string): void => {
      process.env.CODE_AGENT_HOME = tmpDir;
      process.env.CODE_AGENT_DATA_DIR = dataDir;
    };
    const restoreWorkRootEnv = (): void => {
      delete process.env.CODE_AGENT_HOME;
      delete process.env.CODE_AGENT_DATA_DIR;
    };

    it('planned 任务_ folder not on disk yet: ok + zero-match shape, folder still absent', async () => {
      const dataDir = path.join(tmpDir, '.code-agent');
      const workRoot = path.join(tmpDir, 'Neo');
      const plannedDir = path.join(workRoot, '任务_1114_整理周报素材');
      setWorkRootEnv(dataDir);
      try {
        const handler = await globModule.createHandler();
        const result = await handler.execute(
          { pattern: '**/*.md', path: plannedDir },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.output).toBe('No files matched the pattern');
          expect(result.meta).toMatchObject({
            pattern: '**/*.md',
            searchPath: plannedDir,
            totalMatches: 0,
            returned: 0,
            matches: [],
            artifact: expect.objectContaining({ kind: 'search', sourceTool: 'Glob' }),
          });
        }
        // 只读搜索不为懒目录落盘：计划目录与其工作根都保持不存在
        await expect(fs.stat(plannedDir)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(fs.stat(workRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        restoreWorkRootEnv();
      }
    });

    it('ordinary missing path (not a planned folder): structured ENOENT naming the path', async () => {
      const missing = path.join(tmpDir, '__plain_missing_dir__');
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*.ts', path: missing },
        makeCtx({ workingDir: tmpDir }),
        allowAll,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('ENOENT');
        expect(result.error).toBe(`Path not found: ${missing}`);
      }
    });

    // N-FIX-LAZY-WORKDIR-READONLY-SEARCH-ENOENT-FU1：默认工作根本身也是懒创建的，
    // 新数据目录上首轮之前不存在；缺失的根与缺失的计划目录一样按空目录处理。
    it('missing default work root itself: ok + zero-match shape, root still absent', async () => {
      const dataDir = path.join(tmpDir, '.code-agent');
      const workRoot = path.join(tmpDir, 'Neo');
      setWorkRootEnv(dataDir);
      try {
        const handler = await globModule.createHandler();
        const result = await handler.execute(
          { pattern: '**/*', path: workRoot },
          makeCtx({ workingDir: workRoot }),
          allowAll,
        );

        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.output).toBe('No files matched the pattern');
          expect(result.meta).toMatchObject({
            pattern: '**/*',
            searchPath: workRoot,
            totalMatches: 0,
            returned: 0,
            matches: [],
            nextOffset: null,
          });
        }
        // 只读探查不为懒工作根落盘
        await expect(fs.stat(workRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        restoreWorkRootEnv();
      }
    });

    it('missing non-planned sibling of the default work root: structured ENOENT naming the path', async () => {
      const dataDir = path.join(tmpDir, '.code-agent');
      const sibling = path.join(tmpDir, 'Neo-missing-sibling');
      setWorkRootEnv(dataDir);
      try {
        const handler = await globModule.createHandler();
        const result = await handler.execute(
          { pattern: '**/*.ts', path: sibling },
          makeCtx({ workingDir: tmpDir }),
          allowAll,
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.code).toBe('ENOENT');
          expect(result.error).toBe(`Path not found: ${sibling}`);
        }
      } finally {
        restoreWorkRootEnv();
      }
    });

    it('existing but empty default work root: unchanged normal zero-match path', async () => {
      const workRoot = path.join(tmpDir, 'Neo-existing-empty');
      await fs.mkdir(workRoot, { recursive: true });
      const handler = await globModule.createHandler();
      const result = await handler.execute(
        { pattern: '**/*', path: workRoot },
        makeCtx({ workingDir: workRoot }),
        allowAll,
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('No files matched the pattern');
        expect(result.meta).toMatchObject({ searchPath: workRoot, totalMatches: 0 });
      }
      await expect(fs.access(workRoot)).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // N-FIX-SCREENSHOT-SAVED-BUT-REPORTED-GONE-FU1-FU1:
  // Absolute patterns (including absolute alternatives inside braces) still find
  // existing files before the planned work directory or default work root exists,
  // while relative patterns stay empty, no directory is created, and app-data /
  // foreign-slot / permission / program-run guards hold before and after creation.
  // ---------------------------------------------------------------------------
  describe('absolute patterns with missing planned work directory and target-aware guards', () => {
    let fakeHome: string;
    let dataDir: string;
    let foreignSlot: string;
    let workRoot: string;
    let plannedDir: string;
    let desktopDir: string;
    let nestedDir: string;
    let desktopPng: string;
    let nestedPng: string;
    let libraryDoc: string;

    beforeEach(async () => {
      fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'glob-abs-planned-'));
      dataDir = path.join(fakeHome, '.code-agent');
      foreignSlot = path.join(fakeHome, '.code-agent-zz9');
      workRoot = path.join(fakeHome, 'Neo');
      plannedDir = path.join(workRoot, 'Task_1225_find_screenshot');
      desktopDir = path.join(fakeHome, 'Desktop');
      nestedDir = path.join(desktopDir, 'shots');
      desktopPng = path.join(desktopDir, 'x.png');
      nestedPng = path.join(nestedDir, 'y.png');
      libraryDoc = path.join(dataDir, 'library', 'report.md');

      await fs.mkdir(nestedDir, { recursive: true });
      await fs.writeFile(desktopPng, 'png', 'utf-8');
      await fs.writeFile(nestedPng, 'png', 'utf-8');

      await fs.mkdir(path.dirname(libraryDoc), { recursive: true });
      await fs.writeFile(path.join(dataDir, 'config.json'), '{"secret":"own-root"}', 'utf-8');
      await fs.writeFile(libraryDoc, '# report', 'utf-8');

      await fs.mkdir(path.join(foreignSlot, 'memory'), { recursive: true });
      await fs.writeFile(path.join(foreignSlot, 'config.json'), '{"secret":"foreign-slot"}', 'utf-8');
      await fs.writeFile(path.join(foreignSlot, 'memory', 'notes.json'), '{"secret":"foreign-mem"}', 'utf-8');

      vi.stubEnv('HOME', fakeHome);
      vi.stubEnv('CODE_AGENT_HOME', fakeHome);
      vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await fs.rm(fakeHome, { recursive: true, force: true });
    });

    const serializeResult = (result: Awaited<ReturnType<Awaited<ReturnType<typeof globModule.createHandler>>['execute']>>): string =>
      JSON.stringify(result);

    it('① finds identical matches before and after planned work directory is created (plain, **, brace, explicit path, work root) without creating it', async () => {
      const handler = await globModule.createHandler();
      const patterns = [
        path.join(desktopDir, '*.png'),
        path.join(desktopDir, '**/*.png'),
        `{${path.join(desktopDir, '*.png')},*.md}`,
      ];

      const beforeByPattern = new Map<string, string[]>();
      for (const pattern of patterns) {
        const res = await handler.execute({ pattern }, makeCtx({ workingDir: plannedDir }), allowAll);
        expect(res.ok, pattern).toBe(true);
        if (!res.ok) continue;
        const matches = (res.meta as { matches?: string[] }).matches ?? [];
        expect(matches.length, pattern).toBeGreaterThan(0);
        expect(matches).toContain(desktopPng);
        beforeByPattern.set(pattern, matches);
      }

      // Explicit path naming the missing planned directory follows the same rule.
      const explicitMissing = await handler.execute(
        { pattern: path.join(desktopDir, '*.png'), path: plannedDir },
        makeCtx({ workingDir: plannedDir }),
        allowAll,
      );
      expect(explicitMissing.ok).toBe(true);
      if (explicitMissing.ok) {
        expect((explicitMissing.meta as { matches?: string[] }).matches).toEqual(beforeByPattern.get(patterns[0]));
      }

      // Missing default work root itself also finds absolute matches and stays absent.
      const workRootMissing = await handler.execute(
        { pattern: path.join(desktopDir, '*.png') },
        makeCtx({ workingDir: workRoot }),
        allowAll,
      );
      expect(workRootMissing.ok).toBe(true);
      if (workRootMissing.ok) {
        expect((workRootMissing.meta as { matches?: string[] }).matches).toEqual([desktopPng]);
      }

      // Neither the planned directory nor the default work root was created.
      await expect(fs.stat(plannedDir)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.stat(workRoot)).rejects.toMatchObject({ code: 'ENOENT' });

      // Materialize the planned directory and compare meta.matches for every pattern.
      await fs.mkdir(plannedDir, { recursive: true });
      for (const pattern of patterns) {
        const after = await handler.execute({ pattern }, makeCtx({ workingDir: plannedDir }), allowAll);
        expect(after.ok, pattern).toBe(true);
        if (!after.ok) continue;
        expect((after.meta as { matches?: string[] }).matches).toEqual(beforeByPattern.get(pattern));
      }
      const workRootPresent = await handler.execute(
        { pattern: path.join(desktopDir, '*.png') },
        makeCtx({ workingDir: workRoot }),
        allowAll,
      );
      expect(workRootPresent.ok).toBe(true);
      if (workRootPresent.ok) {
        expect((workRootPresent.meta as { matches?: string[] }).matches).toEqual([desktopPng]);
      }
    });

    it('② keeps relative patterns (including ..) empty while planned directory is missing and never creates it', async () => {
      const handler = await globModule.createHandler();
      for (const pattern of ['*.png', '**/*.md', '../../Desktop/*.png']) {
        const res = await handler.execute({ pattern }, makeCtx({ workingDir: plannedDir }), allowAll);
        expect(res.ok, pattern).toBe(true);
        if (!res.ok) continue;
        expect(res.output).toBe('No files matched the pattern');
        expect((res.meta as { matches?: string[] }).matches).toEqual([]);
      }
      await expect(fs.stat(plannedDir)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(fs.stat(workRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each(['missing', 'present'] as const)(
      '③ protects app data root and root files while keeping library/ readable when planned directory is %s',
      async (folderState) => {
        if (folderState === 'present') {
          await fs.mkdir(plannedDir, { recursive: true });
        }
        const handler = await globModule.createHandler();
        const symlinkToData = path.join(desktopDir, 'link-to-data');
        await fs.symlink(dataDir, symlinkToData);

        // Data root itself -> APP_DATA_DISCOVERY_REFUSED
        const rootRes = await handler.execute(
          { pattern: path.join(dataDir, '*.json') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(rootRes.ok).toBe(false);
        if (!rootRes.ok) expect(rootRes.code).toBe('APP_DATA_DISCOVERY_REFUSED');
        expect(serializeResult(rootRes)).not.toContain('config.json');

        // Exact root file -> APP_DATA_DISCOVERY_REFUSED
        const exactFileRes = await handler.execute(
          { pattern: path.join(dataDir, 'config.json') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(exactFileRes.ok).toBe(false);
        if (!exactFileRes.ok) expect(exactFileRes.code).toBe('APP_DATA_DISCOVERY_REFUSED');
        expect(serializeResult(exactFileRes)).not.toContain('config.json');

        // Parent start naming hidden folder (H/**/.code-agent/* and H/**/.code-agent/**/*)
        const parentStar = await handler.execute(
          { pattern: path.join(fakeHome, '**/.code-agent/*') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(parentStar.ok).toBe(true);
        expect(serializeResult(parentStar)).not.toContain('config.json');

        const parentDeep = await handler.execute(
          { pattern: path.join(fakeHome, '**/.code-agent/**/*') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(parentDeep.ok).toBe(true);
        expect(serializeResult(parentDeep)).not.toContain('config.json');
        if (parentDeep.ok) {
          expect((parentDeep.meta as { matches?: string[] }).matches).toContain(libraryDoc);
        }

        // Brace alternative reaching app data root + Desktop
        const braceRes = await handler.execute(
          { pattern: `{${path.join(dataDir, '**/*')},${path.join(desktopDir, '*.png')}}` },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(braceRes.ok).toBe(true);
        expect(serializeResult(braceRes)).not.toContain('config.json');
        if (braceRes.ok) {
          const matches = (braceRes.meta as { matches?: string[] }).matches ?? [];
          expect(matches).toContain(desktopPng);
          expect(matches).toContain(libraryDoc);
        }

        // Parent traversal via .. reaching app data root
        const dotDotRes = await handler.execute(
          { pattern: `${desktopDir}/../.code-agent/**/*` },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(dotDotRes.ok).toBe(true);
        expect(serializeResult(dotDotRes)).not.toContain('config.json');
        if (dotDotRes.ok) {
          expect((dotDotRes.meta as { matches?: string[] }).matches).toContain(libraryDoc);
        }

        // Symlink directly into data root
        const symlinkDirect = await handler.execute(
          { pattern: path.join(symlinkToData, '**/*') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(symlinkDirect.ok).toBe(true);
        expect(serializeResult(symlinkDirect)).not.toContain('config.json');
        if (symlinkDirect.ok) {
          expect((symlinkDirect.meta as { matches?: string[] }).matches).toContain(
            path.join(symlinkToData, 'library', 'report.md'),
          );
        }

        // Symlink encountered under a sibling directory walk (Desktop/**/*)
        const symlinkViaSibling = await handler.execute(
          { pattern: path.join(desktopDir, '**/*') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(symlinkViaSibling.ok).toBe(true);
        expect(serializeResult(symlinkViaSibling)).not.toContain('config.json');
        if (symlinkViaSibling.ok) {
          expect((symlinkViaSibling.meta as { matches?: string[] }).matches).toContain(desktopPng);
        }

        // Direct library/ subfolder remains readable
        const libraryRes = await handler.execute(
          { pattern: path.join(dataDir, 'library', '*.md') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(libraryRes.ok).toBe(true);
        if (libraryRes.ok) {
          expect((libraryRes.meta as { matches?: string[] }).matches).toEqual([libraryDoc]);
        }
      },
    );

    it.each(['missing', 'present'] as const)(
      '④ handler blocks foreign slot files in direct absolute and brace patterns when planned directory is %s',
      async (folderState) => {
        if (folderState === 'present') {
          await fs.mkdir(plannedDir, { recursive: true });
        }
        const handler = await globModule.createHandler();

        const direct = await handler.execute(
          { pattern: path.join(foreignSlot, '**/*.json') },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(direct.ok).toBe(true);
        if (direct.ok) {
          expect(direct.output).toBe('No files matched the pattern');
          expect((direct.meta as { matches?: string[] }).matches).toEqual([]);
        }
        expect(serializeResult(direct)).not.toContain('notes.json');
        expect(serializeResult(direct)).not.toContain('config.json');

        const brace = await handler.execute(
          { pattern: `{${path.join(desktopDir, '*.png')},${path.join(foreignSlot, '**/*.json')}}` },
          makeCtx({ workingDir: plannedDir }),
          allowAll,
        );
        expect(brace.ok).toBe(true);
        if (brace.ok) {
          expect(brace.output).not.toContain('.code-agent-zz9');
          expect((brace.meta as { matches?: string[] }).matches).toEqual([desktopPng]);
        }
        expect(serializeResult(brace)).not.toContain('notes.json');
        expect(serializeResult(brace)).not.toContain('config.json');
      },
    );

    it.for(['missing', 'present'] as const)(
      'protects app data with different path casing when the planned directory is %s',
      async (folderState, { skip }) => {
        const alias = path.join(fakeHome, '.CODE-AGENT');
        const [actual, alternate] = await Promise.all([fs.stat(dataDir), fs.stat(alias).catch(() => null)]);
        if (!alternate || actual.ino !== alternate.ino || actual.dev !== alternate.dev) return skip();
        if (folderState === 'present') await fs.mkdir(plannedDir, { recursive: true });
        const handler = await globModule.createHandler();
        const ctx = makeCtx({ workingDir: plannedDir });
        for (const suffix of ['*', 'config.json']) {
          const root = await handler.execute({ pattern: `${alias}/${suffix}` }, ctx, allowAll);
          expect(root).toMatchObject({ ok: false, code: 'APP_DATA_DISCOVERY_REFUSED' });
          expect(serializeResult(root)).not.toContain('config.json');
        }
        const library = await handler.execute({ pattern: `${alias}/library/*.md` }, ctx, allowAll);
        expect(library).toMatchObject({ ok: true, meta: { matches: [`${alias}/library/report.md`] } });
      },
    );

    it.each(['missing', 'present'] as const)(
      'keeps protected files behind nested directory links out of matches when the planned directory is %s',
      async (folderState) => {
        await fs.symlink(dataDir, path.join(nestedDir, 'data-link'), 'junction');
        await fs.symlink(foreignSlot, path.join(nestedDir, 'slot-link'), 'junction');
        if (folderState === 'present') await fs.mkdir(plannedDir, { recursive: true });
        const handler = await globModule.createHandler();
        const ctx = makeCtx({ workingDir: plannedDir });
        for (const suffix of ['*/data-link/*', '*/data-link/config.json', '*/slot-link/**/*.json']) {
          const result = await handler.execute({ pattern: `${desktopDir}/${suffix}` }, ctx, allowAll);
          expect(result).toMatchObject({ ok: true, meta: { matches: [] } });
          if (result.ok) expect(result.output).toBe('No files matched the pattern');
        }
        const library = await handler.execute({ pattern: `${desktopDir}/*/data-link/library/*.md` }, ctx, allowAll);
        expect(library).toMatchObject({ ok: true, meta: { matches: [path.join(nestedDir, 'data-link/library/report.md')] } });
      },
    );

    it('returns ENOENT for an ordinary missing search directory even with a valid absolute pattern', async () => {
      const handler = await globModule.createHandler();
      const missing = path.join(fakeHome, 'missing');
      const result = await handler.execute(
        { pattern: path.join(desktopDir, '*.png') },
        makeCtx({ workingDir: missing }),
        allowAll,
      );
      expect(result).toMatchObject({ ok: false, code: 'ENOENT', error: `Path not found: ${missing}` });
    });

    it('④ canUseTool denial returns PERMISSION_DENIED without reading any directory', async () => {
      const handler = await globModule.createHandler();
      const progressEvents: string[] = [];
      const readdir = vi.mocked(fsCallbacks.readdir).mockClear();
      const realpathSync = vi.mocked(fsCallbacks.realpathSync).mockClear();
      const stat = vi.mocked(fs.stat).mockClear();
      for (const args of [
        { pattern: path.join(desktopDir, '*.png') },
        { pattern: path.join(dataDir, '*.json'), path: path.join(fakeHome, '__nonexistent__') },
      ]) {
        const result = await handler.execute(args, makeCtx({ workingDir: plannedDir }), denyAll,
          (event) => progressEvents.push(event.stage));
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
      }
      expect(progressEvents).toEqual([]);
      expect(readdir).not.toHaveBeenCalled();
      expect(realpathSync).not.toHaveBeenCalled();
      expect(stat).not.toHaveBeenCalled();
      await expect(fs.stat(plannedDir)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('④ program-run call with missing planned directory returns the same empty page as before even for an absolute pattern', async () => {
      const handler = await globModule.createHandler();
      const pagePayloads: unknown[] = [];
      const program: ProgramPort = {
        id: 'prog-test',
        allows: () => true,
        opened: () => void 0,
        page: (data, source) => {
          pagePayloads.push(data);
          return { data, source } as unknown as ReturnType<ProgramPort['page']>;
        },
      };

      const result = await handler.execute(
        { pattern: path.join(desktopDir, '*.png') },
        makeCtx({ workingDir: plannedDir, program }),
        allowAll,
      );
      expect(result.ok).toBe(true);
      expect(pagePayloads).toHaveLength(1);
      expect(pagePayloads[0]).toMatchObject({ root: '.', paths: [], total: 0 });
      await expect(fs.stat(plannedDir)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });
});
