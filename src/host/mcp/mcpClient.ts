// ============================================================================
// MCP Client - Model Context Protocol 客户端编排器
import type { Client, Transport } from '@modelcontextprotocol/client';

// 支持三种传输协议：
// - stdio (本地命令行)
// - SSE/HTTP (远程)
// - in-process (进程内，无需 IPC)
//
// 拆分子模块：
// - mcpTransport.ts — 传输层创建和连接管理
// - mcpToolRegistry.ts — 工具/资源/提示发现、注册和调用
// - mcpDefaultServers.ts — 默认服务器配置 + 云端配置转换 + 初始化/刷新
// ============================================================================

import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import type { ToolDefinition, ToolResult } from '../../shared/contract';
import type { McpEnableOutcome } from '../../shared/ipc/schemas/mcp';
import { MCP_TIMEOUTS } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';
import { getConfigService } from '../services/core/configService';

// Import types from the types module
import type {
  MCPServerConfig,
  MCPStdioServerConfig,
  MCPSSEServerConfig,
  MCPHttpStreamableServerConfig,
  MCPInProcessServerConfig,
  MCPTool,
  MCPToolAnnotations,
  MCPResource, MCPReadResourceResult,
  MCPPrompt,
  MCPServerStatus,
  MCPServerState,
  InProcessMCPServerInterface,
} from './types';
import { isStdioConfig, isInProcessConfig, isHttpStreamableConfig, CUA_DRIVER_SERVER_NAME } from './types';
import { isMcpStatusUsableForScope, setInProcessMcpServerIdsProvider, setMcpConnectionProbe } from './mcpConnectionProbe';
import { buildCuaAgentCursorCapabilityForToolCall, refusedCuaCall } from './cuaAgentCursor';
import { CUA_READONLY_TOOLS, gateCuaToolCall } from './cuaSessionLock';
import { withCuaScrollAmount } from './cuaScrollAmount';
import { withCuaPointClickPreflight } from './cuaPointClickPreflight';
import { gateCuaBudget } from './cuaTrajectoryBudget';
import { finishCuaTakeoverCall, noteCuaTakeoverCall } from './cuaTakeoverWindow';
import { noteCuaPipCall, recordCuaPipResult } from './cuaPipBridge';
import { recordCuaFailure } from './cuaFailureStats';
import { recordCuaResult } from './cuaNarration';
import { withRunTraceContext } from '../telemetry/runTraceContext';
import {
  buildCancelledToolResult,
  isAbortError,
  shouldBlockRawCuaInvocation,
  shouldSuppressCuaAutoReplay,
  type MCPToolCallOptions,
} from './mcpClientHelpers';
import {
  endMcpToolSpan,
  endMcpToolSpanAsError,
  startMcpToolCallSpan,
  traceMcpArgsNormalized,
} from './mcpCallTrace';

// Import sub-modules
import {
  createTransport,
  createMCPSDKClient,
  connectWithTimeout,
  isMcpToolConnectionInterruptionError,
  retryTransientRemoteMCPConnection,
} from './mcpTransport';
import { MCPToolRegistry } from './mcpToolRegistry';
import { callMcpToolWithRateLimitRetry } from './mcpRateLimit';
import {
  createMcpListChangedHandlers,
  McpListChangedRecovery,
  type ListRefreshCallbacks,
} from './mcpListChangedRecovery';
import { McpSdkTaskProtocol } from './mcpTaskProtocol';
import type { McpTaskCapability, McpTaskProtocol } from './mcpDurableTask';
import { registerElicitationHandler } from './mcpElicitation';
import { createOAuthProviderForServer } from './mcpOAuthProvider';
import { enableOAuthMcpServer, trackMcpOAuthAuthorization } from './mcpOAuthEnable';
import type { McpOAuthCallbackResult } from './mcpOAuthCoordinator';
import {
  formatMcpConnectionError,
  formatMcpConnectorErrorExit,
  MCP_AUTHORIZATION_REQUIRED_METADATA_KEY,
  MCP_REFRESH_REJECTED_ERROR,
  mcpAuthorizationRequiredMetadata,
  mcpInsufficientScopeMetadata,
  isOAuthAuthorizationRequiredError,
  MCPToolDeliveryUnknownError,
} from './mcpErrors';
import { classifyMcpToolReplaySafety } from './mcpToolSafety';
import { resolveServerConfigSecrets } from './mcpSecretResolver';
import { supportsBrowserSignIn, throwIfWpsPersonalSignInRequired } from './wpsPersonalSignIn';
import { processBatched } from './mcpSearchUtils';
import { discoverLazyMcpServersForSearch, type McpLazySearchClient } from './mcpLazySearch';
import { McpIdleReaper, type McpIdleReapingOptions } from './mcpIdleReaper';
import { acquireMcpToolClient, isReapableStdioServer, notConnected, ServerTeardownGate, teardownOwnedMcpServer } from './mcpReapPolicy';
import {
  getDefaultMCPServers as _getDefaultMCPServers,
  DEFAULT_MCP_SERVERS as _DEFAULT_MCP_SERVERS,
  initMCPClient as _initMCPClient,
  refreshMCPServersFromCloud as _refreshMCPServersFromCloud,
} from './mcpDefaultServers';

// Re-export types for backward compatibility
export type {
  MCPServerConfig,
  MCPStdioServerConfig,
  MCPSSEServerConfig,
  MCPHttpStreamableServerConfig,
  MCPInProcessServerConfig,
  MCPTool,
  MCPToolAnnotations,
  MCPResource,
  MCPPrompt,
  MCPServerStatus,
  MCPServerState,
  InProcessMCPServerInterface,
};
export { isStdioConfig } from './types';
export { isSSEConfig } from './types';
export { isHttpStreamableConfig } from './types';
export { isInProcessConfig } from './types';
export { shouldBlockRawCuaInvocation, shouldSuppressCuaAutoReplay } from './mcpClientHelpers';
export type { MCPToolCallOptions } from './mcpClientHelpers';

const logger = createLogger('MCPClient', { lane: 'mcp' });

export interface MCPClientOptions { idleReaping?: McpIdleReapingOptions; now?: () => number; }

/**
 * MCPClient 发出的事件
 * - 'capabilities-changed': server 通过 listChanged 通知动态增删了工具/资源/提示
 */
export interface MCPCapabilitiesChangedEvent {
  serverName: string;
  kind: 'tools' | 'resources' | 'prompts';
  count: number;
}

