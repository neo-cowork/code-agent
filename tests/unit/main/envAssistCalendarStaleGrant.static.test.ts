import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Collector-visible source contract; Rust loopback tests exercise the route behavior.
it('feeds fresh calendar visibility into the bridge permission decision', () => {
  const path = 'src-tauri/src/env_assist_bridge/calendar.rs';
  const source = readFileSync(path, 'utf8');
  const status = source.match(/^fn calendar_status\([^\n]+\{\n([\s\S]*?)^}/m)?.[1];

  expect(status, path).toMatch(
    /raw\s*==\s*0\s*&&\s*answer\s*==\s*Some\(true\)\s*&&\s*match\s+handlers\.list_calendars\(\)\s*\{\s*Ok\(calendars\)\s*=>\s*!calendars\.is_empty\(\)/,
  );
  expect(status, path).toMatch(/effective_status\(raw,\s*answer,\s*calendars_visible\)/);
});

it('does not let a cached Allow alone upgrade not-determined status', () => {
  const path = 'src-tauri/src/env_assist_calendar.rs';
  const source = readFileSync(path, 'utf8');
  const policy = source.match(/^pub fn effective_status\([^\n]+\{\n([\s\S]*?)^}/m)?.[1];

  expect(policy, path).toMatch(
    /if\s+raw\s*==\s*0\s*&&\s*answer\s*==\s*Some\(true\)\s*&&\s*calendars_visible\s*\{\s*FULL_ACCESS\s*}\s*else\s*\{\s*raw\s*}/,
  );
});
