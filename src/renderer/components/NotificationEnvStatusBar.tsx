// ============================================================================
// NotificationEnvStatusBar - 系统通知被关闭的可关闭一次持久化状态条
//
// 替代过去塞进 Toast 的常驻红色错误弹窗：
//   - 文档流内联渲染在顶栏下方（不遮挡内容、不叠 z-index、不进 Toast 堆栈）
//   - 点「关闭」或「去开启」后持久化关闭一次，重复被拒不再弹窗轰炸
//   - 侧栏设置入口红点由 NotificationSettingsDot 持续提示，直到系统权限恢复为 granted
// ============================================================================

import React, { useEffect } from 'react';
import { BellOff, X } from 'lucide-react';
import { useI18n } from '../hooks/useI18n';
import { isNativeDesktopAvailable, openNativeDesktopSystemSettings } from '../services/nativeDesktop';
import { getOsNotificationPermissionSnapshot } from '../utils/osNotification';
import {
  selectShowNotificationDeniedBanner,
  useNotificationEnvFaultStore,
} from '../stores/notificationEnvFaultStore';
import { Button } from './primitives/Button';

export const NotificationEnvStatusBar: React.FC = () => {
  const show = useNotificationEnvFaultStore(selectShowNotificationDeniedBanner);
  const dismissBanner = useNotificationEnvFaultStore((state) => state.dismissBanner);
  const { t } = useI18n();

  // 启动/刷新时同步一次原生通知权限快照：若 macOS 侧仍处于关闭态，立即点亮设置入口红点
  //（已关闭过一次的状态条按持久化标记保持静默，不重复弹窗）。
  useEffect(() => {
    if (!isNativeDesktopAvailable()) return;
    void getOsNotificationPermissionSnapshot();
  }, []);

  if (!show) return null;

  const copy = t.settings.general.notifications;

  const handleOpenSettings = () => {
    openNativeDesktopSystemSettings('notifications').catch((err) => {
      console.warn('[NotificationEnvStatusBar] failed to open system notification settings', err);
    });
    dismissBanner();
  };

  return (
    <div
      role="status"
      data-testid="notification-env-status-bar"
      className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-zinc-300"
    >
      <BellOff className="h-3.5 w-3.5 shrink-0 text-badge-warning" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{copy.deniedNotice}</span>
      <Button size="sm" variant="ghost" onClick={handleOpenSettings}>
        {copy.deniedNoticeAction}
      </Button>
      <button
        type="button"
        aria-label={t.common.close}
        className="rounded p-0.5 text-zinc-500 transition-colors hover:text-zinc-300"
        onClick={dismissBanner}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
