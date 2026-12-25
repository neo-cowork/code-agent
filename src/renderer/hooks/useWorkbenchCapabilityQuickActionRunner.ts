import { getConnectorDeniedRecovery } from '../utils/connectorDeniedRecovery';
import { useCallback, useMemo } from 'react';
import { create } from 'zustand';
import { IPC_DOMAINS } from '@shared/ipc';
import { getBuiltinMcpCatalogPayload } from '@shared/constants/mcpCatalog';
import { useAppStore } from '../stores/appStore';
import { defaultLanguage, languages, type Language } from '../i18n';
import { quickActionRunnerCopy } from '../i18n/timeCapabilityCopy';
import { localizeMcpCatalog } from '../utils/catalogText';
import { getMcpServiceName } from '../utils/getRegisteredServiceName';
import { useComposerStore } from '../stores/composerStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSkillStore } from '../stores/skillStore';
import { requestMcpStatusReload } from './useMcpStatus';
import ipcService from '../services/ipcService';
import type { WorkbenchCapabilityRegistryItem } from '../utils/workbenchCapabilityRegistry';
import {
  runWorkbenchCapabilityQuickAction,
  type WorkbenchQuickAction,
  type WorkbenchQuickActionCompletion,
} from '../utils/workbenchQuickActions';

const QUICK_ACTION_FEEDBACK_TTL_MS = 10_000;
const GLOBAL_QUICK_ACTION_SESSION_KEY = '__global__';
const EMPTY_ACTION_ERRORS = Object.freeze({}) as Record<string, string>;
const EMPTY_ERROR_ENTRIES = Object.freeze({}) as Record<string, QuickActionErrorEntry>;
const EMPTY_COMPLETED_ACTIONS = Object.freeze({}) as Record<string, WorkbenchQuickActionCompletion>;

type QuickActionErrorEntry =
  | { kind: 'reconnect_failed'; serverId: string }
  | { kind: 'sign_out_failed'; serverId: string }
  | { kind: 'not_completed' }
  | { kind: 'action_failed' }
  | { kind: 'host_message'; message: string };

class QuickActionLocalError extends Error {
  constructor(readonly entry: Exclude<QuickActionErrorEntry, { kind: 'host_message' }>) {
    super(entry.kind);
  }
}

function formatQuickActionErrorEntry(entry: QuickActionErrorEntry, language: Language): string {
  const copy = quickActionRunnerCopy[language];
  if (entry.kind === 'host_message') {
    return entry.message;
  }
  if (entry.kind === 'not_completed') {
    return copy.notCompleted;
  }
  if (entry.kind === 'action_failed') {
    return copy.actionFailed;
  }
  const catalogServers = localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language).servers;
  const displayName = getMcpServiceName(entry.serverId, catalogServers, languages[language].settings.mcp.grid);
  return entry.kind === 'reconnect_failed'
    ? copy.reconnectFailed(displayName)
    : copy.signOutFailed(displayName);
}

function formatQuickActionErrors(
  entries: Record<string, QuickActionErrorEntry>,
  language: Language,
): Record<string, string> {
  const keys = Object.keys(entries);
  if (keys.length === 0) {
    return EMPTY_ACTION_ERRORS;
  }
  const formatted: Record<string, string> = {};
  for (const key of keys) {
    formatted[key] = formatQuickActionErrorEntry(entries[key], language);
  }
  return formatted;
}

interface WorkbenchCapabilityQuickActionState {
  runningActionKeys: Record<string, string | null>;
  actionErrorsBySession: Record<string, Record<string, QuickActionErrorEntry>>;
  completedActionsBySession: Record<string, Record<string, WorkbenchQuickActionCompletion>>;
  setRunningActionKey: (sessionKey: string, value: string | null) => void;
  clearActionError: (sessionKey: string, capabilityKey: string) => void;
  setActionError: (sessionKey: string, capabilityKey: string, entry: QuickActionErrorEntry) => void;
  setCompletedAction: (
    sessionKey: string,
    capabilityKey: string,
    completion: WorkbenchQuickActionCompletion,
  ) => void;
  clearCompletedAction: (sessionKey: string, capabilityKey: string) => void;
  reset: () => void;
}

