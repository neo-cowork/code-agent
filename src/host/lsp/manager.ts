// ============================================================================
// LSP Server Manager - Language Server Protocol Integration
// ============================================================================
// A simplified LSP manager for Code Agent
// Features:
// - Support for TypeScript and Python language servers
// - Auto-detection of installed servers
// - Basic LSP operations (definition, references, hover, symbols)
// ============================================================================

import { EventEmitter } from 'events';
import { spawnSync } from 'child_process';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { getLanguageId } from './languages';
import { LSPInstallError, type LSPInstallSource } from './installer';
import { LSPServer, lspLanguageKey, type DiagnosticsParams, type LSPDiagnostic, type LSPServerConfig } from './server';
import { LSP_PROCESS } from '../../shared/constants/timeouts';



export { LSPServer } from './server';
export type { LSPServerConfig, LSPServerState, LSPDiagnostic } from './server';

// ============================================================================
// LSP Server Manager
// ============================================================================

export interface LSPInstallFailure {
  source: LSPInstallSource | undefined;
  message: string;
}

export class LSPServerManager extends EventEmitter {
  private servers = new Map<string, LSPServer>();
  private serverConfigs: LSPServerConfig[] = [];
  private workspaceRoot: string;
  private workspaceFolders: string[];
  private state: 'initializing' | 'ready' | 'failed' = 'initializing';
  private diagnosticsCache = new Map<string, LSPDiagnostic[]>();
  private installFailures = new Map<string, LSPInstallFailure>();
  private startingServers = new Set<LSPServer>();
  private shuttingDown = false;
  private onActivity: (() => void) | null = null;
  private retryingServers = new Set<string>();
  private lastRetryAt = new Map<string, number>();

  constructor(workspaceRoot: string, workspaceFolders: string[] = [workspaceRoot]) {
    super();
    this.workspaceRoot = workspaceRoot;
    this.workspaceFolders = Array.from(new Set(workspaceFolders));
  }

  registerServer(config: LSPServerConfig): void {
    this.serverConfigs.push(config);
  }

  isShutdown(): boolean {
    return this.shuttingDown;
  }

  /** 生命周期层挂的活性上报：真实语言操作每次经过都续条目租约。 */
  setActivityCallback(callback: (() => void) | null): void {
    this.onActivity = callback;
  }

