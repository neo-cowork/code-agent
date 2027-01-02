// 故障注入：一个永远不回 initialize 的 stdio LSP server，经 initializeLSPManager 启动。
// 结论要验证的是：请求挂起（异步 30s 定时器）本身不堵事件循环，watchdog 不应有 stall；
// 而真的发生同步阻塞时，警告行带得出 LSP 状态。
import { ChildProcess } from 'child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  warns: [] as Array<{ message: string; data: Record<string, unknown> }>,
  stubScript: '',
}));

vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: (context: string) => {
      const real = actual.createLogger(context);
      if (context !== 'EventLoopWatchdog') return real;
      return new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === 'warn') {
            return (message: string, data?: Record<string, unknown>) => { h.warns.push({ message, data: data ?? {} }); };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    },
  };
});

vi.mock('../../../../src/host/lsp/installer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/lsp/installer')>();
  return {
    ...actual,
    ensureInstalled: async (opts: { name: string }) => {
      if (opts.name !== 'typescript-language-server') {
        throw new actual.LSPInstallError(opts.name, { type: 'system', installCmd: 'n/a' }, 'not installed in test');
      }
      return { command: process.execPath, args: [h.stubScript] };
    },
  };
});

import { startEventLoopWatchdog } from '../../../../src/web/eventLoopWatchdog';
import { initializeLSPManager, getLSPManager } from '../../../../src/host/lsp/manager';
import { snapshotLoopBreadcrumbs } from '../../../../src/host/services/infra/loopBreadcrumbs';