export class MCPClient extends EventEmitter {
  private clients: Map<string, Client> = new Map();
  private transports: Map<string, Transport> = new Map();
  private serverConfigs: Map<string, MCPServerConfig> = new Map();
  private serverStates: Map<string, MCPServerState> = new Map();
  private inProcessServers: Map<string, InProcessMCPServerInterface> = new Map();
  /** Monotonic process-local generation; changes after every successful reconnect. */
  private serverConnectionGenerations: Map<string, number> = new Map();
  /** Generation at which the current external client was installed. Disconnect bumps generation without updating this. */
  private clientBirthGeneration: Map<string, number> = new Map();
  private registry = new MCPToolRegistry();
  // 懒加载：正在连接中的服务器 Promise（防止重复连接）
  private connectingServers: Map<string, Promise<void>> = new Map();
  private pendingOAuthEnables = new Map<string, { controller: AbortController; result: Promise<McpEnableOutcome> }>();
  private pendingOAuthAuthorizations: Map<string, Promise<void>> = new Map();
  private listChangedRecovery = new McpListChangedRecovery();
  private readonly idleReaper: McpIdleReaper;
  private readonly teardownGate = new ServerTeardownGate();

  // ========================================================================
  // LRU 缓存 + 会话管理
  // ========================================================================

  /** Tool definition cache per server (invalidated on disconnect/session expiry) */
  private toolDefinitionCache: Map<string, { tools: ToolDefinition[]; cachedAt: number }> = new Map();
  /** Cache TTL: 5 minutes */
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000;
  /** Max cache entries */
  private static readonly MAX_CACHE_SIZE = 20;

  // 只回收显式 stateless 且能懒加载回来的 stdio。缺省视为有会话状态，远程/进程内/lazyLoad:false
  // 断连后也没有自动重连路径，回收即永久失联。回收后打回 'lazy'（不是 disconnect() 默认的 'disconnected'），
  // 与「还没首次连接」同一状态，才不会被 isMcpStatusUsableForScope 滤出 scope、断了重连路。
  private isReapableServer(serverName: string): boolean { return isReapableStdioServer(this.serverConfigs.get(serverName)); } private markServerLazyAfterReap(serverName: string): void { const state = this.serverStates.get(serverName); const replaced = this.clients.has(serverName) || this.inProcessServers.has(serverName); if (state && !replaced) state.status = 'lazy'; }

  constructor(options: MCPClientOptions = {}) {
    super(); this.idleReaper = new McpIdleReaper({ clients: this.clients, connectingServers: this.connectingServers, disconnect: (serverName) => this.disconnect(serverName), isReapable: (serverName) => this.isReapableServer(serverName), markLazyAfterReap: (serverName) => this.markServerLazyAfterReap(serverName), now: options.now }, options.idleReaping);
  }

  configureIdleReaping(options?: MCPClientOptions['idleReaping']): void { this.idleReaper.configureIdleReaping(options); } acquireConnectionLease(serverName: string, leaseId: string, expiresAt?: number): void { this.idleReaper.acquireConnectionLease(serverName, leaseId, expiresAt); }
  releaseConnectionLease(serverName: string, leaseId: string): void { this.idleReaper.releaseConnectionLease(serverName, leaseId); } stopIdleReaper(): void { this.idleReaper.stop(); }

  private buildListRefreshCallbacks(
    serverName: string,
  ): Omit<ListRefreshCallbacks, 'shouldContinue'> {
    return {
      applyTools: (tools) => {
        this.registry.refreshServerTools(serverName, tools);
        this.toolDefinitionCache.delete(serverName);
        const state = this.serverStates.get(serverName);
        if (state) state.toolCount = this.registry.getToolCount(serverName);
        this.emit('capabilities-changed', {
          serverName, kind: 'tools', count: tools.length,
        } satisfies MCPCapabilitiesChangedEvent);
      },
      applyResources: (resources) => {
        this.registry.refreshServerResources(serverName, resources);
        const state = this.serverStates.get(serverName);
        if (state) state.resourceCount = this.registry.getResourceCount(serverName);
        this.emit('capabilities-changed', {
          serverName, kind: 'resources', count: resources.length,
        } satisfies MCPCapabilitiesChangedEvent);
      },
      applyPrompts: (prompts) => {
        this.registry.refreshServerPrompts(serverName, prompts);
        this.emit('capabilities-changed', {
          serverName, kind: 'prompts', count: prompts.length,
        } satisfies MCPCapabilitiesChangedEvent);
      },
    };
  }

  /**
   * 添加 MCP 服务器配置
   * Stdio 服务器默认使用懒加载（按需启动）
   */
  addServer(config: MCPServerConfig): void {
    const name = config.name;
    this.serverConfigs.set(name, config);

    const isLazyLoad = isStdioConfig(config) && config.lazyLoad !== false;

    this.serverStates.set(name, {
      config,
      status: isLazyLoad ? 'lazy' : 'disconnected',
      toolCount: 0,
      resourceCount: 0,
    });
  }

  /**
   * 移除 MCP 服务器
   */
  async removeServer(serverName: string): Promise<void> {
    if (this.pendingOAuthEnables.has(serverName)) await this.setServerEnabled(serverName, false);
    if (this.clients.has(serverName)) {
      await this.disconnect(serverName);
    }
    this.serverConfigs.delete(serverName);
    this.serverStates.delete(serverName);
    this.idleReaper.clearServer(serverName);
    logger.info(`Removed MCP server: ${serverName}`);
  }

  /**
   * 获取所有服务器状态
   */
  getServerStates(): MCPServerState[] {
    return Array.from(this.serverStates.values());
  }

  /**
   * 获取单个服务器状态
   */
  getServerState(serverName: string): MCPServerState | undefined {
    return this.serverStates.get(serverName);
  }

  /**
   * 更新服务器配置（用于热更新）
   */
  async updateServerConfig(serverName: string, newConfig: MCPServerConfig): Promise<void> {
    if (this.pendingOAuthEnables.has(serverName)) await this.setServerEnabled(serverName, false);
    const existing = this.serverConfigs.get(serverName);
    if (!existing) {
      throw new Error(`Server ${serverName} not found`);
    }

    this.serverConfigs.set(serverName, newConfig);

    const wasEnabled = existing.enabled;
    const nowEnabled = newConfig.enabled;

    if (wasEnabled && !nowEnabled) {
      await this.disconnect(serverName);
    } else if (!wasEnabled && nowEnabled) {
      await this.connect(newConfig);
    } else if (wasEnabled && nowEnabled) {
      await this.reconnect(serverName);
    }

    const state = this.serverStates.get(serverName);
    if (state) {
      state.config = newConfig;
    }
  }

