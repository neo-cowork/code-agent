// Pins the edit and tool-choice guidance that keeps short edit sessions inside their tool budget:
// read named files directly, reuse a disk-verified Edit instead of re-reading it, and run
// requested commands without a leading cd (the scripted approval policy refuses that form).
import { describe, expect, it } from 'vitest';
import { buildPrompt } from '../../../src/host/prompts/builder';
import { globSchema } from '../../../src/host/tools/modules/file/glob.schema';
import { multiEditSchema } from '../../../src/host/tools/modules/file/multiEdit.schema';
import { readSchema } from '../../../src/host/tools/modules/file/read.schema';
import { bashSchema } from '../../../src/host/tools/modules/shell/bash.schema';

describe('edit and tool-choice guidance in the model-visible request', () => {
  it('system prompt tells the model to read named files directly and reuse disk-verified edits', () => {
    const prompt = buildPrompt();
    expect(prompt).toContain('Named files: call Read directly by filename (never Glob/ls first).');
    expect(prompt).toContain('A disk-verified Edit confirms the patch. Never re-read just to verify it.');
    expect(prompt).toContain('the disk-verified Edit itself suffices; skip unrequested tsc/node commands');
    expect(prompt).toContain('Run requested commands verbatim without leading cd.');
    expect(prompt).toContain('For check-only requests, report the observed result, including failure.');
  });

  it('tool descriptions carry the same hints at the point of tool selection', () => {
    expect(globSchema.description).toContain('Skip Glob when target files are already named or read.');
    expect(readSchema.description).toContain('Read named files directly by workspace-relative or absolute path. No Glob first.');
    expect(readSchema.description).toContain('excluding the empty row added by a final newline');
    expect(multiEditSchema.description).toContain('Reuse that Read plus successful edits across turns.');
    expect(bashSchema.description).toContain('Never prefix with `cd <workspace>`');
  });
});
