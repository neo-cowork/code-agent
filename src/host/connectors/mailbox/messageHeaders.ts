/** RFC message identifiers are opaque, with a case-sensitive local part. */
export function messageIds(value: string): string[] {
  const ids = [...value.matchAll(/<([^<>\s]+@[^<>\s]+)>/g)].map((match) => match[1]);
  // Some servers return the bare ID in the envelope.
  const trimmed = value.trim();
  return ids.length > 0 ? ids : /^[^<>\s]+@[^<>\s]+$/.test(trimmed) ? [trimmed] : [];
}

export function threadHeaders(headers: Buffer | undefined): { inReplyTo?: string; references: string[] } {
  const unfolded = headers?.toString('utf8').replace(/\r?\n[ \t]+/g, ' ') ?? '';
  return {
    inReplyTo: /^In-Reply-To:[ \t]*([^\r\n]*)/im.exec(unfolded)?.[1]?.trim() || undefined,
    references: messageIds(/^References:[ \t]*([^\r\n]*)/im.exec(unfolded)?.[1] ?? ''),
  };
}
