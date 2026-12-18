import type { Client } from '@modelcontextprotocol/client';
import { createLogger } from '../services/infra/logger';
import { MCP_TIMEOUTS } from '../../shared/constants/timeouts';
import { restartNoticeFor } from './mcpReapPolicy';

export interface McpIdleReapingOptions {
  enabled?: boolean;
  ttlMs?: number;
  scanIntervalMs?: number;
}

interface MCPConnectionLease {
  expiresAt?: number;
}

interface McpIdleReaperDependencies {
  clients: ReadonlyMap<string, Client>;
  connectingServers: ReadonlyMap<string, Promise<void>>;
  disconnect: (serverName: string) => Promise<void>;
  /**
   * 只有显式 stateless、且能懒加载回来的 server 才能被回收——非 lazy stdio 与远程/进程内 server
   * 断连后没有自动重连路径（ensureConnected 只在 status 'lazy'/'disconnected' 时
   * 触发，但没有任何调用方会主动对它们重新 ensureConnected），回收即永久失联。
   */
  isReapable: (serverName: string) => boolean;
  /** 回收后把状态打回 'lazy'，语义上等价于「还没首次连接」，下次调用自动懒加载。 */
  markLazyAfterReap: (serverName: string) => void;
  now?: () => number;
}

const logger = createLogger('MCPIdleReaper', { lane: 'mcp' });

/** Owns idle-connection bookkeeping and invokes the MCP client's disconnect hook. */
export class McpIdleReaper {
  private readonly clients: ReadonlyMap<string, Client>;
  private readonly connectingServers: ReadonlyMap<string, Promise<void>>;
  private readonly disconnect: (serverName: string) => Promise<void>;
  private readonly isReapable: (serverName: string) => boolean;
  private readonly markLazyAfterReap: (serverName: string) => void;
  private readonly now: () => number;
  private idleReapingEnabled = true;
  private idleReapTtlMs: number = MCP_TIMEOUTS.IDLE_REAP_TTL;
  private idleReapScanIntervalMs: number = MCP_TIMEOUTS.IDLE_REAP_SCAN;
  readonly lastUsedAt: Map<string, number> = new Map();
  private readonly activeRequests: Map<string, number> = new Map();
  private readonly connectionLeases: Map<string, Map<string, MCPConnectionLease>> = new Map();
  // Only a speculative connection that has never been taken by a consumer can
  // retire without stateless opt-in. Client identity pins this to one generation.
  private readonly preparationOwners = new Map<string, Set<string>>();
  private readonly preparations = new Map<string, { client?: Client }>();
  private readonly reapingServers: Set<string> = new Set();
  /** Set when a server is reaped; cleared when the next tool result delivers the restart notice. */
  private readonly reapedPendingNotice = new Set<string>();
  private idleReaperTimer: ReturnType<typeof setInterval> | undefined;

  constructor(dependencies: McpIdleReaperDependencies, options?: McpIdleReapingOptions) {
    this.clients = dependencies.clients;
    this.connectingServers = dependencies.connectingServers;
    this.disconnect = dependencies.disconnect;
    this.isReapable = dependencies.isReapable;
    this.markLazyAfterReap = dependencies.markLazyAfterReap;
    this.now = dependencies.now ?? Date.now;
    this.configureIdleReaping(options);
  }

  configureIdleReaping(options?: McpIdleReapingOptions): void {
    this.idleReapingEnabled = options?.enabled ?? true;
    this.idleReapTtlMs = Math.max(1, options?.ttlMs ?? MCP_TIMEOUTS.IDLE_REAP_TTL);
    // `??` 对显式的 0 不接管（0 不是 nullish），而 0 不是「关闭扫描」的意思——
    // 那样 Math.max(1, 0) 会得到 1ms 扫描间隔，等于把 CPU 打满。显式 0 按未配置处理，回落默认值。
    this.idleReapScanIntervalMs = Math.max(1, (options?.scanIntervalMs || undefined) ?? MCP_TIMEOUTS.IDLE_REAP_SCAN);
    if (this.idleReaperTimer) clearInterval(this.idleReaperTimer);
    this.idleReaperTimer = undefined;
    if (!this.idleReapingEnabled) return;
    this.idleReaperTimer = setInterval(() => {
      void this.reapIdleConnections();
    }, this.idleReapScanIntervalMs);
    (this.idleReaperTimer as unknown as { unref?: () => void }).unref?.();
  }

  private currentTime(): number {
    return this.now();
  }

  touchServer(serverName: string, now = this.currentTime()): void {
    this.lastUsedAt.set(serverName, now);
  }

  holdPreparation(serverName: string, owner: string): () => void {
    const owners = this.preparationOwners.get(serverName) ?? new Set<string>();
    this.preparationOwners.set(serverName, owners);
    owners.add(owner);
    return () => {
      owners.delete(owner);
      if (!owners.size) this.preparationOwners.delete(serverName);
      this.touchServer(serverName);
    };
  }

