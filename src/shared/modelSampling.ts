import catalogTables from './model-catalog-tables.json';

export const MODEL_DEFAULT_ONLY_TEMPERATURE = 1;

const DEFAULT_ONLY_TEMPERATURE_MODELS = new Set([
  'gpt-5.5',
]);

function canonicalSamplingId(model?: string | null): string {
  const base = normalizeSamplingModelId(model);
  if (!base) return '';
  if (/^claude-(opus|sonnet|haiku|fable)-\d+\.\d+/.test(base)) {
    return base.replace(/^(claude-(?:opus|sonnet|haiku|fable))-(\d+)\.(\d+)/, '$1-$2-$3');
  }
  return base;
}

const UNSUPPORTED_EXACT_MODELS: ReadonlySet<string> = new Set(
  (catalogTables.temperatureUnsupported as readonly string[])
    .filter((id) => id.includes('/'))
    .map((id) => id.trim().toLowerCase()),
);

const UNSUPPORTED_UNPREFIXED_MODELS: ReadonlySet<string> = new Set(
  (catalogTables.temperatureUnsupported as readonly string[])
    .filter((id) => !id.includes('/'))
    .flatMap((id) => {
      const raw = normalizeSamplingModelId(id);
      const canonical = canonicalSamplingId(id);
      return raw === canonical ? [raw] : [raw, canonical];
    }),
);

export type ModelTemperatureConstraint =
  | { kind: 'custom' }
  | { kind: 'default_only'; temperature: typeof MODEL_DEFAULT_ONLY_TEMPERATURE }
  | { kind: 'unsupported' };

export interface ModelTemperatureControl {
  locked: boolean;
  temperature?: number;
  reason?: 'default_only' | 'unsupported';
}

export function normalizeSamplingModelId(model?: string | null): string {
  if (!model) return '';
  const normalized = model.trim().toLowerCase();
  if (!normalized) return '';
  const pathParts = normalized.split('/').filter(Boolean);
  return pathParts[pathParts.length - 1] ?? normalized;
}

export function getModelTemperatureConstraint(
  model?: string | null,
  provider?: string | null,
): ModelTemperatureConstraint {
  const raw = model?.trim().toLowerCase() ?? '';
  const modelId = normalizeSamplingModelId(model);
  const canonical = canonicalSamplingId(model);
  const normalizedProvider = provider?.trim().toLowerCase();

  // Check exact provider-prefixed catalog IDs (e.g. OpenRouter `openai/gpt-5.4`,
  // `openai/gpt-5.4-mini`, `openai/gpt-5.5`) BEFORE stripping the prefix, while
  // keeping direct-provider behavior intact (direct OpenAI `gpt-5.4`/`gpt-5.4-mini`
  // accept custom temperature and direct `openai` `gpt-5.5` stays default-only 1).
  if (raw && UNSUPPORTED_EXACT_MODELS.has(raw)) {
    const preserveDirectOpenAi =
      normalizedProvider === 'openai'
      || (DEFAULT_ONLY_TEMPERATURE_MODELS.has(modelId) && normalizedProvider !== 'openrouter');
    if (!preserveDirectOpenAi) {
      return { kind: 'unsupported' };
    }
  }
  if (UNSUPPORTED_UNPREFIXED_MODELS.has(modelId) || UNSUPPORTED_UNPREFIXED_MODELS.has(canonical)) {
    return { kind: 'unsupported' };
  }
  if (DEFAULT_ONLY_TEMPERATURE_MODELS.has(modelId)) {
    return { kind: 'default_only', temperature: MODEL_DEFAULT_ONLY_TEMPERATURE };
  }
  return { kind: 'custom' };
}

export function requiresDefaultOnlyTemperature(model?: string | null, provider?: string | null): boolean {
  return getModelTemperatureConstraint(model, provider).kind === 'default_only';
}

export function resolveModelRequestTemperature(
  model: string | undefined,
  temperature: number | undefined,
  provider?: string | null,
): number | undefined {
  const constraint = getModelTemperatureConstraint(model, provider);
  if (constraint.kind === 'unsupported') {
    return undefined;
  }
  if (constraint.kind === 'default_only') {
    return constraint.temperature;
  }
  return typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : undefined;
}

export function getModelTemperatureControl(model?: string | null, provider?: string | null): ModelTemperatureControl {
  const constraint = getModelTemperatureConstraint(model, provider);
  if (constraint.kind === 'unsupported') {
    return {
      locked: true,
      reason: 'unsupported',
    };
  }
  if (constraint.kind === 'default_only') {
    return {
      locked: true,
      reason: 'default_only',
      temperature: constraint.temperature,
    };
  }
  return { locked: false };
}
