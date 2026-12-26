// ============================================================================
// Dev 测试包专用故障注入（单文件，独立编译为 dist/web/dev-fault-inject.cjs）
// ----------------------------------------------------------------------------
// 只经 tauri.dev.conf.json 的 bundle resources 进入 Dev 包；生产包没有这个文件，
// webServer 的加载器（src/host/services/infra/devFaultLoader.ts）只在 Dev 槽数据目录 + 文件存在
// 时才 require 它。开关名与全部实现只存在于本文件，不得被 webServer bundle 引用。
// 自包含：只用 node 内置模块，不 import 宿主代码（独立 bundle 里的单例与宿主不是同一份）。
// ============================================================================

import * as fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import * as path from 'node:path';
import type { DevFaultHooks, FaultContext } from '../shared/devFaultHooks';

const DEFAULT_BOOT_FAIL_COUNT = 3;
const DEFAULT_CONNECTOR_ID = 'mail';
// 只支持走 Apple Events 的连接器：它们的授权失败形状是同一种（-1743）。日历走 EventKit，
// 失败形状与卡片判据不同，包成这种形状会得到错的卡片，所以不在支持范围。
const APPLE_EVENTS_CONNECTORS: Record<string, string> = { mail: 'Mail', reminders: 'Reminders', photos: 'Photos' };
const EXIT_ONCE_DELAY_MS = 4000;
const STATE_DIR = 'dev-fault';

function parseFaults(env: NodeJS.ProcessEnv = process.env): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const part of (env.NEO_DEV_FAULT ?? '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(':');
    if (idx < 0) out.set(trimmed, undefined);
    else out.set(trimmed.slice(0, idx), trimmed.slice(idx + 1) || undefined);
  }
  return out;
}

function connectorFaultActive(ctx: FaultContext): boolean {
  return ctx.active() && !fs.existsSync(stateFile(ctx.dataDir, 'connector_auth.release'));
}

function authInvalidTarget(ctx: FaultContext): string | undefined {
  if (!connectorFaultActive(ctx)) return undefined;
  const faults = parseFaults();
  if (!faults.has('connector_auth_invalid')) return undefined;
  return faults.get('connector_auth_invalid') ?? DEFAULT_CONNECTOR_ID;
}

function authIsPending(connectorId: string, ctx: FaultContext): boolean {
  return connectorFaultActive(ctx) && Object.hasOwn(APPLE_EVENTS_CONNECTORS, connectorId)
    && parseFaults().get('connector_auth_pending') === connectorId;
}

// Only Reminders has a second system dialog, for the reminders themselves.
function dataIsPending(connectorId: string, ctx: FaultContext): boolean {
  return connectorFaultActive(ctx) && connectorId === 'reminders' && parseFaults().get('connector_auth_pending') === 'reminders_data';
}

function stateFile(dataDir: string, name: string): string {
  return path.join(dataDir, STATE_DIR, name);
}

function readCount(file: string): number {
  try {
    const n = parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

function writeState(file: string, value: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}

function hit(ctx: FaultContext, name: string, detail?: string): void {
  ctx.log(`dev_fault_inject ${name}${detail ? ` ${detail}` : ''}`);
}

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function offlineError(url: string): Error {
  let host = '';
  try { host = new URL(url).hostname; } catch { /* keep empty */ }
  return Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host });
}

function authInvalidError(label: string): Error {
  const text = `Not authorized to send Apple events to ${label}. (-1743)`;
  return Object.assign(new Error(text), { stderr: text });
}

const unsupportedLogged = new Set<string>();
let globalFetchPatched = false;
// auth_user_blank 窗口的截止时刻；null = 窗口未开（等 .start 文件出现）。
let authUserBlankUntil: number | null = null;

function patchGlobalFetch(ctx: FaultContext): void {
  if (globalFetchPatched) return;
  globalFetchPatched = true;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (ctx.active() && parseFaults().has('offline') && !isLoopback(url)) {
      hit(ctx, 'offline', 'global_fetch');
      throw new TypeError('fetch failed', { cause: offlineError(url) });
    }
    return original(input, init);
  }) as typeof fetch;
}

function requestHost(args: unknown[]): string | null {
  const first = args[0];
  if (typeof first === 'string') {
    try { return new URL(first).hostname; } catch { return null; }
  }
  if (first instanceof URL) return first.hostname;
  if (first && typeof first === 'object') {
    const o = first as { hostname?: string; host?: string; socketPath?: string };
    if (o.socketPath) return null;
    const host = o.hostname ?? o.host;
    return host ? host.replace(/:\d+$/, '') : null;
  }
  return null;
}

let nodeHttpPatched = false;

// axios（http 适配器）与裸 https.request 都经 node:http(s)；补丁挂在内置模块对象上，宿主 bundle 共享同一份。
function patchNodeHttp(ctx: FaultContext): void {
  if (nodeHttpPatched) return;
  nodeHttpPatched = true;
  for (const mod of [http, https] as Array<Record<string, unknown>>) {
    for (const name of ['request', 'get']) {
      const original = mod[name] as (...a: unknown[]) => unknown;
      mod[name] = (...args: unknown[]) => {
        const host = requestHost(args);
        if (host && ctx.active() && parseFaults().has('offline') && !isLoopback(`http://${host}/`)) {
          hit(ctx, 'offline', 'node_http');
          throw offlineError(`http://${host}/`);
        }
        return original.apply(mod, args);
      };
    }
  }
}

