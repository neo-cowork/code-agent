import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import type { TaskProgressData } from '@shared/contract';
import { Badge } from '../../primitives/Badge';

export const FailedTaskNotice: React.FC<{ progress: TaskProgressData | null }> = ({ progress }) => {
  const { t } = useI18n();
  if (progress?.phase !== 'failed') return null;

  return (
    <div role="status" className="flex items-center gap-2 py-2 text-sm">
      <Badge className="border-mark-danger text-mark-danger">
        {[t.taskPanel.phaseFailed, progress.desktopVerification && t.sessionTaskPresentation.unverified].filter(Boolean).join(' · ')}
      </Badge>
      {progress.step}
    </div>
  );
};
