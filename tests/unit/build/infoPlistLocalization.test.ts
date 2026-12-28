import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = new URL('../../../', import.meta.url);
const readTauriFile = (file: string) =>
  readFileSync(new URL(`src-tauri/${file}`, repoRoot), 'utf8');

const basePlist = readTauriFile('Info.plist');
const usageKeys = Array.from(
  basePlist.matchAll(/<key>\s*([\w.:-]*UsageDescription)\s*<\/key>/g),
  ([, key]) => key,
);
const calendarKeys = ['NSCalendarsFullAccessUsageDescription', 'NSCalendarsUsageDescription'];
const photoPurpose = {
  en: 'Agent Neo reads only the album or photos you specify, and only when you ask it to organize photos.',
  'zh-Hans': '只有当你请 Agent Neo 整理照片时，它才会读取你指定的相册或照片。',
};
const { bundle: { resources } } = JSON.parse(readTauriFile('tauri.conf.json')) as {
  bundle: { resources: Record<string, string> };
};

it('enables both Photos library and Apple Events entitlements', () => {
  const entitlements = readTauriFile('Entitlements.plist');
  expect(entitlements).toMatch(/<key>com\.apple\.security\.personal-information\.photos-library<\/key>\s*<true\/>/);
  expect(entitlements).toMatch(/<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/);
});

it('declares the Chinese Photos purpose in Info.plist', () => {
  const purpose = basePlist.match(/<key>NSPhotoLibraryUsageDescription<\/key>\s*<string>([^<]*)<\/string>/);
  expect(purpose?.[1]).toBe(photoPurpose['zh-Hans']);
});

describe.each([
  ['en', ['reads and adds calendar events when you ask it to check or plan your schedule',
    'If you turn on meeting reminders, it also reminds you before meetings', 'never records automatically']],
  ['zh-Hans', ['当你请 Agent Neo 查看或安排日程时', '会读取和添加日历日程',
    '如果你开启会前提醒，它也会在会议开始前提醒你', '不会自动录音']],
] as const)('macOS permission purposes (%s)', (locale, calendarPhrases) => {
  const destination = `${locale}.lproj/InfoPlist.strings`;
  const source = `infoplist/${destination}`;

  function readLocalizedStrings() {
    return new Map(Array.from(
      readTauriFile(source).matchAll(/^\s*"([^"]+)"\s*=\s*"((?:[^"\\\r\n]|\\.)*)"\s*;\s*$/gm),
      ([, key, value]) => [key, value],
    ));
  }

  it('provides a non-empty translation for every usage description', () => {
    const localized = readLocalizedStrings();
    expect(usageKeys).not.toHaveLength(0);
    for (const key of usageKeys) {
      expect(localized.get(key)?.trim(), `${source}: ${key} is missing or empty`).toBeTruthy();
    }
  });

  it('explains schedule requests, optional reminders, and no automatic recording for both calendar keys', () => {
    const localized = readLocalizedStrings();
    const [fullAccess, legacy] = calendarKeys.map((key) => localized.get(key));
    for (const phrase of calendarPhrases) {
      expect(fullAccess).toContain(phrase);
    }
    expect(legacy).toBe(fullAccess);
  });

  it('limits Photos reads to the specified album or photos and a request to organize them', () => {
    expect(readLocalizedStrings().get('NSPhotoLibraryUsageDescription')).toBe(photoPurpose[locale]);
  });

  it('maps the translation directly into the macOS Resources directory', () => {
    expect(resources[source]).toBe(destination);
  });
});

it('removes the macOS translations from the Windows Tauri resource map', () => {
  const stdout = execFileSync(process.execPath, ['scripts/tauri-platform-config.mjs', 'win32-x64'], {
    cwd: fileURLToPath(repoRoot),
    encoding: 'utf8',
  });
  const overlay = JSON.parse(stdout) as { bundle: { resources: Record<string, string | null> } };

  for (const locale of ['en', 'zh-Hans']) {
    expect(overlay.bundle.resources[`infoplist/${locale}.lproj/InfoPlist.strings`]).toBeNull();
  }
});
