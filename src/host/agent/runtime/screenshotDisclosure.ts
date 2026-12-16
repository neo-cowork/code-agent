import { BACKGROUND_TASK_PREANNOUNCE } from '../../../shared/constants/backgroundTaskPreannounce';
import { delegatedPlanText } from '../../services/commandCenter/delegationGuidance';
import { randomUUID } from 'node:crypto';
import { screenshotDisclosure } from '../../../shared/i18n/screenshotDisclosure';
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
function requestsDisclosure(text: string): boolean {
  return /screenshot|截图|截屏/i.test(text) && /provider|服务商|供应商/i.test(text)
    && /model|模型/i.test(text) && /before|prior to|发送前|先告诉|先列出/i.test(text)
    && !/\b(?:example|translate|hypothetical|attachment)\b|举例|翻译|附件/i.test(text);
}

function requestsTitle(text: string): boolean {
  // A constraint on interpreting the pixels doesn't cancel a separate request
  // to capture. Strip only the negated interpretation verb, never a whole clause.
  const action = text
    .replace(/不要(?=(?:把|将)[^，。！？、；\n]{1,20}(?:当成|误认为|当作|视为))|不要(?:误读|误认|混淆)/g, '')
    .replace(/\b(?:do not|don['’]t|never)\s+(?:mistake|interpret|confuse|misread|treat)\b/gi, '');
  return /built[- ]in|analyze\s*=\s*true|内置分析/i.test(text)
    && /\b(?:agent )?neo\s*(?:window|窗口)/i.test(text) && /\btitle\b|标题/i.test(text)
    && /\b(?:use|capture|inspect|check|read)\b.{0,60}(?:screenshot|neo window)|(?:使用|调用|读取|查看).{0,30}(?:截图|窗口)/i.test(text)
    && /approv|confirm|审批|批准|确认/i.test(text)
    && !/\b(?:don['’]t|do not|never|instead|without|not|cancel|stop)\b|不要|禁止|别截|取消|停止|不许|请勿|无需|暂不|别发|别用/i.test(action);
}

export function screenshotTaskReport(result: ToolResult): string {
  const copy = screenshotDisclosure[getHostUiLocale()];
  if (!result.success && result.metadata?.captureFailure === 'window_unverified') return copy.unverified;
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
    if (!requestsDisclosure(original) || !requestsTitle(original)) return;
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
  if (!requestsDisclosure(prompt) || turn.submissionCommandCenterPreannouncePublished
    || runtime.budgetScope === 'unattended' || runtime.goalMode || turn.toolsUsedInTurn?.length || runtime.control.forceFinalResponseReason) return;
  const copy = screenshotDisclosure[getHostUiLocale()];
  const { previewScreenshotRecipient } = await import('../../services/desktop/visionAnalysisService');
  const recipient = previewScreenshotRecipient();
  if (!recipient) return { type: 'text', content: copy.unavailable };
  const content = copy.preview(`${recipient.provider} / ${recipient.model} (${recipient.origin})`);
  if (!requestsTitle(prompt) || !canCall('delegate_task')) return { type: 'text', content };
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