  async setServerEnabled(
    serverName: string,
    enabled: boolean,
    abortSignal?: AbortSignal,
  ): Promise<McpEnableOutcome> {
    const pending = this.pendingOAuthEnables.get(serverName);
    if (pending) {
      if (enabled) return pending.result;
      pending.controller.abort();
      await pending.result.catch(() => {});
    }
    const config = this.serverConfigs.get(serverName);
    if (!config) throw new Error(`Server ${serverName} not found`);
    if (config.enabled === enabled) {
      return { status: enabled ? (this.isConnected(serverName) ? 'connected' : 'unchanged') : 'disabled' };
    }
    if (!enabled) {
      config.enabled = false;
      await this.disconnect(serverName);
      return { status: 'disabled' };
    }

    if (isHttpStreamableConfig(config) && config.auth === 'oauth') {
      const identity = this.getServerIdentity(serverName);
      if (!identity) throw new Error(`Missing OAuth server identity for ${serverName}`);
      const controller = new AbortController();
      const signal = abortSignal ? AbortSignal.any([controller.signal, abortSignal]) : controller.signal;
      const result = enableOAuthMcpServer(serverName, identity, signal,
        () => this.connect(config, signal, { enableSignal: signal }),
        () => this.waitForPendingOAuthAuthorization(serverName),
        () => {
          if (this.serverConfigs.get(serverName) !== config || !this.isConnected(serverName)) return false;
          config.enabled = true;
          return true;
        },
        async () => {
          await this.disconnect(serverName);
          const state = this.serverStates.get(serverName);
          if (state) state.error = undefined;
        },
      ).finally(() => this.pendingOAuthEnables.delete(serverName));
      this.pendingOAuthEnables.set(serverName, { controller, result });
      return result;
    }

    config.enabled = true;
    try {
      await this.connect(config, abortSignal);
    } catch (error) {
      if (abortSignal?.aborted || isAbortError(error)) config.enabled = false;
      throw error;
    }
    return { status: 'connected' };
  }

  /**
   * Batch connect to all enabled servers with concurrency control.
   * Local servers (stdio/in-process): batch size = 3 (process spawning overhead)
   * Remote servers (SSE/HTTP): batch size = 20 (network only)
   * Lazy-load stdio servers are skipped (connect on first tool call).
   */
  async connectAll(): Promise<void> {
    const enabled = Array.from(this.serverConfigs.values()).filter(c => c.enabled);

    // Skip lazy-load stdio servers
    const toConnect = enabled.filter(c => {
      if (isStdioConfig(c) && c.lazyLoad !== false) {
        logger.debug(`Skipping lazy-load server: ${c.name} (will connect on first use)`);
        return false;
      }
      return true;
    });

    const localServers = toConnect.filter(c => isStdioConfig(c) || isInProcessConfig(c));
    const remoteServers = toConnect.filter(c => !isStdioConfig(c) && !isInProcessConfig(c));

    const connectOne = async (config: MCPServerConfig) => {
      try {
        await this.connect(config);
      } catch (error) {
        logger.error(`Failed to connect to MCP server ${config.name}:`, error);
        const state = this.serverStates.get(config.name);
        if (state) {
          state.status = 'error';
          state.error = formatMcpConnectionError(error);
        }
      }
    };

    // Local: batch 3, Remote: batch 20
    await processBatched(localServers, 3, connectOne);
    await processBatched(remoteServers, 20, connectOne);
  }

  // --------------------------------------------------------------------------
  // Connection
  // --------------------------------------------------------------------------

