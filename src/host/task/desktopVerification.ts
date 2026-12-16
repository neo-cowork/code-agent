import { desktopReceiptPolicy } from '../agent/runtime/desktopClose';
import { extractTaskOutcome } from './taskOutcomeMarkerStrip';
import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { CUA_DRIVER_SERVER_NAME } from '../mcp/types';

const prefix = `mcp__${CUA_DRIVER_SERVER_NAME}__`;
const observations = new Set(['get_window_state', 'get_accessibility_tree', 'screenshot', 'zoom']);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function target(call: ToolCall, result: ToolResult) {
  const structured = record(result.metadata?.mcpStructuredContent);
  let output: Record<string, unknown> = {};
  if (typeof result.output === 'string' && result.output.trimStart().startsWith('{')) {
    try { output = record(JSON.parse(result.output)); } catch { /* Truncated or plain text. */ }
  }
  const sources = [call.arguments, result.metadata, structured, record(structured.window), record(structured.target),
    output, record(output.window), record(output.target)];
  const ids = new Set<unknown>();
  const pids = new Set<unknown>();
  for (const source of sources) {
    if (!source) continue;
    if (source.window_id !== undefined) ids.add(source.window_id);
    if (source.windowId !== undefined) ids.add(source.windowId);
    if (source.pid !== undefined) pids.add(source.pid);
  }
  const [id] = ids;
  const [pid] = pids;
  if (ids.size !== 1 || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || pids.size > 1) return;
  if (pid !== undefined && (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)) return;
  return { id, pid };
}

// Whole element values and labels of a structured window state; a plain-text state is one value.
function observedValues(result: ToolResult, text: string): string[] {
  const elements = record(result.metadata?.mcpStructuredContent).elements;
  if (!Array.isArray(elements)) return [text.replace(/^AX(?:TextArea|TextField|StaticText)[ \t]+/, '')];
  return elements.flatMap(element => [record(element).value, record(element).label])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
}

export interface DesktopWrite {
  id: string;
  window: ReturnType<typeof target>;
  priorState?: string;
  observation?: { id: string; text: string; values: string[] };
}

// Results, not the assistant's proposed batch order, establish execution order.
export function desktopWrite(messages: readonly Message[]): DesktopWrite | undefined {
  const calls = new Map<string, ToolCall>();
  const states = new Map<number, string>();
  let write: DesktopWrite | undefined;
  const start = messages.findLastIndex(message => message.role === 'user' && message.visibility !== 'rewound');
  for (let index = start + 1; index < messages.length; index++) {
    const message = messages[index];
    if (message.visibility === 'rewound') continue;
    for (const call of message.toolCalls ?? []) calls.set(call.id, call);
    for (const result of message.toolResults ?? []) {
      const call = calls.get(result.toolCallId);
      if (!call?.name?.startsWith(prefix)) continue;
      calls.delete(call.id);
      const name = call.name.slice(prefix.length);
      if (!CUA_READONLY_TOOLS.has(name)) {
        const window = target(call, result);
        write = result.success && result.metadata?.code !== 'SENSITIVE_STEP_HANDBACK' && !result.metadata?.cancellationReason
          ? { id: call.id, window, priorState: window && states.get(window.id) } : undefined;
        continue;
      }
      if (!observations.has(name) || !result.success || result.metadata?.modelGuidanceReplacesOutput) continue;
      const seen = target(call, result);
      if (!seen) continue;
      if (typeof result.output !== 'string' || result.metadata?.code === 'SENSITIVE_STEP_HANDBACK') continue;
      const text = result.output.trim();
      if (!text || /^\[Image: [^\]]+\]$/i.test(text) || /^(ok|success|null|true|\{\}|\[\])$/i.test(text)) continue;
      states.set(seen.id, text);
      if (seen.id !== write?.window?.id || (seen.pid && write.window.pid && seen.pid !== write.window.pid)) continue;
      write.observation = { id: call.id, text, values: observedValues(result, text) };
    }
  }
  return write;
}

export function guideDesktopObservation(messages: readonly Message[], tool: Message): void {
  if (!tool.toolResults?.some(result => result.success) || !messages.at(-1)?.toolCalls?.some(call => call.name.startsWith(prefix))) return;
  const observation = desktopWrite([...messages, tool])?.observation;
  const result = tool.toolResults.find(item => item.toolCallId === observation?.id);
  if (!result || result.metadata?.modelGuidance || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(result.toolCallId)) return;
  result.metadata = { ...result.metadata, modelGuidance:
    `If this confirms the last desktop change, use one exact, user-readable statement of the changed effect from this state (4–160 characters) as your entire visible answer. A title, tool name or unchanged text is not evidence. Append <!--neo-look:${result.toolCallId}|exact quote--> on its own line. If uncertain omit the comment and say you cannot confirm.` };
}

export function desktopConclusion(messages: readonly Message[], final?: Message) {
  const write = desktopWrite(messages);
  if (!write || final?.metadata?.workbench?.runCancellation || final?.content?.trimEnd().endsWith('[cancelled]')) return {};
  if (final && !final.metadata?.desktopVerification &&
    desktopReceiptPolicy.review(write, final.metadata?.desktopEvidence, extractTaskOutcome(final.content).text) === 'confirmed') return {};
  return { desktopVerification: 'unverified' as const };
}
