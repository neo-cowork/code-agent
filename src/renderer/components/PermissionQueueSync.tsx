import { usePermissionQueueEffects } from '../hooks/agent/effects/usePermissionQueueEffects';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';

// Approval events belong to the app shell: secondary pages unmount ChatView.
export function PermissionQueueSync(): null {
  usePermissionQueueEffects({
    currentSessionId: useSessionStore((state) => state.currentSessionId),
    pendingPermissionRequest: useAppStore((state) => state.pendingPermissionRequest),
    pendingPermissionSessionId: useAppStore((state) => state.pendingPermissionSessionId),
    enqueuePermissionRequest: useAppStore((state) => state.enqueuePermissionRequest),
    shiftQueuedPermissionRequest: useAppStore((state) => state.shiftQueuedPermissionRequest),
    setPendingPermissionRequest: useAppStore((state) => state.setPendingPermissionRequest),
  });
  return null;
}
