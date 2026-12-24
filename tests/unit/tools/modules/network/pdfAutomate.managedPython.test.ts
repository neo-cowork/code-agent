// ============================================================================
// PdfAutomate × managed Python runtime regression tests
//
// Runs the real scripts/pdf_tools.py through the real executePdfAutomate and
// executePythonScript bridge against an installed managed Python interpreter
// (synced strictly from resources/python-runtime/requirements.lock.txt).
// No executePythonScript or child_process mocks are used here.
// ============================================================================

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, Logger, ToolContext } from '../../../../../src/host/protocol/tools';
import { getManagedPythonPath } from '../../../../../src/host/runtime/pythonEnv/state';
import { executePdfAutomate } from '../../../../../src/host/tools/modules/network/pdfAutomate';
import { en } from '../../../../../src/renderer/i18n/en';
import { toolErrorCodesEn, toolErrorCodesZh } from '../../../../../src/renderer/i18n/toolErrorCodes';
import { zh } from '../../../../../src/renderer/i18n/zh';
import {
  humanizeToolError,
  humanizeToolFailureReason,
  resolveCollapsedFailureSummary,
} from '../../../../../src/renderer/utils/toolExecutionPresentation';

// tests/globalSetup.ts isolates CODE_AGENT_DATA_DIR into a fresh empty temp dir.
// Look up an already-installed managed runtime from NEO_MANAGED_PYTHON_DATA_DIR
// or the default ~/.code-agent data dir; CI without a managed runtime skips the
// real-interpreter suite cleanly.
function findInstalledManagedRuntime(): { dataDir: string; pythonPath: string } | null {
  const candidates = [
    process.env.NEO_MANAGED_PYTHON_DATA_DIR?.trim(),
    path.join(homedir(), '.code-agent'),
  ].filter((dir): dir is string => Boolean(dir));
  for (const dataDir of candidates) {
    const pythonPath = getManagedPythonPath({ dataDir });
    if (pythonPath) return { dataDir, pythonPath };
  }
  return null;
}

const managedRuntime = findInstalledManagedRuntime();
const managedPython = managedRuntime?.pythonPath ?? null;

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(workingDir: string): ToolContext {
  return {
    sessionId: 'pdf-managed-python-test',
    workingDir,
    abortSignal: new AbortController().signal,
    logger: makeLogger(),
    emit: () => void 0,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });

function runManagedPy(code: string, args: string[] = []): string {
  if (!managedPython) throw new Error('Managed Python interpreter is not installed');
  return execFileSync(managedPython, ['-c', code, ...args], { encoding: 'utf8' }).trim();
}

function createSamplePdf(filePath: string, sizes: Array<[number, number]>): void {
  runManagedPy(
    `import json, sys, pypdfium2 as pdfium
doc = pdfium.PdfDocument.new()
try:
    for w, h in json.loads(sys.argv[2]):
        doc.new_page(w, h)
    doc.save(sys.argv[1])
finally:
    doc.close()
`,
    [filePath, JSON.stringify(sizes)],
  );
}

function inspectPdf(filePath: string): { pageCount: number; pageSizes: Array<[number, number]> } {
  const raw = runManagedPy(
    `import json, sys, pypdfium2 as pdfium
doc = pdfium.PdfDocument(sys.argv[1])
try:
    sizes = [[round(doc[i].get_size()[0]), round(doc[i].get_size()[1])] for i in range(len(doc))]
    print(json.dumps({"pageCount": len(doc), "pageSizes": sizes}))
finally:
    doc.close()
`,
    [filePath],
  );
  return JSON.parse(raw) as { pageCount: number; pageSizes: Array<[number, number]> };
}

describe('PDF_TO_DOCX_UNAVAILABLE localized user copy', () => {
  it('renders localized zh and en copy without pip or Python jargon', () => {
    const rawError = 'PDF to DOCX conversion is not available in the built-in Python runtime. Extract text or tables from the PDF and generate a Word document instead.';
    const toolCall = {
      id: 'pdf-convert',
      name: 'PdfAutomate',
      arguments: { action: 'convert_to_docx', input_path: 'doc.pdf' },
      result: {
        toolCallId: 'pdf-convert',
        success: false,
        error: rawError,
        metadata: { code: 'PDF_TO_DOCX_UNAVAILABLE' },
      },
    };
    for (const [t, bundle] of [
      [zh, toolErrorCodesZh],
      [en, toolErrorCodesEn],
    ] as const) {
      const humanized = humanizeToolError(rawError, 'PdfAutomate', t, { code: 'PDF_TO_DOCX_UNAVAILABLE' });
      expect(humanized).toEqual(bundle.PDF_TO_DOCX_UNAVAILABLE);
      expect(resolveCollapsedFailureSummary(toolCall, t)).toBe(bundle.PDF_TO_DOCX_UNAVAILABLE.summary);
      expect(humanizeToolFailureReason(toolCall, t)).toBe(bundle.PDF_TO_DOCX_UNAVAILABLE.detail);
      expect(`${humanized?.summary ?? ''} ${humanized?.detail ?? ''}`).not.toMatch(/pip|python/i);
    }
  });
});

