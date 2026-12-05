#!/usr/bin/env node
// Pass the current bound window state (or native get_window_state structured JSON)
// and an independent expected-body file. The archived focus check still runs separately.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export function verifyLiveNotes(state, expected) {
  const textAreas = state?.elements?.filter(({ role }) => role === 'AXTextArea');
  return textAreas?.length === 1 && textAreas[0].value === expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , observedPath, oraclePath] = process.argv;
  if (!observedPath || !oraclePath) {
    process.stderr.write('Usage: verify-live-notes.mjs <window-state.json> <expected-body.txt>\n');
    process.exitCode = 2;
  } else {
    const observed = JSON.parse(readFileSync(observedPath, 'utf8'));
    const matches = verifyLiveNotes(observed.state ?? observed, readFileSync(oraclePath, 'utf8'));
    process.stdout.write(matches ? 'Live document matches the complete expected body.\n' : 'Live document does not match.\n');
    process.exitCode = matches ? 0 : 1;
  }
}
