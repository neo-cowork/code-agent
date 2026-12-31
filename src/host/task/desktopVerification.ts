import { reviewDesktopReceipt } from '../agent/runtime/desktopClose';
import { extractTaskOutcome } from './taskOutcomeMarkerStrip';
import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { CUA_DRIVER_SERVER_NAME } from '../mcp/types';

const prefix = `mcp__${CUA_DRIVER_SERVER_NAME}__`;
const observations = new Set(['get_window_state', 'get_accessibility_tree', 'screenshot', 'zoom']);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export type DesktopWindowTarget = { id: number; pid?: number };

export function desktopWindowTarget(call: ToolCall, result: ToolResult): DesktopWindowTarget | undefined {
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

export function sameDesktopWindow(
  a: DesktopWindowTarget | undefined,
  b: DesktopWindowTarget | undefined,
): boolean {
  if (!a || a.id !== b?.id) return false;
  return a.pid === undefined || b.pid === undefined || a.pid === b.pid;
}

// Whole element values and labels of a structured window state; a plain-text state is one value.
function observedValues(result: ToolResult, text: string, labels = true): string[] {
  const { elements, tree_markdown: tree } = record(result.metadata?.mcpStructuredContent);
  if (!Array.isArray(elements)) return [text.replace(/^AX(?:TextArea|TextField|StaticText)[ \t]+/, '')];
  const values = elements.flatMap(element => [record(element).value, labels && record(element).label])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
  // Non-interactive static text can appear only in the native accessibility tree.
  if (typeof tree === 'string') {
    for (const row of tree.split('\n')) {
      const match = /^\s*-\s+(?:\[\d+\]\s+)?AXStaticText\s+(?:=\s*)?(?:"([^"]+)"|\(([^()]+)\))(?:\s+\[.*\])?\s*$/.exec(row);
      const value = match?.[1] ?? match?.[2];
      if (value && text.includes(row.trim())) values.push(value);
    }
  }
  return values;
}

export interface DesktopWrite {
  id: string;
  window: DesktopWindowTarget | undefined;
  observation?: { id: string; values: string[] };
  /** Results that finished before this write, so they cannot describe its effect. */
  before: ToolResult[];
}

export const DESKTOP_UNCONFIRMED_RULE = 'Unless you confirm the effect, the user only sees lines copied exactly from what you read before this change.';

/** Reply lines that repeat a whole line read before the write. Button labels do not count as content. */
export function linesReadBefore({ before }: DesktopWrite, reply: string): string {
  const read = new Set(before.flatMap(result => {
    const text = typeof result.output === 'string' ? result.output.trim() : '';
    return observedValues(result, text, false).flatMap(value => value.split('\n'))
      .map(line => line.replace(/^\s*\d+\t/, '').trim()).filter(Boolean);
  }));
  return reply.split('\n').filter(line => read.has(line.trim().replace(/^(?:[-*+>]|#{1,6}|\d+[.)])\s+/, ''))).join('\n').trim();
}

// Results, not the assistant's proposed batch order, establish execution order.
export function desktopWrite(messages: readonly Message[]): DesktopWrite | undefined {
  const calls = new Map<string, ToolCall>();
  const read: ToolResult[] = [];
  let write: DesktopWrite | undefined;
  const start = messages.findLastIndex(message => message.role === 'user' && message.visibility !== 'rewound');
  for (let index = start + 1; index < messages.length; index++) {
    const message = messages[index];
    if (message.visibility === 'rewound') continue;
    for (const call of message.toolCalls ?? []) calls.set(call.id, call);
    for (const result of message.toolResults ?? []) {
      const call = calls.get(result.toolCallId);
      if (!call?.name?.startsWith(prefix)) {
        if (call && result.success) read.push(result);
        continue;
      }
      calls.delete(call.id);
      const name = call.name.slice(prefix.length);
      if (!CUA_READONLY_TOOLS.has(name)) {
        const window = desktopWindowTarget(call, result);
        write = result.success && result.metadata?.code !== 'SENSITIVE_STEP_HANDBACK' && !result.metadata?.cancellationReason
          ? { id: call.id, window, before: [...read] } : undefined;
        continue;
      }
      if (!observations.has(name) || !result.success || result.metadata?.modelGuidanceReplacesOutput) continue;
      const seen = desktopWindowTarget(call, result);
      if (!seen) continue;
      if (typeof result.output !== 'string' || result.metadata?.code === 'SENSITIVE_STEP_HANDBACK') continue;
      const text = result.output.trim();
      if (!text || /^\[Image: [^\]]+\]$/i.test(text) || /^(ok|success|null|true|\{\}|\[\])$/i.test(text)) continue;
      read.push(result);
      if (!write || !sameDesktopWindow(seen, write.window)) continue;
      write.observation = { id: call.id, values: observedValues(result, text) };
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
    `Give the requested report first. ${DESKTOP_UNCONFIRMED_RULE} Put the visible effect on its own last line. End with one separate line <!--neo-look:${result.toolCallId}|confirmed|exact quote--> only if you can confirm the effect. Use one whole visible value from this window (up to 160 characters, no pipes or line breaks) as both quote and last visible line. Otherwise say you cannot confirm and end with <!--neo-look:${result.toolCallId}|unconfirmed-->.` };
}

export function desktopConclusion(messages: readonly Message[], final?: Message) {
  const write = desktopWrite(messages);
  if (!write || final?.metadata?.workbench?.runCancellation || final?.content?.trimEnd().endsWith('[cancelled]')) return {};
  if (final && !final.metadata?.desktopVerification &&
    reviewDesktopReceipt(write, final.metadata?.desktopEvidence, extractTaskOutcome(final.content).text) === 'confirmed') return {};
  return { desktopVerification: 'unverified' as const };
}