describe.skipIf(!managedPython)('PdfAutomate × real managed Python runtime (scripts/pdf_tools.py)', () => {
  const tmpDirs: string[] = [];

  beforeEach(() => {
    if (managedRuntime) {
      vi.stubEnv('CODE_AGENT_DATA_DIR', managedRuntime.dataDir);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeWorkDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'pdf-managed-py-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('uses an interpreter with pypdfium2 locked and without pypdf or pdf2docx', () => {
    const raw = runManagedPy(
      `import importlib.util, json
print(json.dumps({
    "pypdfium2": importlib.util.find_spec("pypdfium2") is not None,
    "pypdf": importlib.util.find_spec("pypdf") is not None,
    "pdf2docx": importlib.util.find_spec("pdf2docx") is not None,
}))
`,
    );
    expect(JSON.parse(raw)).toEqual({
      pypdfium2: true,
      pypdf: false,
      pdf2docx: false,
    });
  });

  it('merges two PDFs preserving page count and order', async () => {
    const workDir = makeWorkDir();
    const pdfA = path.join(workDir, 'a.pdf');
    const pdfB = path.join(workDir, 'b.pdf');
    const mergedPdf = path.join(workDir, 'merged.pdf');

    createSamplePdf(pdfA, [
      [100, 200],
      [150, 200],
    ]);
    createSamplePdf(pdfB, [[300, 400]]);

    const mergeResult = await executePdfAutomate(
      {
        action: 'merge',
        input_files: ['a.pdf', 'b.pdf'],
        output_path: 'merged.pdf',
      },
      makeCtx(workDir),
      allowAll,
    );

    expect(mergeResult.ok).toBe(true);
    if (!mergeResult.ok) throw new Error(mergeResult.error);
    expect(mergeResult.meta).toMatchObject({
      input_count: 2,
      output_path: mergedPdf,
    });
    expect(inspectPdf(mergedPdf)).toEqual({
      pageCount: 3,
      pageSizes: [
        [100, 200],
        [150, 200],
        [300, 400],
      ],
    });
  });

  it('splits a PDF by 0-based start / exclusive end ranges and rejects invalid ranges', async () => {
    const workDir = makeWorkDir();
    const sourcePdf = path.join(workDir, 'source.pdf');
    const part1 = path.join(workDir, 'part1.pdf');
    const part2 = path.join(workDir, 'part2.pdf');

    createSamplePdf(sourcePdf, [
      [100, 200],
      [150, 200],
      [300, 400],
    ]);

    const splitResult = await executePdfAutomate(
      {
        action: 'split',
        input_path: 'source.pdf',
        ranges: [
          { start: 0, end: 2, output: 'part1.pdf' },
          { start: 2, end: 3, output: 'part2.pdf' },
        ],
      },
      makeCtx(workDir),
      allowAll,
    );

    expect(splitResult.ok).toBe(true);
    if (!splitResult.ok) throw new Error(splitResult.error);
    expect(splitResult.meta).toMatchObject({
      total_pages: 3,
      outputs: [
        { output_path: part1, pages: '1-2', page_count: 2 },
        { output_path: part2, pages: '3-3', page_count: 1 },
      ],
    });
    expect(inspectPdf(part1)).toEqual({
      pageCount: 2,
      pageSizes: [
        [100, 200],
        [150, 200],
      ],
    });
    expect(inspectPdf(part2)).toEqual({
      pageCount: 1,
      pageSizes: [[300, 400]],
    });

    const invalidRange = await executePdfAutomate(
      {
        action: 'split',
        input_path: 'source.pdf',
        ranges: [{ start: 2, end: 5, output: 'bad.pdf' }],
      },
      makeCtx(workDir),
      allowAll,
    );
    expect(invalidRange.ok).toBe(false);
  });

  it('returns PDF_TO_DOCX_UNAVAILABLE without pip advice on convert_to_docx', async () => {
    const workDir = makeWorkDir();
    const pdfA = path.join(workDir, 'a.pdf');
    createSamplePdf(pdfA, [[200, 300]]);

    const result = await executePdfAutomate(
      {
        action: 'convert_to_docx',
        input_path: 'a.pdf',
        output_path: 'a.docx',
      },
      makeCtx(workDir),
      allowAll,
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected convert_to_docx to fail in managed runtime');
    expect(result.code).toBe('PDF_TO_DOCX_UNAVAILABLE');
    expect(result.error).toContain('not available in the built-in Python runtime');
    expect(result.error).not.toMatch(/pip/i);

    for (const [t, bundle] of [
      [zh, toolErrorCodesZh],
      [en, toolErrorCodesEn],
    ] as const) {
      const copy = humanizeToolError(result.error, 'PdfAutomate', t, { code: result.code });
      expect(copy).toEqual(bundle.PDF_TO_DOCX_UNAVAILABLE);
      expect(`${copy?.summary ?? ''} ${copy?.detail ?? ''}`).not.toMatch(/pip|python/i);
    }
  });
});
