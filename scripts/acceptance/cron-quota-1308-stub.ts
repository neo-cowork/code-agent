// Run `npx tsx scripts/acceptance/cron-quota-1308-stub.ts serve` for the Dev package.
// In Settings → Models → Zhipu, set 接口地址 (Base URL) to the printed root URL.
// Choose Run now on a Zhipu scheduled task. Open macOS Notification Center by
// clicking the menu-bar clock to capture the failure banner. Restore the original Base URL.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { cronFailureNoticeSentence } from '../../src/host/cron/cronFailureNoticeCopy';
import type { RecordedNotification } from '../../src/host/services/infra/notificationService';
import { PROVIDER_REGISTRY } from '../../src/shared/constants/providers';
import type { CreateCronJobDefinition } from '../../src/shared/contract/cron';
import { describeChildExit, isChildGone } from './childProcessState';

const HOST = '127.0.0.1';
const STARTUP_TIMEOUT_MS = 60_000;
const RUN_TIMEOUT_MS = 180_000;
const POLL_MS = 250;
const TASK_TITLE = '每日笔记简报';
const QUOTA_MESSAGE = 'Usage limit reached for 5 hour. (1308)';

async function listen(server: Server, port: number): Promise<number> {
  server.listen(port, HOST);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  return address.port;
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function startStub(port: number, withReset: boolean) {
  let count = 0;
  const reset = withReset ? new Date(Date.now() + 5 * 60 * 60_000).toISOString() : undefined;
  // The provider preserves error.message, so include the reset marker there as well.
  const message = reset ? `${QUOTA_MESSAGE} next_flush_time: ${reset}` : QUOTA_MESSAGE;
  const body = JSON.stringify({ error: { code: '1308', message, next_flush_time: reset } });
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const matches = request.method === 'POST' && path.endsWith('/chat/completions');
    if (matches) count++;
    const status = matches ? 429 : 404;
    console.log(`[stub] ${request.method} ${path} -> ${status}`);
    request.resume();
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(matches ? body : '{}');
  });
  const selectedPort = await listen(server, port);
  const url = `http://${HOST}:${selectedPort}`;
  console.log(url);
  return { server, url, requestCount: () => count };
}

