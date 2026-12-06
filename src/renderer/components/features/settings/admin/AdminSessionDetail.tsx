import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { getModelDisplayLabel } from '@shared/constants';
import type { AdminSessionDetailData } from '@shared/ipc/schemas/adminTelemetry';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolate } from '../../../../i18n/interpolate';
import { formatDateTime } from '../../../../utils/formatDateTime';
import { openExternalLink } from '../../../../utils/platform';
import { getHumanToolLabel } from '../../../../utils/toolHumanLabel';
import { Button } from '../../../primitives';
import { SettingsSection } from '../SettingsLayout';
import { AdminLoadState, AdminTable, formatAdminAccountReference, useAdminSettingsData } from './AdminSettingsView';
import { AdminFeedbackText, AdminSessionStatus, formatAdminTelemetryCost } from './AdminTelemetryCells';
import { loadAdminSessionDetail } from './adminSettingsRequests';

type Detail = NonNullable<AdminSessionDetailData['detail']>;

export function AdminSessionDetail({ id, listTitle, onBack }: { id: string; listTitle: string; onBack: () => void }) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(() => loadAdminSessionDetail(id), [id]);
  const { state, refresh } = useAdminSettingsData(load);

  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <div className="space-y-5">
      <Button size="sm" variant="secondary" onClick={onBack}>
        {interpolate(copy.back, { list: listTitle })}
      </Button>
      <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold text-zinc-100">{copy.detail}</h3>
      <AdminLoadState state={state} refresh={refresh}>
        {({ detail }) => detail ? <DetailSections detail={detail} /> : <p role="status">{copy.deleted}</p>}
      </AdminLoadState>
    </div>
  );
}

function DetailSections({ detail }: { detail: Detail }) {
  const { t, language } = useI18n();
  const copy = t.settings.admin.telemetry;
  const { session, turns, feedback, sentrySearchUrl } = detail;
  const turnNumberById = new Map(turns.map((turn) => [turn.id, turn.turn_number]));

  return (
    <div className="space-y-6">
      <SessionOverview session={session} />
      <SettingsSection title={copy.errorReports}>
        {sentrySearchUrl ? (
          <div className="space-y-2">
            <a
              className="inline-flex whitespace-nowrap rounded-lg bg-btn-secondary px-3 py-1.5 text-xs font-medium text-btn-secondary hover:bg-btn-secondary-hover focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              href={sentrySearchUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => { if (openExternalLink(sentrySearchUrl)) event.preventDefault(); }}
            >
              {copy.searchInSentry}
            </a>
            <p className="text-sm text-zinc-400">{copy.sentrySearchHint}</p>
          </div>
        ) : <p className="text-sm text-zinc-400">{copy.sentryNotConfigured}</p>}
      </SettingsSection>
      <SettingsSection title={copy.turns}>
        {detail.turnsPartial && <p role="status">{copy.partial}</p>}
        {turns.length ? turns.map((turn) => <TurnSummary key={turn.id} turn={turn} />)
          : <p className="text-sm text-zinc-400">{copy.turnsEmpty}</p>}
      </SettingsSection>
      <SettingsSection title={copy.sessionFeedback}>
        {detail.feedbackPartial && <p role="status">{copy.partial}</p>}
        {feedback.length ? (
          <AdminTable title={copy.sessionFeedback} className="[&_th]:whitespace-nowrap" headers={[copy.uploaded, copy.rating, copy.turns, copy.comment]}>
            {feedback.map((item) => (
              <tr key={item.id}>
                <td className="whitespace-nowrap">{formatDateTime(item.uploaded_at, language)}</td>
                <td className="whitespace-nowrap">{item.rating === -1 ? copy.negative : copy.positive}</td>
                <td>{item.turn_id ? turnNumberById.get(item.turn_id) ?? '—' : '—'}</td>
                <td className="w-full"><AdminFeedbackText item={item} /></td>
              </tr>
            ))}
          </AdminTable>
        ) : <p className="text-sm text-zinc-400">{copy.sessionFeedbackEmpty}</p>}
      </SettingsSection>
      <QualityScores scores={detail.scores} partial={detail.scoresPartial} turnNumberById={turnNumberById} />
    </div>
  );
}

