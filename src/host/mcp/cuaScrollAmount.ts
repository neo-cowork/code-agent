import type { ToolResult } from '../../shared/contract';
import { CUA_DRIVER_SERVER_NAME } from './types';

// cua-driver 0.14.2 counts scroll amounts in wheel notches. Its window path does not
// bound them, so 600 notches keep the driver busy for over 20 seconds.
const MIN_NOTCHES = 1;
const MAX_NOTCHES = 50;
const DEFAULT_NOTCHES = 3;
/** The driver's WHEEL_STEP_LINE_PX. */
const PIXELS_PER_NOTCH = 120;

export const CUA_SCROLL_AMOUNT_DESCRIPTION =
  `Wheel notches, not pixels: integer ${MIN_NOTCHES}–${MAX_NOTCHES}, default ${DEFAULT_NOTCHES}, about ${PIXELS_PER_NOTCH} pixels each.`;

const FOREGROUND_ALTERNATIVE =
  'Foreground delivery is the alternative: it briefly brings this window to the front.';

/**
 * Returns the notches to send, with a note when they differ from the request.
 * A value above the driver maximum can only be a pixel distance, so it is converted.
 */
export function normalizeCuaScrollAmount(requested: unknown): { amount?: number; note?: string } {
  if (requested === undefined || requested === null) return {};
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
    throw new Error(`scroll amount must be a positive number of wheel notches (${MIN_NOTCHES}–${MAX_NOTCHES})`);
  }
  const isPixels = requested > MAX_NOTCHES;
  const notches = Math.round(isPixels ? requested / PIXELS_PER_NOTCH : requested);
  const amount = Math.min(MAX_NOTCHES, Math.max(MIN_NOTCHES, notches));
  if (amount === requested) return { amount };
  return {
    amount,
    note: `Scroll amount ${requested} was ${isPixels ? 'read as pixels' : 'rounded'} and sent as ${amount} wheel notch${amount === 1 ? '' : 'es'} (about ${PIXELS_PER_NOTCH} pixels each).`,
  };
}

/** Bounds every scroll that goes through the MCP client, whichever tool asked for it. */
export async function withCuaScrollAmount(
  call: { toolCallId: string; serverName: string; toolName: string; args: Record<string, unknown> },
  invoke: (args: Record<string, unknown>) => Promise<ToolResult>,
): Promise<ToolResult> {
  if (call.serverName !== CUA_DRIVER_SERVER_NAME || call.toolName !== 'scroll') return invoke(call.args);
  let normalized: ReturnType<typeof normalizeCuaScrollAmount>;
  try {
    normalized = normalizeCuaScrollAmount(call.args.amount);
  } catch (error) {
    return {
      toolCallId: call.toolCallId,
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const { amount, note } = normalized;
  const result = await invoke(amount === undefined ? call.args : { ...call.args, amount });
  if (result.success) return note ? appendOutput(result, note) : result;
  return isBackgroundRefusal(result) ? appendOutput(result, FOREGROUND_ALTERNATIVE) : result;
}

function appendOutput(result: ToolResult, line: string): ToolResult {
  return { ...result, output: [result.output, line].filter(Boolean).join('\n') };
}

function isBackgroundRefusal(result: ToolResult): boolean {
  const structured = result.metadata?.mcpStructuredContent;
  return typeof structured === 'object' && structured !== null
    && 'code' in structured && structured.code === 'background_unavailable';
}
