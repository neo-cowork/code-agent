// ============================================================================
// backgroundRunEventFilter - 后台助手结局标记（__NEO_TASK_OUTCOME__）的事件出口过滤
// TaskManager.handleAgentEvent 把事件先交给这里再转发：整条消息和快照直接剥标记；流式增量里
// 还可能是半截标记的文字先暂扣，等能确定了再放行，所以标记被拆进两段增量也发不出去。
// 缓冲逻辑放在这个独立模块，不给 TaskManager.ts 加行数。
// ============================================================================

import type { AgentEvent, MessageSnapshotData } from '../../shared/contract';
import { stripTaskOutcomeMarker } from './backgroundRunOutcome';
import {
  findFenceOpening,
  isFenceClosing,
  outcomeMarkerPrefixTailLength,
  TASK_OUTCOME_MARKER,
  withoutTaskOutcomeMarker,
  type FenceOpening,
} from './taskOutcomeMarkerStrip';

type TextEvent = Extract<AgentEvent, { type: 'message_delta' | 'stream_chunk' | 'stream_reasoning' }>;

/** 这半行再长一点就可能变成围栏的开头：只有空白，或只有一两个围栏字符，或已经是合法的开围栏。 */
function couldStartFence(line: string): boolean {
  return /^\s*[`~]{0,2}$/.test(line) || findFenceOpening(line) !== null;
}

function couldCloseFence(line: string, char: '`' | '~'): boolean {
  const trimmed = line.trim();
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== char) return false;
  }
  return true;
}

/** 剥掉流式快照正文与思考原文里的结局标记；没有标记时返回原对象。 */
export function stripTaskOutcomeSnapshot(snapshot: MessageSnapshotData | null): MessageSnapshotData | null {
  if (!snapshot) return null;
  const content = stripTaskOutcomeMarker(snapshot.content);
  const reasoning = typeof snapshot.reasoning === 'string' ? stripTaskOutcomeMarker(snapshot.reasoning) : undefined;
  if (content === snapshot.content && reasoning === snapshot.reasoning) return snapshot;
  const next: MessageSnapshotData = { ...snapshot, content };
  if (reasoning) next.reasoning = reasoning;
  else delete next.reasoning;
  return next;
}

/**
 * 一路流式文字的缓冲器：只暂扣「后面的文字一来就可能变成结局标记」的那一小截——开头的空行、
 * 可能是围栏开头的行、行尾可能是标记开头的几个字符；其余文字照常放行。
 * 真正的剥除交给 stripTaskOutcomeMarker，和落库时用的是同一份规则。
 */
class DeltaOutcomeBuffer {
  private atStart = true;
  private droppedLeadingMarker = false;
  private leadingBlanks = '';
  private partialLine = '';
  private emittedPrefixOnCurrentLine = false;
  private fence: { opening: FenceOpening; lines: string[]; hadMarker: boolean } | null = null;

  reset(): void {
    this.atStart = true;
    this.droppedLeadingMarker = false;
    this.leadingBlanks = '';
    this.partialLine = '';
    this.emittedPrefixOnCurrentLine = false;
    this.fence = null;
  }

  /** 喂进一段增量，返回现在就可以放行的文字。 */
  push(chunk: string): string {
    if (!chunk) return '';
    const out: string[] = [];
    const parts = (this.partialLine + chunk).split('\n');
    this.partialLine = parts.pop() ?? '';
    for (const part of parts) this.processCompleteLine(part, out);
    this.processIncompleteLine(out);
    return out.join('');
  }

  /** 流结束：把还扣着的文字按最终形态放行。 */
  flush(): string {
    const out: string[] = [];
    if (this.fence) {
      const { lines, hadMarker } = this.fence;
      this.fence = null;
      this.emitBlock([...lines, this.partialLine].join('\n'), hadMarker || this.partialLine.includes(TASK_OUTCOME_MARKER), out, false);
    } else if (this.partialLine !== '') {
      this.emitBlock(this.partialLine, this.partialLine.includes(TASK_OUTCOME_MARKER), out, false);
    } else if (this.atStart && !this.droppedLeadingMarker) {
      out.push(this.leadingBlanks);
    }
    this.reset();
    return out.join('');
  }

