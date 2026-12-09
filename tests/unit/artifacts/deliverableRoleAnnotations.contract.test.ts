import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FILE_PRODUCERS = [
  ['src/host/tools/modules/file/write.ts', 2],
  ['src/host/tools/modules/file/append.ts', 1],
  ['src/host/tools/modules/file/multiEdit.ts', 1],
  ['src/host/tools/modules/file/notebookEdit.ts', 1],
  ['src/host/agent/runtime/deliverableProducedFiles.ts', 1],
] as const;

describe('written-file artifact role annotations', () => {
  it.each(FILE_PRODUCERS)('%s classifies every file artifact at the point of creation', (file, count) => {
    const source = readFileSync(resolve(process.cwd(), file), 'utf8');

    expect(source.match(/createFileArtifact\(/g)).toHaveLength(count);
    expect(source.match(/\brole: resolveWrittenFileArtifactRole\(\w+\)/g)).toHaveLength(count);
  });
});
