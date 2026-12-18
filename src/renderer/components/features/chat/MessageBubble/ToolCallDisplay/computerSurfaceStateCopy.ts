import type { Translations } from '../../../../../i18n';

type RecoveryCopy = Translations['rendererHumanPipe']['toolDetails']['recovery'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function humanValue<Values extends { unknown: string }>(values: Values, rawValue: string): string {
  if (!Object.prototype.hasOwnProperty.call(values, rawValue)) return values.unknown;
  const value = values[rawValue as keyof Values];
  return typeof value === 'string' ? value : values.unknown;
}

export function summarizeComputerSurfaceState(data: unknown, copy: RecoveryCopy): string[] {
  const state = isRecord(data) && isRecord(data.state) ? data.state : isRecord(data) ? data : null;
  if (!state) return [copy.stateUnavailable];
  return [
    typeof state.mode === 'string' ? `${copy.mode}: ${humanValue(copy.modeValues, state.mode)}` : null,
    typeof state.targetApp === 'string' && state.targetApp ? `${copy.targetApp}: ${state.targetApp}` : null,
    typeof state.requiresForeground === 'boolean'
      ? `${copy.needsForeground}: ${state.requiresForeground ? copy.yes : copy.no}`
      : null,
    typeof state.approvalScope === 'string'
      ? `${copy.approvalScope}: ${humanValue(copy.approvalScopeValues, state.approvalScope)}`
      : null,
  ].filter((line): line is string => Boolean(line));
}
