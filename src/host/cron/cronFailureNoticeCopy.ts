import { cronCloudSetup } from '../../shared/i18n/cronCloudSetup';
import { cronExpertThreadReceiptCopy } from '../../shared/i18n/cronExpertThreadReceipt';
import type { CronNotificationLocale } from '../../shared/i18n/cronNotificationTitle';
import { cronProjectTrustFailureReason } from '../../shared/i18n/cronProjectTrustFailure';
import {
  classifyCronFailure,
  type CronFailureClassification,
  type CronFailurePresentationKind,
} from '../../shared/utils/cronFailureClassification';

type FailureSentenceKind = Exclude<CronFailurePresentationKind, 'cloud_unavailable' | 'login_wall' | 'project_trust'>;

const failureSentences = {
  zh: {
    cloud_not_configured: cronCloudSetup.zh,
    quota: '模型额度/余额用完了。恢复时间以服务商为准',
    rate_limit: '服务商暂时限流，下次运行会自动再试',
    timeout: '这次运行超时被停了',
    goal_paused: '专家连续几轮没有进展，已自动停下',
    auth: '模型账号没通过授权（密钥错误或已过期）',
    network: '暂时连不上模型服务',
    runtime_starting: 'Neo 刚启动还没准备好，这次运行没能开始。',
    other: '运行失败',
  },
  en: {
    cloud_not_configured: cronCloudSetup.en,
    quota: 'The model quota or balance is used up. The provider decides when it resets.',
    rate_limit: 'The provider is rate-limiting for now. The next run will try again on its own.',
    timeout: 'This run was stopped because it timed out.',
    goal_paused: 'The expert stopped on its own after several rounds without progress.',
    auth: 'The model account was not authorized (the key is wrong or expired).',
    network: "The model service can't be reached right now.",
    runtime_starting: "Neo was still starting up, so this run couldn't start.",
    other: 'The run failed.',
  },
} satisfies Record<CronNotificationLocale, Record<FailureSentenceKind, string>>;

export function cronFailureNoticeSentence(
  kind: Exclude<CronFailurePresentationKind, 'cloud_unavailable'>,
  locale: CronNotificationLocale,
  extra?: Pick<CronFailureClassification, 'trustKind' | 'folderName'>,
): string {
  if (kind === 'project_trust') {
    return cronProjectTrustFailureReason(locale, extra?.trustKind, extra?.folderName);
  }
  return failureSentences[locale][kind === 'login_wall' ? 'other' : kind];
}

/**
 * 写回会话的失败短句。角色线程收据传入界面语言，源会话的 automation 回流消息默认中文。
 * 项目文件夹信任失败只写文件夹名的人话：落库的 execution.error 是内部标记
 * PROJECT_SOURCE_TRUST:<kind>:<文件夹名>（存量是英文原句 + 本机绝对路径），不能原样给用户看。
 * 其它失败返回 undefined，由调用方写各自的原文。
 */
export function cronProjectTrustFailureText(
  storedError: string | undefined,
  locale: CronNotificationLocale = 'zh',
): string | undefined {
  const classified = classifyCronFailure(storedError ?? '');
  if (classified.kind !== 'project_trust') return undefined;
  return cronExpertThreadReceiptCopy[locale].projectTrustFailure(classified.folderName);
}