const useWorkbenchCapabilityQuickActionState = create<WorkbenchCapabilityQuickActionState>((set) => ({
  runningActionKeys: {},
  actionErrorsBySession: {},
  completedActionsBySession: {},
  setRunningActionKey: (sessionKey, value) => set((state) => ({
    runningActionKeys: {
      ...state.runningActionKeys,
      [sessionKey]: value,
    },
  })),
  clearActionError: (sessionKey, capabilityKey) => set((state) => {
    const currentSessionErrors = state.actionErrorsBySession[sessionKey];
    if (!currentSessionErrors || !(capabilityKey in currentSessionErrors)) {
      return state;
    }

    const nextSessionErrors = { ...currentSessionErrors };
    delete nextSessionErrors[capabilityKey];

    return {
      actionErrorsBySession: {
        ...state.actionErrorsBySession,
        [sessionKey]: nextSessionErrors,
      },
    };
  }),
  setActionError: (sessionKey, capabilityKey, entry) => set((state) => ({
    actionErrorsBySession: {
      ...state.actionErrorsBySession,
      [sessionKey]: {
        ...(state.actionErrorsBySession[sessionKey] || {}),
        [capabilityKey]: entry,
      },
    },
  })),
  setCompletedAction: (sessionKey, capabilityKey, completion) => set((state) => ({
    completedActionsBySession: {
      ...state.completedActionsBySession,
      [sessionKey]: {
        ...(state.completedActionsBySession[sessionKey] || {}),
        [capabilityKey]: completion,
      },
    },
  })),
  clearCompletedAction: (sessionKey, capabilityKey) => set((state) => {
    const currentSessionCompletions = state.completedActionsBySession[sessionKey];
    if (!currentSessionCompletions || !(capabilityKey in currentSessionCompletions)) {
      return state;
    }

    const nextSessionCompletions = { ...currentSessionCompletions };
    delete nextSessionCompletions[capabilityKey];

    return {
      completedActionsBySession: {
        ...state.completedActionsBySession,
        [sessionKey]: nextSessionCompletions,
      },
    };
  }),
  reset: () => set({
    runningActionKeys: {},
    actionErrorsBySession: {},
    completedActionsBySession: {},
  }),
}));

const completionTimers = new Map<string, ReturnType<typeof setTimeout>>();

function getQuickActionSessionKey(sessionId: string | null | undefined): string {
  return sessionId || GLOBAL_QUICK_ACTION_SESSION_KEY;
}

function getQuickActionCompletionTimerKey(sessionKey: string, capabilityKey: string): string {
  return `${sessionKey}:${capabilityKey}`;
}

function scheduleCompletionClear(sessionKey: string, capabilityKey: string) {
  const timerKey = getQuickActionCompletionTimerKey(sessionKey, capabilityKey);
  const existing = completionTimers.get(timerKey);
  if (existing) {
    clearTimeout(existing);
  }

  const timer = setTimeout(() => {
    useWorkbenchCapabilityQuickActionState.getState().clearCompletedAction(sessionKey, capabilityKey);
    completionTimers.delete(timerKey);
  }, QUICK_ACTION_FEEDBACK_TTL_MS);

  completionTimers.set(timerKey, timer);
}

export function __resetWorkbenchCapabilityQuickActionStateForTests(): void {
  completionTimers.forEach((timer) => clearTimeout(timer));
  completionTimers.clear();
  useWorkbenchCapabilityQuickActionState.getState().reset();
}

export function __getWorkbenchCapabilityQuickActionSessionStateForTests(
  sessionId: string | null,
): Pick<WorkbenchCapabilityQuickActionRunner, 'runningActionKey' | 'actionErrors' | 'completedActions'> {
  const sessionKey = getQuickActionSessionKey(sessionId);
  const state = useWorkbenchCapabilityQuickActionState.getState();
  const language = useAppStore.getState?.()?.language ?? defaultLanguage;
  return {
    runningActionKey: state.runningActionKeys[sessionKey] ?? null,
    actionErrors: formatQuickActionErrors(state.actionErrorsBySession[sessionKey] ?? EMPTY_ERROR_ENTRIES, language),
    completedActions: state.completedActionsBySession[sessionKey] ?? {},
  };
}

export interface WorkbenchCapabilityQuickActionRunner {
  runningActionKey: string | null;
  actionErrors: Record<string, string>;
  completedActions: Record<string, WorkbenchQuickActionCompletion>;
  runQuickAction: (
    capability: WorkbenchCapabilityRegistryItem,
    action: WorkbenchQuickAction,
    onCompleted?: () => void,
  ) => Promise<void>;
}

