import { useCallback, type MouseEvent } from 'react';
import { UI } from '@shared/constants';

// Both the keyed action and the whole composer (project → chat) can remount after Send.
let lastSendTime: number | undefined;

export function useSendDoubleClickGuard() {
  return useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (event.detail === 0) return;

    const { timeStamp } = event.nativeEvent;
    if (lastSendTime !== undefined && timeStamp - lastSendTime < UI.SEND_DOUBLE_CLICK_WINDOW_MS) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (event.target instanceof Element && event.target.closest('button[type="submit"]:enabled')) {
      lastSendTime = timeStamp;
    }
  }, []);
}
