import { getBlankSessionWindowId, tryClaimBlankSession } from './blankSessionClaim';
import { NEW_CONVERSATION_PLACEHOLDER } from '@shared/i18n/storedLabels';
import type { AppSettings, Session, Message, TodoItem } from '@shared/contract';
import type { AgentEngineSessionMetadata } from '@shared/contract/agentEngine';
import { normalizeAgentEngineSession } from '@shared/contract/agentEngine';
import { deriveSessionWorkbenchSnapshot } from '@shared/contract/sessionWorkspace';
import { IPC_DOMAINS } from '@shared/ipc';
import { createLogger } from '../utils/logger';
import { invokeDomain } from '../services/ipcService';
import { useAppStore } from './appStore';
import { useAppshotsStore } from './appshotsStore';
import { useComposerStore } from './composerStore';
import { isDraftOrSpaceScopeKey, type ComposerScopeKey } from './composerScopeModel';
import { excludeBusySessions, type DraftBusySignals } from './sessionDraftBusyGuard';
import { toast } from '../hooks/useToast';
import { languages } from '../i18n';
import { getSessionTitlePlaceholder } from '../utils/sessionTitlePlaceholder';
import { SESSION_PROJECT_UNAVAILABLE } from '@shared/contract/project';

export { observeSessionDraftUsage } from './sessionDraftBusyGuard';

const logger = createLogger('SessionCreate');

/**
 * 草稿/空间 composer 发起会话时，把发起槽的 skill/pin/专家意图移交给新会话。
 * 已在会话槽内 create 则只 activate 新会话空槽，不抄上一会话配置。
 */
async function handoffComposerScopeIfNeeded(
  sessionId: string,
  sourceScopeKey?: ComposerScopeKey,
): Promise<void> {
  try {
    await useComposerStore.getState().handoffActiveScopeToSession(sessionId, sourceScopeKey);
  } catch (error) {
    logger.warn('Failed to handoff composer scope to new session', { sessionId, error });
  }
}

async function invokeSession<T>(action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(IPC_DOMAINS.SESSION, action, payload);
  if (!response?.success) {
    throw new Error(response?.error?.message || `Session action failed: ${action}`);
  }
  return response.data as T;
}

export function resolveOnboardingDefaultEngine(
  settings: AppSettings | undefined,
  workingDirectory: string | null | undefined,
): Partial<AgentEngineSessionMetadata> | null {
  if (!workingDirectory?.trim()) return null;
  const kind = settings?.onboarding?.defaultEngine;
  if (!kind || kind === 'native') return null;
  const preference = settings?.models?.agentEngines?.[kind];
  return {
    kind,
    model: preference?.defaultModel || undefined,
    cwd: workingDirectory,
  };
}

async function readOnboardingDefaultEngine(
  workingDirectory: string | null | undefined,
): Promise<Partial<AgentEngineSessionMetadata> | null> {
  const response = await window.domainAPI?.invoke<AppSettings>(IPC_DOMAINS.SETTINGS, 'get');
  if (!response?.success) return null;
  return resolveOnboardingDefaultEngine(response.data, workingDirectory);
}

/** Minimal session meta shape used by create (avoids circular import with sessionStore). */
interface SessionCreateMeta extends Session {
  messageCount: number;
  turnCount: number;
}

export interface CreateSessionOptionsInput {
  workingDirectory?: string | null;
  skipBlankReuse?: boolean;
  /** Explicit collaboration space. Passed through to the host create payload. */
  projectId?: string;
  engine?: Partial<AgentEngineSessionMetadata> | null;
  expertRoleId?: string;
  /** Session execution isolation mode ('local' | 'worktree'). */
  executionMode?: Session['executionMode'];
  /** Keep secondary pages mounted while a workflow creates a target session. */
  preserveSecondaryPages?: boolean;
}

function normalizeSession(session: Session & {
  messageCount?: number;
  turnCount?: number;
}): SessionCreateMeta {
  return {
    ...session,
    title: session.title || languages[useAppStore.getState().language].sidebar.unnamedSessionTitle,
    type: session.type || 'chat',
    engine: normalizeAgentEngineSession(session.engine),
    memoryMode: session.memoryMode || 'auto',
    suppressedMemoryEntryIds: session.suppressedMemoryEntryIds || [],
    updatedAt: Number.isFinite(session.updatedAt) ? session.updatedAt : (Number.isFinite(session.createdAt) ? session.createdAt : Date.now()),
    createdAt: Number.isFinite(session.createdAt) ? session.createdAt : Date.now(),
    messageCount: session.messageCount || 0,
    turnCount: session.turnCount || 0,
    workbenchSnapshot: session.workbenchSnapshot || deriveSessionWorkbenchSnapshot([], {
      workingDirectory: session.workingDirectory ?? null,
      locale: useAppStore.getState().language === 'en' ? 'en' : 'zh',
    }),
  };
}

