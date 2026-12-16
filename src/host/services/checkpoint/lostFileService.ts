// ============================================================================
// 误删可恢复：没逐条问过用户的命令运行前，给工作文件夹留一份克隆（APFS 写时复制，
// 不额外占空间）；跑完对比，原有文件被删或被覆盖就留下旧版本，对话里一点恢复。
// 第一次整份克隆，之后只补变过的文件。任何一步失败都不影响命令本身，只记日志。
// ============================================================================

import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import { constants as fsConstants, type Stats } from 'fs';
import * as path from 'path';
import type { LostFileRecord, RestoreLostFilesResult } from '../../../shared/contract/fileRestore';
import { getUserDataPath } from '../../platform/appPaths';
import { createLogger } from '../infra/logger';
import { getDatabase } from '../core';

const logger = createLogger('LostFiles');

// 超过这个数就不留底：实测 5000 个文件第一次约 1 秒，再多就拖慢命令了。
const MAX_FILES = 5000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MIRROR_IDLE_MS = 30 * 60 * 1000;
// 能重新生成的目录不留底；带点的目录（.git、.venv…）一律跳过。
const REBUILDABLE = new Set(['node_modules', 'venv', 'env', '__pycache__']);
const REBUILDABLE_IN_REPO = new Set(['dist', 'build', 'out', 'target', 'coverage']);

type LossKind = LostFileRecord['files'][number]['kind'];
interface Entry { stamp: string; size: number }
interface Run {
  id: string;
  root: string;
  sessionId: string;
  startedAt: number;
  dir: string;
  losses: Map<string, LossKind>;
  /** 后台命令跑得久，期间用户或 Neo 自己也会改文件，只认删除。 */
  deletionsOnly: boolean;
}
interface Mirror {
  root: string;
  /** 调用方给的写法，可能带软链接；改动记录里存的是它。 */
  givenRoot: string;
  dir: string;
  entries: Map<string, Entry>;
  /** 命令新建的文件：Neo 自己的产物，反复改写不算动了原有文件。 */
  neoMade: Set<string>;
  runs: Set<Run>;
  queue: Promise<unknown>;
  idle?: NodeJS.Timeout;
}

export interface LostFileGuard {
  markBackground(): void;
  finish(): Promise<void>;
}

const mirrors = new Map<string, Mirror>();
let recordWrites: Promise<unknown> = Promise.resolve();
let swept = false;

