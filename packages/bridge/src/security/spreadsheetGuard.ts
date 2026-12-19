import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

type Probe = { state: 'held'; app: string } | { state: 'clear' | 'unsupported' | 'failed' };

// Only numeric descriptors count. Compare device/inode, since the name reported
// for a hard link or symlink need not be the requested name. NUL framing keeps
// newlines in names from being interpreted as process or descriptor records.
function probe(file: string, dev: bigint, ino: bigint): Promise<Probe> {
  if (process.platform !== 'darwin') return Promise.resolve({ state: 'unsupported' });
  return new Promise(resolve => {
    const child = execFile('/usr/sbin/lsof', ['-nP', '+c', '0', '-F0pcfaDi', '--', file],
      { timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ state: error.code === 1 && !stderr && !stdout ? 'clear' : 'failed' });
          return;
        }
        let app = '';
        for (const record of stdout.split('\0\n')) {
          const fields = record.split('\0');
          const field = (key: string) => fields.find(value => value.startsWith(key))?.slice(1);
          if (record.startsWith('p')) {
            const pid = Number(field('p'));
            app = pid > 0 && pid !== process.pid && pid !== child.pid ? field('c')?.trim() ?? '' : '';
          } else if (app && /^f\d+$/.test(fields[0]) && field('i') === String(ino)
            && field('D')?.toLowerCase() === '0x' + dev.toString(16)) {
            resolve({ state: 'held', app });
            return;
          }
        }
        resolve({ state: stderr || !stdout ? 'failed' : 'clear' });
      });
  });
}

export class OpenSpreadsheet extends Error {
  readonly code = 'SPREADSHEET_OPEN_IN_APP';
  constructor(readonly app: string) {
    super(app);
  }

  failure(locale: 'en' | 'zh' = 'zh') {
    const { code, app } = this;
    const error = locale === 'en'
      ? `This spreadsheet is open in ${app}. Save and close it, then try again.`
      : `此电子表格正在 ${app} 中打开。请保存并关闭它，然后重试。`;
    return { success: false as const, error, metadata: { code, app } };
  }
}

export async function checkSpreadsheetWrite(file: string): Promise<void> {
  if (!/\.(xlsx?|csv|numbers)$/i.test(file)) return;
  const target = await stat(file, { bigint: true }).catch(() => undefined);
  if (!target?.isFile()) return;

  // Owner files may survive a crash. Neither their presence nor absence
  // substitutes for a live descriptor, including one opened read-only.
  const base = path.basename(file);
  const [holder, office, wps] = await Promise.all([
    probe(file, target.dev, target.ino),
    ...['~$', '.~'].map(prefix => stat(path.join(path.dirname(file), prefix + base))
      .then(entry => entry.isFile(), () => false)),
  ]);
  if (holder.state !== 'held') return;
  const app = office && /^(Microsoft Excel|Excel)$/i.test(holder.app) ? 'Microsoft Excel'
    : wps && /^(wps|wpsoffice|et)$/i.test(holder.app) ? 'WPS Office'
    : holder.app;
  // Process names are external input, never forward path or control characters.
  throw new OpenSpreadsheet(app.replace(/[^\p{L}\p{M}\p{N} ._()+-]/gu, '').trim() || 'App');
}
