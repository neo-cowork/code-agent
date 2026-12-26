import React, { useId, useState } from 'react';
import {
  buildStandingRefreshJobInput,
  describeStandingRefreshSchedule,
  findStandingRefreshJob,
  standingRefreshNeedsCheck,
  type StandingRefreshJobView,
} from '@shared/artifactStandingRefresh';
import { useI18n, type Language } from '../../../hooks/useI18n';
import { toast } from '../../../hooks/useToast';
import { cronClient } from '../../../services/cronClient';
import { formatDateTime } from '../../../utils/formatDateTime';
import { Badge } from '../../primitives/Badge';
import { Button } from '../../primitives/Button';
import { Textarea } from '../../primitives/Textarea';

export function LibraryRefreshStatus({ refresh }: { refresh: StandingRefreshJobView }) {
  const { t, language } = useI18n();
  const preview = t.previewWorkspace.preview;
  const schedule = describeStandingRefreshSchedule(refresh.schedule, language);
  const cadence = schedule?.kind === 'preset' ? schedule.cadence : refresh.cadence;
  const cadenceLabels: Record<string, string> = {
    hourly: preview.standingRefreshCadenceHourly,
    daily: preview.standingRefreshCadenceDaily,
    weekly: preview.standingRefreshCadenceWeekly,
  };
  const frequency = schedule?.kind === 'custom' ? schedule.label : cadenceLabels[cadence] ?? cadence;
  const failure = refresh.lastRefreshFailed;
  const timestamp = failure ? failure.at : refresh.lastRunAt;

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
      <Badge className="border-badge-info/40 bg-badge-info/10 text-badge-info">
        {t.library.refreshFrequency.replace('{cadence}', () => frequency)}
      </Badge>
      {failure && (
        <Badge className="border-badge-warning/40 bg-badge-warning/10 text-badge-warning">
          {standingRefreshNeedsCheck(failure.reason)
            ? preview.standingRefreshUnfinishedChip
            : t.library.refreshFailedPreviousKept}
        </Badge>
      )}
      {timestamp !== undefined && (
        <time className="text-zinc-400" dateTime={new Date(timestamp).toISOString()}>
          {(failure ? t.library.refreshLastAttempt : t.library.refreshLastUpdated)
            .replace('{time}', () => formatDateTime(timestamp, language))}
        </time>
      )}
    </div>
  );
}

async function saveInstruction(filePath: string, jobId: string, instruction: string, language: Language) {
  if (/\.html?$/i.test(filePath)) {
    // The host updates the job and renews the HTML artifact action confirmation.
    await cronClient.saveArtifactRefresh({ filePath, jobId, instruction, language });
    return;
  }
  const current = findStandingRefreshJob(await cronClient.listJobs(), filePath);
  if (!current || current.job.id !== jobId || current.job.action.type !== 'agent') {
    throw new Error('ARTIFACT_REFRESH_CHANGED');
  }
  const input = buildStandingRefreshJobInput(
    { path: filePath, instruction, cadence: current.refresh.cadence },
    filePath.replace(/\\/g, '/').replace(/[^/]+$/, ''),
    language,
  );
  if (input.action.type !== 'agent') throw new Error('ARTIFACT_REFRESH_CHANGED');
  const updated = await cronClient.updateJob(jobId, {
    action: { ...current.job.action, prompt: input.action.prompt },
    metadata: { ...current.job.metadata, artifactRefresh: { ...current.refresh, instruction } },
  });
  if (!updated) throw new Error('ARTIFACT_REFRESH_CHANGED');
}

export function LibraryRefreshDetails({ filePath, refresh, onChange }: {
  filePath: string;
  refresh: StandingRefreshJobView;
  onChange: () => Promise<void>;
}) {
  const { t, language } = useI18n();
  const [instruction, setInstruction] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const instructionId = useId();
  const preview = t.previewWorkspace.preview;

  const update = async (edit: string | null) => {
    setPending(true);
    try {
      if (edit === null) {
        const updated = await cronClient.updateJob(refresh.jobId, { enabled: false });
        if (!updated) throw new Error('ARTIFACT_REFRESH_CHANGED');
      } else {
        await saveInstruction(filePath, refresh.jobId, edit, language);
      }
      setInstruction(null);
      await onChange();
    } catch {
      toast.error(edit === null ? t.library.refreshDisableFailed : preview.standingRefreshSaveFailed);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="mb-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2">
      <LibraryRefreshStatus refresh={refresh} />
      {instruction === null ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={pending} onClick={() => setInstruction(refresh.instruction)}>
            {t.library.refreshEditInstruction}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => void update(null)}>
            {t.library.refreshDisable}
          </Button>
        </div>
      ) : (
        <form className="mt-2 space-y-2" onSubmit={(event) => {
          event.preventDefault();
          if (!pending && instruction.trim()) void update(instruction.trim());
        }}>
          <label htmlFor={instructionId} className="text-xs text-zinc-300">{preview.standingRefreshInstructionLabel}</label>
          <Textarea id={instructionId} value={instruction} disabled={pending} rows={3}
            onChange={(event) => setInstruction(event.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={pending} disabled={!instruction.trim()}>{t.library.save}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setInstruction(null)}>
              {t.common.cancel}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
