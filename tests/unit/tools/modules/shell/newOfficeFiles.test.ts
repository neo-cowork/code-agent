// ============================================================================
// newOfficeFiles — 命令期间在工作目录里新写出的 office 文件
// （N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修 r2）
//
// Bash 跑完后，快照里变了样的 office 文件会挂成产物。模型在技能临时目录 .work/ 下为核对公式
// 留的重算副本也是 .xlsx，以前一样被挂上，产物卡里就成了两份同名表格。临时目录不在观察范围内。
// ============================================================================

import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findChangedOfficeFiles, snapshotOfficeFiles } from '../../../../../src/host/tools/modules/shell/newOfficeFiles';

const roots: string[] = [];

function root(): string {
  const dir = path.join(os.tmpdir(), `new-office-files-${process.pid}-${roots.length}-${Date.now()}`);
  roots.push(dir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const BYTES = Buffer.from('PK\u0003\u0004region-summary.xlsx');

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('findChangedOfficeFiles', () => {
  it('a workbook written at the root during the command is reported; one written under the skill scratch folder is not', async () => {
    const dir = root();
    const before = await snapshotOfficeFiles(dir);
    mkdirSync(path.join(dir, '.work', 'recalc'), { recursive: true });
    writeFileSync(path.join(dir, 'region-summary.xlsx'), BYTES);
    writeFileSync(path.join(dir, '.work', 'recalc', 'region-summary.xlsx'), Buffer.concat([BYTES, Buffer.from('recalculated')]));

    expect((await findChangedOfficeFiles(dir, before)).map((file) => path.relative(dir, file))).toEqual(['region-summary.xlsx']);
  });

  it('a copy with the same bytes as the original is left out as well', async () => {
    const dir = root();
    const before = await snapshotOfficeFiles(dir);
    mkdirSync(path.join(dir, '.work', 'copy'), { recursive: true });
    writeFileSync(path.join(dir, '.work', 'copy', 'region-summary.xlsx'), BYTES);

    expect(await findChangedOfficeFiles(dir, before)).toEqual([]);
  });

  it('a subfolder that is not a scratch folder is still watched', async () => {
    const dir = root();
    const before = await snapshotOfficeFiles(dir);
    mkdirSync(path.join(dir, 'reports'), { recursive: true });
    writeFileSync(path.join(dir, 'reports', 'summary.xlsx'), BYTES);

    expect((await findChangedOfficeFiles(dir, before)).map((file) => path.relative(dir, file))).toEqual([path.join('reports', 'summary.xlsx')]);
  });
});