  private emit(text: string, out: string[]): void {
    if (!text) return;
    if (this.atStart) {
      if (!this.droppedLeadingMarker) out.push(this.leadingBlanks);
      this.leadingBlanks = '';
      this.atStart = false;
    }
    out.push(text);
  }

  /** 放行一段完整的围栏或一行；标记独占的围栏整块去掉，正文开头的标记行连带它前面的空行一起去掉。 */
  private emitBlock(block: string, hadMarker: boolean, out: string[], lineComplete: boolean): void {
    const text = hadMarker ? stripTaskOutcomeMarker(block) : block;
    if (text) {
      this.emit(lineComplete ? `${text}\n` : text, out);
    } else if (this.atStart) {
      this.droppedLeadingMarker = true;
      this.leadingBlanks = '';
    }
  }

  private processCompleteLine(line: string, out: string[]): void {
    const alreadyEmittedPartOfLine = this.emittedPrefixOnCurrentLine;
    this.emittedPrefixOnCurrentLine = false;

    if (this.fence) {
      const fence = this.fence;
      if (isFenceClosing(line, fence.opening)) {
        this.fence = null;
        this.emitBlock([...fence.lines, line].join('\n'), fence.hadMarker, out, true);
        return;
      }
      // 围栏里先攒着：要等看到第一行正经内容，才知道它是不是只装了标记的空围栏。
      fence.lines.push(line);
      if (line.includes(TASK_OUTCOME_MARKER)) fence.hadMarker = true;
      if (fence.hadMarker || line.trim() === '') return;
      this.fence = null;
      this.emitBlock(fence.lines.join('\n'), false, out, true);
      return;
    }

    const opening = alreadyEmittedPartOfLine ? null : findFenceOpening(line);
    if (opening) {
      this.fence = { opening, lines: [line], hadMarker: line.includes(TASK_OUTCOME_MARKER) };
      return;
    }

    if (line.includes(TASK_OUTCOME_MARKER)) {
      if (alreadyEmittedPartOfLine) this.emit('\n', out);
      else if (this.atStart) this.droppedLeadingMarker = true;
      return;
    }

    if (this.atStart && !alreadyEmittedPartOfLine && line.trim() === '') {
      if (!this.droppedLeadingMarker) this.leadingBlanks += `${line}\n`;
      return;
    }
    this.emit(`${line}\n`, out);
  }

  private processIncompleteLine(out: string[]): void {
    const line = this.partialLine;
    if (!line) return;
    const couldBecomeMarker = line.includes(TASK_OUTCOME_MARKER) || outcomeMarkerPrefixTailLength(line) > 0;

    if (this.fence) {
      if (this.fence.hadMarker || couldBecomeMarker || line.trim() === '' || couldCloseFence(line, this.fence.opening.char)) return;
      const fence = this.fence;
      this.fence = null;
      this.partialLine = '';
      this.emittedPrefixOnCurrentLine = true;
      this.emitBlock([...fence.lines, line].join('\n'), false, out, false);
      return;
    }

    if (line.includes(TASK_OUTCOME_MARKER)) return;
    if (!this.emittedPrefixOnCurrentLine && couldStartFence(line)) return;

    const tail = outcomeMarkerPrefixTailLength(line);
    const safe = tail > 0 ? line.slice(0, -tail) : line;
    if (!safe) return;
    // 这一行还一个字没放出去时，开头的空白可能是标记前面的缩进，扣着等下一段。
    if (!this.emittedPrefixOnCurrentLine && safe.trim() === '') return;
    this.emit(safe, out);
    this.emittedPrefixOnCurrentLine = true;
    this.partialLine = tail > 0 ? line.slice(-tail) : '';
  }
}

interface StreamSlot {
  buffer: DeltaOutcomeBuffer;
  /** 最近一段还没放完文字的增量：扣着的文字挂在它后面补发。 */
  pending: TextEvent | null;
  /** pending 那段增量已经发出过一部分。 */
  pendingPartlyEmitted: boolean;
}

