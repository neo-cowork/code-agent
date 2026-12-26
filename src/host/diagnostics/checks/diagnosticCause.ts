// Keep machine identifiers in the report without losing the readable parts of a cause.
export function splitDiagnosticCause(text: string, code?: string) {
  const readable = text.split('\n').flatMap((line) => {
    if (line.trim() === code) return [];
    const stripped = line.replace(/\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\b/g, '');
    const cleaned = stripped === line ? line : stripped.replace(/^[\s:;–—-]+|[\s:;–—-]+$/g, '');
    return cleaned ? [cleaned] : [];
  }).join('\n');
  return { readable: readable || undefined, raw: readable !== text ? text : undefined };
}
