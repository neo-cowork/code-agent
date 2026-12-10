// ============================================================================
// FileWatcherService 热重载（chokidar 6）：真实临时工作区 + 真实 chokidar 事件管线
// ----------------------------------------------------------------------------
// 只走公开入口：getFileWatcherService().watch / stop / addListener /
// getRecentExternalChanges / hasExternalChanges。文件是真写进临时目录的。
//
// chokidar 的后端在测试里钉成它自带的 stat 轮询（backend: 'polling'）：目录、文件、
// awaitWriteFinish、事件合并全是真 chokidar，只是不依赖操作系统的目录事件
// （macOS 的 FSEvents 在 fseventsd 繁忙时一次要等几十秒）。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realpathSync } from 'node:fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const ignoredMatcherProbe = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock('chokidar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chokidar')>();
  const watchWithPolling: typeof actual.watch = (paths, options) => {
    const ignored = options?.ignored;
    const instrumentedIgnored: import('chokidar').ChokidarOptions['ignored'] = typeof ignored === 'function'
      ? (filePath: string, stats?: import('node:fs').Stats) => {
        ignoredMatcherProbe.paths.push(filePath);
        return ignored(filePath, stats);
      }
      : ignored;
    return actual.watch(paths, {
      ...options,
      backend: 'polling',
      pollingInterval: 100,
      ignored: instrumentedIgnored,
    });
  };
  return { ...actual, watch: watchWithPolling, default: { watch: watchWithPolling, FSWatcher: actual.FSWatcher } };
});

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { getFileWatcherService, type FileChangeEvent } from '../../../src/host/services/git/fileWatcherService';

type ChangeType = FileChangeEvent['type'];

const service = getFileWatcherService();
const events: FileChangeEvent[] = [];
const collect = (event: FileChangeEvent) => { events.push(event); };

const IGNORED_DIRECTORY_NAMES = ['node_modules', '.git', 'dist', 'build', '.next', 'target'];
const IGNORED_FILE_BASENAMES = ['.DS_Store', 'package-lock.json', 'pnpm-lock.yaml', 'draft.swp', 'draft.swo'];

/**
 * chokidar 上报的可能是解析过符号链接的路径（macOS 的 /var → /private/var），按真实路径比。
 * 已删除的文件取父目录的真实路径 + 文件名。
 */
function canonical(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.join(realpathSync(path.dirname(file)), path.basename(file));
  }
}

const sameFile = (left: string, right: string) => canonical(left) === canonical(right);

const isStrictlyInside = (parent: string, file: string) => {
  const relativePath = path.relative(canonical(parent), canonical(file));
  return (
    relativePath !== ''
    && relativePath !== '..'
    && !relativePath.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relativePath)
  );
};

const typesReportedFor = (file: string) => events
  .filter((event) => sameFile(event.path, file))
  .map((event) => event.type);

/** 等到这个文件报出 expected 里的任意一种变化。 */
const waitUntilReported = (file: string, expected: ChangeType[], timeout = 5000) => vi.waitFor(
  () => expect(typesReportedFor(file).some((type) => expected.includes(type))).toBe(true),
  { timeout, interval: 50 },
);

/** 等到一组文件分别报出预期变化。 */
const waitUntilAllReported = (
  expectations: Array<{ file: string; type: ChangeType }>,
  timeout = 8000,
) => vi.waitFor(
  () => {
    for (const { file, type } of expectations) {
      expect(typesReportedFor(file)).toContain(type);
    }
  },
  { timeout, interval: 50 },
);

const waitFor = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 确认 watcher 已在收后续变化。watch() 返回时 chokidar 的首次扫描还没收尾，那一刻落盘的文件
 * 会被当成「本来就在」（ignoreInitial）而不发 add，所以反复写一个探针文件直到它被报出来；
 * 之后清掉探针和已积累的记录，让后面的断言从干净状态开始。
 */
async function waitUntilWatcherIsLive(workspace: string): Promise<void> {
  const probe = path.join(workspace, 'watcher-ready-probe.txt');
  for (let attempt = 1; ; attempt += 1) {
    await fs.writeFile(probe, `探针（第 ${attempt} 次写入）`);
    try {
      await waitUntilReported(probe, ['add', 'change'], 2000);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
    }
  }
  await fs.rm(probe);
  await waitUntilReported(probe, ['unlink']);
  service.getRecentExternalChanges();
  events.length = 0;
}

