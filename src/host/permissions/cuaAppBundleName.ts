import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { CUA_APP_NAME_TIMEOUTS } from '../../shared/constants/timeouts';
import { getHostUiLocale } from '../config/hostUiLocale';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('CuaAppBundleName');
const bundleNames = new Map<string, { path: string; name: string }>();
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

async function readLocalizedName(path: string, locale: keyof typeof languageKeys): Promise<string | undefined> {
  const resources = join(path, 'Contents', 'Resources');
  const table = await readPlist(join(resources, 'InfoPlist.loctable'));
  for (const key of languageKeys[locale]) {
    const name = displayName(table?.[key]);
    if (name) return name;
  }
  for (const key of languageKeys[locale]) {
    const name = displayName(await readPlist(join(resources, `${key}.lproj`, 'InfoPlist.strings')));
    if (name) return name;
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
  if (entry && cached && (!path || cached.path === path)) return cached.name;

  if (path && isAbsolute(path) && path.endsWith('.app')) {
    const name = await readLocalizedName(path, locale);
    if (name) {
      bundleNames.set(key, { path, name });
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
