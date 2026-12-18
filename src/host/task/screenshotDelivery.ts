import type { Message } from '../../shared/contract';
import { SCREENSHOT_DELIVERY } from '../../shared/i18n/sessionTaskClosingCopy';
import { getBackgroundRunOriginalUserRequest } from '../services/commandCenter/backgroundTaskReportCleanup';
import { declinedCaptureCopy, managedCapture, stillAvailable } from '../tools/managedScreenshot';
import { TASK_OUTCOME_MARKER } from './taskOutcomeMarkerStrip';

// Only settle objectives fully accounted for by the capture and (optionally) an
// observation. Unknown clauses can be independent work and retain the original verdict.
function captureObjective(request: string) {
  // The command center can carry the same request in both the detour context and the envelope.
  const text = request.replace(/^([\s\S]+)\n\1$/, '$1')
    .replace(/\b(?:use|using|with)\s+(?:delegate_task(?:\s+and\s+screenshot)?|screenshot)\b/gi, '')
    .replace(/\b(?:please|to|and|then|here|me|my|the|a|of|this|now|current)\b|[.,!?，。！？]|请|帮我|给我|现在的?|当前的?|一下|在这里|然后|并且?/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  const capture = /^(?:(?:(?:take|capture) )?screen ?shot(?: screen)?|capture screen)\b|^截\s*(?:张|一张|个)?\s*(?:屏幕|屏|图)/i.exec(text);
  if (!capture) return;
  const rest = text.slice(capture[0].length).trim();
  if (!rest || /^(?:show (?:screen ?shot|it)|展示截图|显示截图)$/i.test(rest)) return 'capture';
  if (/^(?:(?:tell|list|show|identify|describe) )?(?:(?:what|which) )?(?:apps|applications)(?: are open| open)?$/i.test(rest)
    || /^(?:看看|告诉我|列出)?\s*(?:开着哪些应用|哪些应用开着|打开了哪些应用)$/.test(rest)) return 'apps';
  if (/\b(?:save|export|copy|write)\b|保存|另存|导出|拷贝|复制/i.test(rest)) return 'export';
}

export function screenshotDelivery(messages: readonly Message[], sessionId: string | undefined, workspace: string | undefined, locale: keyof typeof SCREENSHOT_DELIVERY) {
  const relay = messages.findLast(m => m.role === 'user')?.metadata?.relayedInput;
  if (relay?.source !== 'delegated-task') return;
  const calls = messages.flatMap(m => m.toolCalls ?? []);
  // Ordinary captures get guidance, but keep their normal outcome. Only a
  // declined copy of this exact capture warrants a host correction.
  if (calls.length !== 2 || calls[0].name !== 'screenshot') return;
  const results = messages.flatMap(m => m.toolResults ?? []);
  if (results.length !== calls.length || results[0].toolCallId !== calls[0].id) return;
  const shot = managedCapture(results[0], sessionId);
  const request = getBackgroundRunOriginalUserRequest(relay.taskId);
  if (!shot || !request) return;
  if (!declinedCaptureCopy(calls[1], results[1], shot.file, workspace)) return;
  const objective = captureObjective(request);
  if (!objective) return;
  const analysisMissing = (objective === 'apps' || shot.analysisRequested) && !shot.observation;
  const available = stillAvailable(shot);
  // Pixel descriptions are untrusted. Leave complex or path-bearing observations
  // to the normal response pipeline instead of turning them into host-authored text.
  if (objective === 'apps' && /[/\\<>`]|__NEO_|!\[/.test(shot.observation)) return;
  const copy = SCREENSHOT_DELIVERY[locale];
  const complete = available && objective !== 'export' && !analysisMissing;
  const report = [
    available ? copy.saved : copy.unavailable,
    copy.declined,
    analysisMissing ? copy.analysis : objective === 'apps' && shot.observation,
  ].filter(Boolean).join(' ');
  const outcome = { status: complete ? 'done' : available ? 'partial' : 'failed' };
  return {
    finalText: `${TASK_OUTCOME_MARKER}${JSON.stringify(outcome)}\n${report}`,
    unavailablePath: available ? undefined : shot.file,
  };
}
