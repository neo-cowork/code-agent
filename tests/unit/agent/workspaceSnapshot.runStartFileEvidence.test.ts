import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureRunStartFileEvidence } from '../../../src/host/agent/workspaceSnapshot';
import { MAX_EXPLICIT_FILE_PATH_PROBES } from '../../../src/host/tools/artifacts/commandProducedFiles';

const roots: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(os.tmpdir(), 'run-start-evidence-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('captureRunStartFileEvidence', () => {
  it('keeps absent and present distinct for explicit paths inside a skipped out directory', () => {
    const root = workspace();
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'out', 'old.csv'), 'old');

    const evidence = captureRunStartFileEvidence(root, 'Write out/new.csv after reading out/old.csv');
    const states = [...evidence.entries.values()];

    expect(states).toContain('absent');
    expect(states).toContain('present');
    expect(states).not.toContain('unknown');
  });

  it('marks lexical parent escapes unknown instead of probing them as workspace files', () => {
    const root = workspace();
    const evidence = captureRunStartFileEvidence(root, 'Write ../escape.csv');

    expect([...evidence.entries.values()]).toEqual(['unknown']);
  });

  it('marks a symlinked parent that escapes the workspace unknown', () => {
    const root = workspace();
    const outside = mkdtempSync(join(os.tmpdir(), 'run-start-outside-'));
    roots.push(outside);
    symlinkSync(outside, join(root, 'out'), 'dir');

    const evidence = captureRunStartFileEvidence(root, 'Write out/meeting-actions.csv');

    expect([...evidence.entries.values()]).toEqual(['unknown']);
  });

  it('keeps the home-directory guard fail-closed', () => {
    const evidence = captureRunStartFileEvidence(os.homedir(), 'Write run-start-probe.csv');

    expect(evidence.workspaceGuarded).toBe(true);
    expect([...evidence.entries.values()]).toEqual(['unknown']);
  });

  it('applies the same home guard when the workspace is a symlink to the home directory', () => {
    const root = workspace();
    const link = join(root, 'home-link');
    symlinkSync(os.homedir(), link, 'dir');

    const evidence = captureRunStartFileEvidence(link, 'Write run-start-probe.csv');

    expect(evidence.workspaceGuarded).toBe(true);
    expect([...evidence.entries.values()]).toEqual(['unknown']);
  });

  it('keeps direct evidence usable inside an NFD-named workspace', () => {
    const parent = workspace();
    const root = join(parent, 'cafe\u0301');
    mkdirSync(root);

    const evidence = captureRunStartFileEvidence(root, 'Write meeting-actions.csv');

    expect([...evidence.entries.values()]).toEqual(['absent']);
  });

  it('probes an existing NFD-named file through its real canonical path', () => {
    const root = workspace();
    writeFileSync(join(root, 'cafe\u0301.csv'), 'old');

    const evidence = captureRunStartFileEvidence(root, 'Write cafe\u0301.csv');

    expect([...evidence.entries.values()]).toEqual(['present']);
  });

  it('treats a directory at a named output path as no pre-existing regular file', () => {
    const root = workspace();
    mkdirSync(join(root, 'dir-output.csv'));

    const evidence = captureRunStartFileEvidence(root, 'Write dir-output.csv');

    expect([...evidence.entries.values()]).toEqual(['absent']);
  });

  it('bounds direct probes to the explicit-path scanner budget', () => {
    const root = workspace();
    const text = Array.from({ length: 45 }, (_, index) => `file-${index}.csv`).join(' ');
    const evidence = captureRunStartFileEvidence(root, text);

    expect(evidence.probeBudget).toBe(MAX_EXPLICIT_FILE_PATH_PROBES);
    expect(evidence.probed).toBeLessThanOrEqual(MAX_EXPLICIT_FILE_PATH_PROBES);
    expect(evidence.entries.size).toBeLessThanOrEqual(MAX_EXPLICIT_FILE_PATH_PROBES);
  });
});
