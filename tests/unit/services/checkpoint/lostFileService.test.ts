import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lost-files-')));
const owned = vi.hoisted(() => ({ paths: new Set<string>() }));
vi.mock('../../../../src/host/platform/appPaths', () => ({ getUserDataPath: () => path.join(base, 'data') }));
vi.mock('../../../../src/host/services/core', () => ({
  getDatabase: () => ({
    isReady: true,
    getDb: () => ({ prepare: () => ({ get: (_session: string, real: string) => (owned.paths.has(real) ? { 1: 1 } : undefined) }) }),
  }),
}));

import { guardFolder, listLostFiles, restoreLostFiles } from '../../../../src/host/services/checkpoint/lostFileService';

let dir = '';
let session = '';
let count = 0;
const at = (file: string) => path.join(dir, file);
const read = (file: string) => fs.readFileSync(at(file), 'utf8');
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), text);
};
/** 跑一条「命令」，返回这条对话里累计弄丢的文件。 */
async function run(command: () => void, background = false) {
  const guard = await guardFolder(dir, session);
  if (background) guard?.markBackground();
  command();
  await guard?.finish();
  return lost();
}
const lost = async () => (await listLostFiles(session)).flatMap((record) => record.files.map(({ path: file, kind }) => `${kind} ${file}`)).sort();

beforeAll(() => fs.mkdirSync(path.join(base, 'data')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
beforeEach(() => {
  count += 1;
  session = `s${count}`;
  dir = path.join(base, `work${count}`);
  owned.paths.clear();
  write('报告.txt', '原稿');
  write('素材/图.bin', '\u0000\u0001binary');
});

describe('误删可恢复', () => {
  it('没动到原有文件时什么都不留', async () => {
    expect(await run(() => { read('报告.txt'); write('新建.txt', 'x'); })).toEqual([]);
    expect(await run(() => { write('新建.txt', 'y'); fs.rmSync(at('新建.txt')); })).toEqual([]);
    // 内容没变只是重写了一遍
    expect(await run(() => { fs.rmSync(at('报告.txt')); write('报告.txt', '原稿'); })).toEqual([]);
  });

  it('删掉和改掉的原有文件都能恢复，二进制也原样回来；再点一次换回改后的版本', async () => {
    expect(await run(() => { write('报告.txt', '被脚本改坏'); fs.rmSync(at('素材'), { recursive: true }); }))
      .toEqual(['deleted 素材/图.bin', 'overwritten 报告.txt']);
    const [record] = await listLostFiles(session);
    expect((await restoreLostFiles(session, record.id)).failed).toEqual([]);
    expect([read('报告.txt'), read('素材/图.bin')]).toEqual(['原稿', '\u0000\u0001binary']);
    const back = await restoreLostFiles(session, record.id);
    expect(back.record?.files.every((file) => file.restored === (file.kind === 'deleted'))).toBe(true);
    expect([read('报告.txt'), read('素材/图.bin')]).toEqual(['被脚本改坏', '\u0000\u0001binary']);
  });

  it('恢复时不丢用户后来的改动', async () => {
    await run(() => write('报告.txt', '脚本版'));
    write('报告.txt', '用户后来改的');
    const [record] = await listLostFiles(session);
    await restoreLostFiles(session, record.id);
    expect(read('报告.txt')).toBe('原稿');
    await restoreLostFiles(session, record.id);
    expect(read('报告.txt')).toBe('用户后来改的');
  });

  it('移动、改名、先复制再删不算删除；之后真删了仍然算', async () => {
    expect(await run(() => { fs.mkdirSync(at('归档')); fs.renameSync(at('报告.txt'), at('归档/报告.txt')); })).toEqual([]);
    expect(await run(() => fs.copyFileSync(at('归档/报告.txt'), at('副本.txt')))).toEqual([]);
    expect(await run(() => fs.rmSync(at('归档/报告.txt')))).toEqual([]);
    expect(await run(() => fs.rmSync(at('副本.txt')))).toEqual(['deleted 副本.txt']);
  });

  it('反复改同一个文件只留最早那一版；两条命令之间用户改过的重新受保护', async () => {
    await run(() => write('报告.txt', '脚本第一版'));
    expect(await run(() => write('报告.txt', '脚本第二版'))).toEqual(['overwritten 报告.txt']);
    const [first] = await listLostFiles(session);
    write('报告.txt', '用户定稿版');
    expect(await run(() => write('报告.txt', '又被脚本改'))).toHaveLength(2);
    const second = (await listLostFiles(session)).find(({ id }) => id !== first.id);
    await restoreLostFiles(session, second?.id ?? '');
    expect(read('报告.txt')).toBe('用户定稿版');
  });

  it('后台命令只认删除；编辑工具经手的文件不重复提示', async () => {
    expect(await run(() => write('报告.txt', '后台期间有人改了'), true)).toEqual([]);
    expect(await run(() => fs.rmSync(at('素材/图.bin')), true)).toEqual(['deleted 素材/图.bin']);
    owned.paths.add(at('报告.txt'));
    expect(await run(() => fs.rmSync(at('报告.txt')))).toEqual(['deleted 素材/图.bin']);
  });

  it('两条命令同时跑，先跑完的不会把另一条弄丢的漏掉', async () => {
    const slow = await guardFolder(dir, session);
    fs.rmSync(at('报告.txt'));
    const quick = await guardFolder(dir, session);
    await quick?.finish();
    await slow?.finish();
    expect(await lost()).toEqual(['deleted 报告.txt']);
  });

  it('别的对话拿不到也恢复不了；目标换成指向外面的链接时不写出去', async () => {
    await run(() => fs.rmSync(at('素材'), { recursive: true }));
    const [record] = await listLostFiles(session);
    expect(await listLostFiles('other')).toEqual([]);
    expect((await restoreLostFiles('other', record.id)).record).toBeNull();
    expect((await restoreLostFiles(session, '../../etc')).record).toBeNull();
    const outside = path.join(base, `outside${count}`);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, at('素材'));
    expect((await restoreLostFiles(session, record.id)).failed).toEqual(['素材/图.bin']);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect((await listLostFiles(session))[0].files[0].restored).toBe(false);
  });

  it('能重新生成的目录不留底；文件太多或包含数据目录时不留底', async () => {
    write('node_modules/a.js', '1');
    expect(await run(() => fs.rmSync(at('node_modules'), { recursive: true }))).toEqual([]);
    expect(await guardFolder(base, session)).toBeUndefined();
    for (let i = 0; i < 5001; i += 1) fs.writeFileSync(at(`f${i}`), '');
    expect(await guardFolder(dir, session)).toBeUndefined();
  });
});