/**
 * 忽略用例不应产生任何事件。写入一个正常对照文件证明轮询已经扫过这批变更；
 * 对照事件本身随后从 recentChanges 清掉，最终最近外部变更必须为空。
 */
async function expectOnlyControlEvents(workspace: string, controlName: string): Promise<void> {
  const controlFile = path.join(workspace, controlName);
  await fs.writeFile(controlFile, '正常源码对照');
  await waitUntilReported(controlFile, ['add']);
  await waitFor(900);

  const unexpectedEvents = events.filter((event) => !sameFile(event.path, controlFile));
  expect(unexpectedEvents).toEqual([]);

  const recent = service.getRecentExternalChanges();
  expect(recent.length).toBeGreaterThan(0);
  expect(recent.every((event) => sameFile(event.path, controlFile))).toBe(true);
  expect(service.getRecentExternalChanges()).toEqual([]);
  events.length = 0;
}

describe('FileWatcherService 热重载', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'file-watcher-hot-reload-'));
    events.length = 0;
    ignoredMatcherProbe.paths.length = 0;
    service.addListener(collect);
  });

  afterEach(async () => {
    service.removeListener(collect);
    await service.stop();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('新增 / 改写 / 删除工作区文件都报给监听器；监听前就在的文件不报', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    const existing = path.join(workspace, 'seed.txt');
    const sourceAreas = [
      workspace,
      path.join(workspace, 'src', 'deep'),
      path.join(workspace, 'node_modules_backup'),
      path.join(workspace, 'src', 'node_modules_backup'),
    ];

    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(existing, '本来就有的文件');
    for (const area of sourceAreas) {
      await fs.mkdir(area, { recursive: true });
      await fs.writeFile(path.join(area, 'change-target.ts'), '第一版');
      await fs.writeFile(path.join(area, 'unlink-target.ts'), '会被删掉');
    }

    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);

    const expectations: Array<{ file: string; type: ChangeType }> = [];
    for (const area of sourceAreas) {
      const added = path.join(area, 'add-target.ts');
      const changed = path.join(area, 'change-target.ts');
      const unlinked = path.join(area, 'unlink-target.ts');
      await fs.writeFile(added, '新增源码');
      await fs.writeFile(changed, '第二版');
      await fs.rm(unlinked);
      expectations.push(
        { file: added, type: 'add' },
        { file: changed, type: 'change' },
        { file: unlinked, type: 'unlink' },
      );
    }
    await waitUntilAllReported(expectations);

    // ignoreInitial：监听前就在的文件不算外部变更
    expect(typesReportedFor(existing)).toEqual([]);

    const recent = service.getRecentExternalChanges();
    expect(recent).toHaveLength(expectations.length);
    expect(recent.filter((event) => event.type === 'add')).toHaveLength(sourceAreas.length);
    expect(recent.filter((event) => event.type === 'change')).toHaveLength(sourceAreas.length);
    expect(recent.filter((event) => event.type === 'unlink')).toHaveLength(sourceAreas.length);
    expect(service.hasExternalChanges()).toBe(false);
  });

  it('工作区根目录名叫 target 且上层有 node_modules 时，仍按工作区相对路径判断', async () => {
    const workspace = path.join(tempRoot, 'node_modules', 'target');
    const sourceDir = path.join(workspace, 'src');
    await fs.mkdir(sourceDir, { recursive: true });

    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);

    const source = path.join(sourceDir, 'index.ts');
    await fs.writeFile(source, '真正的工作区源码');
    await waitUntilReported(source, ['add']);
  });

  it('预置的根层和嵌套忽略目录不被遍历，后续新增 / 改写 / 删除也不报', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await fs.mkdir(workspace, { recursive: true });
    const ignoredDirectories: string[] = [];

    for (const directoryName of IGNORED_DIRECTORY_NAMES) {
      for (const parent of [workspace, path.join(workspace, 'src', 'feature')]) {
        const ignoredDirectory = path.join(parent, directoryName);
        await fs.mkdir(ignoredDirectory, { recursive: true });
        await fs.writeFile(path.join(ignoredDirectory, 'change-target.txt'), '监听前就在');
        await fs.writeFile(path.join(ignoredDirectory, 'unlink-target.txt'), '监听前就在');
        ignoredDirectories.push(ignoredDirectory);
      }
    }

    const dotDotPrefixedIgnoredDirectory = path.join(workspace, '..foo', 'node_modules');
    await fs.mkdir(dotDotPrefixedIgnoredDirectory, { recursive: true });
    await fs.writeFile(path.join(dotDotPrefixedIgnoredDirectory, 'change-target.txt'), '监听前就在');
    await fs.writeFile(path.join(dotDotPrefixedIgnoredDirectory, 'unlink-target.txt'), '监听前就在');
    ignoredDirectories.push(dotDotPrefixedIgnoredDirectory);

    ignoredMatcherProbe.paths.length = 0;
    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);

    // ignored 目录本身会被 matcher 判定；如果 Chokidar 仍进入目录，预置子路径会作为
    // candidate 出现在 matcher 探针里。公开事件之外，这里直接观察扫描边界证明没有遍历。
    const visitedPreexistingIgnoredChildren = ignoredMatcherProbe.paths.filter((candidate) =>
      ignoredDirectories.some((ignoredDirectory) => isStrictlyInside(ignoredDirectory, candidate)),
    );
    expect(visitedPreexistingIgnoredChildren).toEqual([]);

    for (const ignoredDirectory of ignoredDirectories) {
      await fs.writeFile(path.join(ignoredDirectory, 'change-target.txt'), '监听后改写');
      await fs.rm(path.join(ignoredDirectory, 'unlink-target.txt'));
      await fs.writeFile(path.join(ignoredDirectory, 'add-target.txt'), '监听后新增');
    }

    await expectOnlyControlEvents(workspace, 'control-source.ts');

    const visitedIgnoredChildrenAfterMutations = ignoredMatcherProbe.paths.filter((candidate) =>
      ignoredDirectories.some((ignoredDirectory) => isStrictlyInside(ignoredDirectory, candidate)),
    );
    expect(visitedIgnoredChildrenAfterMutations).toEqual([]);
  });

  it('根层和嵌套的 lockfile、swap 文件、.DS_Store 新增 / 改写 / 删除都不报', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    const nestedDirectory = path.join(workspace, 'src', 'files');
    await fs.mkdir(nestedDirectory, { recursive: true });
    const ignoredFiles: string[] = [];

    for (const basename of IGNORED_FILE_BASENAMES) {
      for (const parent of [workspace, nestedDirectory]) {
        const ignoredFile = path.join(parent, basename);
        await fs.writeFile(ignoredFile, '监听前就在');
        ignoredFiles.push(ignoredFile);
      }
    }

    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);

    for (const ignoredFile of ignoredFiles) {
      await fs.writeFile(ignoredFile, '监听后改写');
      await fs.rm(ignoredFile);
      await fs.writeFile(ignoredFile, '监听后重新新增');
    }

    await expectOnlyControlEvents(workspace, 'control-source.ts');
  });

  it('stop 后重新 watch 同一目录：换上的新 watcher 照常上报', async () => {
    // chokidar 6 的 close() 是终态（关闭后不能再 add），watch 必须新建 watcher 而不是复用旧的。
    const workspace = path.join(tempRoot, 'workspace');
    await fs.mkdir(workspace);

    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);
    const beforeStop = path.join(workspace, 'before-stop.md');
    await fs.writeFile(beforeStop, '停之前');
    await waitUntilReported(beforeStop, ['add']);

    await service.stop();
    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);

    const afterRestart = path.join(workspace, 'after-restart.md');
    await fs.writeFile(afterRestart, '停了再开之后');
    await waitUntilReported(afterRestart, ['add']);
  });

  it('换到另一个目录后只报新目录的变化，旧目录停报', async () => {
    const first = path.join(tempRoot, 'first-project');
    const second = path.join(tempRoot, 'second-project');
    await fs.mkdir(first);
    await fs.mkdir(second);

    await service.watch(first);
    await waitUntilWatcherIsLive(first);

    await service.watch(second);
    await waitUntilWatcherIsLive(second);
    const secondFile = path.join(second, 'second.md');
    await fs.writeFile(secondFile, '第二个项目');
    await waitUntilReported(secondFile, ['add']);

    // 旧目录里的新变化不再上报
    const stale = path.join(first, 'after-switch.md');
    await fs.writeFile(stale, '切换之后旧项目里的改动');
    await waitFor(800);
    expect(typesReportedFor(stale)).toEqual([]);
  });
});
