import { useI18n } from '../../../hooks/useI18n';
// ============================================================================
// LocalBridgePrompt - Inline prompt when Bridge is not connected
// ============================================================================

import React from 'react';
import { AlertTriangle, Settings, X } from 'lucide-react';
import { Button } from '../../primitives';

interface LocalBridgePromptProps {
  toolName: string;
  onGoToSettings: () => void;
  onDismiss: () => void;
}

export const LocalBridgePrompt: React.FC<LocalBridgePromptProps> = ({
  toolName,
  onGoToSettings,
  onDismiss,
}) => {
  const { t } = useI18n();
  return (
    <div className="w-full shrink-0 chat-col-pad">
      <div className="mx-auto my-2 max-w-3xl rounded-xl border border-badge-warning/30 bg-amber-500/10 p-4 animate-fade-in">
        <div className="flex items-start gap-3">
          <div className="flex-shrink-0 mt-0.5">
            <AlertTriangle className="w-5 h-5 text-badge-warning" />
          </div>
          <div className="flex-1 min-w-0">
            <h4 className="text-sm font-medium text-badge-warning mb-1">
              {t.bridgePrompts.required}
            </h4>
            <p className="text-xs text-badge-warning/70 leading-relaxed">
              {t.bridgePrompts.requiredMessage.replace('{tool}', () => toolName)}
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
            className="flex-shrink-0 p-1 rounded hover:bg-amber-500/20 text-badge-warning/60 hover:text-badge-warning transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