  /**
   * 连接到单个服务器
   */
  async connect(
    config: MCPServerConfig,
    abortSignal?: AbortSignal,
    options?: { interactiveOAuth?: boolean; enableSignal?: AbortSignal; prepared?: (client: Client) => void },
  ): Promise<void> {
    const pendingTeardown = this.teardownGate.inflight(config.name);
    if (pendingTeardown) { await pendingTeardown; return this.connect(config, abortSignal, options); }
    abortSignal?.throwIfAborted();
    // 检查是否已连接
    if (isInProcessConfig(config)) {
      if (this.inProcessServers.has(config.name)) {
        logger.info(`In-process MCP server ${config.name} already connected`);
        return;
      }
    } else {
      if (this.clients.has(config.name)) {
        logger.info(`MCP server ${config.name} already connected`);
        return;
      }
    }

    const state = this.serverStates.get(config.name);
    if (state) {
      state.status = 'connecting';
      state.error = undefined;
    }

    logger.info(`Connecting to MCP server: ${config.name} (type: ${config.type || 'stdio'})`);

    try {
      // 进程内服务器
      if (isInProcessConfig(config)) {
        await this.connectInProcess(config);
        abortSignal?.throwIfAborted();
        return;
      }

      // 外部服务器远程连接 fetch failed 时重建 transport 做一次有界重试；认证错误不会重试。
      const transportConfig = resolveServerConfigSecrets(config);
      let interactiveOAuthAllowed = options?.interactiveOAuth !== false;
      const connected = await retryTransientRemoteMCPConnection(async (attemptNumber) => {
        // Prefer the native fetch path. If it hits a transient network failure,
        // rebuild once through the configured proxy instead of forcing every MCP
        // endpoint through a proxy that may not preserve streaming semantics.
        const serverIdentity = isHttpStreamableConfig(config) && config.auth === 'oauth'
          ? this.getServerIdentity(config.name)
          : undefined;
        let enableCallback: Promise<McpOAuthCallbackResult> | undefined;
        const authProvider = isHttpStreamableConfig(config) && config.auth === 'oauth' && serverIdentity
          ? createOAuthProviderForServer(config, serverIdentity, undefined, {
            ...(options?.enableSignal ? {
              enableSignal: options.enableSignal,
              // The loopback listener can close before the SDK throws Unauthorized.
              onAuthorizationStarted: (callback) => {
                enableCallback = callback;
                void callback.catch(() => {});
              },
            } : {}),
            allowInteractiveRedirect: () => interactiveOAuthAllowed,
            onSaveTokens: () => {
              if (!interactiveOAuthAllowed) {
                logger.info('Login silent recovery succeeded via OAuth token refresh', { kind: 'mcp', connectorId: config.name });
              }
            },
            onInvalidateTokens: () => {
              if (!interactiveOAuthAllowed && state) {
                state.error = MCP_REFRESH_REJECTED_ERROR;
              }
            },
          })
          : undefined;
        const { transport, connectTimeout } = createTransport(transportConfig, {
          useProxy: attemptNumber > 1,
          ...(authProvider ? { authProvider } : {}),
        });
        const client = createMCPSDKClient(createMcpListChangedHandlers(
          config.name,
          this.buildListRefreshCallbacks(config.name),
        ));

        // Register elicitation handler before connecting (required by SDK)
        registerElicitationHandler(client, config.name);

        try {
          await connectWithTimeout(
            client,
            transport,
            transportConfig,
            connectTimeout,
            abortSignal,
          );
          await this.registry.discoverCapabilities(config.name, client);
          abortSignal?.throwIfAborted();
          return { client, transport };
        } catch (error) {
          const enableSignal = options?.enableSignal;
          const awaitingAuthorization = serverIdentity && isOAuthAuthorizationRequiredError(error)
            && trackMcpOAuthAuthorization(this.pendingOAuthAuthorizations, config.name, serverIdentity, transport,
              () => enableSignal
                ? this.connect(config, enableSignal, { interactiveOAuth: false, enableSignal })
                : this.reconnect(config.name),
              enableCallback, enableSignal);
          if (!awaitingAuthorization) {
            await transport.close().catch(() => {});
          }
          throw error;
        }
      }, {
        ...(isStdioConfig(config) ? { maxAttempts: 1 } : {}),
        serverName: config.name,
        signal: abortSignal,
        onRetry: (error, nextAttempt) => {
          logger.warn(`Transient MCP connection failure for ${config.name}; retrying`, {
            nextAttempt,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      });

      interactiveOAuthAllowed = false;
      this.clients.set(config.name, connected.client);
      options?.prepared?.(connected.client);
      this.transports.set(config.name, connected.transport);
      this.bumpServerConnectionGeneration(config.name, true);
      this.idleReaper.touchServer(config.name);
      const refreshCallbacks = this.buildListRefreshCallbacks(config.name);
      void this.listChangedRecovery.monitor(config.name, connected.client, {
        shouldContinue: () => this.clients.get(config.name) === connected.client,
        ...refreshCallbacks,
      });

      // 更新状态
      if (state) {
        state.status = 'connected';
        state.toolCount = this.registry.getToolCount(config.name);
        state.resourceCount = this.registry.getResourceCount(config.name);
      }

      logger.info(`Connected to MCP server: ${config.name}`);
    } catch (error) {
      // 清理 transport 防止资源泄漏
      if (this.transports.has(config.name)) {
        try {
          await this.transports.get(config.name)?.close();
          this.transports.delete(config.name);
        } catch {
          // 忽略关闭错误
        }
      }

      if (state) {
        if (options?.prepared || abortSignal?.aborted || isAbortError(error)) {
          state.status = isStdioConfig(config) && config.lazyLoad !== false
            ? 'lazy'
            : 'disconnected';
          state.error = undefined;
        } else if (!options?.enableSignal) {
          state.status = 'error';
          // Silent invalid_grant sets a more specific error before the SDK defers authorization.
          if (state.error !== MCP_REFRESH_REJECTED_ERROR) {
            state.error = formatMcpConnectionError(error);
          }
        }
      }
      throw error;
    }
  }

  /** 等当前后台授权完成（含授权后的自动重连）；没有进行中的授权则立即返回。 */
  async waitForPendingOAuthAuthorization(serverName: string): Promise<void> {
    await this.pendingOAuthAuthorizations.get(serverName)?.catch(() => {});
  }

  /**
   * 连接进程内服务器
   */
  private async connectInProcess(config: MCPInProcessServerConfig): Promise<void> {
    const state = this.serverStates.get(config.name);

    try {
      let server: InProcessMCPServerInterface;
      if (config.serverFactory) {
        server = config.serverFactory();
      } else {
        throw new Error(`In-process server ${config.name} has no serverFactory`);
      }

      if (server.start) {
        await server.start();
      }

      this.inProcessServers.set(config.name, server);
      this.bumpServerConnectionGeneration(config.name);
      await this.registry.discoverInProcessCapabilities(config.name, server);

      if (state) {
        state.status = 'connected';
        state.toolCount = this.registry.getToolCount(config.name);
        state.resourceCount = this.registry.getResourceCount(config.name);
      }

      logger.info(`Connected to in-process MCP server: ${config.name}`);
    } catch (error) {
      if (state) {
        state.status = 'error';
        state.error = error instanceof Error ? error.message : 'Unknown error';
      }
      throw error;
    }
  }

  /**
   * 断开服务器连接
   */
  async disconnect(serverName: string): Promise<void> {
    await this.teardownGate.run(serverName, () => teardownOwnedMcpServer({
      bumpGeneration: () => this.bumpServerConnectionGeneration(serverName),
      generation: () => this.serverConnectionGenerations.get(serverName),
      client: () => this.clients.get(serverName),
      dropClientIfCurrent: (current) => { if (this.clients.get(serverName) === current) this.clients.delete(serverName); },
      transport: () => this.transports.get(serverName),
      dropTransportIfCurrent: (current) => { if (this.transports.get(serverName) === current) this.transports.delete(serverName); },
      inProcess: () => this.inProcessServers.get(serverName),
      dropInProcessIfCurrent: (current) => { if (this.inProcessServers.get(serverName) === current) this.inProcessServers.delete(serverName); },
      stopListRecovery: () => { this.listChangedRecovery.stop(serverName); },
      wipe: () => {
        this.registry.removeServerCapabilities(serverName);
        this.toolDefinitionCache.delete(serverName);
        this.idleReaper.clearActiveRequests(serverName);
        const state = this.serverStates.get(serverName);
        if (state) {
          state.status = 'disconnected';
          state.toolCount = 0;
          state.resourceCount = 0;
        }
      },
    }));
  }

  /**
   * 停机收尾用：拿到当前 stdio 传输层的子进程 pid。
   *
   * 断连超时后属主要对幸存者补刀（见 webShutdownFinalizers），而 pid 必须在断连**之前**
   * 取——断连成功的 server 自己就退了，事后再问 transport 已经拿不到。
   * SSE / in-process server 没有子进程，自然不在结果里。
   */
  getStdioChildPids(): number[] {
    return [...this.transports.values()]
      .map((transport) => (transport as { pid?: number | null }).pid)
      .filter((pid): pid is number => typeof pid === 'number');
  }

  /**
   * 断开所有连接
   */
  async disconnectAll(): Promise<void> {
    this.stopIdleReaper();
    for (const serverName of this.clients.keys()) {
      await this.disconnect(serverName);
    }
    for (const serverName of this.inProcessServers.keys()) {
      await this.disconnect(serverName);
    }
  }

  /**
   * 重连指定服务器
   */
  async reconnect(serverName: string): Promise<{ success: boolean; error?: string }> {
    const config = this.serverConfigs.get(serverName);
    if (!config) {
      const errorMsg = `Server config not found for ${serverName}`;
      logger.error(`Cannot reconnect: ${errorMsg}`);
      return { success: false, error: errorMsg };
    }

    if (!config.enabled) {
      const errorMsg = `Server ${serverName} is disabled`;
      logger.warn(`Cannot reconnect: ${errorMsg}`);
      return { success: false, error: errorMsg };
    }

    logger.info(`Attempting to reconnect to MCP server: ${serverName}`);
    try {
      await this.disconnect(serverName);
      await this.connect(config);
      logger.info(`Successfully reconnected to MCP server: ${serverName}`);
      return { success: true };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to reconnect to MCP server ${serverName}:`, error);
      return { success: false, error: errorMsg };
    }
  }

  // --------------------------------------------------------------------------
  // Lazy Loading
  // --------------------------------------------------------------------------

  /**
   * 确保服务器已连接（支持懒加载）。
   *
   * signal 只中断「本次等待」：等待方被取消时立即按未连上返回，但底层连接照常
   * 建立、建成后仍注册进共享注册表——这是进程级共享连接，其他等待者/后续调用
   * 还要复用，因此 signal 绝不传进 connect() 去掐连接本身。
   */
  async ensureConnected(serverName: string, signal?: AbortSignal): Promise<boolean> {
    return this.ensureSharedConnection(serverName, signal);
  }

  prepareCuaDriver(owner: string, signal: AbortSignal) {
    const config = this.serverConfigs.get(CUA_DRIVER_SERVER_NAME);
    if (!config?.enabled || config.scope !== 'builtin' || !isStdioConfig(config) || config.lazyLoad === false) return;
    const release = this.idleReaper.holdPreparation(config.name, owner);
    return { release, connected: this.ensureSharedConnection(config.name, signal, config) };
  }

  private async ensureSharedConnection(serverName: string, signal?: AbortSignal, prepare?: MCPServerConfig): Promise<boolean> {
    const pendingTeardown = this.teardownGate.inflight(serverName);
    if (pendingTeardown) { await pendingTeardown; return this.ensureSharedConnection(serverName, signal, prepare); }
    if (serverName === CUA_DRIVER_SERVER_NAME && !prepare && !signal?.aborted) this.idleReaper.claimConnection(serverName);
    if (this.clients.has(serverName) || this.inProcessServers.has(serverName)) {
      return true;
    }

    if (signal?.aborted) return false;

    const config = this.serverConfigs.get(serverName);
    if (!config) {
      logger.warn(`Server config not found: ${serverName}`);
      return false;
    }

    if (!config.enabled) {
      logger.warn(`Server ${serverName} is disabled`);
      return false;
    }

    if (prepare && config !== prepare) return false;
    // 检查是否正在连接中（防止并发连接）
    const existingPromise = this.connectingServers.get(serverName);
    if (existingPromise) {
      logger.debug(`Server ${serverName} is already connecting, waiting...`);
      return this.settleSharedConnectionWait(existingPromise, serverName, signal);
    }

    const state = this.serverStates.get(serverName);
    if (state?.status === 'lazy' || state?.status === 'disconnected' || state?.status === 'error') {
      logger.info(`Lazy-loading MCP server: ${serverName}`);

      const prepared = prepare ? this.idleReaper.startPreparation(serverName) : undefined;
      const connectPromise = this.connect(config, undefined, { prepared }).finally(() => {
        this.connectingServers.delete(serverName);
      });

      this.connectingServers.set(serverName, connectPromise);

      return this.settleSharedConnectionWait(connectPromise, serverName, signal);
    }

    return false;
  }

  /**
   * 等待共享连接 settle；signal 触发时立即按未连上返回（连接继续，见
   * ensureConnected 注释）。connectPromise 的失败在这里吞掉并按未连上返回。
   */
  private async settleSharedConnectionWait(
    connectPromise: Promise<void>,
    serverName: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!signal) {
      try {
        await connectPromise;
      } catch (error) {
        logger.error(`Failed to lazy-load server ${serverName}:`, error);
        return false;
      }
      return this.clients.has(serverName) || this.inProcessServers.has(serverName);
    }

    const outcome = await new Promise<'settled' | 'aborted'>((resolve) => {
      const onAbort = (): void => resolve('aborted');
      signal.addEventListener('abort', onAbort, { once: true });
      connectPromise.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve('settled');
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          logger.error(`Failed to lazy-load server ${serverName}:`, error);
          resolve('settled');
        },
      );
    });
    if (outcome === 'aborted') {
      logger.info(`ensureConnected wait for ${serverName} aborted by caller; shared connection continues for other waiters`);
      return false;
    }
    const connected = this.clients.has(serverName) || this.inProcessServers.has(serverName);
    return connected;
  }

  /**
   * Discover lazy stdio servers that are likely relevant to a ToolSearch query.
   * 实现在 mcpLazySearch.ts（max-lines 硬限拆分），此处保留 thin delegate。
   */
  async discoverLazyServersForSearch(query: string, serverNameAllowlist?: string[], signal?: AbortSignal): Promise<Array<{
    serverName: string;
    connected: boolean;
    toolCount: number;
    error?: string;
  }>> {
    return discoverLazyMcpServersForSearch(
      this as unknown as McpLazySearchClient,
      query,
      serverNameAllowlist,
      signal,
    );
  }

  // --------------------------------------------------------------------------
  // Tool Operations (delegated to registry)
  // --------------------------------------------------------------------------

  getTools(): MCPTool[] {
    return this.registry.getTools();
  }

  getToolDefinitions(): ToolDefinition[] {
    return this.registry.getToolDefinitions();
  }

  parseMCPToolName(fullName: string): { serverName: string; toolName: string } | null {
    return this.registry.parseMCPToolName(fullName);
  }

  getAppToolDefinition(tool: MCPTool): ToolDefinition { return this.registry.getAppToolDefinition(tool); }

  getToolAnnotationsMap(): Map<string, MCPToolAnnotations> {
    return this.registry.getToolAnnotationsMap();
  }

  getTaskCapabilityDeclaration(serverName: string, toolName: string) {
    return this.registry.getTaskCapabilityDeclaration(serverName, toolName);
  }

  /** Stable identity excludes headers/env values; only their absence from the digest is trusted. */
  getServerIdentity(serverName: string): string | undefined {
    const config = this.serverConfigs.get(serverName);
    if (!config) return undefined;
    const identityMaterial = isStdioConfig(config)
      ? { name: config.name, type: 'stdio', command: config.command, args: config.args ?? [] }
      : isInProcessConfig(config)
        ? { name: config.name, type: 'in-process' }
        : { name: config.name, type: config.type, serverUrl: config.serverUrl };
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(identityMaterial))
      .digest('hex')
      .slice(0, 32);
    return `${serverName}:${fingerprint}`;
  }

  getServerConnectionGeneration(serverName: string): string | undefined {
    const generation = this.serverConnectionGenerations.get(serverName);
    return generation === undefined ? undefined : `${serverName}:${generation}`;
  }

  private bumpServerConnectionGeneration(serverName: string, rememberBirth = false): number {
    const next = (this.serverConnectionGenerations.get(serverName) ?? 0) + 1;
    this.serverConnectionGenerations.set(serverName, next);
    if (rememberBirth) this.clientBirthGeneration.set(serverName, next);
    return next;
  }

  wasServerReaped(serverName: string): boolean { return this.idleReaper.wasReaped(serverName); }

  private retireStaleClient(serverName: string, stale: Client): void { if (this.clients.get(serverName) === stale) this.clients.delete(serverName); const state = this.serverStates.get(serverName); if (state && !this.clients.has(serverName) && state.status === 'connected') state.status = 'disconnected'; }

  createTaskProtocol(serverName: string, expectedServerIdentity: string): McpTaskProtocol | null {
    const actualIdentity = this.getServerIdentity(serverName);
    if (!actualIdentity || actualIdentity !== expectedServerIdentity) return null;
    return new McpSdkTaskProtocol((signal) => this.getCurrentClient(serverName, signal), actualIdentity, {}, { acquire: ({ leaseId, expiresAt }) => this.acquireConnectionLease(serverName, leaseId, expiresAt), release: (leaseId) => this.releaseConnectionLease(serverName, leaseId) });
  }

  private async getCurrentClient(serverName: string, signal?: AbortSignal): Promise<Client | undefined> { if (!this.clients.has(serverName) && !await this.ensureConnected(serverName, signal)) return undefined; return this.clients.get(serverName); }

  buildTaskCapability(
    serverName: string,
    toolName: string,
    trustedServerIdentities: ReadonlySet<string>,
  ): McpTaskCapability | undefined {
    const serverIdentity = this.getServerIdentity(serverName);
    const declaration = this.registry.getTaskCapabilityDeclaration(serverName, toolName);
    if (!serverIdentity || !declaration) return undefined;
    return {
      serverIdentity,
      trusted: trustedServerIdentities.has(serverIdentity),
      serverToolsCall: declaration.server.toolsCall,
      // The extension's tasks/get is the bounded query/result path; tasks/list no longer exists.
      query: declaration.server.toolsCall,
      cancel: declaration.server.cancel,
      update: declaration.server.update,
      toolTaskSupport: declaration.toolTaskSupport,
    };
  }

  async checkCuaPointClickBeforeApproval(toolCallId: string, toolName: string, args: Record<string, unknown>, options: MCPToolCallOptions): Promise<ToolResult | null> {
    const serverName = CUA_DRIVER_SERVER_NAME;
    const client = this.clients.get(serverName);
    if (!client || shouldBlockRawCuaInvocation(serverName, options)) return null;
    return this.idleReaper.withServerUse(serverName, () => withCuaPointClickPreflight({ toolCallId, serverName, toolName, args }, client, options, async () => null, true));
  }

  /**
   * 调用 MCP 工具
   */
  async callTool(
    toolCallId: string,
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options: MCPToolCallOptions | number = {},
  ): Promise<ToolResult> {
    const { spanId, childTraceContext } = startMcpToolCallSpan(
      toolCallId,
      serverName,
      toolName,
      this.inProcessServers.has(serverName),
    );

    const invoke = async (): Promise<ToolResult> => {
      try {
        // 派发前把模型的已知参数姿势坑焊成确定性（如飞书 field.list 的 path 重嵌）。
        // callTool 是唯一 chokepoint，所有调用路径都经此；非命中工具原样透传。
        const normalizedArgs = this.registry.normalizeToolArgs(serverName, toolName, args);
        traceMcpArgsNormalized(spanId, serverName, toolName, args, normalizedArgs);
        const result = await withCuaScrollAmount({ toolCallId, serverName, toolName, args: normalizedArgs }, (boundedArgs) =>
          this.callToolInternal(toolCallId, serverName, toolName, boundedArgs, options));
        endMcpToolSpan(spanId, result);
        return this.idleReaper.applyRestartNotice(serverName, result);
      } catch (error) {
        endMcpToolSpanAsError(spanId);
        throw error;
      } finally {
        finishCuaTakeoverCall(toolCallId);
      }
    };
    const invokeWithUse = async () => {
      let pendingTeardown = this.teardownGate.inflight(serverName);
      while (pendingTeardown) {
        await pendingTeardown;
        pendingTeardown = this.teardownGate.inflight(serverName);
      }
      return this.idleReaper.withServerUse(serverName, invoke);
    };
    return childTraceContext ? withRunTraceContext(childTraceContext, invokeWithUse) : invokeWithUse();
  }

  private async callToolInternal(
    toolCallId: string,
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options: MCPToolCallOptions | number = {},
  ): Promise<ToolResult> {
    const timeoutMs = typeof options === 'number' ? options : options.timeoutMs ?? MCP_TIMEOUTS.CALL_TOOL;
    const abortSignal = typeof options === 'number' ? undefined : options.abortSignal;
    const sessionId = typeof options === 'number' ? undefined : options.sessionId;
    const app = typeof options === 'number' ? undefined : options.app;
    const privatePayload = serverName === CUA_DRIVER_SERVER_NAME
      && typeof options !== 'number' && options.cuaPrivateGoalPayload === true;
    const singleDelivery = privatePayload && !CUA_READONLY_TOOLS.has(toolName);
    if (shouldBlockRawCuaInvocation(serverName, options)) {
      return {
        toolCallId,
        success: false,
        error: 'Raw cua-driver tools are internal while stateful computer_use is enabled',
        metadata: { cuaStateFacadeRequired: true },
      };
    }
    if (abortSignal?.aborted) {
      return buildCancelledToolResult(toolCallId);
    }

    // cua-driver：跨会话互斥（上游无锁，两个会话同时操作桌面会抢鼠标键盘）
    // + 轨迹预算软停（操控动作超限后拒绝并提示收尾）。只读观察类两者都放行。
    if (serverName === CUA_DRIVER_SERVER_NAME) {
      const cuaSessionId = typeof options === 'number' ? `pid:${process.pid}` : options.cuaLockScope?.trim() || sessionId || `pid:${process.pid}`;
      const blocked = await gateCuaToolCall(toolName, cuaSessionId);
      if (blocked) {
        void recordCuaFailure(toolName, cuaSessionId, blocked);
        return refusedCuaCall({ toolCallId, serverName, toolName, error: blocked, code: 'cua_session_locked' });
      }
      const overBudget = gateCuaBudget(toolName, cuaSessionId);
      if (overBudget) {
        void recordCuaFailure(toolName, cuaSessionId, overBudget);
        return refusedCuaCall({ toolCallId, serverName, toolName, error: overBudget, code: 'cua_budget_exceeded' });
      }
      noteCuaTakeoverCall({ toolCallId, toolName, args, lockScope: cuaSessionId, owner: typeof options === 'number' ? undefined : options.cuaTakeover });
      noteCuaPipCall({
        toolCallId,
        toolName,
        args,
        conversationId: (typeof options === 'number' ? undefined : options.cuaTakeover?.sessionId) || sessionId,
        runId: typeof options === 'number' ? undefined : options.cuaTakeover?.runId,
        agentId: typeof options === 'number' ? undefined : options.cuaTakeover?.agentId,
      });
    }

    // 优先检查进程内服务器
    const inProcessServer = this.inProcessServers.get(serverName);
    if (inProcessServer) {
      app?.beforeCall();
      return this.registry.callInProcessTool(toolCallId, serverName, toolName, args, inProcessServer, abortSignal);
    }

    const acquired = await acquireMcpToolClient({
      toolCallId, serverName, toolName, signal: abortSignal,
      getClient: () => this.clients.get(serverName),
      getStatus: () => this.serverStates.get(serverName)?.status,
      getStatusError: () => this.serverStates.get(serverName)?.error,
      getGeneration: () => this.serverConnectionGenerations.get(serverName),
      clientBornAt: () => this.clientBirthGeneration.get(serverName),
      ensureConnected: (signal) => this.ensureConnected(serverName, signal),
      retireIfCurrent: (stale) => this.retireStaleClient(serverName, stale),
    });
    if (acquired.failure) {
      const stateError = this.serverStates.get(serverName)?.error;
      if (this.isOAuthServer(serverName) && typeof stateError === 'string' && stateError.startsWith('oauth-authorization-required')) {
        return { ...acquired.failure, metadata: { ...(acquired.failure.metadata ?? {}), [MCP_AUTHORIZATION_REQUIRED_METADATA_KEY]: true } };
      }
      return acquired.failure;
    }
    const client = acquired.client;
    if (!client) return notConnected(toolCallId, serverName);

    const startTime = Date.now();

    try {
      // 429：同一 client 上等 Retry-After 后重打（不 reconnect）；预算耗尽才回落到既有连接中断分类。
      const invokeTool = async () => withCuaPointClickPreflight({ toolCallId, serverName, toolName, args, generation: () => this.clients.get(serverName) === client ? this.getServerConnectionGeneration(serverName) : undefined }, client, options, async () =>
        throwIfWpsPersonalSignInRequired(this.serverConfigs.get(serverName), await this.registry.callExternalTool(
          toolCallId, serverName, toolName, args, client, { timeoutMs, abortSignal, sessionId, privatePayload, ...(app ? { app } : {}) })));

      let result = singleDelivery
        ? await invokeTool()
        : await callMcpToolWithRateLimitRetry(serverName, invokeTool, { signal: abortSignal });
      if (serverName === CUA_DRIVER_SERVER_NAME) {
        result = {
          ...result,
          metadata: {
            ...(result.metadata || {}),
            agentPointerNativeCursor: buildCuaAgentCursorCapabilityForToolCall({
              serverName,
              toolName,
              success: result.success,
              error: result.error || null,
            }),
          },
        };
      }
      // cua-driver：观察 get_window_state/list_apps 等结果，喂本地 AX 树缓存，
      // 供后续 click/type_text 调用反查人话文案（§10）。纯增强，不影响结果。
      if (serverName === CUA_DRIVER_SERVER_NAME && result.success && typeof result.output === 'string') {
        recordCuaResult(toolName, args, result.output, result.metadata?.mcpStructuredContent);
      }
      if (serverName === CUA_DRIVER_SERVER_NAME && result.success) {
        recordCuaPipResult({
          toolCallId,
          toolName,
          args,
          output: typeof result.output === 'string' ? result.output : '',
          structured: result.metadata?.mcpStructuredContent,
          conversationId: (typeof options === 'number' ? undefined : options.cuaTakeover?.sessionId) || sessionId,
          runId: typeof options === 'number' ? undefined : options.cuaTakeover?.runId,
          agentId: typeof options === 'number' ? undefined : options.cuaTakeover?.agentId,
        });
      }
      // 失败侧对称采集：进灰度统计（分类见 cuaFailureStats）
      if (serverName === CUA_DRIVER_SERVER_NAME && !result.success && result.error) {
        void recordCuaFailure(toolName, sessionId ?? `pid:${process.pid}`, privatePayload ? 'private desktop input failed' : result.error);
      }
      return result;
    } catch (error: unknown) {
      if (isAbortError(error) || abortSignal?.aborted) {
        return {
          ...buildCancelledToolResult(toolCallId),
          duration: Date.now() - startTime,
        };
      }

      const errorMessage = error instanceof Error ? error.message : 'MCP tool call failed';
      const errorCode = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
      const isSessionExpired = errorCode === -32001;
      const isConnectionError = isMcpToolConnectionInterruptionError(error);

      if (isConnectionError) {
        if (isSessionExpired) {
          logger.warn(`MCP server ${serverName} session expired, clearing cache and reconnecting...`);
          // 清除缓存的能力数据（session 过期意味着服务器重启了）
          this.toolDefinitionCache.delete(serverName);
        }
        const replaySafety = singleDelivery || shouldSuppressCuaAutoReplay(serverName, toolName)
          ? 'forbidden'
          : classifyMcpToolReplaySafety(this.registry.getToolAnnotations(serverName, toolName));
        logger.warn(
          replaySafety !== 'automatic'
            ? `MCP server ${serverName} connection issue; reconnecting without replaying ${toolName}`
            : `MCP server ${serverName} connection issue, attempting reconnect and retry...`,
        );

        const reconnectResult = await this.reconnect(serverName);
        if (reconnectResult.success && replaySafety === 'automatic') {
          logger.info(`Reconnected to ${serverName}, retrying tool call...`);
          const retryClient = this.clients.get(serverName);
          if (retryClient) {
            const retryResult = await withCuaPointClickPreflight({ toolCallId, serverName, toolName, args, generation: () => this.clients.get(serverName) === retryClient ? this.getServerConnectionGeneration(serverName) : undefined }, retryClient, options, () =>
              this.registry.retryToolCall(toolCallId, serverName, toolName, args, retryClient, startTime, abortSignal, app, privatePayload));
            if (retryResult) return retryResult;
          }
        }

        if (replaySafety !== 'automatic') {
          throw new MCPToolDeliveryUnknownError(serverName, toolName, error);
        }
      }

      const oauthMeta = this.isOAuthServer(serverName)
        ? (mcpInsufficientScopeMetadata(error) ?? mcpAuthorizationRequiredMetadata(error))
        : undefined;
      if (oauthMeta?.[MCP_AUTHORIZATION_REQUIRED_METADATA_KEY]) {
        const refreshRejected = this.serverStates.get(serverName)?.error === MCP_REFRESH_REJECTED_ERROR;
        await this.disconnect(serverName).catch(() => undefined);
        const state = this.serverStates.get(serverName);
        if (state) {
          state.status = 'error';
          state.error = refreshRejected ? MCP_REFRESH_REJECTED_ERROR : formatMcpConnectionError(error);
        }
      }
      return {
        toolCallId,
        success: false,
        // 设计态连接器错误（权限范围不足 / 服务端不可用）换成带出路的文案：
        // 模型拿到的是「下一步做什么」，不是一句裸报错加一次无效重连。
        error: formatMcpConnectorErrorExit(error) ?? errorMessage,
        duration: Date.now() - startTime,
        // 「重新授权」只对 OAuth 连接器走得通；API Key / Bearer / stdio 的 403 不发卡
        ...(oauthMeta ? { metadata: oauthMeta } : {}),
      };
    }
  }

  // --------------------------------------------------------------------------
  // Resource Operations (delegated to registry)
  // --------------------------------------------------------------------------

  /** 能在浏览器里重新登录的连接器（OAuth 或 WPS 个人账号）；API Key / Bearer / stdio 不算。 */
  private isOAuthServer(serverName: string): boolean {
    return supportsBrowserSignIn(this.getServerState(serverName)?.config);
  }

  getResources(): MCPResource[] {
    return this.registry.getResources();
  }

  async readResource(serverName: string, uri: string, signal?: AbortSignal): Promise<MCPReadResourceResult> {
    const inProcessServer = this.inProcessServers.get(serverName);
    if (inProcessServer) return { text: await inProcessServer.readResource(uri), mimeTypes: [] };
    return this.withExternalClient(serverName, client => this.registry.readExternalResource(client, uri), signal);
  }
  /** 借一条外部连接（懒连接 + 空闲回收租用，与 readResource 同一通道）；MCP Apps 读界面资源要原始 contents（mimeType/_meta），见 mcpAppResource.ts */
  withExternalClient<T>(serverName: string, use: (client: Client) => Promise<T>, signal?: AbortSignal): Promise<T> { return this.idleReaper.withExternalClient(serverName, () => this.clients.get(serverName), () => this.ensureConnected(serverName, signal), use, signal); }

  // --------------------------------------------------------------------------
  // Prompt Operations (delegated to registry)
  // --------------------------------------------------------------------------

  getPrompts(): MCPPrompt[] {
    return this.registry.getPrompts();
  }

  async getPrompt(serverName: string, promptName: string, args?: Record<string, string>, signal?: AbortSignal): Promise<string> {
    const inProcessServer = this.inProcessServers.get(serverName);
    if (inProcessServer) return inProcessServer.getPrompt(promptName, args);
    return this.withExternalClient(serverName, client => this.registry.getExternalPrompt(client, promptName, args), signal);
  }

  // --------------------------------------------------------------------------
  // Status
  // --------------------------------------------------------------------------

  getStatus(): {
    connectedServers: string[];
    inProcessServers: string[];
    toolCount: number;
    resourceCount: number;
    promptCount: number;
  } {
    return {
      connectedServers: Array.from(this.clients.keys()),
      inProcessServers: Array.from(this.inProcessServers.keys()),
      toolCount: this.registry.tools.length,
      resourceCount: this.registry.resources.length,
      promptCount: this.registry.prompts.length,
    };
  }

  isConnected(serverName: string): boolean {
    return this.clients.has(serverName) || this.inProcessServers.has(serverName);
  }

  getInProcessServer(serverName: string): InProcessMCPServerInterface | undefined {
    return this.inProcessServers.get(serverName);
  }

  /**
   * 注册进程内服务器实例（直接注册，不通过配置）
   */
  async registerInProcessServer(server: InProcessMCPServerInterface): Promise<void> {
    if (this.inProcessServers.has(server.name)) {
      logger.debug(`In-process server ${server.name} already registered, skipping`);
      return;
    }

    if (server.start) {
      await server.start();
    }

    this.inProcessServers.set(server.name, server);

    const config: MCPInProcessServerConfig = {
      name: server.name,
      type: 'in-process',
      enabled: true,
    };
    this.serverConfigs.set(server.name, config);
    this.serverStates.set(server.name, {
      config,
      status: 'connected',
      toolCount: 0,
      resourceCount: 0,
    });

    await this.registry.discoverInProcessCapabilities(server.name, server);

    const state = this.serverStates.get(server.name);
    if (state) {
      state.toolCount = this.registry.getToolCount(server.name);
      state.resourceCount = this.registry.getResourceCount(server.name);
    }

    logger.info(`Registered in-process MCP server: ${server.name}`);
  }

}

// ----------------------------------------------------------------------------
// Singleton Instance
// ----------------------------------------------------------------------------

let mcpClientInstance: MCPClient | null = null;

export function getMCPClient(): MCPClient {
  if (!mcpClientInstance) {
    const configService = getConfigService();
    mcpClientInstance = new MCPClient({ idleReaping: configService.getSettings().mcp?.idleReaping });
    configService.onSettingsUpdated((settings) => {
      mcpClientInstance?.configureIdleReaping(settings.mcp?.idleReaping);
    });
  }
  return mcpClientInstance;
}

// ----------------------------------------------------------------------------
// Re-export init/refresh/defaults (preserving original API signatures)
// ----------------------------------------------------------------------------

export function getDefaultMCPServers(): MCPServerConfig[] {
  return _getDefaultMCPServers();
}

export const DEFAULT_MCP_SERVERS = _DEFAULT_MCP_SERVERS;

export async function initMCPClient(
  customConfigs?: MCPServerConfig[],
  workingDirectory?: string,
): Promise<MCPClient> {
  return _initMCPClient(getMCPClient, customConfigs, workingDirectory);
}

export async function refreshMCPServersFromCloud(): Promise<void> {
  return _refreshMCPServersFromCloud(getMCPClient);
}

// 连接态探针接电：turn scope 那条同步路径要判断「专家声明的 MCP 可用吗」，
// 但不能反向 import 本模块（依赖图 + 行数门）。判据见 mcpConnectionProbe.ts——
// lazy（装好了、用到就连）算可用，只认 connected 会让收窄在 stdio server 上落空又无声翻转。
const mcpScopeUsabilityOf = (serverName: string) => getMCPClient().getServerState(serverName);
setMcpConnectionProbe((serverName) => { const state = mcpScopeUsabilityOf(serverName); return isMcpStatusUsableForScope(state?.status, state?.config.enabled !== false); });
// 内置进程内 server 名单的反向接电（专家收窄要把基础设施并回来，理由见 mcpConnectionProbe.ts）
setInProcessMcpServerIdsProvider(() => getMCPClient().getStatus().inProcessServers ?? []);
