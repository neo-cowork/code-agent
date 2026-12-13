// ============================================================================
// initAgentRegistry 热重载（chokidar 6）：真实临时目录 + 真实 chokidar 事件管线
// ----------------------------------------------------------------------------
// 只走公开入口：initAgentRegistry / disposeAgentRegistry / onAgentRegistryChange /
// listAllAgents。文件是真写进临时目录的，重载由 chokidar 自己的事件管线驱动。
//
// chokidar 的后端在测试里钉成它自带的 stat 轮询（backend: 'polling'）：目录、文件、
// 事件合并（invalidations → lstat/readdir 核对 → emit）全是真 chokidar，只是不依赖
// 操作系统的目录事件（macOS 的 FSEvents 在 fseventsd 繁忙时一次要等几十秒，
// 会让「文件已落盘、事件还没到」的断言变成环境抖动）。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';

const mockDirs = vi.hoisted(() => ({ agents: '' }));

vi.mock('chokidar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('chokidar')>();
  const watchWithPolling: typeof actual.watch = (paths, options) =>
    actual.watch(paths, { ...options, backend: 'polling', pollingInterval: 100 });
  return { ...actual, watch: watchWithPolling, default: { watch: watchWithPolling, FSWatcher: actual.FSWatcher } };
});

vi.mock('../../../src/host/config/configPaths', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentsMdDir: () => ({ user: mockDirs.agents, project: undefined }),
}));

vi.mock('../../../src/host/services/roleAssets/roleAssetService', () => ({
  listPersistentRoles: async () => [],
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  initAgentRegistry,
  disposeAgentRegistry,
  listAllAgents,
  onAgentRegistryChange,
} from '../../../src/host/agent/agentRegistry';

function agentMd(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n你是${name}。\n`;
}

const descriptionOf = (id: string) => listAllAgents().find((entry) => entry.id === id)?.description;
const waitForDescription = (id: string, description: string | undefined, timeout = 5000) => vi.waitFor(
  () => expect(descriptionOf(id)).toBe(description),
  { timeout, interval: 50 },
);

/**
 * 新增一个 .md 并等它被重扫进列表。
 * initAgentRegistry 的首次扫描收尾前落盘的文件会被 chokidar 当成「本来就在」（ignoreInitial）
 * 而不发 add，所以没等到就隔一会儿再写一遍，直到 watcher 证明自己在收后续变化。
 */
async function addAgentMd(name: string, description: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const text = attempt === 1 ? description : `${description}（第 ${attempt} 次写入）`;
    await fs.writeFile(path.join(mockDirs.agents, `${name}.md`), agentMd(name, text));
    try {
      await waitForDescription(name, text, 2000);
      return;
    } catch (error) {
      if (attempt >= 4) throw error;
    }
  }
}

async function writeAgentsDir(): Promise<string> {
  mockDirs.agents = path.join(tempRoot, 'agents');
  await fs.mkdir(mockDirs.agents, { recursive: true });
  return mockDirs.agents;
}

let tempRoot = '';

/** 先用一个探针确认 watcher 已在收事件，再删掉探针，保证后面的断言不是在跟首次扫描赛跑。 */
async function waitUntilWatcherIsLive(): Promise<void> {
  await addAgentMd('watcher-ready-probe', '探针');
  await fs.rm(path.join(mockDirs.agents, 'watcher-ready-probe.md'));
  await waitForDescription('watcher-ready-probe', undefined);
}

describe('initAgentRegistry 热重载', () => {
  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-registry-hot-reload-'));
  });

  afterEach(async () => {
    await disposeAgentRegistry();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('新增 / 改写 / 删除 .md 都触发重扫，订阅方收到变化、列表同步', async () => {
    const agentsDir = await writeAgentsDir();
    await fs.writeFile(path.join(agentsDir, 'alpha.md'), agentMd('alpha', '第一版说明'));

    await initAgentRegistry(undefined);
    expect(descriptionOf('alpha')).toBe('第一版说明');

    let changes = 0;
    const unsubscribe = onAgentRegistryChange(() => { changes += 1; });

    await addAgentMd('beta', '启动后新增的专家');
    const changesAfterAdd = changes;
    expect(changesAfterAdd).toBeGreaterThanOrEqual(1);

    await fs.writeFile(path.join(agentsDir, 'alpha.md'), agentMd('alpha', '改写后的说明'));
    await waitForDescription('alpha', '改写后的说明');
    expect(changes).toBeGreaterThan(changesAfterAdd);

    await fs.rm(path.join(agentsDir, 'beta.md'));
    await waitForDescription('beta', undefined);
    unsubscribe();
  });

  it('启动时还不存在的 agents 目录：之后建目录、写第一个 .md 也能被扫到', async () => {
    // 首次安装时用户目录还不存在，第一个专家是之后才写进去的。
    mockDirs.agents = path.join(tempRoot, 'agents');
    await initAgentRegistry(undefined);
    expect(descriptionOf('first-agent')).toBeUndefined();

    await fs.mkdir(mockDirs.agents, { recursive: true });
    await addAgentMd('first-agent', '目录建好后才写入');
  });

  it('目录里的非 .md 文件不触发重扫', async () => {
    const agentsDir = await writeAgentsDir();
    await fs.writeFile(path.join(agentsDir, 'alpha.md'), agentMd('alpha', '已有专家'));

    await initAgentRegistry(undefined);
    await waitUntilWatcherIsLive();
    let changes = 0;
    const unsubscribe = onAgentRegistryChange(() => { changes += 1; });

    await fs.writeFile(path.join(agentsDir, 'notes.txt'), '不是专家定义');
    // 轮询 100ms + 去抖 200ms：800ms 足够一次重扫落地
    await new Promise((resolve) => setTimeout(resolve, 800));

    expect(changes).toBe(0);
    expect(descriptionOf('alpha')).toBe('已有专家');
    unsubscribe();
  });

  it('dispose 后重新 init：换上的新 watcher 继续热重载', async () => {
    // chokidar 6 的 close() 是终态（关闭后不能再 add），入口必须新建 watcher 而不是复用旧的。
    const agentsDir = await writeAgentsDir();
    await fs.writeFile(path.join(agentsDir, 'alpha.md'), agentMd('alpha', '两轮都在'));

    await initAgentRegistry(undefined);
    await addAgentMd('first-round', '第一轮新增');

    await disposeAgentRegistry();
    expect(descriptionOf('alpha')).toBeUndefined();

    await initAgentRegistry(undefined);
    expect(descriptionOf('alpha')).toBe('两轮都在');
    await addAgentMd('second-round', '第二轮新增');
  });
});
