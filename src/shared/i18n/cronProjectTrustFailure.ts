import type { ProjectSourceTrustFailureKind } from '../contract/project';

type CronProjectTrustLocale = 'zh' | 'en';

const copy = {
  zh: {
    folder: '此文件夹',
    reasons: {
      source_missing: '找不到项目文件夹“{name}”。它可能已被移动或删除。',
      identity_changed: '项目文件夹“{name}”已被替换，请重新选择并确认。',
      not_trusted: '项目文件夹“{name}”尚未获得信任，请在项目设置中确认。',
    },
    notTrustedNoName: '此项目文件夹尚未获得信任，请在项目设置中确认。',
    generic: '项目文件夹需要重新确认。',
    genericWithName: '项目文件夹“{name}”需要重新确认。',
    nextStep: '请打开项目设置，重新确认这个文件夹，然后再运行一次。',
  },
  en: {
    folder: 'this folder',
    reasons: {
      source_missing: 'Cannot find project folder “{name}”. It may have been moved or deleted.',
      identity_changed: 'Project folder “{name}” has been replaced. Re-select and confirm it.',
      not_trusted: 'Project folder “{name}” is not trusted. Confirm it in project settings.',
    },
    notTrustedNoName: 'This project folder is not trusted. Confirm it in project settings.',
    generic: 'The project folder needs to be re-confirmed.',
    genericWithName: 'The project folder “{name}” needs to be re-confirmed.',
    nextStep: "Open the project's settings, re-confirm the folder, then run again.",
  },
} satisfies Record<CronProjectTrustLocale, {
  folder: string;
  reasons: Record<ProjectSourceTrustFailureKind, string>;
  notTrustedNoName: string;
  generic: string;
  genericWithName: string;
  nextStep: string;
}>;

/**
 * 项目文件夹信任失败的一句具体原因（点出文件夹名与具体原因；不含路径、不含英文内部句）。
 * 文件夹名用函数替换，确保 `$&`、`` $` ``、`$' `原样保留。
 */
export function cronProjectTrustFailureReason(
  locale: CronProjectTrustLocale,
  trustKind?: ProjectSourceTrustFailureKind,
  folderName?: string,
): string {
  const c = copy[locale];
  const safeName = folderName?.trim() || undefined;
  if (!trustKind) {
    return safeName
      ? c.genericWithName.replace('{name}', () => safeName)
      : c.generic;
  }
  if (trustKind === 'not_trusted' && !safeName) return c.notTrustedNoName;
  return c.reasons[trustKind].replace('{name}', () => safeName ?? c.folder);
}

/** 具体原因 + 下一步指引（供运行详情、事件决策、系统通知、任务面板共用）。 */
export function cronProjectTrustFailureGuidance(
  locale: CronProjectTrustLocale,
  trustKind?: ProjectSourceTrustFailureKind,
  folderName?: string,
): { reason: string; nextStep: string } {
  return {
    reason: cronProjectTrustFailureReason(locale, trustKind, folderName),
    nextStep: copy[locale].nextStep,
  };
}
