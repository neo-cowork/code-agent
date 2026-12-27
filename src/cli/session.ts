// ============================================================================
// CLI Session Manager - 独立于 Electron 的会话管理
// ============================================================================

import { getCLIDatabase, type StoredSession, type CLIDatabaseService } from './database';
import {
  parseGoalNoticeMessageId,
  type Session,
  type Message,
  type ModelConfig,
  type TodoItem,
} from '../shared/contract';
import { stampAssistantMessageCorrelation } from '../host/session/assistantCorrelation';
import { trackPendingSessionTitle } from '../host/session/pendingSessionTitle';
import { readSqliteErrorCode } from '../host/services/core/database/sqliteErrors';
import {
  resolveSessionTitle,
  type SessionTitleModelAnswer,
  isProvisionalAutoTitle,
  sessionTitleSource,
} from '../shared/sessionTitlePlaceholder';
import crypto from 'crypto';
import { createLogger } from '../host/services/infra/logger';
import { initMemorySessionTitle } from '../host/services/infra/sessionFolderName';

const logger = createLogger('CLI-Session');

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

export interface SessionWithMessages extends Session {
  messages: Message[];
  todos: TodoItem[];
  messageCount: number;
}

export interface SessionCreateOptions {
  title?: string;
  modelConfig: ModelConfig;
  workingDirectory?: string;
  /** 建行时写入的归属用户；缺省 NULL（纯 CLI 无登录）。 */
  userId?: string | null;
  /** 建行时写入的项目归属；之后分支会继承它，所以必须在建行时给。 */
  projectId?: string | null;
}

export interface SessionScopedMessageOptions extends SessionCreateOptions {
  setCurrent?: boolean;
}

// ----------------------------------------------------------------------------
// CLI Session Manager
// ----------------------------------------------------------------------------

export class CLISessionManager {
  private currentSessionId: string | null = null;
  private sessionCache: Map<string, SessionWithMessages> = new Map();
  private _db: CLIDatabaseService | null = null;
  private _dbChecked = false;

  constructor() {
    // 不在构造函数中获取 DB 引用，避免在 DB 初始化完成前创建竞态
    // DB 引用在首次使用时懒加载
  }

  /**
   * 获取数据库实例（懒加载）
   */
  private getDb(): CLIDatabaseService | null {
    if (!this._dbChecked || !this._db) {
      try {
        this._db = getCLIDatabase();
        this._dbChecked = true;
      } catch {
        if (!this._dbChecked) {
          this._dbChecked = true;
          // Silently fall back to memory mode — expected in CLI
        }
      }
    }
    return this._db;
  }

  /**
   * 检查数据库是否可用
   */
  private isDatabaseAvailable(): boolean {
    const db = this.getDb();
    return db?.isInitialized ?? false;
  }

  /**
   * 确保数据库就绪（自愈初始化）。
   *
   * 打包态 webServer 里本管理器可能在 CLIDatabaseService.initialize() 从未被调用的
   * 上下文中使用——此前 isDatabaseAvailable() 恒 false，所有消息读写被**静默旁路**
   * （无错无日志，drain 派发轮的 assistant 回复因此人间蒸发，2026-07-20 真机取证）。
   * initialize() 幂等（内部复用 _initPromise），这里按需触发并等待；只有真正的
   * 初始化失败才告警——getDb() 为 null 的纯内存模式（CLI 无库）仍是合法静默路径。
   */
  private async ensureDbReady(): Promise<boolean> {
    const db = this.getDb();
    if (!db) return false;
    if (db.isInitialized) return true;
    try {
      await db.initialize();
    } catch (error) {
      console.warn('[SessionManager] Database self-init failed; persistence skipped:', (error as Error).message);
    }
    return db.isInitialized;
  }

