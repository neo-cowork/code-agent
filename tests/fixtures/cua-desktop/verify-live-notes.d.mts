export function verifyLiveNotes(
  state: { elements?: readonly { role: string; value?: string | null }[] } | null | undefined,
  expected: string,
): boolean;
