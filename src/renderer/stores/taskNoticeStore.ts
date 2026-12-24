import { create } from 'zustand';
import { OS_NOTIFICATION_TIMEOUTS } from '@shared/constants';
import { getOsNotificationPermissionSnapshot } from '../utils/osNotification';
import { isSecondaryPageActive } from '../utils/secondaryPageActive';
import { isTaskTerminalStatus } from '../utils/agentActivity';
import { useAppStore } from './appStore';
import { useBackgroundTaskStore } from './backgroundTaskStore';
import { useSessionStore } from './sessionStore';
import { useWorkbenchFocusStore } from './workbenchFocusStore';

interface Completion {
  id: string;
  sessionId: string;
  title: string;
  duration?: string;
  open: () => void;
}

interface TaskNoticeState {
  items: Completion[];
  offer: boolean;
  complete: (item: Completion) => void;
  read: (sessionId: string) => void;
  dismiss: () => void;
  pause: () => void;
  resume: () => void;
}

function isViewingChatSession(sessionId: string): boolean {
  return Boolean(sessionId)
    && !isSecondaryPageActive(useAppStore.getState())
    && !useWorkbenchFocusStore.getState().workbenchFocused
    && useSessionStore.getState().currentSessionId === sessionId;
}

function hasLiveBackgroundTasks(sessionId: string): boolean {
  if (!sessionId) return false;
  return useBackgroundTaskStore.getState().tasks.some(
    (task) => task.sessionId === sessionId && !isTaskTerminalStatus(task.status),
  );
}

export const useTaskNoticeStore = create<TaskNoticeState>((set, get) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = 0;
  let remaining = 0;
  let paused = false;
  const schedule = () => {
    if (paused || timer !== undefined || !get().items.length) return;
    started = Date.now();
    timer = setTimeout(get().dismiss, remaining);
  };
  return {
    items: [],
    offer: false,
    complete(item) {
      if (isViewingChatSession(item.sessionId)) return;
      if (hasLiveBackgroundTasks(item.sessionId)) return;
      if (get().items.some((entry) => entry.id === item.id)) return;
      clearTimeout(timer);
      timer = undefined;
      remaining = OS_NOTIFICATION_TIMEOUTS.COMPLETION_NOTICE_MS;
      set({ items: [...get().items, item] });
      schedule();
    },
    read(sessionId) {
      const items = get().items.filter((item) => item.sessionId !== sessionId);
      if (items.length === get().items.length) return;
      if (items.length) set({ items });
      else get().dismiss();
    },
    dismiss() {
      clearTimeout(timer);
      timer = undefined;
      paused = false;
      if (get().items.length) set({ items: [] });
      else set({ offer: false });
    },
    pause() {
      paused = true;
      if (timer === undefined) return;
      remaining = Math.max(0, remaining - (Date.now() - started));
      clearTimeout(timer);
      timer = undefined;
    },
    resume() {
      paused = false;
      schedule();
    },
  };
});

const OFFER_KEY = 'neo:desktop-notification-offer-seen';

export async function offerDesktopNotifications(): Promise<void> {
  if (localStorage.getItem(OFFER_KEY)) return;
  const snapshot = await getOsNotificationPermissionSnapshot();
  if (snapshot.platform !== 'macos' || snapshot.permission !== 'denied'
    || localStorage.getItem(OFFER_KEY) || useTaskNoticeStore.getState().items.length) return;
  localStorage.setItem(OFFER_KEY, '1');
  useTaskNoticeStore.setState({ offer: true });
}
