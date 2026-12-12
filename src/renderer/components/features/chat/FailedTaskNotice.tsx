import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { useAppStore } from '../../../stores/appStore';
import { Badge } from '../../primitives/Badge';

export const FailedTaskNotice: React.FC<{ sessionId: string | null }> = ({ sessionId }) => {
  const { t } = useI18n();
  const progress = useAppStore((state) => sessionId ? state.sessionTaskProgress[sessionId] : null);
  if (progress?.phase !== 'failed') return null;

  return (
    <div role="status" className="flex items-center gap-2 py-2 text-sm">
      <Badge className="border-mark-danger text-mark-danger">{t.taskPanel.phaseFailed}</Badge>
      {progress.step}
    </div>
  );
};
