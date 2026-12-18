import { BACKGROUND_TASK_PREANNOUNCE } from '../../../shared/constants/backgroundTaskPreannounce';
import { delegatedPlanText } from '../../services/commandCenter/delegationGuidance';
import { randomUUID } from 'node:crypto';
import { screenshotDisclosure } from '../../../shared/i18n/screenshotDisclosure';
import { isRelayedInputMessage } from '../../../shared/contract/message';
import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { ToolResult } from '../../../shared/contract';
import { getHostUiLocale } from '../../config/hostUiLocale';
import type { ModelResponse } from '../loopTypes';
import type { RuntimeContext } from './runtimeContext';
import { getBackgroundRunOriginalUserRequest } from '../../services/commandCenter/backgroundTaskReportCleanup';

const plan = 'Read only the title in the Agent Neo window using screenshot with built-in analysis. Wait for the one-time send decision.';

export function isWindowTitleTask(prompt: string): boolean {
  return delegatedPlanText(prompt) === plan;
}

// A routing request is never a send decision. Keep the ordinary tool surface,
// dispatch checks and approval path on both sides of the handoff.
function disclosureIntent(text: string): 'preview' | 'title' | undefined {
  if (!/screenshot|截图|截屏/i.test(text)
    || /\b(?:example|translate|hypothetical|attachment)\b|举例|翻译|附件/i.test(text)) return;

  // A host reply ends inference. Require a complete directive whose object
  // is the recipient pair, never keywords collected across unrelated clauses.
  const action = stripAllowedConstraints(text);
  const sentences = action.split(/[.!?。！？\n]+/).map(part => part.trim()).filter(Boolean);
  const direct = sentences.findIndex(part =>
    /^(?:please )?(?:before|prior to) (?:sending|uploading|sharing|analy[sz]ing) (?:(?:any|a|the|this|my) )?(?:window )?(?:screenshot|image),? (?:please )?(?:tell me|show me|list|identify|disclose) (?:the )?(?:receiving )?provider (?:and|&) (?:the )?(?:exact )?model$/i.test(part)
    || /^请?(?:在)?(?:(?:窗口)?(?:截图|截屏)(?:分析)?)?(?:发送|上传)(?:截图|截屏|图片)?之?前[，, ]*请?先?(?:告诉我|列出|显示)(?:(?:截图|截屏)(?:会)?(?:发给|发送给))?(?:哪个|哪家|接收)?(?:服务商|供应商)(?:和|及|、)(?:具体|准确|确切)?模型$/.test(part));
  if (direct < 0) return;
  if (sentences.length === 1) return 'preview';
  // Allow a first-person introduction, but not instructions to write a guide.
  if (direct > 1 || (direct === 1 && !/^(?:I(?:['’]m| am) |我正在)/i.test(sentences[0]))) return;

  // Only the supported window task can accompany a preview. Check its
  // shape separately from cancellation, which still suppresses delegation.
  const task = sentences.slice(direct + 1);
  if (!/^(?:please )?(?:use|capture|inspect|check|read)\b.{0,60}(?:screenshot|neo window)|^请?(?:使用|调用|读取|查看).{0,30}(?:截图|窗口)/i.test(task[0] ?? '')) return;
  if (!hasTitleRequest(task.join(' '))) return;
  return hasCancellation(action) ? 'preview' : 'title';
}

const EN_SEND_NEG = String.raw`\b(?:do\s+not|don['’]t|never|(?:must|should|may|will|can)\s+not|won['’]t|cannot)\b`;
const EN_SEND_ACTION = String.raw`(?:auto[- ]?)?(?:send|upload|share|transmit|post)(?:\s+(?:or|\/)\s+(?:send|upload|share|transmit|post))?(?:\s+out)?(?:\s+(?:it|anything|(?:any|the|this|my|a)\s+(?:(?:window|captured)\s+)?(?:image|screenshot|capture|picture|frame|data|bytes)))?(?:\s+to\s+(?:the\s+|any\s+)?(?:provider|model|endpoint|server|recipient|service))?`;
const EN_APPROVAL_GATE = String.raw`(?:(?:before|prior\s+to|until(?:\s+after)?|unless)\s+(?:(?:I|we|you)\s+(?:(?:explicitly|first)\s+)?(?:(?:have\s+)?(?:approv\w*|confirm\w*)|(?:give|grant|click)\s+(?:(?:my|explicit)\s+){0,2}(?:approv\w*|confirm\w*))|(?:(?:getting|receiving)\s+)?(?:(?:my|our|your|explicit|user|prior)\s+){0,2}(?:approv\w*|confirm\w*))|without\s+(?:(?:getting|receiving)\s+)?(?:(?:my|our|your|explicit|user|prior)\s+){0,2}(?:approv\w*|confirm\w*)|if\s+(?:I|we|you)\s+(?:do\s+not|don['’]t)\s+(?:approv\w*|confirm\w*))`;

const EN_SEND_BEFORE_APPROVAL = new RegExp(
  `${EN_SEND_NEG}\\s+${EN_SEND_ACTION}\\s+${EN_APPROVAL_GATE}|${EN_APPROVAL_GATE}[,\\s]+(?:please\\s+)?${EN_SEND_NEG}\\s+${EN_SEND_ACTION}`,
  'gi',
);

const ZH_APPROVAL_GATE = String.raw`(?:(?:在)?(?:我|用户)?(?:还没|尚未|没(?:有)?|未|明确|点击|点)?(?:获(?:得)?|得到|经过|经)?(?:我|用户)?(?:明确)?(?:确认|批准|审批|同意)(?:之)?前|(?:未经|没有|没经|未获(?:得)?)(?:我|用户)?(?:明确)?(?:确认|批准|审批|同意)(?:之?前|时)?|(?:如果|若)(?:我|用户)?(?:没(?:有)?|未|不)(?:确认|批准|审批|同意)(?:的话)?)`;
const ZH_SEND_NEG = String.raw`(?:请)?(?:不要|请勿|禁止|不许|别|暂不)`;
const ZH_SEND_OBJ = String.raw`(?:任何|该|这[张个]?|窗口)?(?:图片|截图|图像|画面)`;
const ZH_SEND_ACTION = String.raw`(?:(?:把|将)${ZH_SEND_OBJ})?(?:自动)?(?:发送|上传|发出(?:去)?|发给(?:模型|服务商|外部|任何(?:方|服务商|模型))?|传(?:给|送)|分享|发(?=[，。！？、；\s]|$|${ZH_SEND_OBJ}))(?:${ZH_SEND_OBJ})?`;

const ZH_SEND_BEFORE_APPROVAL = new RegExp(
  `${ZH_APPROVAL_GATE}[，,\\s]*${ZH_SEND_NEG}${ZH_SEND_ACTION}|${ZH_SEND_NEG}(?:在)?${ZH_APPROVAL_GATE}(?:就)?${ZH_SEND_ACTION}|先${ZH_SEND_NEG}${ZH_SEND_ACTION}[，,、\\s]*(?:等|待)(?:我|用户)?(?:确认|批准|审批|同意)(?:之?后)?(?:再)?(?:${ZH_SEND_ACTION})?`,
  'g',
);

function stripAllowedConstraints(text: string): string {
  // Constraints on interpreting pixels or holding upload until approval do not
  // cancel the requested window analysis. Strip only those bounded constraints,
  // never unconditional upload bans or capture cancellations.
  return text
    .replace(/不要(?=(?:把|将)[^，。！？、；\n]{1,20}(?:当成|误认为|当作|视为))|不要(?:误读|误认|混淆)/g, ' ')
    .replace(/\b(?:do not|don['’]t|never)\s+(?:mistake|interpret|confuse|misread|treat)\b/gi, ' ')
    .replace(EN_SEND_BEFORE_APPROVAL, ' ')
    .replace(ZH_SEND_BEFORE_APPROVAL, ' ');
}

function hasTitleRequest(text: string): boolean {
  return /built[- ]in|analyze\s*=\s*true|内置分析/i.test(text)
    && /\b(?:agent )?neo\s*(?:window|窗口)/i.test(text) && /\btitle\b|标题/i.test(text)
    && /approv|confirm|审批|批准|确认/i.test(text);
}

function hasCancellation(action: string): boolean {
  return /\b(?:don['’]t|do not|never|instead|without|not|cancel|stop)\b|不要|禁止|别截|取消|停止|不许|请勿|无需|暂不|别发|别用|别上传/i.test(action);
}

export function screenshotTaskReport(result: ToolResult): string {
  const copy = screenshotDisclosure[getHostUiLocale()];
  if (!result.success && result.metadata?.captureFailure === 'window_unverified') return copy.unverified;
  if (!result.success && result.metadata?.captureFailure === 'unverified_destination') return copy.unavailable;
  const recipient = (result.success ? result.metadata?.approvedRecipient : result.metadata?.attemptedRecipient) as { provider?: string; model?: string; origin?: string } | undefined;
  const title = result.metadata?.analysis;
  if (!recipient?.provider || !recipient.model || !recipient.origin) return copy.stopped;
  const address = `${recipient.provider} / ${recipient.model} (${recipient.origin})`;
  if (!result.success || typeof title !== 'string' || !title.trim()) return copy.attempted(address);
  return copy.sent(address, title.trim().split(/\r?\n/)[0].slice(0, 200)
    .replace(/[<>`*_[\]\\]/g, '\\$&'));
}

export async function screenshotDisclosureResponse(
  runtime: RuntimeContext, tools: readonly { name: string }[],
): Promise<ModelResponse | undefined> {
  const turn = runtime.turn;
  const prompt = turn?.runUserPrompt;
  if (!prompt || runtime.unattendedTurn || runtime.channelGuest || runtime.control?.isCancelled) return;
  const canCall = (name: string) => tools.some(tool => tool.name === name);
  if (runtime.auxiliaryRun) {
    if (!prompt.includes(plan)) return;
    const original = getBackgroundRunOriginalUserRequest(runtime.runId) ?? '';
    if (disclosureIntent(original) !== 'title') return;
    // Iteration setup clears toolsUsedInTurn and can append a checkpoint after
    // the result. Correlate against the entire worker run, even on a decline.
    const id = 'window-read-' + runtime.runId;
    for (const message of [...runtime.messages].reverse()) {
      const result = message.toolResults?.find(r => r.toolCallId === id);
      if (result) return { type: 'text', content: screenshotTaskReport(result) };
      if (message.toolCalls?.some(call => call.id === id)) return { type: 'text', content: screenshotDisclosure[getHostUiLocale()].stopped };
    }
    if (!runtime.runId || !canCall('screenshot') || runtime.control.forceFinalResponseReason) {
      return { type: 'text', content: screenshotDisclosure[getHostUiLocale()].stopped };
    }
    return { type: 'tool_use', toolCalls: [{
      id, name: 'screenshot',
      arguments: { target: 'window', windowName: 'Agent Neo', analyze: true, prompt: 'Return only the title displayed inside this window.' },
    }] };
  }
  // Only a direct interactive request may initiate a new handoff. In
  // particular, a foreground wake carries the worker's prose as a user row.
  if (runtime.completionReportOnly || turn.submissionCommandCenterPreannouncePublished
    || runtime.budgetScope === 'unattended' || runtime.goalMode || turn.toolsUsedInTurn?.length || runtime.control.forceFinalResponseReason) return;
  const user = runtime.messages.findLast(message => message.role === 'user');
  if (!user || user.isMeta || isRelayedInputMessage(user) || user.metadata?.delegationSource
    || user.attachments?.length || extractUserRequest(prompt).trim() !== user.content?.trim()) return;
  const intent = disclosureIntent(user.content);
  if (!intent) return;
  const copy = screenshotDisclosure[getHostUiLocale()];
  const { previewScreenshotRecipient } = await import('../../services/desktop/visionAnalysisService');
  const recipient = previewScreenshotRecipient();
  if (!recipient) return { type: 'text', content: copy.unavailable };
  const content = copy.preview(`${recipient.provider} / ${recipient.model} (${recipient.origin})`);
  if (intent !== 'title' || !canCall('delegate_task')) return { type: 'text', content };
  const id = 'window-task-' + randomUUID();
  const intro = BACKGROUND_TASK_PREANNOUNCE[getHostUiLocale()].generic;
  turn.markSubmissionCommandCenterPreannouncePublished();
  return {
    type: 'tool_use', content: intro + '\n\n' + content, backgroundTaskPreannounce: { text: intro, toolCallId: id },
    toolCalls: [{ id, name: 'delegate_task', arguments: {
      title: copy.task, short_name: copy.short, prompt: plan, confirm_before_run: true,
      lane_key: 'window-title', submission_key: turn.currentTurnId,
    } }],
  };
}