async function poll<T>(description: string, timeout: number, signal: AbortSignal, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const result = await read();
    if (result !== undefined) return result;
    await delay(POLL_MS, undefined, { signal });
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

async function run(stub: Awaited<ReturnType<typeof startStub>>, signal: AbortSignal): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'neo-cron-quota-'));
  const dataDir = join(home, 'data');
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown> | undefined;
  let output = '';
  let startupError: Error | undefined;
  try {
    await mkdir(dataDir);
    // Prevent dotenv from falling through to build-local or user .env files.
    await writeFile(join(dataDir, '.env'), '');
    const model = PROVIDER_REGISTRY.zhipu.defaultModel;
    const route = { provider: 'zhipu', model };
    await writeFile(join(dataDir, 'config.json'), JSON.stringify({
      ui: { language: 'zh' },
      models: {
        defaultProvider: 'zhipu',
        default: 'zhipu',
        providers: { zhipu: { enabled: true, model, baseUrl: stub.url } },
        routing: { code: route, fast: route, chat: route },
      },
    }));

    const reservation = createServer();
    const port = await listen(reservation, 0);
    await closeServer(reservation);
    const baseUrl = `http://${HOST}:${port}`;
    signal.throwIfAborted();
    child = spawn(process.execPath, [resolve('dist/web/webServer.cjs')], {
      cwd: home,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Inherit PATH only. Provider keys, proxies and endpoint overrides stay out.
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CODE_AGENT_DATA_DIR: dataDir,
        CODE_AGENT_WORKING_DIR: home,
        CODE_AGENT_NOTIFICATION_DRY_RUN: '1',
        CODE_AGENT_ENABLE_DEV_API: 'true',
        CODE_AGENT_E2E: '1',
        CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE: '1',
        // The default AI SDK adapter bypasses the SSE error path exercised here.
        CODE_AGENT_MODEL_ENGINE: 'legacy',
        ZHIPU_API_KEY: 'local-quota-stub',
        WEB_HOST: HOST,
        WEB_PORT: String(port),
        AGENT_NEO_BUNDLED_RUNTIME_ROOT: process.cwd(),
      },
    });
    const web = child;
    exited = new Promise<void>((resolveExit) => web.once('close', () => resolveExit()));
    web.on('error', (error) => { startupError = error; });
    web.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      output = (output + chunk).slice(-100_000);
    });
    web.stderr?.resume();
    const token = await poll('web server startup', STARTUP_TIMEOUT_MS, signal, async () => {
      if (startupError) throw startupError;
      if (isChildGone(web)) {
        throw new Error(`Web server exited before startup (${describeChildExit(web)})`);
      }
      const line = output.split('\n').find((entry) => entry.startsWith(`{"port":${port},"token":`) && entry.endsWith('}'));
      return line ? (JSON.parse(line) as { token: string }).token : undefined;
    });

    async function request<T>(path: string, payload?: unknown): Promise<T> {
      const response = await fetch(baseUrl + path, {
        method: payload === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify({ payload }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]),
      });
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`);
      return await response.json() as T;
    }

    const task: CreateCronJobDefinition = {
      name: TASK_TITLE,
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'days' },
      action: {
        type: 'agent',
        agentType: 'default',
        prompt: '每天早上把工作文件夹里昨天的笔记整理成一份简短日报。',
      },
      enabled: true,
      runsOn: 'local',
      maxRetries: 0,
    };
    const created = await request<{ success: boolean; data?: { id: string } }>('/api/domain/cron/createJob', task);
    if (!created.success || !created.data?.id) throw new Error(`Create task failed: ${JSON.stringify(created)}`);
    console.log(`Task title: ${task.name}`);
    const triggered = await request<{ success: boolean; data?: { id: string } }>('/api/domain/cron/triggerJob', { jobId: created.data.id });
    if (!triggered.success || !triggered.data?.id) throw new Error(`Trigger task failed: ${JSON.stringify(triggered)}`);

    const db = new DatabaseSync(join(dataDir, 'code-agent.db'), { readOnly: true });
    let row;
    try {
      const findExecution = db.prepare('SELECT id, status, error, session_id FROM cron_executions WHERE id = ?');
      const executionId = triggered.data.id;
      row = await poll('cron execution to settle', RUN_TIMEOUT_MS, signal, async () => {
        const execution = findExecution.get(executionId);
        return execution && ['failed', 'completed', 'cancelled', 'interrupted'].includes(String(execution.status))
          ? execution
          : undefined;
      });
    } finally {
      db.close();
    }
    console.log(`Stub requests: ${stub.requestCount()}`);
    console.log(JSON.stringify(row));
    if (stub.requestCount() === 0 || row.status !== 'failed' || !String(row.error).includes('API (429)')) {
      throw new Error('Expected a failed cron execution from the stub HTTP 429');
    }

    const notification = await poll('dry-run failure notification', STARTUP_TIMEOUT_MS, signal, async () => {
      const result = await request<{ notifications: RecordedNotification[] }>('/api/dev/notifications');
      return result.notifications.find((entry) => entry.type === 'task_failed'
        && entry.delivery === 'dry_run' && entry.sessionId === row.session_id);
    });
    console.log(JSON.stringify(notification));
    if (!String(row.error).includes('1308') || !notification.body.includes(cronFailureNoticeSentence('quota', 'zh'))) {
      throw new Error('Expected the stored GLM 1308 error and the quota failure notification');
    }
  } finally {
    if (child?.pid) {
      killGroup(child.pid, 'SIGTERM');
      await Promise.race([exited, delay(2_000, undefined, { ref: false })]);
      killGroup(child.pid, 'SIGKILL');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string' },
      'with-reset': { type: 'boolean', default: false },
    },
  });
  const [mode] = positionals;
  if (positionals.length !== 1 || (mode !== 'serve' && mode !== 'run') || (mode === 'run' && values.port !== undefined)) {
    throw new Error('Usage: cron-quota-1308-stub.ts serve [--port N] [--with-reset] | run [--with-reset]');
  }
  const port = Number(values.port ?? '0');
  if (port === 1308) throw new Error('Port 1308 is reserved for the error code. Choose a different port.');
  if (!/^\d+$/.test(values.port ?? '0') || port > 65535) throw new Error('Expected a port from 0 to 65535');

  const stop = new AbortController();
  const interrupt = () => stop.abort(new Error('Interrupted'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const stub = await startStub(port, values['with-reset']);
    try {
      if (mode === 'run') {
        await run(stub, stop.signal);
      } else if (!stop.signal.aborted) {
        await once(stop.signal, 'abort');
      }
    } finally {
      await closeServer(stub.server);
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
