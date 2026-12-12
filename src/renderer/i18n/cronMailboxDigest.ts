import type { MailboxDigestSubscription } from '@shared/contract/cron';
import { MAILBOX_DIGEST_ERRORS } from '@shared/mailboxDigest';

export const cronMailboxDigest = {
  zh: {
    sectionTitle: '邮箱订阅更新',
    toggleLabel: '在这份报告里加入邮箱订阅更新',
    defaultOffHint: '默认关闭。开启后，只收取保存之后到达的新邮件，不读取附件，也不打开邮件里的链接。随时取消勾选即可停止订阅。',
    cloudNotAvailable: '已连接邮箱在这台电脑上，云端任务无法使用邮箱订阅。',
    connectedMailboxLabel: '已连接邮箱',
    connectedStatus: '已连接：{address}',
    notConnectedNotice: '还没有连接邮箱。请先在「设置 → 连接器」连接邮箱后再开启订阅。',
    needsReconnectNotice: '邮箱授权已失效，请先在「设置 → 连接器」重新连接后再开启订阅。',
    statusLoadFailed: '暂时无法读取邮箱连接状态。',
    senderLabel: '发件人邮箱地址',
    senderPlaceholder: '例如：bulletin@library.org',
    prefixLabel: '主题前缀',
    prefixPlaceholder: '例如：[Library bulletin]',
    scopeSummaryTemplate: '邮箱 {account} · 发件人 {sender} · 主题前缀「{prefix}」（仅收取保存后的新邮件，不读附件、不点链接）',
    turnOffAction: '取消订阅',
    restateLabel: '邮箱订阅',
    detailLabel: '邮箱订阅更新',
    resultHeading: '订阅更新',
    resultSourceLabel: '来源',
    resultNoNewItems: '订阅来源暂无新的匹配邮件。',
    resultReadFailed: '这次未能检查邮箱订阅更新，晨报的其余内容已正常完成。',
    resultPartialReadFailed: '以上为此前已收取的订阅更新；本次最新检查未能连接邮箱。',
    errors: {
      cloudUnsupported: '邮箱订阅仅支持在这台电脑上运行的定时报告。',
      notConnected: '请先在「设置 → 连接器」连接邮箱后再开启订阅。',
      accountMismatch: '当前已连接的邮箱地址已变化，请重新确认后再保存。',
      invalidSender: '请填写完整的发件人邮箱地址。',
      invalidPrefix: '请填写要匹配的邮件主题前缀。',
      baselineFailed: '未能连接到邮箱确认起始位置，请稍后重试或检查邮箱连接。',
    },
  },
  en: {
    sectionTitle: 'Mailbox subscription updates',
    toggleLabel: 'Include mailbox subscription updates in this report',
    defaultOffHint: 'Off by default. When turned on, only new emails arriving after you save are summarized — no attachments are fetched and no links are opened. Uncheck anytime to cancel.',
    cloudNotAvailable: 'Your connected mailbox is on this computer, so cloud runs cannot include mailbox subscriptions.',
    connectedMailboxLabel: 'Connected mailbox',
    connectedStatus: 'Connected: {address}',
    notConnectedNotice: 'No mailbox is connected yet. Connect your mailbox in Settings → Connectors first.',
    needsReconnectNotice: 'Your mailbox needs to be reconnected in Settings → Connectors before turning this on.',
    statusLoadFailed: 'Could not load mailbox connection status.',
    senderLabel: 'Exact sender email address',
    senderPlaceholder: 'e.g. bulletin@library.org',
    prefixLabel: 'Subject prefix',
    prefixPlaceholder: 'e.g. [Library bulletin]',
    scopeSummaryTemplate: 'Mailbox {account} · sender {sender} · subject prefix "{prefix}" (new emails after saving only; no attachments or links)',
    turnOffAction: 'Turn off subscription',
    restateLabel: 'Mailbox subscription',
    detailLabel: 'Mailbox subscription',
    resultHeading: 'Subscription updates',
    resultSourceLabel: 'Source',
    resultNoNewItems: 'No new matching emails from your subscribed source.',
    resultReadFailed: 'Could not check subscribed mailbox updates this time. The rest of the morning report finished normally.',
    resultPartialReadFailed: 'Shown above are updates collected earlier; the latest check could not reach your mailbox.',
    errors: {
      cloudUnsupported: 'Mailbox subscriptions are only available for reports running on this computer.',
      notConnected: 'Connect a mailbox in Settings → Connectors before enabling a subscription.',
      accountMismatch: 'Your connected mailbox address changed. Re-check it and save again.',
      invalidSender: 'Enter a valid sender email address.',
      invalidPrefix: 'Enter a subject prefix to match.',
      baselineFailed: 'Could not reach your mailbox to set the starting point. Check your mailbox connection and try again.',
    },
  },
} as const;

export function formatMailboxDigestScope(
  sub: Pick<MailboxDigestSubscription, 'accountId' | 'senderAddress' | 'subjectPrefix'>,
  language: 'zh' | 'en',
): string {
  return cronMailboxDigest[language].scopeSummaryTemplate
    .replace('{account}', sub.accountId)
    .replace('{sender}', sub.senderAddress)
    .replace('{prefix}', sub.subjectPrefix);
}

export function translateMailboxDigestError(
  message: string,
  language: 'zh' | 'en',
): string | undefined {
  const errors = cronMailboxDigest[language].errors;
  if (message.includes(MAILBOX_DIGEST_ERRORS.CLOUD_UNSUPPORTED)) return errors.cloudUnsupported;
  if (message.includes(MAILBOX_DIGEST_ERRORS.NOT_CONNECTED)) return errors.notConnected;
  if (message.includes(MAILBOX_DIGEST_ERRORS.ACCOUNT_MISMATCH)) return errors.accountMismatch;
  if (message.includes(MAILBOX_DIGEST_ERRORS.INVALID_SENDER)) return errors.invalidSender;
  if (message.includes(MAILBOX_DIGEST_ERRORS.INVALID_PREFIX)) return errors.invalidPrefix;
  if (message.includes(MAILBOX_DIGEST_ERRORS.BASELINE_FAILED)) return errors.baselineFailed;
  return undefined;
}
