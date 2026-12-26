import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';

export function devBundleDir() {
  // Tauri runs Cargo from src-tauri, even when npm starts at the repo root.
  const tauriRoot = fileURLToPath(new URL('../../src-tauri/', import.meta.url));
  return path.resolve(tauriRoot, process.env.CARGO_TARGET_DIR || 'target', 'release', 'bundle');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(devBundleDir());
}
