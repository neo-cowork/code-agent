// 定时失败的系统通知译文。登录墙和 CRON_FAILURE 都在这里按界面语言出标题正文，
// App 只负责把结果交给系统通知，避免 App.tsx 再涨行。

import { CRON_LOGIN_WALL_STOP } from '@shared/utils/browserLoginWall';
import { CRON_LOGIN_WALL_PAUSED_CODE } from '@shared/utils/cronLoginWallPause';
import {
  CRON_FAILURE_CODE,
  type CronFailureClassification,
  type CronFailurePresentationKind,
  matchProjectTrustFailure,
} from '@shared/utils/cronFailureClassification';
import { localizeDecisionText } from '@shared/cronEventDecisionText';
import { parseScheduledJobName } from '@shared/i18n/cronNotificationTitle';
import type { NotificationShowEvent } from '@shared/ipc';
import { type PluralTemplates } from '../../../i18n/interpolate';
import { getCronScheduleCopy } from '../../../i18n/cronScheduleCopy';
import { cronTrustFailureSentence } from '../../../i18n/cronTrustFailure';

interface CronFailureCopy {
  loginWallNotificationTitle: string;
  loginWallNotificationBody: string;
  loginWallPausedNotificationTitle?: string;
  loginWallPausedNotificationBody?: string;
  failureNotificationTitle: string;
  failureToastView: string;
  missedAlertsMerged: PluralTemplates;
  failureQuotaWithReset: string;
  failureQuotaWithResetAndLimit: string;
  failureQuotaUnknown: string;
  failureQuotaUnknownWithLimit: string;
  failureRateLimit: string;
  failureTimeout: string;
  failureGoalPaused: string;
  failureAuth: string;
  failureNetwork: string;
  failureCloudNotConfigured: string;
  failureCloudUnavailable: string;
  failureRuntimeStarting: string;
  failureOther: string;
}

interface CronOsNotice {
  title: string;
  body: string;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间。同一天只留时刻，跨天才带日期。非法时间返回 undefined。 */
function formatCronResetAt(
  iso: string,
  language: 'zh' | 'en',
  now = new Date(),
): string | undefined {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return undefined;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return time;
  return getCronScheduleCopy(language).formatResetDateTime(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    time,
  );
}

export function cronFailureSentence(
  kind: CronFailurePresentationKind,
  extra: Pick<CronFailureClassification, 'limitText' | 'resetAt' | 'trustKind' | 'folderName'>,
  copy: CronFailureCopy,
  language: 'zh' | 'en',
  now = new Date(),
): string {
  if (kind === 'project_trust') return cronTrustFailureSentence(language, extra.trustKind, extra.folderName);
  if (kind === 'quota') {
    const when = extra.resetAt ? formatCronResetAt(extra.resetAt, language, now) : undefined;
    if (when && extra.limitText) {
      return copy.failureQuotaWithResetAndLimit.replace('{when}', when).replace('{limit}', extra.limitText);
    }
    if (when) return copy.failureQuotaWithReset.replace('{when}', when);
    if (extra.limitText) return copy.failureQuotaUnknownWithLimit.replace('{limit}', extra.limitText);
    return copy.failureQuotaUnknown;
  }
  if (kind === 'rate_limit') return copy.failureRateLimit;
  if (kind === 'timeout') return copy.failureTimeout;
  if (kind === 'goal_paused') return copy.failureGoalPaused;
  if (kind === 'auth') return copy.failureAuth;
  if (kind === 'network') return copy.failureNetwork;
  if (kind === 'cloud_not_configured') return copy.failureCloudNotConfigured;
  if (kind === 'cloud_unavailable') return copy.failureCloudUnavailable;
  if (kind === 'runtime_starting') return copy.failureRuntimeStarting;
  return copy.failureOther;
}

/**
 * 事件决策台账的失败原因（host 存「run <status>: <execution.error>」）。项目文件夹信任失败
 * 的原因——稳定标记，或存量英文句 + 本机绝对路径——换成与运行记录同一句人话（文件夹名 + 下一步）；
 * 其余原因照旧走决策文案表。
 */
export function cronDecisionFailureReason(stored: string, language: 'zh' | 'en'): string {
  const trust = matchProjectTrustFailure(stored);
  if (!trust) return localizeDecisionText(stored, language);
  const { trustKind, folderName } = trust.classification;
  return localizeDecisionText(
    stored.replace(trust.text, () => cronTrustFailureSentence(language, trustKind, folderName)),
    language,
  );
}

function jobNameFromHostTitle(title: string): string | undefined {
  return parseScheduledJobName(title);
}

/**
 * 云端调度器不可用的失败通知没有本地会话可跳（云端 run 的 session 活在服务端）：
 * 命中时给出点击应选中的任务 id，由调用方打开 Cron Center 落到该任务的失败详情；
 * 其余通知（含没带 jobId 的）返回 undefined，既有点击行为一字不变。
 */
export function cronFailureCloudDownJobId(
  event: Pick<NotificationShowEvent, 'code' | 'failureKind' | 'jobId'> | null | undefined,
): string | undefined {
  if (event?.code !== CRON_FAILURE_CODE || event.failureKind !== 'cloud_unavailable') return undefined;
  return event.jobId;
}

export function translateCronOsNotification(
  event: Pick<NotificationShowEvent, 'code' | 'title' | 'body' | 'siteOrigin' | 'failureKind' | 'resetAt' | 'trustKind' | 'folderName'>,
  copy: CronFailureCopy,
  language: 'zh' | 'en',
  now = new Date(),
): CronOsNotice {
  if (event.code === CRON_LOGIN_WALL_PAUSED_CODE && event.siteOrigin) {
    return {
      title: (copy.loginWallPausedNotificationTitle ?? event.title).replace('{site}', event.siteOrigin),
      body: (copy.loginWallPausedNotificationBody ?? event.body).replace('{site}', event.siteOrigin),
    };
  }
  if (event.code === CRON_LOGIN_WALL_STOP && event.siteOrigin) {
    return {
      title: copy.loginWallNotificationTitle,
      body: copy.loginWallNotificationBody.replace('{site}', event.siteOrigin),
    };
  }
  if (event.code === CRON_FAILURE_CODE && event.failureKind) {
    const name = jobNameFromHostTitle(event.title);
    return {
      title: name ? copy.failureNotificationTitle.replace('{name}', name) : event.title,
      body: cronFailureSentence(
        event.failureKind,
        { resetAt: event.resetAt, trustKind: event.trustKind, folderName: event.folderName },
        copy,
        language,
        now,
      ),
    };
  }
  return { title: event.title, body: event.body };
}
