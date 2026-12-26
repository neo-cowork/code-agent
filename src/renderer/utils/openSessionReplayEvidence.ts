import type { SessionReplayEvidence } from './sessionReplayEvidence';
import { defaultLanguage, type Language } from '../i18n';
import { OPEN_REPLAY_EVIDENCE_COPY } from '../i18n/sidebarUtilsCopy';

type EvidenceToastTone = 'success' | 'warning' | 'error';

export interface OpenSessionReplayEvidenceDeps {
  openSessionReplay: () => Promise<void> | void;
  openPath: (filePath: string) => Promise<void> | void;
  openExternal: (url: string) => boolean;
  copyText: (text: string) => Promise<boolean>;
  notify: (tone: EvidenceToastTone, message: string) => void;
  language?: Language;
}

function evidenceKindLabel(evidence: SessionReplayEvidence): string {
  return evidence.type === 'trace' ? 'Trace' : 'Replay';
}

export async function openSessionReplayEvidenceTarget(
  evidence: SessionReplayEvidence,
  deps: OpenSessionReplayEvidenceDeps,
): Promise<void> {
  const copy = OPEN_REPLAY_EVIDENCE_COPY[deps.language ?? defaultLanguage];
  if (evidence.actionKind === 'sessionReplay') {
    await deps.openSessionReplay();
    return;
  }

  const target = evidence.pathOrUrl?.trim();
  if (!target) {
    deps.notify('warning', copy.noOpenablePath);
    return;
  }

  if (evidence.actionKind === 'file') {
    try {
      await deps.openPath(target);
      deps.notify('success', copy.openedEvidence(evidenceKindLabel(evidence)));
    } catch (error) {
      const copied = await deps.copyText(target);
      const suffix = copied ? copy.pathCopiedSuffix : '';
      deps.notify('error', copy.openFailed(error instanceof Error ? error.message : String(error), suffix));
    }
    return;
  }

  if (evidence.actionKind === 'url') {
    if (deps.openExternal(target)) {
      deps.notify('success', copy.openedLink(evidenceKindLabel(evidence)));
      return;
    }
    const copied = await deps.copyText(target);
    deps.notify(
      copied ? 'success' : 'warning',
      copied ? copy.copiedLink : copy.failedLink,
    );
    return;
  }

  const copied = await deps.copyText(target);
  deps.notify(
    copied ? 'success' : 'warning',
    copied ? copy.copiedLocation : copy.failedLocation,
  );
}
