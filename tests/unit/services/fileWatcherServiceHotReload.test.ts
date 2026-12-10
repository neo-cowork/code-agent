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

vi.mock('chokidar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chokidar')>();
  const watchWithPolling: typeof actual.watch = (paths, options) =>
    actual.watch(paths, { ...options, backend: 'polling', pollingInterval: 100 });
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

const typesReportedFor = (file: string) => events
  .filter((event) => canonical(event.path) === canonical(file))
  .map((event) => event.type);

/** 等到这个文件报出 expected 里的任意一种变化。 */
const waitUntilReported = (file: string, expected: ChangeType[], timeout = 5000) => vi.waitFor(
  () => expect(typesReportedFor(file).some((type) => expected.includes(type))).toBe(true),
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

describe('FileWatcherService 热重载', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'file-watcher-hot-reload-'));
    events.length = 0;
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
    await fs.mkdir(workspace);
    await fs.writeFile(existing, '本来就有的文件');

    await service.watch(workspace);
    await waitUntilWatcherIsLive(workspace);

    const topLevel = path.join(workspace, 'todo.md');
    await fs.writeFile(topLevel, '今天要做的事');
    await waitUntilReported(topLevel, ['add']);

    // 嵌套目录里新增的文件
    const nested = path.join(workspace, 'src', 'deep', 'notes.md');
    await fs.mkdir(path.dirname(nested), { recursive: true });
    await fs.writeFile(nested, '第一版笔记');
    await waitUntilReported(nested, ['add']);

    await fs.writeFile(nested, '第二版笔记');
    await waitUntilReported(nested, ['change']);

    await fs.rm(nested);
    await waitUntilReported(nested, ['unlink']);

    // ignoreInitial：监听前就在的文件不算外部变更
    expect(typesReportedFor(existing)).toEqual([]);

    const recent = service.getRecentExternalChanges();
    expect(recent.map((event) => event.type).sort()).toEqual(['add', 'add', 'change', 'unlink']);
    expect(service.hasExternalChanges()).toBe(false);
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
