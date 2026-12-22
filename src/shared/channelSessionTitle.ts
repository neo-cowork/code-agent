const opaqueChannelId = /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:oc|ou|chat|ch)_[\w-]+|(?=[a-z\d_-]*\d)[a-z\d_-]{24,}|\d{8,})$/i;

/** Canonical channel titles stay in storage. Never use an opaque chat id as a label. */
export function displayChannelSessionTitle(title: string, prefix: string): string | null {
  const channelMatch = /^\[Channel\]\s*(.*)$/i.exec(title.trim());
  if (!channelMatch) return null;
  const tail = channelMatch[1].trim();
  // The producer puts the account first. Keep all subsequent separators in the group name.
  const separator = tail.indexOf(' · ');
  const group = separator === -1 ? '' : tail.slice(separator + 3).trim();
  const legacySeparator = tail.lastIndexOf('·');
  const fallback = legacySeparator !== -1 && opaqueChannelId.test(tail.slice(legacySeparator + 1).trim())
    ? tail.slice(0, legacySeparator).trim() : tail;
  const name = group && !opaqueChannelId.test(group) ? group : fallback;
  return name && !opaqueChannelId.test(name) ? `${prefix} ${name}` : prefix;
}