interface SessionCreateStoreSlice extends DraftBusySignals {
  sessions: SessionCreateMeta[];
  currentSessionId: string | null;
  messages: Message[];
  todos: TodoItem[];
  switchSession: (sessionId: string, options?: { force?: boolean; preserveSecondaryPages?: boolean }) => Promise<void>;
  updateSessionEngine: (sessionId: string, engine: Partial<AgentEngineSessionMetadata>) => Promise<void>;
}

export interface SessionCreateDeps {
  get: () => SessionCreateStoreSlice;
  set: (
    partial:
      | Record<string, unknown>
      | ((state: SessionCreateStoreSlice) => Record<string, unknown>),
  ) => void;
  invalidatePendingSessionSwitches: () => void;
  findReusableNewSessionDraft: (params: {
    sessions: SessionCreateMeta[];
    currentSessionId: string | null;
    messages: Message[];
    todos: TodoItem[];
    workingDirectory?: string | null;
    projectId?: string | null;
  }) => SessionCreateMeta | null;
}

function requestedProjectId(projectId?: string | null): string | undefined {
  const trimmed = projectId?.trim();
  return trimmed || undefined;
}

/** List metadata is only a shortlist; an unknown host response must never authorize reuse. */
async function findVerifiedDraft(
  deps: SessionCreateDeps,
  workingDirectory: string | null,
  projectId?: string | null,
): Promise<SessionCreateMeta | null> {
  const rejected = new Set<string>();
  for (;;) {
    const state = deps.get();
    const candidate = deps.findReusableNewSessionDraft({
      ...state,
      sessions: excludeBusySessions(state.sessions, state.currentSessionId, state.messages, state)
        .filter((session) => !rejected.has(session.id)),
      workingDirectory,
      projectId,
    });
    if (!candidate) return null;
    rejected.add(candidate.id);
    try {
      const messages = await invokeSession<Message[]>('getMessages', { sessionId: candidate.id });
      logger.debug('Draft reuse host check', {
        sessionId: candidate.id, workingDirectory, projectId,
        messageCount: candidate.messageCount, turnCount: candidate.turnCount,
        hostMessageCount: Array.isArray(messages) ? messages.length : null,
      });
      if (!Array.isArray(messages) || messages.length !== 0) continue;
      if (!await tryClaimBlankSession(candidate.id)) return null;
      // Sending, loading and list updates can race the host read. Re-evaluate live state.
      const live = deps.get();
      const stillEmpty = deps.findReusableNewSessionDraft({
        ...live,
        sessions: excludeBusySessions(live.sessions, live.currentSessionId, live.messages, live)
          .filter((session) => session.id === candidate.id),
        workingDirectory,
        projectId,
      });
      if (stillEmpty) return stillEmpty;
    } catch (error) {
      logger.warn('Cannot verify empty draft; creating a fresh session', { sessionId: candidate.id, error });
    }
  }
}

/**
 * Core createSession implementation (extracted from sessionStore for max-lines debt gate).
 * Caller owns the pending-create tracking / isCreatingSession flag.
 */
