/** RFC message identifiers are opaque, with a case-sensitive local part. */
export function messageIds(value: string): string[] {
  const ids = [...value.matchAll(/<([^<>\s]+@[^<>\s]+)>/g)].map((match) => match[1]);
  // Some servers return the bare ID in the envelope.
  const trimmed = value.trim();
  return ids.length > 0 ? ids : /^[^<>\s]+@[^<>\s]+$/.test(trimmed) ? [trimmed] : [];
}

/** One bracketed `<id>` with CR/LF removed, or nothing when the value is not a Message-ID. */
export function normalizeInReplyTo(value: unknown): string | undefined {
  return normalizeReferences(value)[0];
}

/** Bracketed `<id>` list. A string is not split on commas; CR/LF cannot add another header. */
export function normalizeReferences(value: unknown): string[] {
  const parts = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string' ? [value] : [];
  const ids: string[] = [];
  for (const part of parts) {
    for (const id of messageIds(part.replace(/[\r\n]+/g, ' '))) {
      const bracketed = `<${id}>`;
      if (!ids.includes(bracketed)) ids.push(bracketed);
    }
  }
  return ids;
}

export function threadHeaders(headers: Buffer | undefined): { inReplyTo?: string; references: string[] } {
  const unfolded = headers?.toString('utf8').replace(/\r?\n[ \t]+/g, ' ') ?? '';
  return {
    inReplyTo: /^In-Reply-To:[ \t]*([^\r\n]*)/im.exec(unfolded)?.[1]?.trim() || undefined,
    references: messageIds(/^References:[ \t]*([^\r\n]*)/im.exec(unfolded)?.[1] ?? ''),
  };
}
