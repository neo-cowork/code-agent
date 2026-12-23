import { useComposerStore } from '../stores/composerStore';
import { isDraftOrSpaceScopeKey } from '../stores/composerScopeModel';
import type { ExpertHomeRequest, ExpertHomeResult } from '@shared/contract/expertThread';
import { languages, readStoredLanguage, defaultLanguage } from '../i18n';
import { toast } from '../hooks/useToast';
import { IPC_DOMAINS } from '@shared/ipc';
import { invokeDomain } from '../services/ipcService';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';

export interface InviteExpertOptions {
  /** 开场消息（quickPrompt 点击时传入）；不传则只建绑定会话不发消息 */
  seed?: string;
  /** 会话标题；默认用角色展示名/roleId */
  title?: string;
}

export async function goToExpertThread(roleId: string, options?: InviteExpertOptions): Promise<void> {
  const open = await prepareExpertThread(roleId, options?.title);
  await open?.(options);
}

// Resolve the destination before consuming a persistent suggestion. The returned
// opener is bound to that exact home, so accepting it never prompts a second time.
export async function prepareExpertThread(roleId: string, title?: string) {
  const store = useSessionStore.getState();
  const composer = useComposerStore.getState();
  const request: ExpertHomeRequest = {
    ...(isDraftOrSpaceScopeKey(composer.activeScopeKey) && composer.draftMemoryOff ? { memoryMode: 'off' } : {}),
    roleId, title, workspaceSessionId: store.currentSessionId ?? undefined,
  };
  const resolve = () => invokeDomain<ExpertHomeResult>(IPC_DOMAINS.SESSION, 'resolveExpertHome', request);
  try {
    let result = await resolve();
    if (result.kind === 'choose') {
      const { chooseExpertHome } = await import('../components/features/expert/ExpertHomeChooser');
      const choice = await chooseExpertHome(result.candidates);
      if (!choice) return;
      request.choiceId = choice;
      result = await resolve();
    }
    if (result.kind === 'archivedProject') {
      toast.info(languages[readStoredLanguage() ?? defaultLanguage].expertHome.archived);
      return;
    }
    if (result.kind !== 'home' || !result.sessionId) throw new Error('INVALID_EXPERT_HOME');
    const { sessionId } = result;
    return async (options?: Pick<InviteExpertOptions, 'seed'>) => {
      try {
        const app = useAppStore.getState();
        app.setShowSettings(false);
        app.setShowCapabilityHub(false);
        app.bindAgentForSession(sessionId, roleId);
        await store.switchSession(sessionId);
        if (options?.seed) app.setPendingRoleChatSeed(options.seed);
      } catch {
        showOpenError();
      }
    };
  } catch {
    showOpenError();
  }
}

function showOpenError() {
  toast.error(languages[readStoredLanguage() ?? defaultLanguage].expertHome.error);
}