/** TaskManager.handleAgentEvent 的出口：返回该按顺序转发、落库的事件（可能为空，也可能多于一条）。 */
export class BackgroundRunEventFilter {
  private streamsByKey = new Map<string, Map<string, StreamSlot>>();

  apply(eventKey: string, event: AgentEvent): AgentEvent[] {
    switch (event.type) {
      case 'turn_start':
        return [...this.flushKey(eventKey), event];
      case 'message_delta': {
        if (event.data.role !== 'assistant') return [event];
        const slot = this.slot(eventKey, `delta:${event.data.path}|${event.data.turnId ?? ''}|${event.data.messageId ?? ''}`);
        if (event.data.op === 'replace') slot.buffer.reset();
        const emitted = this.buffered(slot, event, event.data.text);
        if (emitted === undefined) return [event];
        return emitted ? [{ ...event, data: { ...event.data, text: emitted } }] : [];
      }
      case 'stream_chunk':
      case 'stream_reasoning': {
        const slot = this.slot(eventKey, `${event.type}:${event.data.turnId ?? ''}`);
        const emitted = this.buffered(slot, event, event.data.content ?? '');
        if (emitted === undefined) return [event];
        return emitted ? [{ ...event, data: { ...event.data, content: emitted } }] : [];
      }
      case 'message': {
        const flushed = this.flushKey(eventKey);
        const data = withoutTaskOutcomeMarker(event.data);
        return [...flushed, data === event.data ? event : { ...event, data }];
      }
      case 'message_snapshot': {
        const data = stripTaskOutcomeSnapshot(event.data);
        if (!data || data === event.data) return [event];
        return [{ ...event, data }];
      }
      case 'turn_end':
      case 'agent_complete':
      case 'agent_cancelled':
      case 'error':
        return [...this.flushKey(eventKey), event];
      default:
        return [event];
    }
  }

  clear(eventKey: string): void {
    this.streamsByKey.delete(eventKey);
  }

  private slot(eventKey: string, slotKey: string): StreamSlot {
    let slots = this.streamsByKey.get(eventKey);
    if (!slots) {
      slots = new Map();
      this.streamsByKey.set(eventKey, slots);
    }
    let current = slots.get(slotKey);
    if (!current) {
      current = { buffer: new DeltaOutcomeBuffer(), pending: null, pendingPartlyEmitted: false };
      slots.set(slotKey, current);
    }
    return current;
  }

  /** 把一段增量喂进缓冲，返回现在能放行的文字；空增量不碰缓冲（返回 undefined），原样放行。 */
  private buffered(slot: StreamSlot, event: TextEvent, chunk: string): string | undefined {
    if (chunk === '') return undefined;
    const emitted = slot.buffer.push(chunk);
    slot.pending = event;
    slot.pendingPartlyEmitted = emitted.length > 0;
    return emitted;
  }

  /** 这一路流结束：把扣着的文字补发出去；调用方接着处理触发收尾的那条事件。 */
  private flushKey(eventKey: string): AgentEvent[] {
    const slots = this.streamsByKey.get(eventKey);
    this.streamsByKey.delete(eventKey);
    if (!slots) return [];
    const flushed: AgentEvent[] = [];
    for (const slot of slots.values()) {
      const remaining = slot.buffer.flush();
      const base = slot.pending;
      if (!remaining || !base) continue;
      if (base.type === 'message_delta') {
        const { deltaSeq, op, ...rest } = base.data;
        // 原增量已经发出去过一部分：补发的尾巴不带序号、按追加算，渲染端不会当成重放丢掉。
        const data = slot.pendingPartlyEmitted
          ? { ...rest, op: 'append' as const, text: remaining }
          : { ...rest, op, ...(deltaSeq !== undefined ? { deltaSeq } : {}), text: remaining };
        flushed.push({ ...base, data });
      } else {
        flushed.push({ ...base, data: { ...base.data, content: remaining } });
      }
    }
    return flushed;
  }
}