export function useWorkbenchCapabilityQuickActionRunner(): WorkbenchCapabilityQuickActionRunner {
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const selectedConnectorIds = useComposerStore((state) => state.selectedConnectorIds);
  const setSelectedConnectorIds = useComposerStore((state) => state.setSelectedConnectorIds);
  const mountSkill = useSkillStore((state) => state.mountSkill);
  const openSettingsTab = useAppStore((state) => state.openSettingsTab);
  const language = useAppStore((state) => state.language) ?? defaultLanguage;
  const sessionKey = getQuickActionSessionKey(currentSessionId);
  const runningActionKey = useWorkbenchCapabilityQuickActionState((state) => state.runningActionKeys[sessionKey] ?? null);
  const rawActionErrors = useWorkbenchCapabilityQuickActionState((state) => state.actionErrorsBySession[sessionKey] ?? EMPTY_ERROR_ENTRIES);
  const actionErrors = useMemo(
    () => formatQuickActionErrors(rawActionErrors, language),
    [language, rawActionErrors],
  );
  const completedActions = useWorkbenchCapabilityQuickActionState((state) => state.completedActionsBySession[sessionKey] ?? EMPTY_COMPLETED_ACTIONS);

  const runQuickAction = useCallback(async (
    capability: WorkbenchCapabilityRegistryItem,
    action: WorkbenchQuickAction,
    onCompleted?: () => void,
  ) => {
    const nextSessionKey = getQuickActionSessionKey(currentSessionId);
    const store = useWorkbenchCapabilityQuickActionState.getState();
    const actionKey = `${capability.key}:${action.kind}`;
    const timerKey = getQuickActionCompletionTimerKey(nextSessionKey, capability.key);

    store.setRunningActionKey(nextSessionKey, actionKey);
    store.clearActionError(nextSessionKey, capability.key);
    store.clearCompletedAction(nextSessionKey, capability.key);

    const existing = completionTimers.get(timerKey);
    if (existing) {
      clearTimeout(existing);
      completionTimers.delete(timerKey);
    }

    try {
      const completed = await runWorkbenchCapabilityQuickAction(capability, action, {
        mountSkill,
        openSettingsTab,
        reconnectMcpServer: async (serverName) => {
          const result = await ipcService.invokeDomain<{ success: boolean; error?: string }>(
            IPC_DOMAINS.MCP,
            'reconnectServer',
            { serverName },
          );
          if (!result?.success) {
            if (result?.error) {
              throw new Error(result.error);
            }
            throw new QuickActionLocalError({ kind: 'reconnect_failed', serverId: serverName });
          }
          return true;
        },
        signOutMcpServer: async (serverName) => {
          const result = await ipcService.invokeDomain<{ success: boolean; error?: string }>(
            IPC_DOMAINS.MCP,
            'signOutServer',
            { serverName },
          );
          if (!result?.success) {
            if (result?.error) {
              throw new Error(result.error);
            }
            throw new QuickActionLocalError({ kind: 'sign_out_failed', serverId: serverName });
          }
          return true;
        },
        refreshMcpStatus: requestMcpStatusReload,
        retryConnector: async (connectorId) => {
          await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'retry', { connectorId });
          return true;
        },
        probeConnector: async (connectorId) => {
          await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'probe', { connectorId });
          return true;
        },
        repairConnectorPermission: async (connectorId) => {
          await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'repairPermission', { connectorId });
          return true;
        },
        openConnectorSystemSettings: async (connector) => {
          const recovery = getConnectorDeniedRecovery(connector);
          if (!recovery) return false;
          await recovery.open();
          return true;
        },
        disconnectConnector: async (connectorId) => {
          await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'disconnect', { connectorId });
          setSelectedConnectorIds(selectedConnectorIds.filter((id) => id !== connectorId));
          return true;
        },
        removeConnector: async (connectorId) => {
          await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'remove', { connectorId });
          setSelectedConnectorIds(selectedConnectorIds.filter((id) => id !== connectorId));
          return true;
        },
        openConnectorApp: async (connectorId) => {
          await ipcService.invokeDomain(IPC_DOMAINS.CONNECTOR, 'openApp', { connectorId });
          return true;
        },
      });

      if (!completed) {
        useWorkbenchCapabilityQuickActionState
          .getState()
          .setActionError(nextSessionKey, capability.key, { kind: 'not_completed' });
        return;
      }

      useWorkbenchCapabilityQuickActionState
        .getState()
        .setCompletedAction(nextSessionKey, capability.key, {
          kind: action.kind,
          completedAt: Date.now(),
        });
      scheduleCompletionClear(nextSessionKey, capability.key);
    } catch (error) {
      const entry: QuickActionErrorEntry = error instanceof QuickActionLocalError
        ? error.entry
        : error instanceof Error && error.message
          ? { kind: 'host_message', message: error.message }
          : { kind: 'action_failed' };
      useWorkbenchCapabilityQuickActionState
        .getState()
        .setActionError(nextSessionKey, capability.key, entry);
      return;
    } finally {
      useWorkbenchCapabilityQuickActionState
        .getState()
        .setRunningActionKey(nextSessionKey, null);
    }
    onCompleted?.();
  }, [currentSessionId, mountSkill, openSettingsTab, selectedConnectorIds, setSelectedConnectorIds]);

  return {
    runningActionKey,
    actionErrors,
    completedActions,
    runQuickAction,
  };
}
