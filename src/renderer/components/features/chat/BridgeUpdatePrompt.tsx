import { useI18n } from '../../../hooks/useI18n';
// ============================================================================
// BridgeUpdatePrompt - Inline prompt when Bridge version is too low
// ============================================================================

import React from 'react';
import { ArrowUpCircle, Settings, X } from 'lucide-react';
import { Button } from '../../primitives';

interface BridgeUpdatePromptProps {
  currentVersion: string;
  requiredVersion: string;
  onGoToSettings: () => void;
  onDismiss: () => void;
}

export const BridgeUpdatePrompt: React.FC<BridgeUpdatePromptProps> = ({
  currentVersion,
  requiredVersion,
  onGoToSettings,
  onDismiss,
}) => {
  const { t } = useI18n();
  return (
    <div className="w-full shrink-0 chat-col-pad">
      <div className="mx-auto my-2 max-w-3xl rounded-xl border border-badge-info/30 bg-blue-500/10 p-4 animate-fade-in">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 mt-0.5">
            <ArrowUpCircle className="w-5 h-5 text-badge-info" />
          </div>
          <div className="flex-1 min-w-0">
            <h4 className="text-sm font-medium text-badge-info mb-1">
              {t.bridgePrompts.outdated}
            </h4>
            <p className="text-xs text-badge-info/70 leading-relaxed">
              {t.bridgePrompts.outdatedMessage.replace('{current}', () => currentVersion).replace('{required}', () => requiredVersion)}
            </p>
            <div className="flex items-center gap-2 mt-3">
              <Button size="sm" variant="primary" onClick={onGoToSettings}>
                <Settings className="w-3.5 h-3.5 mr-1.5" />
                {t.bridgePrompts.settings}
              </Button>
              <Button size="sm" variant="ghost" onClick={onDismiss}>
                {t.common.cancel}
              </Button>
            </div>
          </div>
          <button
            onClick={onDismiss}
            aria-label={t.common.close}
            className="flex-shrink-0 p-1 rounded hover:bg-blue-500/20 text-badge-info/60 hover:text-badge-info transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
