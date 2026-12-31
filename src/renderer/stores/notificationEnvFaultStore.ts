// ============================================================================
// notificationEnvFaultStore - 系统通知被关闭的环境故障状态（非 Toast）
//
// 语义分流：系统通知被关闭属于持久环境故障，不进 3 秒短反馈 Toast 槽位，改为：
//   1. 侧栏设置入口红点常驻（只要 denied === true 就保持可见）
//   2. 顶部可关闭一次的持久化状态条（用户关闭一次后落盘，不再反复弹窗轰炸）
// 当系统通知权限恢复为 granted（或 UNC 成功发出）时，同时清除 denied 与已关闭标记，
// 以便后续若再次被关闭仍能提醒一次。
// ============================================================================

import { create } from 'zustand';

const NOTIFICATION_DENIED_BANNER_DISMISSED_KEY = 'neo.notificationDeniedBannerDismissed.v1';

function readBannerDismissed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(NOTIFICATION_DENIED_BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeBannerDismissed(dismissed: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (dismissed) {
      localStorage.setItem(NOTIFICATION_DENIED_BANNER_DISMISSED_KEY, '1');
    } else {
      localStorage.removeItem(NOTIFICATION_DENIED_BANNER_DISMISSED_KEY);
    }
  } catch {
    // Storage unavailable (private mode / node tests): keep in-memory state.
  }
}

interface NotificationEnvFaultState {
  dismissedStorageKey: string;
  /** 系统通知当前是否处于授权被拒/关闭态。控制设置入口红点。 */
  denied: boolean;
  /** 用户是否已关闭过本次故障周期的顶部状态条（持久化，防反复轰炸）。 */
  bannerDismissed: boolean;
  /** 检测到系统通知被关闭时调用：保持已关闭标记，不重复弹状态条。 */
  markDenied: () => void;
  /** 系统通知恢复授权或成功投递时调用：清除红点并复位已关闭标记。 */
  markRecovered: () => void;
  /** 用户主动关闭或点击「去开启」处理状态条一次：持久化关闭状态条，红点继续常驻至真正恢复。 */
  dismissBanner: () => void;
  /** 测试隔离复位。 */
  resetForTest: () => void;
}

export const useNotificationEnvFaultStore = create<NotificationEnvFaultState>((set) => ({
  dismissedStorageKey: NOTIFICATION_DENIED_BANNER_DISMISSED_KEY,
  denied: false,
  bannerDismissed: readBannerDismissed(),
  markDenied: () =>
    set((state) => ({
      denied: true,
      bannerDismissed: state.bannerDismissed || readBannerDismissed(),
    })),
  markRecovered: () => {
    writeBannerDismissed(false);
    set((state) => (
      !state.denied && !state.bannerDismissed
        ? state
        : { denied: false, bannerDismissed: false }
    ));
  },
  dismissBanner: () => {
    writeBannerDismissed(true);
    set({ bannerDismissed: true });
  },
  resetForTest: () => {
    writeBannerDismissed(false);
    set({ denied: false, bannerDismissed: false });
  },
}));

export const selectShowNotificationDeniedBanner = (state: NotificationEnvFaultState): boolean =>
  state.denied && !state.bannerDismissed;

export const selectShowNotificationSettingsDot = (state: NotificationEnvFaultState): boolean =>
  state.denied;
