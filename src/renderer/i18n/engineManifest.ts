import { ENGINE_MANIFEST_COPY } from '@shared/i18n/engineManifest';

function engineManifestFor(language: 'zh' | 'en') {
  const summaries: Record<string, string> = {};
  const recommendations: Record<string, { label: string; reason: string }> = {};
  for (const [id, copy] of Object.entries(ENGINE_MANIFEST_COPY)) {
    summaries[id] = copy.summary[language];
    if ('recommendation' in copy) recommendations[id] = copy.recommendation[language];
  }
  return { engineManifest: { summaries, recommendations } };
}

export const engineManifestZh = engineManifestFor('zh');
export const engineManifestEn = engineManifestFor('en');
