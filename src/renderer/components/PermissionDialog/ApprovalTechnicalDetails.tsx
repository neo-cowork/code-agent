import React from 'react';
import { externalApprovalFunction, type McpToolParts } from '@shared/utils/toolUserLabel';
import { redactCredentialText } from '@shared/security/secretPatterns';
import { useI18n } from '../../hooks/useI18n';

export function ApprovalTechnicalDetails({ tool, rule }: { tool?: string | McpToolParts; rule?: string }) {
  const { t } = useI18n();
  const text = rule ?? (tool ? externalApprovalFunction(tool) : undefined);
  if (!text) return null;
  // Same boundary as DetailItem: an identifier can carry a pasted credential.
  return (
    <details className="min-w-0 break-all text-xs text-zinc-400">
      <summary className="cursor-pointer">{t.decisionCard.permission.technicalDetails}</summary>
      <code className="whitespace-pre-wrap">{redactCredentialText(text)}</code>
    </details>
  );
}