const WINDOW_MS = 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('LSP initialize that never answers (fault injection)', () => {
  let tempDir: string;
  let watchdogStarted = false;

  function startWatchdogOnce(): void {
    if (watchdogStarted) return;
    startEventLoopWatchdog();
    watchdogStarted = true;
  }
  const prior: Record<string, string | undefined> = {};

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'lsp-stall-'));
    h.stubScript = path.join(tempDir, 'silent-lsp.cjs');
    // 读 stdin 但永不应答；自己 6s 后退出，免得留孤儿
    await writeFile(h.stubScript, "process.stdin.resume(); setTimeout(() => process.exit(0), 6000);\n");
    for (const key of ['CODE_AGENT_LOOP_WATCHDOG_MS', 'CODE_AGENT_LOOP_WATCHDOG_WINDOW_MS']) prior[key] = process.env[key];
    process.env.CODE_AGENT_LOOP_WATCHDOG_MS = '100';
    process.env.CODE_AGENT_LOOP_WATCHDOG_WINDOW_MS = String(WINDOW_MS);
    h.warns.length = 0;
  });

  afterEach(async () => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  it('keeps the second initialization visible when the first finishes', async () => {
    const firstWorkspace = path.join(tempDir, 'first');
    const secondWorkspace = path.join(tempDir, 'second');
    const releaseFirst = `${firstWorkspace}.release`;
    const releaseSecond = `${secondWorkspace}.release`;
    await Promise.all([mkdir(firstWorkspace), mkdir(secondWorkspace)]);
    await writeFile(h.stubScript, String.raw`
      const { existsSync } = require('node:fs');
      const { fileURLToPath } = require('node:url');
      let input = Buffer.alloc(0);
      process.stdin.on('data', (chunk) => {
        input = Buffer.concat([input, chunk]);
        while (input.length) {
          const boundary = input.indexOf('\r\n\r\n');
          if (boundary < 0) return;
          const length = Number(input.subarray(0, boundary).toString().split(':')[1]);
          if (input.length < boundary + 4 + length) return;
          const request = JSON.parse(input.subarray(boundary + 4, boundary + 4 + length));
          input = input.subarray(boundary + 4 + length);
          if (request.id === undefined) continue;
          const reply = () => {
            const body = JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { capabilities: {} } });
            process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
          };
          if (request.method === 'initialize') {
            const release = fileURLToPath(request.params.rootUri) + '.release';
            const timer = setInterval(() => {
              if (!existsSync(release)) return;
              clearInterval(timer);
              reply();
            }, 10);
          } else {
            reply();
          }
        }
      });
      setTimeout(() => process.exit(0), 6000).unref();
    `);

    const first = initializeLSPManager(firstWorkspace);
    const firstManager = getLSPManager();
    const second = initializeLSPManager(secondWorkspace);
    try {
      await vi.waitFor(() => {
        expect(snapshotLoopBreadcrumbs(0)).toMatchObject({
          lsp_initializing_workspace: secondWorkspace,
          lsp_initializing_count: 2,
          lsp_initializing_oldest_age_ms: expect.any(Number),
          lsp_pending_requests: 2,
        });
      });
      await writeFile(releaseFirst, '');
      await first;
      expect(snapshotLoopBreadcrumbs(0)).toMatchObject({
        lsp_initializing_workspace: secondWorkspace,
        lsp_initializing_count: 1,
        lsp_initializing_oldest_age_ms: expect.any(Number),
        lsp_pending_requests: 1,
      });
    } finally {
      await Promise.all([writeFile(releaseFirst, ''), writeFile(releaseSecond, '')]);
      await Promise.all([first, second]);
      await Promise.all([firstManager?.shutdown(), getLSPManager()?.shutdown()]);
    }
    expect(snapshotLoopBreadcrumbs(0)).toMatchObject({
      lsp_initializing_workspace: null,
      lsp_initializing_count: 0,
      lsp_initializing_oldest_age_ms: null,
    });
  });

  it('attributes a synchronous native spawn delay to the LSP launch in the watchdog warning', async () => {
    startWatchdogOnce();
    await sleep(WINDOW_MS + 150);
    h.warns.length = 0;

    // Node's spawn() calls this synchronously before returning a ChildProcess.
    const prototype = ChildProcess.prototype as unknown as { spawn(options: unknown): number };
    const spawn = vi.spyOn(prototype, 'spawn').mockImplementationOnce(() => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      throw new Error('injected native spawn failure');
    });
    try {
      await initializeLSPManager(tempDir);
      await vi.waitFor(() => {
        expect(h.warns).toContainEqual({
          message: '[loop-watchdog] event loop stalled',
          data: expect.objectContaining({
            loop_slowest_sync_op: expect.objectContaining({ source: 'lsp', op: 'spawn-server' }),
          }),
        });
      });
      const warning = h.warns.find(({ data }) => data.loop_slowest_sync_op);
      expect(warning?.data.loop_slowest_sync_op).toMatchObject({
        source: 'lsp',
        op: 'spawn-server',
        took_ms: expect.any(Number),
      });
      if (process.env.WATCHDOG_SPAWN_EVIDENCE_OUT && warning) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(process.env.WATCHDOG_SPAWN_EVIDENCE_OUT,
          `${JSON.stringify({ message: warning.message, ...warning.data })}\n`);
      }
    } finally {
      spawn.mockRestore();
    }
  });

  it('a pending initialize request logs no stall; a real sync block while pending shows LSP state', async () => {
    startWatchdogOnce();
    await sleep(WINDOW_MS + 150);
    h.warns.length = 0;

    const pending = initializeLSPManager(tempDir);
    const settled = pending.catch(() => undefined);
    try {
      await vi.waitFor(() => {
        expect(snapshotLoopBreadcrumbs(0)).toMatchObject({ lsp_pending_requests: 1 });
      });
      await sleep(WINDOW_MS + 150);
      h.warns.length = 0;

      await sleep(WINDOW_MS * 4);
      expect(getLSPManager()).not.toBeNull();
      expect(h.warns).toEqual([]);

      // 对照：同步阻塞 400ms，警告行里应带出 LSP 初始化中的工作区与挂起请求数
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
      await sleep(WINDOW_MS * 2 + 100);
      expect(h.warns).toHaveLength(1);
      expect(h.warns[0].data).toMatchObject({ lsp_initializing_workspace: tempDir, lsp_pending_requests: 1 });
      if (process.env.WATCHDOG_EVIDENCE_OUT) {
        const { writeFileSync } = await import('node:fs');
        writeFileSync(process.env.WATCHDOG_EVIDENCE_OUT, `${JSON.stringify({ message: h.warns[0].message, ...h.warns[0].data })}\n`);
      }
    } finally {
      await getLSPManager()?.shutdown();
      await settled;
    }
  });
});
