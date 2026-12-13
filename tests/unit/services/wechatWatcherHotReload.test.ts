// ============================================================================
// WeChatWatcher 热重载（chokidar 6）：真实临时目录 + 真实 chokidar 事件管线
// ----------------------------------------------------------------------------
// 只走公开入口：WeChatWatcher.start / stop / dispose / getStatus。微信的文件目录建在
// 临时 HOME 下，文件是真写进去的，导入动作落在被替身接住的知识库入口上。
//
// chokidar 的后端在测试里钉成它自带的 stat 轮询（backend: 'polling'）：目录、文件、
// awaitWriteFinish、事件合并全是真 chokidar，只是不依赖操作系统的目录事件
// （macOS 的 FSEvents 在 fseventsd 繁忙时一次要等几十秒）。
// ============================================================================

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import * as fs from 'fs/promises';
import * as path from 'path';

const probe = vi.hoisted(() => ({ home: '' }));
const capture = vi.hoisted(() => ({
  calls: [] as Array<{ title: string; content: string; source: string; filePath: string }>,
}));

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const homedir = () => probe.home;
  return { ...actual, homedir, default: { ...actual, homedir } };
});

vi.mock('chokidar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chokidar')>();
  const watchWithPolling: typeof actual.watch = (paths, options) =>
    actual.watch(paths, { ...options, backend: 'polling', pollingInterval: 100 });
  return { ...actual, watch: watchWithPolling, default: { watch: watchWithPolling, FSWatcher: actual.FSWatcher } };
});

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => null }),
}));

vi.mock('../../../src/host/services/knowledge/captureService', () => ({
  getCaptureService: () => ({
    capture: async (request: { title: string; content: string; source: string; metadata: { filePath: string } }) => {
      capture.calls.push({ title: request.title, content: request.content, source: request.source, filePath: request.metadata.filePath });
      return { id: `cap_${capture.calls.length}` };
    },
  }),
}));

vi.mock('../../../src/host/context/documentContext/documentContextService', () => ({
  getDocumentContextService: () => ({ canParse: () => false }),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { createLogger: () => silent, logger: silent };
});

type WeChatWatcherModule = typeof import('../../../src/host/services/connectors/wechatWatcher');

let WeChatWatcher: WeChatWatcherModule['WeChatWatcher'];
let filesDir = '';

const importedTitles = () => capture.calls.map((call) => call.title);
const waitUntilImported = (title: string) => vi.waitFor(
  () => expect(importedTitles()).toContain(title),
  { timeout: 8000, interval: 100 },
);
const waitFor = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('WeChatWatcher 热重载', () => {
  let watcher: InstanceType<WeChatWatcherModule['WeChatWatcher']>;

  beforeAll(async () => {
    probe.home = await fs.mkdtemp(path.join(tmpdir(), 'wechat-watcher-home-'));
    // 微信根路径在模块加载时按 os.homedir() 算出来，所以要等临时 HOME 就位后再导入。
    // detectUserDirectory 取名字带下划线的用户目录，msg/file 是它实际监听的目录。
    filesDir = path.join(probe.home, 'Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_probe/msg/file');
    WeChatWatcher = (await import('../../../src/host/services/connectors/wechatWatcher')).WeChatWatcher;
  });

  beforeEach(async () => {
    await fs.rm(filesDir, { recursive: true, force: true });
    await fs.mkdir(filesDir, { recursive: true });
    capture.calls.length = 0;
  });

  afterEach(async () => {
    await watcher.dispose();
  });

  afterAll(async () => {
    await fs.rm(probe.home, { recursive: true, force: true });
  });

  it('启动时导入目录里已有的文件，之后新增的文件自动导入', async () => {
    await fs.writeFile(path.join(filesDir, '会议纪要.txt'), '周一同步会：进度正常。');
    watcher = new WeChatWatcher();
    await watcher.start();
    expect(watcher.getStatus()).toMatchObject({ watching: true });

    await waitUntilImported('会议纪要.txt');

    // 新收到的文件落在按月份建的子目录里
    const incoming = path.join(filesDir, '2026-12', '需求说明.md');
    await fs.mkdir(path.dirname(incoming), { recursive: true });
    await fs.writeFile(incoming, '# 需求说明\n下周评审。');
    await waitUntilImported('需求说明.md');

    const imported = capture.calls.find((call) => call.title === '需求说明.md');
    expect(imported).toMatchObject({ content: '# 需求说明\n下周评审。', source: 'wechat', filePath: incoming });
    expect(watcher.getStatus()).toMatchObject({ watching: true, processedCount: 2 });
  });

  it('隐藏文件不导入', async () => {
    watcher = new WeChatWatcher();
    await watcher.start();
    await fs.writeFile(path.join(filesDir, '.DS_Store'), 'finder 元数据');
    await fs.writeFile(path.join(filesDir, '可见文件.txt'), '这份要导入');
    await waitUntilImported('可见文件.txt');

    // 隐藏文件如果会被导入，会和可见文件同一批（awaitWriteFinish 稳定期 2s）落下来
    await waitFor(1500);
    expect(importedTitles()).toEqual(['可见文件.txt']);
    expect(watcher.getStatus().processedCount).toBe(1);
  });

  it('stop 后重新 start：换上的新 watcher 继续导入新文件，已导入过的不重复', async () => {
    // chokidar 6 的 close() 是终态（关闭后不能再 add），start 必须新建 watcher 而不是复用旧的。
    await fs.writeFile(path.join(filesDir, '第一份.txt'), '第一份');
    watcher = new WeChatWatcher();
    await watcher.start();
    await waitUntilImported('第一份.txt');

    await watcher.stop();
    expect(watcher.getStatus()).toMatchObject({ watching: false });
    capture.calls.length = 0;

    await watcher.start();
    await fs.writeFile(path.join(filesDir, '第二份.txt'), '第二份');
    await waitUntilImported('第二份.txt');

    // 重新 start 会把目录里已有的文件再报一遍 add，已导入过的第一份不应重复入库
    await waitFor(1500);
    expect(importedTitles()).toEqual(['第二份.txt']);
  });
});
