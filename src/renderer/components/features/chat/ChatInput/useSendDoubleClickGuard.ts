import { useCallback, type MouseEvent } from 'react';
import { UI } from '@shared/constants';

// Both the keyed action and the whole composer (project → chat) can remount after Send.
let lastSend: { timeStamp: number; x: number; y: number } | undefined;

function suppressFollowUp(event: MouseEvent<HTMLDivElement>, samePositionOnly: boolean) {
  if (event.detail === 0 || !lastSend) return false;
  if (event.nativeEvent.timeStamp - lastSend.timeStamp >= UI.SEND_DOUBLE_CLICK_WINDOW_MS) return false;
  if (samePositionOnly && (event.clientX !== lastSend.x || event.clientY !== lastSend.y)) return false;

  event.preventDefault();
  event.stopPropagation();
  return true;
}

export function useSendDoubleClickGuard() {
  const guardActions = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (event.detail === 0 || suppressFollowUp(event, false)) return;
    if (event.target instanceof Element && event.target.closest('button[type="submit"]:enabled')) {
      lastSend = { timeStamp: event.nativeEvent.timeStamp, x: event.clientX, y: event.clientY };
    }
  }, []);

  // Project → chat can put the usage or model control under the stationary pointer.
  const guardSamePosition = useCallback((event: MouseEvent<HTMLDivElement>) => {
    suppressFollowUp(event, true);
  }, []);

  return { guardActions, guardSamePosition };
}
