import { getModelDisplayLabel } from '@shared/constants';
import type { TeamMemberModel } from '@shared/contract/teamRecord';
import type { Language, Translations } from '../i18n';
import { localizeModelLabel } from '../i18n/modelLabelDisplay';
import { resolveProviderLabel, type ProviderDisplayNames } from '../i18n/providerDisplay';

function formatModelPair(
  entry: TeamMemberModel,
  language: Language,
  providerNames: ProviderDisplayNames,
): { provider: string; model: string; pair: string } {
  const provider = resolveProviderLabel(entry.provider, providerNames[entry.provider], language);
  const model = localizeModelLabel(entry.model, getModelDisplayLabel(entry.model), language);
  return { provider, model, pair: provider + ' / ' + model };
}

/** A member row states only what the host recorded. Waiting members have not run yet. Nothing is said before the record loads. */
export function teamMemberModelText(
  models: TeamMemberModel[] | undefined,
  memberId: string,
  status: string | undefined,
  t: Translations,
  language: Language,
  providerNames: ProviderDisplayNames,
): string | null {
  if (!models) return null;
  const copy = t.expert.teamRecord;
  const entry = models.find(item => item.memberId === memberId);
  if (!entry) return copy.model + ' · ' + (status === 'pending' || status === 'ready' ? copy.modelPending : copy.modelMissing);
  const { pair } = formatModelPair(entry, language, providerNames);
  return [copy.model, pair, copy.modelSource].join(' · ');
}

interface TeamModelSummary {
  /** Present when at least one dispatched member is recorded and every dispatched member shares the exact same provider + model. */
  shared: {
    label: string;
    fullText: string;
    count: number;
  } | null;
  /** Compact per-row attribution: omitted for members already covered by `shared`; always shown for heterogeneous, pending, or unrecorded members. */
  rowModelText: (memberId: string, status: string | undefined) => string | null;
}

/** Summarize recorded team models for header deduplication without hiding heterogeneous, pending, or unrecorded members. */
export function summarizeTeamModels(
  models: TeamMemberModel[] | undefined,
  t: Translations,
  language: Language,
  providerNames: ProviderDisplayNames,
): TeamModelSummary | null {
  if (!models) return null;
  const copy = t.expert.teamRecord;
  const byMember = new Map(models.map(item => [item.memberId, item]));
  const distinctKeys = new Set(models.map(item => `${item.provider}::${item.model}`));
  const sharedEntry = distinctKeys.size === 1 ? models[0] : undefined;
  const shared = sharedEntry
    ? (() => {
      const { pair } = formatModelPair(sharedEntry, language, providerNames);
      return {
        label: pair,
        fullText: [copy.model, pair, copy.modelSource].join(' · '),
        count: models.length,
      };
    })()
    : null;

  return {
    shared,
    rowModelText: (memberId, status) => {
      const entry = byMember.get(memberId);
      if (!entry) {
        return copy.model + ' · ' + (status === 'pending' || status === 'ready' ? copy.modelPending : copy.modelMissing);
      }
      if (shared) return null;
      const { pair } = formatModelPair(entry, language, providerNames);
      return copy.model + ' · ' + pair;
    },
  };
}
