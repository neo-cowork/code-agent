import { getModelDisplayLabel } from '@shared/constants';
import type { TeamMemberModel } from '@shared/contract/teamRecord';
import type { Language, Translations } from '../i18n';
import { localizeModelLabel } from '../i18n/modelLabelDisplay';
import { resolveProviderLabel, type ProviderDisplayNames } from '../i18n/providerDisplay';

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
  const provider = resolveProviderLabel(entry.provider, providerNames[entry.provider], language);
  const model = localizeModelLabel(entry.model, getModelDisplayLabel(entry.model), language);
  return [copy.model, provider + ' / ' + model, copy.modelSource].join(' · ');
}
