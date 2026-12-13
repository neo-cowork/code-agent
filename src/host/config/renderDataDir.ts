import * as path from 'path';
import { CONFIG_DIR_NEW, getHomeDir, getUserConfigDir } from './configPaths';

/** Render model-facing references to an explicitly configured data directory. */
export function renderDataDir(text: string): string {
  const dataDir = getUserConfigDir();
  if (!process.env.CODE_AGENT_DATA_DIR?.trim()
      && path.resolve(dataDir) === path.resolve(getHomeDir(), CONFIG_DIR_NEW)) return text;
  return text.replace(/~\/\.code-agent(?=\/|$|[\s`'"<>),;:。])/g, () => dataDir.replace(/[\\/]$/, ''));
}
