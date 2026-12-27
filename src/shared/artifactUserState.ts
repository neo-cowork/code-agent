export const ARTIFACT_USER_STATE_LIMITS = {
  bytes: 64 * 1024,
  fields: 256,
  key: 256,
  note: 4096,
} as const;

export type ArtifactUserState = Record<string, boolean | string>;

export function parseArtifactUserState(value: unknown): ArtifactUserState | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  const limits = ARTIFACT_USER_STATE_LIMITS;
  if (entries.length > limits.fields || entries.some(([key, field]) =>
    key.length === 0 || key.length > limits.key ||
    (typeof field !== 'boolean' && (typeof field !== 'string' || field.length > limits.note)),
  )) return undefined;
  const state = Object.fromEntries(entries) as ArtifactUserState;
  return new TextEncoder().encode(JSON.stringify(state)).byteLength <= limits.bytes ? state : undefined;
}