function SessionOverview({ session }: { session: Detail['session'] }) {
  const { t, language } = useI18n();
  const copy = t.settings.admin.telemetry;
  const number = new Intl.NumberFormat(language);
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
  function metric(value: number | null) {
    return value == null ? '—' : number.format(value);
  }
  const lines: [string, ReactNode][] = [
    [t.settings.admin.accountNumber, session.user_id ? formatAdminAccountReference(session.user_id) : '—'],
    [copy.status, <AdminSessionStatus status={session.status} />],
    [copy.model, session.model_name ? getModelDisplayLabel(session.model_name) : '—'],
    [copy.version, session.app_version ?? '—'],
    [copy.started, formatDateTime(session.start_time ?? undefined, language)],
    [copy.uploaded, formatDateTime(session.uploaded_at, language)],
    [copy.duration, session.duration_ms == null ? '—' : interpolate(copy.seconds, { value: (session.duration_ms / 1000).toFixed(1) })],
    [copy.turns, metric(session.turn_count)],
    [copy.input, metric(session.total_input_tokens)],
    [copy.output, metric(session.total_output_tokens)],
    [copy.cost, formatAdminTelemetryCost(session.estimated_cost)],
    [copy.errors, metric(session.total_errors)],
    [copy.toolCalls, metric(session.total_tool_calls)],
    [copy.toolSuccess, session.tool_success_rate == null ? '—' : percent.format(session.tool_success_rate)],
  ];
  return (
    <SettingsSection title={copy.overview}>
      <dl className="grid grid-cols-2 gap-3 rounded-lg border border-zinc-800 p-3 text-sm sm:grid-cols-3">
        {lines.map(([label, value]) => (
          <div key={label} className="min-w-0 break-words">
            <dt className="text-xs text-zinc-400">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  );
}

function TurnSummary({ turn }: { turn: Detail['turns'][number] }) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const duration = (ms?: number | null) => ms == null ? '—' : interpolate(copy.seconds, { value: (ms / 1000).toFixed(1) });
  return (
    <details className="rounded-lg border border-zinc-800 px-3 py-2 text-sm">
      <summary className="cursor-pointer text-zinc-200">
        {interpolate(copy.turn, { number: turn.turn_number ?? '—' })}
        <span className="mx-3"><AdminSessionStatus status={turn.outcome_status} /></span>
        <span className="text-zinc-400">{duration(turn.duration_ms)}</span>
      </summary>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {([
          [copy.input, turn.total_input_tokens], [copy.output, turn.total_output_tokens],
          [copy.toolCalls, turn.tool_call_count], [copy.errors, turn.error_count],
        ] as const).map(([label, value]) => (
          <div key={label}><dt className="text-xs text-zinc-400">{label}</dt><dd>{value ?? '—'}</dd></div>
        ))}
      </dl>
      {turn.modelCalls.length > 0 && (
        <div className="mt-3">
          <h5 className="text-xs font-medium text-zinc-400">{copy.modelCalls}</h5>
          <ul>
            {turn.modelCalls.map((call, index) => (
              <li key={index} className="flex flex-wrap gap-x-3">
                <span>{call.model ? getModelDisplayLabel(call.model) : copy.model}</span>
                <span>{call.failed ? copy.statuses.failure : copy.statuses.success}</span>
                <span>{duration(call.latencyMs)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {turn.toolCalls.length > 0 && (
        <div className="mt-3">
          <h5 className="text-xs font-medium text-zinc-400">{copy.toolCalls}</h5>
          <ul>
            {turn.toolCalls.map((call, index) => (
              <li key={index} className="flex flex-wrap gap-x-3">
                <span>{getHumanToolLabel({ toolName: call.name, labels: t.receiptPresentation.humanToolLabels, fallback: () => copy.tool })}</span>
                <span>{call.success == null ? copy.unknown : call.success ? copy.statuses.success : copy.statuses.failure}</span>
                <span>{duration(call.durationMs)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

function QualityScores({ scores, partial, turnNumberById }: {
  scores: Detail['scores'];
  partial: boolean;
  turnNumberById: Map<string, number | null>;
}) {
  const { t } = useI18n();
  const copy = t.settings.admin.telemetry;
  const dimensions = Object.keys(copy.dimensions) as (keyof typeof copy.dimensions)[];
  return (
    <SettingsSection title={copy.quality}>
      {partial && <p role="status">{copy.partial}</p>}
      {scores.length > 0 ? (
        <AdminTable title={copy.quality} headers={[copy.turns, copy.qualitySource, ...dimensions.map((dimension) => copy.dimensions[dimension]), copy.cost, copy.reason]}>
          {scores.map((score) => (
            <tr key={score.turn_id} className="align-top">
              <td>{turnNumberById.get(score.turn_id) ?? '—'}</td>
              <td>{score.sampled_by === 'signal' ? copy.signal : score.sampled_by === 'sample' ? copy.sample : copy.unknown}</td>
              {dimensions.map((dimension) => (
                <td key={dimension}>{score[dimension] === 1 ? copy.pass : score[dimension] === 0 ? copy.notPassed : copy.notJudged}</td>
              ))}
              <td>{formatAdminTelemetryCost(score.cost_usd)}</td>
              <td className="min-w-32 break-words">
                {score.redacted ? copy.reasonWithheld : score.reason_redacted || '—'}
              </td>
            </tr>
          ))}
        </AdminTable>
      ) : <p className="text-sm text-zinc-400">{copy.qualityEmpty}</p>}
    </SettingsSection>
  );
}
