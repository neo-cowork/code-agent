// 定时任务因项目文件夹信任失败时的人话（N-FIX-CRON-RUN-ERROR-TRUST-RAW-ENGLISH-PATH）。
// 文案唯一源在 shared/i18n/cronProjectTrustFailure.ts，host 通知与 renderer 列表/详情共用同一口径。
// 落库的是 PROJECT_SOURCE_TRUST:<kind>[:<folderName>]，绝不显示英文原句或本机路径。

import type { ProjectSourceTrustFailureKind } from '@shared/contract/project';
import { cronProjectTrustFailureGuidance } from '@shared/i18n/cronProjectTrustFailure';

export function cronTrustFailureGuidance(
  language: 'zh' | 'en',
  trustKind?: ProjectSourceTrustFailureKind,
  folderName?: string,
): { reason: string; nextStep: string } {
  return cronProjectTrustFailureGuidance(language, trustKind, folderName);
}

/** 原因（带文件夹名，拿不到名字时用「此文件夹」）+ 下一步。没有具体类型时给通用句。 */
export function cronTrustFailureSentence(
  language: 'zh' | 'en',
  trustKind?: ProjectSourceTrustFailureKind,
  folderName?: string,
): string {
  const { reason, nextStep } = cronTrustFailureGuidance(language, trustKind, folderName);
  return language === 'zh' ? reason + nextStep : `${reason} ${nextStep}`;
}
