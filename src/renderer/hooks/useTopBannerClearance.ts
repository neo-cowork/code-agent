// ============================================================================
// useTopBannerClearance - 动态测量顶栏下方内联状态条底缘，供角落浮层避让
//
// 监听：
//   - notificationEnvFaultStore（异步权限快照挂载/关闭 NotificationEnvStatusBar）
//   - MutationObserver（ModelSetupPendingBanner / ServerConnectionBanner 异步挂载与卸载）
//   - ResizeObserver（状态条换行或视口缩放导致高度变化）
//   - window resize
// 保证 0/1/2 条顶部状态条动态增删时，右上角 Toast 与收起态左上角 MeetingReminderSlot
// 实时下移，绝不压住「去开启」「去接入」「×」等顶部状态条按钮。
// ============================================================================

import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import {
  selectShowNotificationDeniedBanner,
  useNotificationEnvFaultStore,
} from '../stores/notificationEnvFaultStore';

export const BASE_CORNER_TOP_OFFSET_PX = 56;
const TOP_BANNER_GAP_PX = 8;
const TOP_BANNER_SELECTOR =
  '[data-testid="notification-env-status-bar"], [data-testid="server-connection-banner"], [data-panel-id="chat"] [role="status"], #chat [role="status"]';

function measureTopBannerClearance(): number {
  if (typeof document === 'undefined') return BASE_CORNER_TOP_OFFSET_PX;
  let bottom = BASE_CORNER_TOP_OFFSET_PX - TOP_BANNER_GAP_PX;
  const banners = document.querySelectorAll<HTMLElement>(TOP_BANNER_SELECTOR);
  for (const el of banners) {
    const rect = el.getBoundingClientRect();
    // 仅避让顶栏下方的全宽状态条（top < 200），排除聊天底部状态条。
    if (rect.height > 0 && rect.top >= 0 && rect.top < 200 && rect.bottom > bottom) {
      bottom = rect.bottom;
    }
  }
  return Math.max(BASE_CORNER_TOP_OFFSET_PX, Math.ceil(bottom + TOP_BANNER_GAP_PX));
}

export function useTopBannerClearance(active: boolean): number {
  const deniedBannerVisible = useNotificationEnvFaultStore(selectShowNotificationDeniedBanner);
  const [topOffset, setTopOffset] = useState(BASE_CORNER_TOP_OFFSET_PX);

  const sync = useCallback(() => {
    const next = measureTopBannerClearance();
    setTopOffset((prev) => (prev === next ? prev : next));
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    sync();
  }, [active, deniedBannerVisible, sync]);

  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    sync();

    let resizeObserver: ResizeObserver | undefined;
    const observeBanners = () => {
      if (typeof ResizeObserver === 'undefined') return;
      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(() => sync());
      const banners = document.querySelectorAll<HTMLElement>(TOP_BANNER_SELECTOR);
      for (const el of banners) resizeObserver.observe(el);
    };

    observeBanners();

    let mutationObserver: MutationObserver | undefined;
    if (typeof MutationObserver !== 'undefined' && document.body) {
      mutationObserver = new MutationObserver(() => {
        observeBanners();
        sync();
      });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('resize', sync);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [active, sync]);

  return topOffset;
}
