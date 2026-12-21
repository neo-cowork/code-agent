import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const source = fs.readFileSync(path.join(process.cwd(), 'src-tauri/src/native_desktop.rs'), 'utf8');

function rustFunction(name: string): string {
  const start = source.indexOf(`fn ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('\n}', start);
  expect(end, name).toBeGreaterThan(start);
  return source.slice(start, end).replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ');
}

describe('desktop activity screenshots', () => {
  it('rechecks capture on return even within the event deduplication window', () => {
    expect(rustFunction('fingerprint_for_context')).toContain('snapshot.session_state');
    const collector = rustFunction('desktop_start_collector');
    expect(collector).toContain('let fingerprint = fingerprint_for_context(&snapshot)');
    expect(collector).toContain('previous != &fingerprint');
    expect(collector).toContain('changed || aged_out');
    expect(collector).toContain('if should_persist { let decision = collector_screenshot_decision(');
  });

  it('gates the only collector capture on presence and records presence and outcome', () => {
    const decision = rustFunction('collector_screenshot_decision');
    expect(decision).toContain(
      'if matches!(session_state, Some("idle" | "locked")) { ScreenshotDecision::SkippedAway } else { ScreenshotDecision::Capture }',
    );

    const collector = rustFunction('desktop_start_collector');
    expect(collector).not.toContain('"screencapture"');
    expect(collector.match(/capture_screenshot_to_path\(/g)).toHaveLength(1);
    expect(collector).toMatch(
      /let decision = collector_screenshot_decision\([^;]*snapshot\.session_state\.as_deref\(\),? \); let screenshot_path = if decision == ScreenshotDecision::Capture \{[^{}]*capture_screenshot_to_path\(/,
    );
    expect(rustFunction('capture_screenshot_to_path')).toContain('run_command_with_timeout("screencapture"');
    expect(collector).toMatch(/Ok\(result\) => \{[^{}]*Some\(result\.path\) \} Err\(error\) => \{.*? None \}/);
    expect(collector).toContain(
      'else { None }; let event = build_activity_event(snapshot.clone(), fingerprint.clone(), decision, screenshot_path);',
    );

    const event = rustFunction('build_activity_event');
    expect(event).toContain('session_state: snapshot.session_state');
    expect(event).toContain('idle_seconds: snapshot.idle_seconds');
    expect(event).toContain('screenshot_status: Some(decision.status(screenshot_path.is_some()).to_owned())');
    expect(source).toContain('Self::Capture if captured => "captured"');
    expect(source).toContain('Self::Capture => "failed"');
    expect(source).toContain('Self::SkippedAway => "skipped_away"');
  });
});