export async function executeCreateSession(
  deps: SessionCreateDeps,
  title?: string,
  options?: CreateSessionOptionsInput,
): Promise<Session | null> {
  const { get, set, invalidatePendingSessionSwitches } = deps;
  // 新任务级「不用记忆」意图：只在草稿/空间发起时生效（会话内新建是另一台戏，
  // 档位真源在 host 侧 session.memoryMode）。发起后 handoff 会清掉槽内标记。
  const composerState = useComposerStore.getState();
  const initialScopeKey = composerState.activeScopeKey;
  const initiatedFromDraftOrSpace = isDraftOrSpaceScopeKey(initialScopeKey);
  const memoryOffIntent = initiatedFromDraftOrSpace
    && composerState.draftMemoryOff === true;
  // 普通新建会话回到会话区；工作流创建目标会话时保留宿主页面，
  // 这样后续失败仍能在提交入口显示错误。
  if (!options?.preserveSecondaryPages) {
    const app = useAppStore.getState();
    // Settings is an overlay. Exit directly to chat even when it has a return target.
    if (app.showSettings) app.setShowSettings(false);
    else app.closeSecondaryPages();
  }
  try {
    // appStore.workingDirectory mirrors the active session. Reusing it implicitly would bind a
    // plain new chat to the previous chat's planned 任务_MMDD_ folder. Workspace/group entry
    // points opt in by passing workingDirectory explicitly; every other new chat starts folderless.
    const newSessionWorkingDirectory = options?.workingDirectory ?? null;
    const newSessionProjectId = requestedProjectId(options?.projectId);
    const onboardingDefaultEnginePromise = !options?.engine
      ? readOnboardingDefaultEngine(newSessionWorkingDirectory).catch(() => null)
      : Promise.resolve(null);
    const requestedTitle = title?.trim();
    const nextTitle = !requestedTitle || requestedTitle === languages.en.sidebar.newSessionTitle
      ? NEW_CONVERSATION_PLACEHOLDER : requestedTitle;
    const wantsIsolatedWorktree = options?.executionMode === 'worktree';
    if (!options?.skipBlankReuse && !wantsIsolatedWorktree && getSessionTitlePlaceholder(nextTitle, useAppStore.getState().language) !== null) {
      useAppshotsStore.getState().clear();
      const onboardingDefaultEngine = await onboardingDefaultEnginePromise;
      let verifiedDraft = await findVerifiedDraft(deps, newSessionWorkingDirectory, newSessionProjectId);
      if (verifiedDraft && get().currentSessionId !== verifiedDraft.id) {
        await (options?.preserveSecondaryPages
          ? get().switchSession(verifiedDraft.id, { preserveSecondaryPages: true })
          : get().switchSession(verifiedDraft.id));
        // load can observe a message that arrived after getMessages; never land there as "new".
        const live = get();
        if (excludeBusySessions([verifiedDraft], live.currentSessionId, live.messages, live).length === 0) {
          verifiedDraft = null;
        }
      } else if (verifiedDraft) {
        useAppStore.getState().requestComposerFocus();
      }
      const reusableSession = verifiedDraft;
      if (reusableSession) {
        logger.debug('Reusing verified empty draft', {
          sessionId: reusableSession.id, title: nextTitle, workingDirectory: newSessionWorkingDirectory,
        });
        if (
          !options?.engine &&
          onboardingDefaultEngine &&
          normalizeAgentEngineSession(reusableSession.engine).kind === 'native'
        ) {
          try {
            await get().updateSessionEngine(reusableSession.id, onboardingDefaultEngine);
          } catch {
            logger.warn('Failed to apply onboarding engine to reused draft, falling back to native');
          }
        }
        useAppStore.getState().setWorkingDirectory(reusableSession.workingDirectory ?? null);
        // 草稿/空间槽上「新任务」复用空白会话：同样移交 pin/专家/技能意图
        // switchSession 可能已把 activeScopeKey 切到会话槽，优先使用发起时捕获的源槽
        const reuseSourceKey = initiatedFromDraftOrSpace
          ? initialScopeKey
          : useComposerStore.getState().activeScopeKey;
        if (isDraftOrSpaceScopeKey(reuseSourceKey)) {
          await handoffComposerScopeIfNeeded(reusableSession.id, reuseSourceKey);
        }
        // 复用空白草稿时刷新时间戳，避免侧边栏显示旧草稿的"3 天前"。
        // 「不用记忆」意图同样要落上：复用绕过了 create 载荷路径，空白会话
        // （0 消息）尚可改档，直接补一次 update，失败只降级不阻断。
        let reusedMemoryMode = reusableSession.memoryMode || 'auto';
        if (memoryOffIntent && reusedMemoryMode !== 'off') {
          try {
            await invokeSession('update', {
              sessionId: reusableSession.id,
              updates: { memoryMode: 'off' },
            });
            reusedMemoryMode = 'off';
          } catch (error) {
            logger.warn('Failed to apply memory-off to reused draft', {
              sessionId: reusableSession.id,
              error,
            });
          }
        }
        try {
          await invokeDomain(IPC_DOMAINS.AGENT, 'applyNewTaskPermissionModeToDraft', { sessionId: reusableSession.id });
        } catch (error) {
          logger.warn('Failed to apply permission mode to reused draft', { sessionId: reusableSession.id, error });
        }
        set((state) => ({
          isLoading: false,
          error: null,
          sessions: state.sessions.map((s) => (
            s.id === reusableSession.id
              ? normalizeSession({ ...s, memoryMode: reusedMemoryMode, updatedAt: Date.now() })
              : s
          )),
        }));
        return reusableSession;
      }
    }

    // 记录上一个会话的 engine，外部引擎（Codex/Claude）选择在新会话创建后继承
    const previousSessionId = get().currentSessionId;
    const previousEngine = get().sessions.find((s) => s.id === previousSessionId)?.engine;

    set({ isLoading: true, error: null });
    const session = await invokeSession<Session | null>('create', {
      title: nextTitle,
      windowId: getBlankSessionWindowId(),
      workingDirectory: newSessionWorkingDirectory,
      engine: options?.engine ?? null,
      ...(newSessionProjectId ? { projectId: newSessionProjectId } : {}),
      ...(options?.expertRoleId ? { expertRoleId: options.expertRoleId } : {}),
      ...(options?.executionMode === 'worktree' ? { executionMode: 'worktree' as const } : {}),
      // 首句话建会话即带 'off'（无竞态）：host 侧 create 白名单校验后落库
      ...(memoryOffIntent ? { memoryMode: 'off' as const } : {}),
    });
    if (session) {
      const newSessionWithMeta = normalizeSession({
        ...session,
        messageCount: 0,
        turnCount: 0,
      });

      invalidatePendingSessionSwitches();
      useAppStore.getState().setWorkingDirectory(newSessionWithMeta.workingDirectory ?? null);
      // 草稿/空间 → 新会话：composer 分槽移交（pin 物化 + 专家 bind + turn 选择）
      // 须在 syncActiveAgent 之前，handoff 会先写 per-session agent map
      const createSourceKey = initiatedFromDraftOrSpace
        ? initialScopeKey
        : useComposerStore.getState().activeScopeKey;
      const handedOffFromDraftOrSpace = isDraftOrSpaceScopeKey(createSourceKey);
      if (handedOffFromDraftOrSpace) {
        await handoffComposerScopeIfNeeded(session.id, createSourceKey);
      }
      // 新会话继承 draft 期（无会话时）的 agent 选择，其余情况从 per-session map 读取。
      // 已 handoff 时 map 已写好，inheritCurrent 再抄一次也无害；空间发起时 previousSessionId
      // 可能仍是旧会话，必须靠 handoff 而非 inheritCurrent。
      useAppStore.getState().syncActiveAgentForSession(session.id, {
        inheritCurrent: !previousSessionId && !handedOffFromDraftOrSpace,
        metadata: newSessionWithMeta.metadata,
      });
      useAppStore.getState().syncWorkbenchForSession(session.id);
      set({
        // host may broadcast SESSION_LIST_UPDATED before create() returns.
        // Keep the optimistic insert at the top without rendering the same id twice.
        sessions: [newSessionWithMeta, ...get().sessions.filter((item) => item.id !== session.id)],
        currentSessionId: session.id,
        messages: [],
        todos: [],
        sessionTasks: [],
        streamSnapshot: null,
        hasOlderMessages: false,
        isLoadingOlder: false,
        isLoading: false,
      });
      useAppStore.getState().setContextHealth(null);

      // 继承上一个会话的外部 engine 选择（后端禁止创建时直接指定外部引擎，
      // 必须走创建后的 select 校验路径：需要工作目录 + 引擎可用，失败则保持 native）
      const inheritedExternalEngine =
        !options?.engine && previousEngine && previousEngine.kind !== 'native'
          ? {
              kind: previousEngine.kind,
              permissionProfile: previousEngine.permissionProfile,
              model: previousEngine.model,
              cwd: previousEngine.cwd ?? newSessionWithMeta.workingDirectory ?? undefined,
            }
          : await onboardingDefaultEnginePromise;
      if (inheritedExternalEngine) {
        try {
          await get().updateSessionEngine(session.id, inheritedExternalEngine);
        } catch {
          logger.warn('Failed to inherit external engine for new session, falling back to native');
        }
      }
      return session;
    }
    return null;
  } catch (error) {
    logger.error('Failed to create session', error);
    const reason = error instanceof Error ? error.message : 'Failed to create session';
    set({ error: reason, isLoading: false });
    const copy = languages[useAppStore.getState().language].sidebar;
    const detail = reason.includes(SESSION_PROJECT_UNAVAILABLE)
      ? copy.sessionProjectUnavailable
      : reason;
    toast.error(`${copy.createSessionFailedPrefix}${detail}`);
    return null;
  }
}
