import {
  SCREEN_ANNOTATION_CAPTION_MAX_CHARS,
  SCREEN_ANNOTATION_DURATION_MS,
} from '../../../../shared/constants';
import type { AnnotationTarget, CuaDriverCallContext } from '../../../mcp/cuaStateAdapter';
import { CuaStateAdapter } from '../../../mcp/cuaStateAdapter';
import type { ToolContext, ToolHandler, ToolModule, ToolResult } from '../../../protocol/tools';
import { screenAnnotationSchema } from './screenAnnotation.schema';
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
  notShown: 'The mark was not shown.',
  shown: 'A mark is on that control for 5 seconds. The user can press Esc to clear it. Neo did not click.',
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
  if (collapsed.length === 0 || [...collapsed].length > SCREEN_ANNOTATION_CAPTION_MAX_CHARS) return null;
  return collapsed;
}

class ScreenAnnotationHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = screenAnnotationSchema;

  constructor(
    private readonly adapter: CuaStateAdapter,
    private readonly bridge: ScreenAnnotationBridge,
  ) {}

  async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult<string>> {
    const stateId = typeof args.stateId === 'string' ? args.stateId.trim() : '';
    const instruction = normalizeInstruction(args.instruction);
    if (!stateId || !instruction || typeof args.elementIndex !== 'number') {
      return fail(COPY.badArgs, 'INVALID_ARGS');
    }
    const context: CuaDriverCallContext = {
      sessionId: ctx.sessionId,
      runId: ctx.runId,
      agentId: ctx.agentId,
      toolCallId: ctx.currentToolCallId ?? 'point_on_screen',
      abortSignal: ctx.abortSignal,
    };
    const target: AnnotationTarget = await this.adapter.readAnnotationTarget(context, stateId, args.elementIndex);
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
    if (!shown) return fail(COPY.notShown, 'SCREEN_ANNOTATION_UNAVAILABLE');
    return { ok: true, output: COPY.shown };
  }
}

export function screenAnnotationModule(
  adapter: CuaStateAdapter,
  bridge: ScreenAnnotationBridge = createScreenAnnotationBridge(),
): ToolModule<Record<string, unknown>, string> {
  return {
    schema: screenAnnotationSchema,
    createHandler() {
      return new ScreenAnnotationHandler(adapter, bridge);
    },
  };
}