const baseDir = () => path.join(getUserDataPath(), 'lost-files');
const recordsDir = () => path.join(baseDir(), 'records');
const mirrorsDir = () => path.join(baseDir(), 'mirrors');
const stampOf = (stat: Stats) => `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

async function clone(from: string, to: string): Promise<void> {
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.copyFile(from, to, fsConstants.COPYFILE_FICLONE);
}

/** 列出普通文件；超过 limit 返回 null。不跟随软链接，没下载到本机的 iCloud 文件不碰（一读就会触发下载）。 */
async function listFiles(root: string, limit = Infinity): Promise<Map<string, Entry> | null> {
  const top = await fs.readdir(root);
  const skip = top.includes('.git') ? new Set([...REBUILDABLE, ...REBUILDABLE_IN_REPO]) : REBUILDABLE;
  const files = new Map<string, Entry>();
  let seen = 0;
  const walk = async (dir: string): Promise<void> => {
    if (seen > limit) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !skip.has(entry.name)) await walk(full);
        return;
      }
      if (!entry.isFile() || ++seen > limit) return;
      const stat = await fs.lstat(full).catch(() => null);
      if (!stat || (stat.size > 0 && stat.blocks === 0)) return;
      files.set(path.relative(root, full), { stamp: stampOf(stat), size: stat.size });
    }));
  };
  await walk(root);
  return seen > limit ? null : files;
}

async function sameContent(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([fs.open(left), fs.open(right).catch(() => null)]);
  try {
    if (!b) return false;
    const chunkA = Buffer.allocUnsafe(1 << 20);
    const chunkB = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const [readA, readB] = await Promise.all([a.read(chunkA, 0, chunkA.length), b.read(chunkB, 0, chunkB.length)]);
      if (readA.bytesRead !== readB.bytesRead) return false;
      if (readA.bytesRead === 0) return true;
      if (!chunkA.subarray(0, readA.bytesRead).equals(chunkB.subarray(0, readB.bytesRead))) return false;
    }
  } finally {
    await a.close();
    await b?.close();
  }
}

/** 编辑工具经手的文件有自己的撤销；它新建的、之后没人动过的文件是 Neo 的产物。都不算命令弄丢的。 */
async function ownedByFileTools(run: Run, mirror: Mirror, file: string): Promise<boolean> {
  const database = getDatabase();
  const db = database.isReady ? database.getDb() : null;
  const rows = (db?.prepare(
    'SELECT file_existed, post_write_digest, created_at FROM file_checkpoints WHERE session_id = ? AND file_path IN (?, ?) AND uncertain_target = 0',
  ).all(run.sessionId, path.join(mirror.root, file), path.join(mirror.givenRoot, file)) ?? []) as Array<{
    file_existed: number; post_write_digest: string | null; created_at: number;
  }>;
  if (rows.some((row) => row.created_at >= run.startedAt)) return true;
  if (!rows.some((row) => row.file_existed === 0)) return false;
  const digest = `sha256:${createHash('sha256').update(await fs.readFile(path.join(mirror.dir, file))).digest('hex')}`;
  return rows.some((row) => row.post_write_digest === digest);
}

/** 一发现就写盘，不等命令收尾（后台命令可能开很久）。已恢复过的状态不动。 */
async function saveRecord(run: Run): Promise<void> {
  const next = recordWrites.then(async () => {
    const record = await readRecord(run.id) ?? { id: run.id, sessionId: run.sessionId, createdAt: run.startedAt, root: run.root, files: [] };
    const known = new Set(record.files.map((file) => file.path));
    for (const [file, kind] of run.losses) if (!known.has(file)) record.files.push({ path: file, kind, restored: false });
    await fs.writeFile(path.join(run.dir, 'record.json'), JSON.stringify(record));
  });
  recordWrites = next.catch(() => undefined);
  await next;
}

/**
 * 让克隆跟上文件夹现状；有命令在跑时，不见了或变了的原有文件把旧版本留进那条命令的记录。
 * 同时有几条命令时分不清是谁动的：先算前台的，再算后台的；同类里正在收尾的优先，其次最近开始的。
 */
async function sync(mirror: Mirror, now: Map<string, Entry>, finishing?: Run): Promise<void> {
  const added = [...now.keys()].filter((file) => !mirror.entries.has(file));
  const runs = [...mirror.runs].reverse().sort((a, b) => (
    Number(a.deletionsOnly) - Number(b.deletionsOnly) || Number(b === finishing) - Number(a === finishing)
  ));
  const kept = new Set<string>();
  const touched = new Set<Run>();
  for (const [file, before] of mirror.entries) {
    const after = now.get(file);
    if (after?.stamp === before.stamp) continue;
    const old = path.join(mirror.dir, file);
    const live = path.join(mirror.root, file);
    if (after?.size === before.size && await sameContent(old, live)) continue;
    if (!after) {
      // 没列出来不等于被删：可能目录一时读不了，或 iCloud 把它移出了本机
      const gone = await fs.lstat(live).then((stat) => !stat.isFile(), (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(errorCode(error) ?? ''));
      if (!gone) { now.set(file, before); continue; }
      // 换了位置或名字的不算删除
      let movedTo: string | undefined;
      for (const [other, entry] of now) {
        if (entry.size !== before.size || other === file) continue;
        if (entry.stamp === before.stamp || await sameContent(old, path.join(mirror.root, other))) { movedTo = other; break; }
      }
      if (movedTo) {
        if (!mirror.neoMade.has(file)) { mirror.neoMade.delete(movedTo); kept.add(movedTo); }
        await fs.rm(old, { force: true });
        continue;
      }
    }
    const kind: LossKind = after ? 'overwritten' : 'deleted';
    let run: Run | undefined;
    if (!mirror.neoMade.has(file)) {
      run = runs.find((candidate) => (kind === 'deleted' || !candidate.deletionsOnly) && !candidate.losses.has(file));
      if (run && await ownedByFileTools(run, mirror, file)) run = undefined;
    }
    if (run) {
      const saved = path.join(run.dir, 'files', file);
      await fs.mkdir(path.dirname(saved), { recursive: true });
      await fs.rename(old, saved);
      run.losses.set(file, kind);
      touched.add(run);
      // 原件已留底，之后这一版是命令写的
      if (after) mirror.neoMade.add(file);
    } else {
      // 两条命令之间的改动来自用户或编辑工具：这份内容重新受保护
      if (runs.length === 0) mirror.neoMade.delete(file);
      await fs.rm(old, { force: true });
    }
  }
  for (const run of touched) await saveRecord(run);
  // 只有后台命令开着时，中途冒出来的新文件多半是用户放的，照样保护
  if (finishing || runs.some((run) => !run.deletionsOnly)) for (const file of added) if (!kept.has(file)) mirror.neoMade.add(file);
  // 命令产出了成千上万个文件：新的不再留底，别让前台等着克隆；下条命令开始时会因超上限放弃整个文件夹
  if (now.size > MAX_FILES) for (const file of added) now.delete(file);
  await Promise.all([...now].map(async ([file, entry]) => {
    if (mirror.entries.get(file)?.stamp === entry.stamp) return;
    // 克隆不下来（没权限、刚好被删）就当这个文件没留底
    await clone(path.join(mirror.root, file), path.join(mirror.dir, file)).catch(() => now.delete(file));
  }));
  mirror.entries = now;
}

function enqueue<T>(mirror: Mirror, work: () => Promise<T>): Promise<T> {
  const next = mirror.queue.then(work);
  mirror.queue = next.catch(() => undefined);
  return next;
}

function dropMirror(mirror: Mirror): void {
  clearTimeout(mirror.idle);
  if (mirrors.get(mirror.root) === mirror) mirrors.delete(mirror.root);
  void fs.rm(mirror.dir, { recursive: true, force: true }).catch(() => undefined);
}

/** 过期的记录、已退出进程留下的克隆，放后台删。 */
async function sweep(): Promise<void> {
  for (const name of await fs.readdir(recordsDir()).catch(() => [])) {
    const dir = path.join(recordsDir(), name);
    const stat = await fs.stat(dir).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > RETENTION_MS) await fs.rm(dir, { recursive: true, force: true });
  }
  if (swept) return;
  swept = true;
  for (const name of await fs.readdir(mirrorsDir()).catch(() => [])) {
    const pid = Number.parseInt(name, 10);
    try {
      if (pid !== process.pid) process.kill(pid, 0);
    } catch (error) {
      if (errorCode(error) === 'ESRCH') await fs.rm(path.join(mirrorsDir(), name), { recursive: true, force: true });
    }
  }
}

/** 命令运行前调用。返回 undefined = 这个文件夹没法留底（太大、不在同一块盘），命令照常跑。 */
export async function guardFolder(rootPath: string, sessionId: string): Promise<LostFileGuard | undefined> {
  try {
    const root = await fs.realpath(rootPath);
    const data = await fs.realpath(getUserDataPath());
    // 文件夹里含数据目录（例如整个主目录）时，克隆会把自己也克隆进去
    if (data === root || data.startsWith(`${root}${path.sep}`)) return undefined;
    await fs.mkdir(mirrorsDir(), { recursive: true, mode: 0o700 });
    if ((await fs.stat(root)).dev !== (await fs.stat(mirrorsDir())).dev) {
      logger.warn('Folder not guarded: on another volume, cloning would be a full copy');
      return undefined;
    }
    void sweep().catch((error) => logger.warn('Lost file sweep failed', { error: String(error) }));
    let mirror = mirrors.get(root);
    if (!mirror) {
      mirror = {
        root, givenRoot: path.resolve(rootPath), dir: path.join(mirrorsDir(), `${process.pid}-${randomUUID()}`),
        entries: new Map(), neoMade: new Set(), runs: new Set(), queue: Promise.resolve(),
      };
      mirrors.set(root, mirror);
    }
    const guarded = mirror;
    const id = randomUUID();
    const run: Run = { id, root, sessionId, startedAt: Date.now(), dir: path.join(recordsDir(), id), losses: new Map(), deletionsOnly: false };
    clearTimeout(guarded.idle);
    const ready = await enqueue(guarded, async () => {
      const now = await listFiles(root, MAX_FILES);
      if (!now) return false;
      await sync(guarded, now);
      guarded.runs.add(run);
      return true;
    });
    if (!ready) {
      logger.info('Folder not guarded: too many files', { limit: MAX_FILES });
      if (guarded.runs.size === 0) dropMirror(guarded);
      return undefined;
    }
    let finished: Promise<void> | undefined;
    const finish = async () => {
      try {
        await enqueue(guarded, async () => {
          const now = await listFiles(root);
          if (now) await sync(guarded, now, run);
        });
      } catch (error) {
        logger.warn('Lost file check failed', { error: String(error) });
      } finally {
        guarded.runs.delete(run);
        if (guarded.runs.size === 0) {
          clearTimeout(guarded.idle);
          guarded.idle = setTimeout(() => dropMirror(guarded), MIRROR_IDLE_MS);
          guarded.idle.unref();
        }
      }
    };
    return {
      markBackground: () => { run.deletionsOnly = true; },
      finish: () => (finished ??= finish()),
    };
  } catch (error) {
    logger.warn('Folder not guarded', { error: String(error) });
    return undefined;
  }
}

async function readRecord(id: string): Promise<LostFileRecord | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(recordsDir(), id, 'record.json'), 'utf8')) as LostFileRecord;
  } catch {
    return null;
  }
}

export async function listLostFiles(sessionId: string): Promise<LostFileRecord[]> {
  const ids = await fs.readdir(recordsDir()).catch(() => []);
  const records = await Promise.all(ids.map(readRecord));
  return records
    .filter((record): record is LostFileRecord => record?.sessionId === sessionId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** 写入前确认目标没被换成指向文件夹外的链接。 */
async function resolveTarget(root: string, file: string): Promise<string> {
  const target = path.resolve(root, file);
  let parent = path.dirname(target);
  while (!await fs.lstat(parent).then(() => true, () => false)) parent = path.dirname(parent);
  const real = await fs.realpath(parent);
  if (real !== root && !real.startsWith(`${root}${path.sep}`)) throw new Error('target is outside the folder');
  return target;
}

/** 恢复出来的是原有文件：正好有命令在跑时，别把它当成命令新建的。 */
async function protectRestored(root: string, file: string): Promise<void> {
  const mirror = mirrors.get(root);
  if (!mirror) return;
  await enqueue(mirror, async () => {
    const target = path.join(root, file);
    const stat = await fs.lstat(target);
    await clone(target, path.join(mirror.dir, file));
    mirror.entries.set(file, { stamp: stampOf(stat), size: stat.size });
    mirror.neoMade.delete(file);
  });
}

async function restoreRecord(sessionId: string, id: string): Promise<RestoreLostFilesResult & { done: string[] }> {
  const record = await readRecord(id);
  if (record?.sessionId !== sessionId) return { record: null, failed: [], done: [] };
  const pending = record.files.filter((file) => !file.restored);
  const failed: string[] = [];
  const done: string[] = [];
  for (const file of pending.length > 0 ? pending : record.files.filter(({ swappable }) => swappable)) {
    const saved = path.join(recordsDir(), id, 'files', file.path);
    const spare = `${saved}.${randomUUID()}`;
    try {
      const target = await resolveTarget(record.root, file.path);
      const current = await fs.lstat(target).catch(() => null);
      if (current && !current.isFile()) throw new Error('target is not a regular file');
      if (current) await clone(target, spare);
      const staged = path.join(path.dirname(target), `.${randomUUID()}.restoring`);
      await clone(saved, staged);
      await fs.rename(staged, target);
      if (current) await fs.rename(spare, saved);
      file.restored = pending.length > 0;
      file.swappable = Boolean(current);
      done.push(file.path);
    } catch (error) {
      failed.push(file.path);
      await fs.rm(spare, { force: true }).catch(() => undefined);
      logger.warn('Lost file restore failed', { error: String(error) });
    }
  }
  await fs.writeFile(path.join(recordsDir(), id, 'record.json'), JSON.stringify(record));
  return { record, failed, done };
}

/**
 * 把旧版本放回原处。原处现在有文件时两份对调，现在这份留在记录里，再调一次就换回来，
 * 所以不会丢掉后来的改动。
 */
export async function restoreLostFiles(sessionId: string, id: string): Promise<RestoreLostFilesResult> {
  const next = recordWrites.then(() => restoreRecord(sessionId, id));
  recordWrites = next.catch(() => undefined);
  const { record, failed, done } = await next;
  // 放在记录写完之后：命令收尾时是先占克隆队列再写记录，反着等会互相卡死
  for (const file of done) {
    if (record) await protectRestored(record.root, file).catch((error) => logger.warn('Restored file not guarded', { error: String(error) }));
  }
  return { record, failed };
}
