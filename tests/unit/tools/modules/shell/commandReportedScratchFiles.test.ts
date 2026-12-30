// ============================================================================
// 命令输出里报告的新文件：技能临时目录下的不算
// （N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修 r2）
//
// 英文 /xlsx 真跑里，模型用 LibreOffice 重算公式：`soffice --convert-to xlsx --outdir .work/recalc
// region-summary.xlsx; ls -la .work/recalc/`。命令输出里报了 .work/recalc/region-summary.xlsx，
// 它就和工作目录根上的成品一起被挂成了产物。成品只该是根上那一份。
// ============================================================================

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectReportedFilesOnDisk,
  commandReportedFileArtifacts,
} from '../../../../../src/host/tools/artifacts/commandProducedFiles';

const BYTES = Buffer.from('PK\u0003\u0004region-summary.xlsx');
let workDir = '';

function write(relative: string, bytes: Buffer = BYTES): string {
  const filePath = join(workDir, relative);
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, bytes);
  return filePath;
}

afterEach(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

describe('command-reported files under the skill scratch folder', () => {
  it('a path printed in a command output under the scratch folder is not a produced file; the workbook at the root is', () => {
    workDir = realpathSync(mkdtempSync(join(tmpdir(), 'reported-scratch-')));
    const root = write('region-summary.xlsx');
    const copy = write(join('.work', 'recalc', 'region-summary.xlsx'), Buffer.concat([BYTES, Buffer.from('recalculated')]));
    const output = `saved: ${root}\nconverted: ${copy}\n`;

    expect(collectReportedFilesOnDisk(output, { cwd: workDir, sinceMs: Date.now() - 60_000 }).map((file) => file.path)).toEqual([root]);
  });

  it('a copy with the same bytes as the original is left out as well', () => {
    workDir = realpathSync(mkdtempSync(join(tmpdir(), 'reported-scratch-')));
    const copy = write(join('.work', 'copy', 'region-summary.xlsx'));

    expect(collectReportedFilesOnDisk(`copy: ${copy}`, { cwd: workDir, sinceMs: Date.now() - 60_000 })).toEqual([]);
  });

  it('for the final reply the path is still found, so a file the user names inside the scratch folder keeps its card', () => {
    workDir = realpathSync(mkdtempSync(join(tmpdir(), 'reported-scratch-')));
    const named = write(join('.work', 'out.xlsx'));
    const reply = `已保存为 ${named}`;

    expect(collectReportedFilesOnDisk(reply, { cwd: workDir, sinceMs: Date.now() - 60_000, forReplyArtifacts: true }).map((file) => file.path)).toEqual([named]);
  });

  it('the command result hangs only the workbook at the root as a deliverable artifact', async () => {
    workDir = realpathSync(mkdtempSync(join(tmpdir(), 'reported-scratch-')));
    const root = write('region-summary.xlsx');
    const copy = write(join('.work', 'recalc', 'region-summary.xlsx'));

    const artifacts = await commandReportedFileArtifacts({
      output: `saved: ${root}\nconverted: ${copy}`,
      cwd: workDir,
      sinceMs: Date.now() - 60_000,
      sourceTool: 'Bash',
    });

    expect(artifacts?.map((artifact) => artifact.path)).toEqual([root]);
    expect(artifacts?.every((artifact) => artifact.role === 'deliverable')).toBe(true);
  });

  it('a subfolder that is not a scratch folder is reported as before', () => {
    workDir = realpathSync(mkdtempSync(join(tmpdir(), 'reported-scratch-')));
    const archived = write(join('reports', 'region-summary.xlsx'));

    expect(collectReportedFilesOnDisk(`saved: ${archived}`, { cwd: workDir, sinceMs: Date.now() - 60_000 }).map((file) => file.path)).toEqual([archived]);
  });
});
