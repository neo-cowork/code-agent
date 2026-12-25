import type {
  CronJobDefinition,
  Message,
  SessionAutomationType,
} from '../../shared/contract';
import { readableCronRunText } from '../../shared/cronRunMessage';
import { cronExpertThreadReceiptCopy } from '../../shared/i18n/cronExpertThreadReceipt';
import { cronFailureSourceText } from '../../shared/utils/cronFailureClassification';
import { getHostUiLocale, type HostUiLocale } from '../config/hostUiLocale';
import { cronProjectTrustFailureText } from './cronFailureNoticeCopy';
import { IPC_CHANNELS } from '../../shared/ipc';
import { broadcastToRenderer } from '../platform';
import { getSessionManager } from '../services/infra/sessionManager';
import { ensureCronReceiptThread } from './cronReceiptThread';

/** 角色线程收据里「这次的结论」的字数上限。晨报草稿要整段留下，1200 会切断。 */
const RECEIPT_SUMMARY_MAX_CHARS = 4_000;
const RECEIPT_ERROR_MAX_CHARS = 240;

type CronExpertThreadReceiptInput = {
  definition: Pick<CronJobDefinition, 'id' | 'name'>;
  roleId: string;
  cronSessionId: string;
  executionId?: string;
  startedAt: number;
  succeeded: boolean;
  notDone?: boolean;
  finalAssistantText: string;
  error?: unknown;
  automationType: SessionAutomationType;
  workingDirectory?: string;
  useQuickChats?: boolean;
};

function truncateText(value: string, maxChars: number): string {
  const chars = Array.from(value.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars).join('').trimEnd()}…`;
}

function errorText(error: unknown, locale: HostUiLocale): string {
  // 项目文件夹信任失败：只写文件夹名的人话，不写原始错误和本机绝对路径。
  const trust = error == null ? undefined : cronProjectTrustFailureText(cronFailureSourceText(error), locale);
  if (trust) return trust;
  if (error instanceof Error) return error.message;
  return error == null ? '' : String(error);
}

function formatReceiptContent(input: CronExpertThreadReceiptInput): string {
  const locale = getHostUiLocale();
  const copy = cronExpertThreadReceiptCopy[locale];
  const ranAt = new Date(input.startedAt).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN');
  const summary = truncateText(readableCronRunText(input.finalAssistantText), RECEIPT_SUMMARY_MAX_CHARS);
  const resultLine = input.succeeded
    ? (input.notDone ? copy.notDone : copy.succeeded)
    : copy.failed(truncateText(errorText(input.error, locale), RECEIPT_ERROR_MAX_CHARS));
  const conclusion = summary || (input.succeeded
    ? copy.noConclusion
    : copy.failedWithoutConclusion);

  return [
    copy.ranAt(input.definition.name, ranAt),
    resultLine,
    '',
    copy.conclusionHeading,
    conclusion,
    '',
    copy.runLink(input.cronSessionId),
  ].join('\n');
}

/** 将具名角色 cron 的终态收据写进该角色唯一的常驻 thread。 */
export async function appendCronAgentExpertThreadReceipt(
  input: CronExpertThreadReceiptInput,
): Promise<{ expertThreadSessionId: string }> {
  const sessionManager = getSessionManager();
  const expertThreadSessionId = await ensureCronReceiptThread({
    roleId: input.roleId, title: input.roleId, workingDirectory: input.workingDirectory,
    workspaceSessionId: input.useQuickChats ? undefined : input.cronSessionId,
  });
  const message: Message = {
    id: `cron-expert-receipt:${input.executionId ?? input.cronSessionId}`,
    role: 'assistant',
    source: 'automation',
    content: formatReceiptContent(input),
    timestamp: Date.now(),
    metadata: {
      automation: {
        automationId: `${input.automationType}:${input.definition.id}`,
        automationType: input.automationType,
        event: input.succeeded ? 'completed' : 'failed',
        sourceSessionId: expertThreadSessionId,
        sourceRefId: input.definition.id,
        resultSessionId: input.cronSessionId,
        status: input.succeeded ? 'completed' : 'failed',
        title: input.definition.name,
        lastRunAt: input.startedAt,
      },
    },
  };

  await sessionManager.addMessageToSession(expertThreadSessionId, message);
  try {
    broadcastToRenderer(IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE, {
      sessionId: expertThreadSessionId,
      message,
    });
  } catch {
    // DB 是真源；renderer 未激活时会在下次打开 thread 时加载这条收据。
  }
  return { expertThreadSessionId };
}
