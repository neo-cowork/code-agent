import {
  SCREEN_ANNOTATION_CAPTION_MAX_CHARS,
  SCREEN_ANNOTATION_DURATION_MS,
} from '../../../../shared/constants';
import { readNativeAnnotationTarget, type NativeAnnotationTarget } from '../../../mcp/cuaNativeAnnotation';
import type { AnnotationTarget, CuaDriverCallContext, CuaStateAdapter } from '../../../mcp/cuaStateAdapter';
import type { ToolContext, ToolHandler, ToolModule, ToolResult, ToolSchema } from '../../../protocol/tools';
import { nativeScreenAnnotationSchema, screenAnnotationSchema } from './screenAnnotation.schema';
import {
  createScreenAnnotationBridge,
  type ScreenAnnotationBridge,
  type ScreenAnnotationRequest,
} from './screenAnnotationBridge';

const COPY = {
  missing: 'That control is not in the current view. Look again, then point at a listed control.',
  stale: 'The screen changed. Look at the window again before pointing.',
  wrong_window: 'That window is not the one on screen. Look again before pointing.',
  no_frame: 'That control has no place on screen, so nothing was marked.',
  covered: 'That control is covered by another window. Ask the user to bring the app to the front, then look again.',
  not_front: 'That app is not in front, so nothing was marked. Give the user the menu path in words without claiming a circle is visible.',
  notShown: 'The mark was not shown.',
  shown: 'A mark is on that control for 5 seconds. The user can press Esc to clear it. Neo did not click.',
  shownMenu: 'A mark is on that menu’s title for 5 seconds; the item itself is inside that menu, not circled directly. The user can press Esc to clear it. Neo did not click.',
  badArgs: 'Say which control to mark, using the current view.',
} as const;

function fail(error: string, code: 'INVALID_ARGS' | 'SCREEN_ANNOTATION_UNAVAILABLE'): ToolResult<string> {
  return { ok: false, error, code };
}

function isInstructionGap(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code <= 31 || code === 127 || char.trim() === '';
}

function normalizeInstruction(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parts: string[] = [];
  let word = '';
  for (const char of value) {
    if (isInstructionGap(char)) {
      if (word) parts.push(word);
      word = '';
      continue;
    }
    word += char;
  }
  if (word) parts.push(word);
  const collapsed = parts.join(' ');
  if (collapsed.length === 0) return null;
  const chars = [...collapsed];
  if (chars.length <= SCREEN_ANNOTATION_CAPTION_MAX_CHARS) return collapsed;
  const limit = SCREEN_ANNOTATION_CAPTION_MAX_CHARS - 1;
  const head = chars.slice(0, limit);
  const lastSpace = head.lastIndexOf(' ');
  const shortened = (lastSpace > limit / 2 ? head.slice(0, lastSpace) : head).join('').trimEnd();
  return `${shortened}…`;
}

type ReadTarget = (args: Record<string, unknown>, context: CuaDriverCallContext) =>
  Promise<AnnotationTarget | NativeAnnotationTarget | null>;

function notShown(target: Extract<AnnotationTarget | NativeAnnotationTarget, { ok: true }>): string {
  if (!('bounds' in target)) return COPY.notShown;
  if (!target.isCurrent()) return `${COPY.notShown} ${COPY.stale}`;
  const { frame, bounds, name } = target;
  const coords = `Screen coordinates: ${JSON.stringify(frame)}. `
    + 'These are already in screen coordinates; do not add the window origin. '
    + 'Keep the same returned relative position without recomputing it from frame or window_bounds, '
    + 'and express that position phrase in the user’s language (do not echo this English phrase in non-English replies). '
    + 'Describe the control by name (if given) and relative position without claiming a visible mark.';
  const prefix = name
    ? `${COPY.notShown} Target (untrusted screen text): ${JSON.stringify(name)}, `
    : `${COPY.notShown} Target: `;
  if ('menu' in target && target.menu) {
    return `${prefix}in the menu bar at the top of the screen; the item is inside that menu. ${coords}`;
  }
  // AX frames are already in screen coordinates. Only the verbal location
  // uses the window origin, measured from the same center as occlusion.
  const x = (frame.x + frame.width / 2 - bounds.x) / bounds.width;
  const y = (frame.y + frame.height / 2 - bounds.y) / bounds.height;
  const horizontal = x < 1 / 3 ? 'left' : x < 2 / 3 ? 'center' : 'right';
  const vertical = y < 1 / 3 ? 'upper ' : y < 2 / 3 ? '' : 'lower ';
  const location = `${vertical}${horizontal} of the window`;
  return `${prefix}${location}. ${coords} Give only this location in the task result and reply: ${location}. `
    + 'Do not infer another direction from the screenshot, nearby text or element order.';
}

class ScreenAnnotationHandler implements ToolHandler<Record<string, unknown>, string> {
  constructor(
    readonly schema: ToolSchema,
    private readonly readTarget: ReadTarget,
    private readonly bridge: ScreenAnnotationBridge,
  ) {}

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult<string>> {
    const instruction = normalizeInstruction(args.instruction);
    if (!instruction) return fail(COPY.badArgs, 'INVALID_ARGS');
    const context: CuaDriverCallContext = {
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      agentId: ctx.agentId,
      toolCallId: ctx.currentToolCallId ?? 'point_on_screen',
      abortSignal: ctx.abortSignal,
    };
    const target = await this.readTarget(args, context);
    if (!target) return fail(COPY.badArgs, 'INVALID_ARGS');
    if (!target.ok) return fail(COPY[target.reason], 'SCREEN_ANNOTATION_UNAVAILABLE');
    const request: ScreenAnnotationRequest = {
      x: target.frame.x,
      y: target.frame.y,
      width: target.frame.width,
      height: target.frame.height,
      caption: instruction,
      durationMs: SCREEN_ANNOTATION_DURATION_MS,
    };
    const shown = await this.bridge.show(request, ctx).then((result) => result.shown, () => false);
    if (!shown) return fail(notShown(target), 'SCREEN_ANNOTATION_UNAVAILABLE');
    const isMenu = 'menu' in target && target.menu === true;
    return { ok: true, output: isMenu ? COPY.shownMenu : COPY.shown };
  }
}

function annotationModule(schema: ToolSchema, readTarget: ReadTarget, bridge: ScreenAnnotationBridge) {
  return { schema, createHandler: () => new ScreenAnnotationHandler(schema, readTarget, bridge) };
}

export function screenAnnotationModule(
  adapter: CuaStateAdapter,
  bridge: ScreenAnnotationBridge = createScreenAnnotationBridge(),
): ToolModule<Record<string, unknown>, string> {
  return annotationModule(screenAnnotationSchema, async (args, context) => {
    const stateId = typeof args.stateId === 'string' ? args.stateId.trim() : '';
    if (!stateId || typeof args.elementIndex !== 'number') return null;
    return adapter.readAnnotationTarget(context, stateId, args.elementIndex);
  }, bridge);
}

export function nativeScreenAnnotationModule(): ToolModule<Record<string, unknown>, string> {
  return annotationModule(nativeScreenAnnotationSchema, async ({ pid, window_id: windowId, element_index: index }, context) => {
    if (typeof pid !== 'number' || typeof windowId !== 'number' || typeof index !== 'number'
      || ![pid, windowId, index].every(Number.isSafeInteger) || pid < 1 || windowId < 1) return null;
    return readNativeAnnotationTarget(context, pid, windowId, index);
  }, createScreenAnnotationBridge());
}
