// Blank lines separate items in loose Markdown lists. Keep offsets into the
// original strings so neither the parked prefix nor the new tail is reformatted.
function listLines(text: string) {
  return Array.from(text.matchAll(/[^\r\n]+/g)).filter(match => match[0].trim());
}

export function continueList(previous: string, incoming: string, phase: 'live' | 'final' = 'live'): string {
  const replay = incoming.trimStart();
  if (!previous || replay.startsWith(previous)) return incoming;
  // Exact replay can start with a heading or other non-list text.
  if (phase === 'live' && previous.startsWith(replay)) return previous;
  const lines = listLines(previous);
  // The model may repeat a Markdown heading verbatim but reword item one.
  // Keep offsets in the original strings when aligning the numbered bodies.
  const heading = lines[0]?.[0];
  const titled = heading && /^#{1,6}[ \t]+/.test(heading);
  if (titled) lines.shift();
  // Only align flat, consecutive lists. A stop can split even the next number.
  const last = lines.at(-1)?.[0];
  if (last && String(lines.length).startsWith(last)) lines.pop();
  if (lines.length < 2 || !lines.every(([line], i) => line === `${i + 1}.` || line.startsWith(`${i + 1}. `))) {
    return incoming;
  }
  const rerun = listLines(replay);
  if (titled && rerun.shift()?.[0] !== heading) return incoming;
  // A terminal answer must actually reach the stop and remain consecutive.
  // A shorter or unaligned response is authoritative, unlike a live delta.
  if (phase === 'final' && (rerun.length < lines.length ||
    !rerun.every(([line], i) => line.startsWith(`${i + 1}. `)))) return incoming;
  for (let i = 0; i < Math.min(lines.length, rerun.length); i++) {
    const marker = `${i + 1}. `;
    const line = rerun[i][0];
    if (i === rerun.length - 1 && marker.startsWith(line)) return previous;
    if (!line.startsWith(marker)) return incoming;
  }
  if (rerun.length < lines.length) return previous;
  const index = lines.length - 1;
  const parked = lines[index];
  const current = rerun[index];
  const end = parked.index + parked[0].length;
  if (end < previous.length && rerun.length === lines.length) return phase === 'live' ? previous : incoming;
  // Complete a cut line only if the model actually repeated its visible text.
  const skip = current[0].startsWith(parked[0]) ? parked[0].length : current[0].length;
  return previous.slice(0, end) + replay.slice(current.index + skip);
}