  private isDuplicateMessageError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('UNIQUE constraint failed: messages.id');
  }

  private ensureSession(sessionId: string, options: SessionCreateOptions): void {
    if (!this.isDatabaseAvailable()) return;

    const db = this.getDb()!;
    if (db.getSession(sessionId)) return;

    const now = Date.now();
    db.createSession({
      id: sessionId,
      ...(options.userId ? { userId: options.userId } : {}),
      title: options.title || this.generateSessionTitle(),
      modelConfig: options.modelConfig,
      workingDirectory: options.workingDirectory,
      ...(options.projectId ? { projectId: options.projectId } : {}),
      createdAt: now,
      updatedAt: now,
    });
  }

  // --------------------------------------------------------------------------
  // Session CRUD
  // --------------------------------------------------------------------------

  /**
   * 创建新会话
   */
  async createSession(options: SessionCreateOptions): Promise<Session> {
    const now = Date.now();

    const session: Session = {
      id: `cli_session_${now}_${crypto.randomUUID().split('-')[0]}`,
      title: options.title || this.generateSessionTitle(),
      modelConfig: options.modelConfig,
      workingDirectory: options.workingDirectory,
      createdAt: now,
      updatedAt: now,
    };

    // 数据库可用时持久化，否则只存内存
    if (await this.ensureDbReady()) {
      try {
        this.getDb()!.createSession(session);
      } catch (error) {
        console.warn('[SessionManager] Failed to persist session:', (error as Error).message);
      }
    }
    return session;
  }

  /**
   * 获取会话（带消息）
   */
  async getSession(sessionId: string, messageLimit: number = 100): Promise<SessionWithMessages | null> {
    // 全量读取用于整会话压缩，不能复用默认 100 条的恢复窗口。
    if (messageLimit !== Number.MAX_SAFE_INTEGER && this.sessionCache.has(sessionId)) {
      return this.sessionCache.get(sessionId)!;
    }

    // 数据库不可用时返回 null
    if (!(await this.ensureDbReady())) {
      return null;
    }

    const storedSession = this.getDb()!.getSession(sessionId);
    if (!storedSession) return null;

    // 会话恢复从不可变账本派生；messages 仅保留为兼容缓存与同步投影。
    const messages = this.getDb()!.getMessagesForLoad(sessionId, messageLimit);
    const todos = this.getDb()!.getTodos(sessionId);

    const sessionWithMessages: SessionWithMessages = {
      ...storedSession,
      messages,
      todos,
      messageCount: messages.length,
    };

    // 缓存
    if (messageLimit !== Number.MAX_SAFE_INTEGER) {
      this.sessionCache.set(sessionId, sessionWithMessages);
    }

    return sessionWithMessages;
  }

  getSessionMetadata(sessionId: string): Record<string, unknown> | undefined {
    return this.getDb()?.getSession(sessionId)?.metadata;
  }

  getSessionTitle(sessionId: string): string | undefined {
    return this.getDb()?.getSession(sessionId)?.title;
  }

  /**
   * 列出所有会话
   */
  async listSessions(limit: number = 50, offset: number = 0): Promise<StoredSession[]> {
    if (!(await this.ensureDbReady())) {
      return [];
    }
    return this.getDb()!.listSessions(limit, offset);
  }

  /**
   * 更新会话
   */
  async updateSession(
    sessionId: string,
    updates: Partial<Session>,
    options?: { broadcastTitle?: boolean },
  ): Promise<void> {
    let persisted = false;
    if (await this.ensureDbReady()) {
      try {
        this.getDb()!.updateSession(sessionId, updates);
        persisted = true;
        this.pushTitleToCloud(sessionId, updates);
        await this.syncTelemetrySessionTitle(sessionId, updates);
      } catch (error) {
        console.warn('[SessionManager] Failed to update session:', (error as Error).message);
      }
    }

    // 更新缓存
    if (this.sessionCache.has(sessionId)) {
      const cached = this.sessionCache.get(sessionId)!;
      Object.assign(cached, updates, { updatedAt: Date.now() });
    }

    // web 构建走本类，不经过 host SessionManager.notifySessionUpdated。
    // 标题落库后立刻推到 renderer 总线，侧栏不必等本轮结束或整页刷新。
    const title = typeof updates.title === 'string' ? updates.title : '';
    if (persisted && title.trim() && options?.broadcastTitle !== false) {
      this.broadcastSessionTitle(sessionId, title);
    }
  }

  /** 懒加载：纯 CLI 启动不拉 window bridge；没有订阅者时 emit 是静默空操作。导入或发送失败只留痕，不阻断改名。 */
  private broadcastSessionTitle(sessionId: string, title: string): void {
    void import('../host/platform/windowBridge')
      .then(({ broadcastToRenderer }) => {
        broadcastToRenderer('session:updated', { sessionId, updates: { title } });
      })
      .catch((error: unknown) => {
        logger.warn('session title broadcast failed', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /** web 构建走本类而非 host SessionManager：标题变更同样回写云端行（懒加载，CLI 启动不拉起 supabase 栈）。 */
  private pushTitleToCloud(sessionId: string, updates: Partial<Session>): void {
    if (typeof updates.title !== 'string' || !updates.title.trim()) return;
    const title = updates.title;
    void import('../host/services/infra/sessionTitleCloudPush')
      .then((m) => {
        try {
          m.pushSessionTitleToCloud(sessionId, title);
        } catch (error) {
          logger.warn('session title cloud push failed: push call threw', {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })
      .catch((error: unknown) => {
        logger.warn('session title cloud push failed: module import failed', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /**
   * N-TELEMETRY-SESSION-TITLE-STALE：标题变更（改名/首条消息派生标题）同步回遥测表，
   * 遥测写入在 storage 层过 guardTelemetryText。懒加载 host 模块，避免 CLI 启动时拉起遥测栈。
   */
  private async syncTelemetrySessionTitle(sessionId: string, updates: Partial<Session>): Promise<void> {
    if (typeof updates.title !== 'string' || !updates.title.trim()) return;
    try {
      const { getTelemetryCollector } = await import('../host/telemetry/telemetryCollector');
      getTelemetryCollector().updateSessionTitle(sessionId, updates.title);
    } catch (error) {
      console.warn('[SessionManager] Failed to sync telemetry session title:', (error as Error).message);
    }
  }

  /**
   * 删除会话
   */
  async deleteSession(sessionId: string): Promise<void> {
    // CLI/web fallback 也可能删到同一 conversation id；先删本机终态帧，失败则保留会话。
    const { deleteTerminalFramesForConversation } = await import(
      '../host/services/surfaceExecution/TerminalFrameStore'
    );
    await deleteTerminalFramesForConversation(sessionId);
    if (await this.ensureDbReady()) {
      try {
        this.getDb()!.deleteSession(sessionId);
      } catch (error) {
        console.warn('[SessionManager] Failed to delete session:', (error as Error).message);
      }
    }
    this.sessionCache.delete(sessionId);
  }

  // --------------------------------------------------------------------------
  // Current Session Management
  // --------------------------------------------------------------------------

  /**
   * 设置当前会话
   */
  setCurrentSession(sessionId: string): void {
    this.currentSessionId = sessionId;
  }

  /**
   * 获取当前会话 ID
   */
  getCurrentSessionId(): string | null {
    return this.currentSessionId;
  }

  /**
   * 获取当前会话
   */
  async getCurrentSession(): Promise<SessionWithMessages | null> {
    if (!this.currentSessionId) return null;
    return this.getSession(this.currentSessionId);
  }

  /**
   * 创建或获取当前会话
   * 如果没有当前会话，则创建一个新的
   */
  async getOrCreateCurrentSession(options: SessionCreateOptions): Promise<Session> {
    if (this.currentSessionId) {
      const existing = await this.getSession(this.currentSessionId);
      if (existing) {
        return existing;
      }
    }

    // 创建新会话
    const session = await this.createSession(options);
    this.setCurrentSession(session.id);
    return session;
  }

  // --------------------------------------------------------------------------
  // Message Management
  // --------------------------------------------------------------------------

  /**
   * 添加消息到当前会话
   */
  async addMessage(message: Message): Promise<void> {
    if (!this.currentSessionId) {
      throw new Error('No current session');
    }

    await this.addMessageToSession(this.currentSessionId, message);
  }

  /**
   * 添加消息到指定会话（支持 Web/CLI 复用 AgentLoop 时不依赖 currentSessionId）
   */
  async addMessageToSession(
    sessionId: string,
    message: Message,
    options?: SessionScopedMessageOptions,
  ): Promise<void> {
    if (!sessionId) {
      throw new Error('No session id');
    }

    if (options) {
      this.ensureSession(sessionId, options);
      if (options.setCurrent) {
        this.setCurrentSession(sessionId);
      }
    }

    stampAssistantMessageCorrelation(message);

    // 数据库可用时持久化。只有新插入才允许派生标题；重复落库走 update，不重命名。
    let inserted = false;
    if (await this.ensureDbReady()) {
      const db = this.getDb();
      if (db) {
        try {
          db.addMessage(sessionId, message);
          inserted = true;
        } catch (error) {
          if (this.isDuplicateMessageError(error)) {
            // Fixed goal-card ids are append-only; do not update the conflicting row or cache.
            if (message.metadata?.goalNotice || parseGoalNoticeMessageId(message.id)) throw error;
            if (typeof db.updateMessageForSession === 'function') {
              db.updateMessageForSession(sessionId, message.id, message);
            } else {
              // 兼容旧的两参数据库适配器；生产 CLIDatabaseService 始终走上面的 scoped 入口。
              db.updateMessage(message.id, message);
            }
          } else {
            // addMessage 内部已对 SQLITE_BUSY 自动重试（issue #1992）；走到这里即最终失败，必须结构化留痕。
            console.warn('[SessionManager] Failed to persist message', {
              code: 'SESSION_MESSAGE_PERSIST_FAILED',
              sessionId,
              messageId: message.id,
              sqliteCode: readSqliteErrorCode(error) || undefined,
              error: (error as Error).message,
            });
          }
        }
      }
    }

    // 更新缓存
    if (this.sessionCache.has(sessionId)) {
      const cached = this.sessionCache.get(sessionId)!;
      const existingIndex = cached.messages.findIndex((cachedMessage) => cachedMessage.id === message.id);
      if (existingIndex >= 0) {
        cached.messages[existingIndex] = { ...cached.messages[existingIndex], ...message };
      } else {
        cached.messages.push(message);
      }
      cached.messageCount = cached.messages.length;
      cached.updatedAt = Date.now();
    }

    // 新插入的可见用户消息才派生标题。fire-and-forget，不阻塞主推理链路。
    if (
      inserted
      && message.role === 'user'
      && !message.isMeta
      && message.visibility !== 'rewound'
      && typeof message.content === 'string'
      && message.content.trim()
    ) {
      trackPendingSessionTitle(
        sessionId,
        this.maybeUpdateTitle(sessionId, message.content).catch((error: unknown) => {
          logger.warn('session title generation failed', {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }),
      );
    }
  }

  /** 替换压缩后的会话投影，同时更新内存缓存。 */
  async replaceMessages(sessionId: string, messages: Message[]): Promise<void> {
    const db = this.getDb();
    if (db) {
      if (!(await this.ensureDbReady())) throw new Error('session_database_unavailable');
      db.replaceMessages(sessionId, messages);
    }
    const cached = this.sessionCache.get(sessionId);
    if (cached) {
      cached.messages = [...messages];
      cached.messageCount = messages.length;
      cached.updatedAt = Date.now();
    }
  }

  /** 获取会话消息。 */
  async getMessages(sessionId: string, limit?: number): Promise<Message[]> {
    if (!(await this.ensureDbReady())) {
      return [];
    }
    return this.getDb()!.getMessages(sessionId, limit);
  }

  /**
   * 本管理器当前能否真正持久化。
   *
   * 打包态 webServer 里 CLI DB 可能永远初始化失败（如 better-sqlite3 依赖链缺
   * 'bindings'，2026-07-20 真机取证）——此时消费方（webSessionStore）必须回退到
   * infra 直写而不是把消息交给一个只会静默丢弃的后端。
   */
  async isPersistent(): Promise<boolean> {
    return this.ensureDbReady();
  }

  /**
   * 获取最近消息
   */
  async getRecentMessages(sessionId: string, count: number): Promise<Message[]> {
    if (!(await this.ensureDbReady())) {
      return [];
    }
    return this.getDb()!.getRecentMessages(sessionId, count);
  }

  // --------------------------------------------------------------------------
  // Todo Management
  // --------------------------------------------------------------------------

  /**
   * 保存待办事项
   */
  async saveTodos(todos: TodoItem[]): Promise<void> {
    if (!this.currentSessionId) return;

    if (await this.ensureDbReady()) {
      try {
        this.getDb()!.saveTodos(this.currentSessionId, todos);
      } catch (error) {
        console.warn('[SessionManager] Failed to save todos:', (error as Error).message);
      }
    }

    // 更新缓存
    if (this.sessionCache.has(this.currentSessionId)) {
      const cached = this.sessionCache.get(this.currentSessionId)!;
      cached.todos = todos;
    }
  }

  /**
   * 获取待办事项
   */
  async getTodos(sessionId: string): Promise<TodoItem[]> {
    if (!(await this.ensureDbReady())) {
      return [];
    }
    return this.getDb()!.getTodos(sessionId);
  }

  // --------------------------------------------------------------------------
  // Session Restoration
  // --------------------------------------------------------------------------

  /**
   * 恢复会话
   */
  async restoreSession(sessionId: string): Promise<SessionWithMessages | null> {
    const session = await this.getSession(sessionId);
    if (!session) return null;

    this.setCurrentSession(sessionId);
    return session;
  }

  /**
   * 获取最近的会话（用于自动恢复）
   */
  async getMostRecentSession(): Promise<StoredSession | null> {
    const sessions = await this.listSessions(1);
    return sessions[0] || null;
  }

  // --------------------------------------------------------------------------
  // Utility
  // --------------------------------------------------------------------------

  /**
   * 生成会话标题
   */
  private generateSessionTitle(): string {
    const now = new Date();
    return `CLI Session ${now.toLocaleDateString()} ${now.toLocaleTimeString()}`;
  }

  /**
   * 按指定会话的第一条可见用户消息派生标题。小模型返回后重读，仍是占位才落笔。
   */
  private async maybeUpdateTitle(sessionId: string, firstMessage: string): Promise<void> {
    const session = await this.getSession(sessionId);
    if (!session) return;
    const uiLanguage = await this.readUiLanguage();
    const titleSource = sessionTitleSource(firstMessage, uiLanguage);
    // 只剩恢复提示（含截断残留）：不起标题也不落 Appshot 固定名，会话保留占位。
    if (!titleSource.trim()) return;
    // web 预写层的「prompt 头 + ...」临时档也是自动产物，智能标题照常替换。
    if (session.messageCount > 1 || !isProvisionalAutoTitle(session.title, titleSource)) return;

    const title = await initMemorySessionTitle(titleSource, session.workingDirectory)
      ?? await resolveSessionTitle(titleSource, uiLanguage, (strict) => this.generateSmartTitle(titleSource, strict), logger);

    const latest = await this.getSession(sessionId);
    if (!latest || !isProvisionalAutoTitle(latest.title, titleSource)) return;

    await this.updateSession(sessionId, { title });
  }

  private async readUiLanguage(): Promise<'zh' | 'en'> {
    try {
      const { getConfigService } = await import('./bootstrap');
      return getConfigService().getSettings().ui.language === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  }

  /**
   * 使用小模型生成智能会话标题
   * 模型不可用 / 无产出由 resolveSessionTitle 降级并留痕
   */
  private async generateSmartTitle(message: string, strict = false): Promise<SessionTitleModelAnswer> {
    try {
      const { quickTask, isQuickModelAvailable } = await import('../host/model/quickModel');
      if (!isQuickModelAvailable()) return { title: null, unavailable: true };
      const { buildSessionTitlePrompt } = await import('../shared/sessionTitlePrompt');
      const { getConfigService } = await import('./bootstrap');

      // 截取前 500 字符避免 prompt 太长
      const truncated = message.length > 500 ? message.slice(0, 500) + '...' : message;

      let uiLanguage: 'zh' | 'en' = 'zh';
      try { uiLanguage = getConfigService().getSettings().ui.language === 'en' ? 'en' : 'zh'; } catch { /* 读不到按中文 */ }
      const result = await quickTask(buildSessionTitlePrompt(truncated, uiLanguage, strict));

      if (result.success && result.content) {
        // 清理：去引号、去标点、限长
        let title = result.content.trim()
          .replace(/^["'「『]|["'」』]$/g, '')
          .replace(/[。！？.!?]$/g, '');
        if (title.length > 50) title = title.slice(0, 50) + '...';
        if (title.length >= 2) return { title };
      }
      return { title: null };
    } catch (error) {
      logger.warn('smart title generation failed', { error: String(error) });
      return { title: null };
    }
  }

  /**
   * 清除会话缓存
   */
  clearCache(): void {
    this.sessionCache.clear();
  }

  /**
   * 导出会话
   */
  async exportSession(sessionId: string): Promise<SessionWithMessages | null> {
    return this.getSession(sessionId);
  }
}

// ----------------------------------------------------------------------------
// Singleton
// ----------------------------------------------------------------------------

let sessionManagerInstance: CLISessionManager | null = null;

export function getCLISessionManager(): CLISessionManager {
  if (!sessionManagerInstance) {
    sessionManagerInstance = new CLISessionManager();
  }
  return sessionManagerInstance;
}