  startPreparation(serverName: string): (client: Client) => void {
    const preparation: { client?: Client } = {};
    if (!this.activeRequests.has(serverName) && !this.hasValidConnectionLease(serverName)) {
      this.preparations.set(serverName, preparation);
    }
    // A consumer may have claimed the pending connection during discovery.
    return (client) => { preparation.client = client; };
  }

  claimConnection(serverName: string): void {
    this.preparations.delete(serverName);
  }

  beginServerUse(serverName: string): () => void {
    this.touchServer(serverName);
    this.claimConnection(serverName);
    this.activeRequests.set(serverName, (this.activeRequests.get(serverName) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const active = this.activeRequests.get(serverName) ?? 0;
      if (active <= 1) this.activeRequests.delete(serverName);
      else this.activeRequests.set(serverName, active - 1);
      this.touchServer(serverName);
    };
  }

  async withServerUse<T>(serverName: string, operation: () => Promise<T>): Promise<T> {
    const releaseUse = this.beginServerUse(serverName);
    try {
      return await operation();
    } finally {
      releaseUse();
    }
  }

  withExternalClient<T>(
    serverName: string,
    getClient: () => Client | undefined,
    ensureConnected: () => Promise<boolean>,
    operation: (client: Client) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.withServerUse(serverName, async () => {
      let client = getClient();
      if (!client && await ensureConnected()) client = getClient();
      if (!client) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        throw new Error(`MCP server ${serverName} not connected`);
      }
      return operation(client);
    });
  }

  private hasValidConnectionLease(serverName: string, now = this.currentTime()): boolean {
    const leases = this.connectionLeases.get(serverName);
    if (!leases || leases.size === 0) return false;
    for (const [leaseId, lease] of leases) {
      if (lease.expiresAt !== undefined && lease.expiresAt <= now) leases.delete(leaseId);
    }
    if (leases.size === 0) this.connectionLeases.delete(serverName);
    return leases.size > 0;
  }

  private isIdleConnection(serverName: string, now = this.currentTime()): boolean {
    if (this.preparationOwners.has(serverName) || this.activeRequests.get(serverName)) return false;
    if (this.connectingServers.has(serverName)) return false;
    if (this.hasValidConnectionLease(serverName, now)) return false;
    const lastUsed = this.lastUsedAt.get(serverName);
    return lastUsed !== undefined && now - lastUsed >= this.idleReapTtlMs;
  }

  private async reapIdleConnections(): Promise<void> {
    if (!this.idleReapingEnabled) return;
    const now = this.currentTime();
    for (const [serverName, expectedClient] of this.clients) {
      const unused = this.preparations.get(serverName)?.client === expectedClient;
      if (!unused && !this.isReapable(serverName)) continue;
      if (!this.isIdleConnection(serverName, now) || this.reapingServers.has(serverName)) continue;
      this.reapingServers.add(serverName);
      try {
        // Re-check after marking the server. A request started between the scan and
        // this point wins over cleanup and keeps the connection alive.
        if (this.clients.get(serverName) === expectedClient && this.isIdleConnection(serverName, now)) {
          this.claimConnection(serverName);
          await this.disconnect(serverName);
          this.markLazyAfterReap(serverName);
          if (!unused) this.reapedPendingNotice.add(serverName);
        }
      } catch (error) {
        logger.warn(`Failed to reap idle MCP server ${serverName}`, {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.reapingServers.delete(serverName);
      }
    }
  }

  acquireConnectionLease(serverName: string, leaseId: string, expiresAt?: number): void {
    this.claimConnection(serverName);
    let leases = this.connectionLeases.get(serverName);
    if (!leases) {
      leases = new Map();
      this.connectionLeases.set(serverName, leases);
    }
    leases.set(leaseId, { expiresAt });
    this.touchServer(serverName);
  }

  releaseConnectionLease(serverName: string, leaseId: string): void {
    const leases = this.connectionLeases.get(serverName);
    leases?.delete(leaseId);
    if (leases?.size === 0) this.connectionLeases.delete(serverName);
    this.touchServer(serverName);
  }

  wasReaped(serverName: string): boolean {
    return this.reapedPendingNotice.has(serverName);
  }

  applyRestartNotice<T extends { output?: string; error?: string }>(serverName: string, result: T): T {
    if (!this.reapedPendingNotice.delete(serverName)) return result;
    const notice = restartNoticeFor(serverName);
    if (typeof result.output === 'string') return { ...result, output: `${notice}\n${result.output}` };
    if (typeof result.error === 'string') return { ...result, error: `${notice}\n${result.error}` };
    return { ...result, output: notice };
  }

  clearServer(serverName: string): void {
    this.claimConnection(serverName);
    this.lastUsedAt.delete(serverName);
    this.activeRequests.delete(serverName);
    this.connectionLeases.delete(serverName);
    this.reapingServers.delete(serverName);
    this.reapedPendingNotice.delete(serverName);
  }

  clearActiveRequests(serverName: string): void {
    this.claimConnection(serverName);
    this.activeRequests.delete(serverName);
  }

  stop(): void {
    if (this.idleReaperTimer) clearInterval(this.idleReaperTimer);
    this.idleReaperTimer = undefined;
  }
}