  private noteActivity(): void {
    try {
      this.onActivity?.();
    } catch {
      // 活性回调只用于租约计时，任何异常都不许打断语言操作本身。
    }
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  getWorkspaceFolders(): string[] {
    return [...this.workspaceFolders];
  }

  async initialize(): Promise<void> {
    console.log(`[LSP] Initializing ${this.serverConfigs.length} server(s)`);

    try {
      for (const config of this.serverConfigs) {
        const server = new LSPServer(config);

        server.on('diagnostics', (params: DiagnosticsParams) => {
          this.emit('diagnostics', params);
          this.diagnosticsCache.set(params.uri, params.diagnostics);
        });

        server.on('error', (err) => {
          console.error(`[LSP] ${config.name} error:`, err);
        });

        try {
          if (this.shuttingDown) {
            await server.stop('manager-shutdown-before-start');
            continue;
          }
          this.startingServers.add(server);
          try {
            await server.start(this.workspaceRoot, this.workspaceFolders);
          } finally {
            this.startingServers.delete(server);
          }
          if (!this.shuttingDown && server.getState() === 'ready') {
            this.servers.set(lspLanguageKey(config), server);
          } else {
            await server.stop('manager-shutdown-during-startup');
          }
        } catch (err) {
          if (err instanceof LSPInstallError) {
            console.warn(`[LSP] ${config.name} install failed: ${err.message}`);
            this.installFailures.set(config.name, {
              source: err.source,
              message: err.message,
            });
            this.emit('install-failed', {
              serverName: config.name,
              source: err.source,
              message: err.message,
            });
          } else {
            console.error(`[LSP] Failed to start ${config.name}:`, err);
          }
        }
      }

      this.state = 'ready';
      this.emit('ready');
      console.log(`[LSP] Initialized ${this.servers.size}/${this.serverConfigs.length} server(s)`);
    } catch (err) {
      this.state = 'failed';
      this.emit('error', err);
      throw err;
    }
  }

  /**
   * 尽力补起初始化阶段失败的服务器（安装竞态/网络抖动）。每次获取复用时由
   * 生命周期层触发一次；per-server 60 秒重试间隔背书，防止安装循环打满 CPU。
   * 完全非阻塞——失败只再记一行日志，不影响调用方。
   */
  retryFailedServers(): void {
    if (this.shuttingDown || this.state !== 'ready') return;
    const now = Date.now();
    for (const config of this.serverConfigs) {
      const languageKey = lspLanguageKey(config);
      // 在表但已死（崩溃重启次数耗尽、error/stopped）的 server 同样要补——
      // 只看「在不在表」会把失效条目复用到底，该语言工具永远 NOT_INITIALIZED。
      const existing = this.servers.get(languageKey);
      if (existing) {
        if (existing.getState() === 'ready' || existing.getState() === 'initializing') continue;
        this.servers.delete(languageKey);
        void existing.stop('retry-replacing-dead-server').catch(() => undefined);
      }
      if (this.retryingServers.has(languageKey)) continue;
      const last = this.lastRetryAt.get(languageKey) ?? 0;
      if (now - last < LSP_PROCESS.FAILED_SERVER_RETRY_MIN_INTERVAL_MS) continue;
      this.lastRetryAt.set(languageKey, now);
      this.retryingServers.add(languageKey);
      void (async () => {
        const server = new LSPServer(config);
        server.on('diagnostics', (params: DiagnosticsParams) => {
          this.emit('diagnostics', params);
          this.diagnosticsCache.set(params.uri, params.diagnostics);
        });
        server.on('error', (err) => {
          console.error(`[LSP] ${config.name} error:`, err);
        });
        try {
          if (this.shuttingDown) {
            await server.stop('manager-shutdown-before-start');
            return;
          }
          this.startingServers.add(server);
          try {
            await server.start(this.workspaceRoot, this.workspaceFolders);
          } finally {
            this.startingServers.delete(server);
          }
          if (!this.shuttingDown && server.getState() === 'ready') {
            this.servers.set(languageKey, server);
            this.installFailures.delete(config.name);
            console.log(`[LSP] ${config.name} recovered after retry`);
          } else {
            await server.stop('manager-shutdown-during-startup');
          }
        } catch (err) {
          console.warn(`[LSP] ${config.name} retry failed (non-blocking):`, err instanceof Error ? err.message : err);
        } finally {
          this.retryingServers.delete(languageKey);
        }
      })();
    }
  }

  async shutdown(reason = 'manager-shutdown'): Promise<void> {
    this.shuttingDown = true;
    const servers = new Set<LSPServer>([...this.servers.values(), ...this.startingServers]);
    await Promise.all(Array.from(servers, async (server) => {
      try {
        await server.stop(reason);
      } catch (err) {
        console.error('[LSP] Failed to stop server:', err);
      }
    }));
    this.servers.clear();
    this.startingServers.clear();
  }

  getServerForFile(filePath: string): LSPServer | undefined {
    const ext = path.extname(filePath).toLowerCase();
    // 所有真实语言操作（openFile/sendRequest/notifyFileChanged/诊断等待）都经此
    // 取服务器——在这里上报一次活性，长 turn 持续使用 LSP 不会被空闲回收误杀。
    this.noteActivity();

    for (const [, server] of this.servers) {
      const config = server.getConfig();
      const normalizedExtensions = config.fileExtensions.map((e) =>
        e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`
      );

      if (normalizedExtensions.includes(ext)) {
        if (server.getState() === 'ready') {
          return server;
        }
      }
    }

    return undefined;
  }

  /**
   * If no live server matches the file but a configured server failed to
   * install, return that failure so callers can surface a useful hint
   * (e.g. include the install command in the tool error).
   */
  getInstallFailureForFile(filePath: string): LSPInstallFailure | undefined {
    const ext = path.extname(filePath).toLowerCase();

    for (const config of this.serverConfigs) {
      const normalizedExtensions = config.fileExtensions.map((e) =>
        e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`
      );

      if (normalizedExtensions.includes(ext)) {
        const failure = this.installFailures.get(config.name);
        if (failure) return failure;
      }
    }

    return undefined;
  }

  getAllServers(): Map<string, LSPServer> {
    return this.servers;
  }

  async openFile(filePath: string, content: string): Promise<void> {
    const server = this.getServerForFile(filePath);
    if (!server) return;

    const ext = path.extname(filePath).toLowerCase();
    const languageId = this.getLanguageId(ext);

    await server.openDocument(filePath, content, languageId);
  }

  isFileOpen(filePath: string): boolean {
    const server = this.getServerForFile(filePath);
    return server?.isDocumentOpen(filePath) ?? false;
  }

  async sendRequest(filePath: string, method: string, params: unknown): Promise<unknown> {
    const server = this.getServerForFile(filePath);
    if (!server) return undefined;

    return server.sendRequest(method, params);
  }

  private getLanguageId(ext: string): string {
    return getLanguageId(ext);
  }

  getStatus(): { status: 'initializing' | 'ready' | 'failed' } {
    return { status: this.state };
  }

  getDiagnostics(): Map<string, LSPDiagnostic[]> {
    return new Map(this.diagnosticsCache);
  }

  getFileDiagnostics(filePath: string): LSPDiagnostic[] {
    const uri = pathToFileURL(filePath).href;
    return this.diagnosticsCache.get(uri) || [];
  }

  /**
   * 通知文件变更：确保文件已打开 + 发送 didChange
   */
  async notifyFileChanged(filePath: string, content: string): Promise<void> {
    const server = this.getServerForFile(filePath);
    if (!server) return;

    if (!server.isDocumentOpen(filePath)) {
      const ext = path.extname(filePath).toLowerCase();
      const languageId = this.getLanguageId(ext);
      await server.openDocument(filePath, content, languageId);
    } else {
      server.notifyDidChange(filePath, content);
    }
  }

  /**
   * 等待诊断结果（监听 diagnostics 事件，超时返回缓存值）
   */
  waitForDiagnostics(filePath: string, timeoutMs = 300): Promise<LSPDiagnostic[]> {
    const uri = pathToFileURL(filePath).href;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.removeListener('diagnostics', handler);
        resolve(this.diagnosticsCache.get(uri) || []);
      }, timeoutMs);

