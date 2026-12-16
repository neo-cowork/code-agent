import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lost-files-')));
const owned = vi.hoisted(() => ({ rows: new Map<string, { file_existed: number; post_write_digest: string; created_at: number }>() }));
vi.mock('../../../../src/host/platform/appPaths', () => ({ getUserDataPath: () => path.join(base, 'data') }));
vi.mock('../../../../src/host/services/core', () => ({
  getDatabase: () => ({
    isReady: true,
    getDb: () => ({ prepare: () => ({ all: (_session: string, real: string) => (owned.rows.has(real) ? [owned.rows.get(real)] : []) }) }),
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
  owned.rows.clear();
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
    const wrote = (text: string, created_at = 1) => owned.rows.set(at('报告.txt'), {
      file_existed: 0, created_at, post_write_digest: `sha256:${createHash('sha256').update(text).digest('hex')}`,
    });
    wrote(read('报告.txt'));
    expect(await run(() => fs.rmSync(at('报告.txt')))).toEqual(['deleted 素材/图.bin']);
    // Neo 新建、用户后来亲手改过的，重新受保护
    wrote('Neo 写的');
    write('报告.txt', '用户改过');
    expect(await run(() => fs.rmSync(at('报告.txt')))).toEqual(['deleted 素材/图.bin', 'deleted 报告.txt'].sort());
  });

  it('两条命令同时跑，先跑完的不会把另一条弄丢的漏掉', async () => {
    const slow = await guardFolder(dir, session);
    fs.rmSync(at('报告.txt'));
    const quick = await guardFolder(dir, session);
    await quick?.finish();
    await slow?.finish();
    expect(await lost()).toEqual(['deleted 报告.txt']);
  });

  it('后台命令还开着时，前台命令删的归前台那条，当场就能恢复；恢复出来的文件继续受保护', async () => {
    const server = await guardFolder(dir, 'other-session');
    server?.markBackground();
    expect(await run(() => fs.rmSync(at('报告.txt')))).toEqual(['deleted 报告.txt']);
    expect(await listLostFiles('other-session')).toEqual([]);
    const [record] = await listLostFiles(session);
    await restoreLostFiles(session, record.id);
    expect(await run(() => fs.rmSync(at('报告.txt')))).toHaveLength(2);
    await server?.finish();
    expect(await listLostFiles('other-session')).toEqual([]);
  });

  it('恢复和命令收尾撞在一起不会互相卡死，也不会冲掉已恢复的状态', async () => {
    const server = await guardFolder(dir, session);
    server?.markBackground();
    fs.rmSync(at('报告.txt'));
    const probe = await guardFolder(dir, session); // 触发一次对比，后台那条当场落记录
    await probe?.finish();
    const [record] = await listLostFiles(session);
    fs.rmSync(at('素材/图.bin'));
    await Promise.all([restoreLostFiles(session, record.id), server?.finish()]);
    expect(read('报告.txt')).toBe('原稿');
    const files = (await listLostFiles(session)).flatMap((item) => item.files);
    expect(files.find((file) => file.path === '报告.txt')?.restored).toBe(true);
    expect(files.some((file) => file.path === '素材/图.bin')).toBe(true);
  });

  it('删掉后又重新生成的，恢复时新的那份留着，能换回来', async () => {
    await run(() => fs.rmSync(at('报告.txt')));
    write('报告.txt', '重新生成的');
    const [record] = await listLostFiles(session);
    expect((await restoreLostFiles(session, record.id)).record?.files[0]).toMatchObject({ kind: 'deleted', restored: true, swappable: true });
    expect(read('报告.txt')).toBe('原稿');
    await restoreLostFiles(session, record.id);
    expect(read('报告.txt')).toBe('重新生成的');
  });

  it('恢复后又被命令改掉，还能再找回来', async () => {
    await run(() => write('报告.txt', '脚本版'));
    await restoreLostFiles(session, (await listLostFiles(session))[0].id);
    expect(await run(() => write('报告.txt', '又一版'))).toEqual(['overwritten 报告.txt', 'overwritten 报告.txt']);
  });

  it('后台命令开着时用户新放进来的文件也受保护；文件被换成同名文件夹算被删', async () => {
    const server = await guardFolder(dir, 'other-session');
    server?.markBackground();
    write('用户新放的.txt', '重要');
    expect(await run(() => fs.rmSync(at('用户新放的.txt')))).toEqual(['deleted 用户新放的.txt']);
    expect(await run(() => { fs.rmSync(at('报告.txt')); fs.mkdirSync(at('报告.txt')); })).toContain('deleted 报告.txt');
    await server?.finish();
  });

  it('目录一时读不了不算被删', async () => {
    expect(await run(() => fs.chmodSync(at('素材'), 0o000))).toEqual([]);
    fs.chmodSync(at('素材'), 0o755);
    expect(await run(() => fs.rmSync(at('素材/图.bin')))).toEqual(['deleted 素材/图.bin']);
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
