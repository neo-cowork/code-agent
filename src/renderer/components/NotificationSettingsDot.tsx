// ============================================================================
// NotificationSettingsDot - 设置入口红点（系统通知被关闭时常驻，恢复后自动消失）
// ============================================================================

import React from 'react';
import { useI18n } from '../hooks/useI18n';
import {
  selectShowNotificationSettingsDot,
  useNotificationEnvFaultStore,
} from '../stores/notificationEnvFaultStore';

interface NotificationSettingsDotProps {
  testId?: string;
  className?: string;
}

export const NotificationSettingsDot: React.FC<NotificationSettingsDotProps> = ({
  testId = 'sidebar-settings-denied-dot',
  className = '',
}) => {
  const show = useNotificationEnvFaultStore(selectShowNotificationSettingsDot);
  const { t } = useI18n();

  if (!show) return null;

  const label = t.settings.general.notifications.deniedNotice;

  return (
    <span
      role="status"
      data-testid={testId}
      aria-label={label}
      title={label}
      className={`inline-block h-2 w-2 shrink-0 rounded-full bg-mark-danger ${className}`.trim()}
    />
  );
};
