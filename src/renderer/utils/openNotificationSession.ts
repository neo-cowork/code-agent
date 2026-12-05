import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { useWorkbenchFocusStore } from '../stores/workbenchFocusStore';

export function openNotificationSession(sessionId: string): void {
  const app = useAppStore.getState();
  if (app.showSettings) app.setShowSettings(false);
  useWorkbenchFocusStore.getState().setWorkbenchFocused(false);
  void useSessionStore.getState().switchSession(sessionId);
  app.openWorkbenchTab('task');
  app.setTaskPanelTab('monitor');
}