      const handler = (params: { uri: string; diagnostics: LSPDiagnostic[] }) => {
        if (params.uri === uri) {
          clearTimeout(timer);
          this.removeListener('diagnostics', handler);
          resolve(params.diagnostics);
        }
      };

      this.on('diagnostics', handler);
    });
  }
}

// ============================================================================
// Helper Functions
// ============================================================================

function isCommandAvailable(command: string): boolean {
  try {
    const checkCmd = process.platform === 'win32' ? 'where' : 'which';
    const result = spawnSync(checkCmd, [command], {
      stdio: 'pipe',
      shell: true,
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

// ============================================================================
// Default Configurations
// ============================================================================

export const defaultLSPConfigs: LSPServerConfig[] = [
  {
    name: 'typescript-language-server',
    command: 'typescript-language-server',
    args: ['--stdio'],
    fileExtensions: ['.ts', '.tsx', '.js', '.jsx'],
    extensionToLanguage: {
      '.ts': 'typescript',
      '.tsx': 'typescriptreact',
      '.js': 'javascript',
      '.jsx': 'javascriptreact',
    },
    restartOnCrash: true,
    maxRestarts: 3,
    install: {
      type: 'npm',
      packages: ['typescript-language-server', 'typescript'],
      binName: 'typescript-language-server',
    },
  },
  {
    name: 'pyright',
    command: 'pyright-langserver',
    args: ['--stdio'],
    fileExtensions: ['.py'],
    extensionToLanguage: { '.py': 'python' },
    restartOnCrash: true,
    maxRestarts: 3,
    install: {
      type: 'npm',
      packages: ['pyright'],
      binName: 'pyright-langserver',
    },
  },
  {
    name: 'gopls',
    command: 'gopls',
    args: ['serve'],
    fileExtensions: ['.go'],
    extensionToLanguage: { '.go': 'go' },
    restartOnCrash: true,
    maxRestarts: 3,
    install: {
      type: 'system',
      installCmd: 'go install golang.org/x/tools/gopls@latest',
      docUrl: 'https://github.com/golang/tools/tree/master/gopls',
    },
  },
  {
    name: 'rust-analyzer',
    command: 'rust-analyzer',
    args: [],
    fileExtensions: ['.rs'],
    extensionToLanguage: { '.rs': 'rust' },
    restartOnCrash: true,
    maxRestarts: 3,
    install: {
      type: 'system',
      installCmd: 'rustup component add rust-analyzer',
      docUrl: 'https://rust-analyzer.github.io/manual.html#installation',
    },
  },
];

// ============================================================================
// Global lifecycle facade
// ============================================================================

// The implementation lives in workspaceLifecycle.ts so manager.ts remains focused
// on protocol state. These re-exports preserve the production import surface.
export {
  initializeLSPManager,
  getLSPManager,
  getLSPManagerForFile,
  releaseLSPWorkspaceOwner,
  shutdownLSPManager,
  stopLSPWorkspaceIdleReaper,
} from './workspaceLifecycle';
export { lspOwnerIdForSession } from './ownerKeys';

export function checkLSPServerInstalled(serverName: string): boolean {
  const config = defaultLSPConfigs.find((c) => c.name === serverName);
  if (config) {
    return isCommandAvailable(config.command);
  }
  return false;
}
