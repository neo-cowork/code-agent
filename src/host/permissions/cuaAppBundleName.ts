import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CUA_APP_NAME_TIMEOUTS } from '../../shared/constants/timeouts';
import { getHostUiLocale } from '../config/hostUiLocale';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('CuaAppBundleName');
const bundleNames = new Map<string, { path: string; file: string; name: string; revision: string }>();
const languageKeys = {
  zh: ['zh_CN', 'zh-Hans', 'zh_Hans', 'zh'],
  en: ['en', 'en_US', 'en-US', 'en_GB'],
};

async function readPlist(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile('plutil', ['-convert', 'json', '-o', '-', path], {
        timeout: CUA_APP_NAME_TIMEOUTS.PLIST_READ_MS,
      }, (error, output) => {
        if (error) reject(error);
        else resolve(output);
      });
    });
    const plist: unknown = JSON.parse(stdout);
    if (!plist || typeof plist !== 'object' || Array.isArray(plist)) return undefined;
    return plist as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function displayName(plist: unknown): string | undefined {
  if (!plist || typeof plist !== 'object') return undefined;
  const fields = plist as Record<string, unknown>;
  for (const value of [fields.CFBundleDisplayName, fields.CFBundleName]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

async function plistRevision(file: string): Promise<string | undefined> {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
    return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  } catch {
    return undefined;
  }
}

async function readPlistName(file: string, keys?: string[]) {
  const revision = await plistRevision(file);
  const plist = await readPlist(file);
  const names = keys ? keys.map((key) => plist?.[key]) : [plist];
  for (const fields of names) {
    const name = displayName(fields);
    if (name) return { file, name, revision };
  }
  return undefined;
}

async function readLocalizedName(path: string, locale: keyof typeof languageKeys) {
  const resources = join(path, 'Contents', 'Resources');
  const fromTable = await readPlistName(join(resources, 'InfoPlist.loctable'), languageKeys[locale]);
  if (fromTable) return fromTable;
  for (const key of languageKeys[locale]) {
    const fromStrings = await readPlistName(join(resources, `${key}.lproj`, 'InfoPlist.strings'));
    if (fromStrings) return fromStrings;
  }
  return undefined;
}

/** Use only the path and fallback name reported by the driver for this app. */
export async function resolveCuaAppBundleName(
  bundleId: string,
  entry?: { path?: string; name?: string },
): Promise<string> {
  if (!bundleId || /[^A-Za-z0-9.-]/.test(bundleId)) {
    logger.warn('Invalid app bundle identifier; using literal identifier as app name');
    return bundleId;
  }
  const locale = getHostUiLocale();
  const key = `${locale}:${bundleId}`;
  const path = entry?.path;
  const cached = bundleNames.get(key);

  if (path && isAbsolute(path) && path.endsWith('.app')) {
    if (cached?.path === path && cached.revision === await plistRevision(cached.file)) return cached.name;
    const localized = await readLocalizedName(path, locale);
    if (localized) {
      const { file, name, revision } = localized;
      if (revision && revision === await plistRevision(file)) {
        bundleNames.set(key, { path, file, name, revision });
      }
      return name;
    }
    logger.warn('Localized app bundle name unavailable', { bundleId, locale });
  } else {
    logger.warn(entry ? 'Driver app entry has no usable bundle path' : 'Driver app entry not found', { bundleId });
  }
  if (entry?.name) return entry.name;
  logger.warn('Driver app name unavailable; using bundle identifier', { bundleId });
  return bundleId;
}
