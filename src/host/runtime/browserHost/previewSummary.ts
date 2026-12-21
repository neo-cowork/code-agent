import type { ArtifactPreviewHealthSummary } from '../../agent/runtime/browser/artifactPreviewHealth';
import { formatPreviewHealthMessage } from '../../../shared/i18n/previewHealth';

export function skippedArtifactPreviewHealth(reason: string, locale?: string | null): ArtifactPreviewHealthSummary {
  return {
    attempted: false,
    skipped: true,
    passed: true,
    findings: [],
    failures: [],
    checks: [formatPreviewHealthMessage('skipped', { reason }, locale)],
  };
}
