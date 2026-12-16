import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// An application's AppleScript window id need not be a Quartz window number.
// Resolve only a unique on-screen, normal-layer match. Keep the name out of code.
const lookup = `
ObjC.import('CoreGraphics')
function run(argv) {
  const name = argv[0].toLowerCase()
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0)))
    .filter(w => w.kCGWindowLayer === 0 && w.kCGWindowAlpha > 0)
  const owned = windows.filter(w => w.kCGWindowOwnerName.toLowerCase() === name)
  const matches = owned.length ? owned : windows.filter(w => (w.kCGWindowName || '').toLowerCase() === name)
  return matches.length === 1 ? String(matches[0].kCGWindowNumber) : ''
}`;

export async function captureNamedWindow(name: string) {
  const run = promisify(execFile);
  const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', lookup, '--', name]);
  const id = stdout.trim();
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) >= 0xffffffff) throw new Error('Invalid window');
  // Never analyze a stale or replaced file at the user-selected save path.
  const directory = await mkdtemp(join(tmpdir(), 'neo-window-'));
  const file = join(directory, 'window.png');
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    await run('screencapture', ['-x', '-o', '-l' + id, file]);
    return { file, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