export const devFaultHooks: DevFaultHooks = {
  atBoot(ctx) {
    const faults = parseFaults();
    if (faults.has('offline')) { patchGlobalFetch(ctx); patchNodeHttp(ctx); }
    if (!faults.has('webserver_boot_fail')) return;
    // 与 webserver_exit_once 同列时，等它先触发（先「正常打开 → 挂一次」，之后重启才连败 N 次）
    if (faults.has('webserver_exit_once') && !fs.existsSync(stateFile(ctx.dataDir, 'exit_once.done'))) return;
    const limit = parseInt(faults.get('webserver_boot_fail') ?? '', 10) || DEFAULT_BOOT_FAIL_COUNT;
    const file = stateFile(ctx.dataDir, 'boot_fail.count');
    const count = readCount(file);
    if (count < limit) {
      writeState(file, String(count + 1));
      hit(ctx, 'webserver_boot_fail', `boot ${count + 1}/${limit} exiting`);
      process.exit(1);
    }
    writeState(file, '0');
  },

  afterListen(ctx) {
    const faults = parseFaults();
    if (!faults.has('webserver_exit_once')) return;
    const file = stateFile(ctx.dataDir, 'exit_once.done');
    if (fs.existsSync(file)) return;
    setTimeout(() => {
      writeState(file, String(Date.now()));
      hit(ctx, 'webserver_exit_once', 'exiting');
      process.exit(1);
    }, EXIT_ONCE_DELAY_MS).unref();
  },

  checkOutbound(url, ctx) {
    if (!parseFaults().has('offline') || isLoopback(url)) return;
    hit(ctx, 'offline', 'outbound_request');
    throw offlineError(url);
  },

  wrapConnector(connector, ctx) {
    const targetId = authInvalidTarget(ctx);
    if (targetId !== connector.id) return connector;
    const label = APPLE_EVENTS_CONNECTORS[connector.id];
    if (!label) {
      if (!unsupportedLogged.has(targetId)) {
        unsupportedLogged.add(targetId);
        hit(ctx, 'connector_auth_invalid', `unsupported:${targetId}`);
      }
      return connector;
    }
    const failedStatus = () => ({
      connected: false,
      readiness: 'failed',
      ...(connector.id === 'photos' ? { detailCode: 'photos_failed' } : { error: authInvalidError(label).message }),
      errorCode: 'not_authorized',
      checkedAt: Date.now(),
      capabilities: connector.capabilities,
    });
    return new Proxy(connector, {
      get(target, prop, receiver) {
        if (prop === 'execute') {
          return async (...args: Parameters<typeof target.execute>) => {
            if (!connectorFaultActive(ctx)) return target.execute(...args);
            hit(ctx, 'connector_auth_invalid', connector.id);
            throw authInvalidError(label);
          };
        }
        if (prop === 'getStatus') {
          return async () => {
            if (!connectorFaultActive(ctx)) return target.getStatus();
            hit(ctx, 'connector_auth_invalid', connector.id);
            return failedStatus();
          };
        }
        if (prop === 'getCachedStatus') {
          if (!target.getCachedStatus && !connectorFaultActive(ctx)) return undefined;
          return () => connectorFaultActive(ctx) ? failedStatus() : target.getCachedStatus?.();
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  },

  isAutomationDenied(connectorId, ctx) {
    if (!Object.hasOwn(APPLE_EVENTS_CONNECTORS, connectorId) || authInvalidTarget(ctx) !== connectorId) return false;
    hit(ctx, 'connector_auth_invalid', `${connectorId} passive_automation_denied`);
    return true;
  },

  isAutomationPending: authIsPending,
  isDataAccessPending: dataIsPending,

  automationWaitCommand(connectorId, timeoutMs, ctx) {
    const data = dataIsPending(connectorId, ctx);
    if (!data && !authIsPending(connectorId, ctx)) return undefined;
    hit(ctx, 'connector_auth_pending', data ? `${connectorId}_data` : connectorId);
    return ['/bin/sleep', [String(Math.ceil(timeoutMs / 1000) + 1)]];
  },

  // auth_user_blank:<ms>：env 布防，<dataDir>/dev-fault/auth_user_blank.start 出现即触发——
  // 消费（删除）该文件并以此刻为起点，接下来 <ms> 毫秒把读到的登录用户换成 null，窗口过后放行真实用户。
  // 开窗与关窗各留一行 dev_fault_inject 日志；只在 ctx.active() 为真（Dev 槽）时生效。
  overrideCurrentUser<T>(user: T | null, ctx: FaultContext): T | null {
    if (!ctx.active()) {
      authUserBlankUntil = null;
      return user;
    }
    const rawMs = parseFaults().get('auth_user_blank');
    const ms = rawMs === undefined ? NaN : Number.parseInt(rawMs, 10);
    if (!Number.isFinite(ms) || ms <= 0) {
      authUserBlankUntil = null;
      return user;
    }
    if (authUserBlankUntil === null) {
      const startFile = stateFile(ctx.dataDir, 'auth_user_blank.start');
      if (!fs.existsSync(startFile)) return user;
      try {
        fs.rmSync(startFile, { force: true });
      } catch {
        // 消费失败也照常开窗：窗口计时已记录，残留文件最多让窗口结束后再开一次。
      }
      authUserBlankUntil = Date.now() + ms;
      hit(ctx, 'auth_user_blank', `blank ${ms}ms`);
    }
    if (Date.now() < authUserBlankUntil) return null;
    authUserBlankUntil = null;
    hit(ctx, 'auth_user_blank', 'recovered');
    return user;
  },
};

