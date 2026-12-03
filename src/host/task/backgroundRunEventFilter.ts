// ============================================================================
// backgroundRunEventFilter - 阻止内部 __NEO_TASK_OUTCOME__ 标记从事件流外泄
// 放在独立小模块中，避免给 TaskManager.ts 增加行数负担。
// ============================================================================

import type { AgentEvent, MessageSnapshotData } from '../../shared/contract';
import { stripTaskOutcomeMarker, withoutTaskOutcomeMarker } from './backgroundRunOutcome';
import {
  isOutcomeFenceClose,
  markerPrefixTailLength,
  matchOutcomeFenceOpen,
  TASK_OUTCOME_MARKER,
} from './taskOutcomeMarkerStrip';

const OUTCOME_MARKER = TASK_OUTCOME_MARKER;

function couldStartFenceLine(line: string): boolean {
  return /^\s*(?:`{1,2}|~{1,2}|`{3,}[^`]*|~{3,}.*)?$/.test(line);
}

function couldBeClosingFencePrefix(line: string, char: '`' | '~'): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== char) return false;
  }
  return true;
}

/** 剥掉 MessageSnapshotData 的 content/reasoning 中的结局标记。 */
export function stripTaskOutcomeSnapshot(snapshot: MessageSnapshotData | null): MessageSnapshotData | null {
  if (!snapshot) return null;
  const content = stripTaskOutcomeMarker(snapshot.content);
  const reasoning = typeof snapshot.reasoning === 'string'
    ? stripTaskOutcomeMarker(snapshot.reasoning)
    : undefined;
  if (content === snapshot.content && reasoning === snapshot.reasoning) {
    return snapshot;
  }
  const next: MessageSnapshotData = { ...snapshot, content };
  if (reasoning) {
    next.reasoning = reasoning;
  } else {
    delete next.reasoning;
  }
  return next;
}

/**
 * 增量流缓冲器：只在文本仍可能是结局标记或其外层空围栏时暂扣，
 * 一旦换行或明确不可能是标记即刻放行；真正剥除统一委托给 stripTaskOutcomeMarker。
 */
class DeltaOutcomeBuffer {
  private atStart = true;
  private droppedLeadingMarker = false;
  private leadingBlanks = '';
  private partialLine = '';
  private emittedPrefixOnCurrentLine = false;
  private pendingFenceLines: string[] | null = null;
  private fenceChar: '`' | '~' = '`';
  private fenceLen = 3;
  private pendingFenceHadMarker = false;

  reset(): void {
    this.atStart = true;
    this.droppedLeadingMarker = false;
    this.leadingBlanks = '';
    this.partialLine = '';
    this.emittedPrefixOnCurrentLine = false;
    this.pendingFenceLines = null;
    this.fenceChar = '`';
    this.fenceLen = 3;
    this.pendingFenceHadMarker = false;
  }

  push(chunk: string): string {
    if (!chunk) return '';
    const out: string[] = [];
    const combined = this.partialLine + chunk;
    const parts = combined.split('\n');
    const completeCount = parts.length - 1;
    this.partialLine = parts[completeCount];

    for (let i = 0; i < completeCount; i++) {
      this.processCompleteLine(parts[i], out);
    }
    this.processIncompleteLine(out);
    return out.join('');
  }

  flush(): string {
    const out: string[] = [];
    if (this.pendingFenceLines !== null) {
      const all = this.partialLine ? [...this.pendingFenceLines, this.partialLine] : [...this.pendingFenceLines];
      const block = all.join('\n');
      const hasMarker = this.pendingFenceHadMarker || this.partialLine.includes(OUTCOME_MARKER);
      const text = hasMarker ? stripTaskOutcomeMarker(block) : block;
      if (text) this.emit(text, out);
      else if (this.atStart && !this.droppedLeadingMarker && !hasMarker && this.leadingBlanks) out.push(this.leadingBlanks);
    } else if (this.partialLine !== '') {
      const hasMarker = this.partialLine.includes(OUTCOME_MARKER);
      const text = hasMarker ? stripTaskOutcomeMarker(this.partialLine) : this.partialLine;
      if (text) this.emit(text, out);
      else if (this.atStart && !this.droppedLeadingMarker && !hasMarker && this.leadingBlanks) out.push(this.leadingBlanks);
    } else if (this.atStart && !this.droppedLeadingMarker && this.leadingBlanks) {
      out.push(this.leadingBlanks);
    }
    this.reset();
    return out.join('');
  }

  private emit(text: string, out: string[]): void {
    if (!text) return;
    if (this.atStart) {
      if (!this.droppedLeadingMarker && this.leadingBlanks) {
        out.push(this.leadingBlanks);
      }
      this.leadingBlanks = '';
      this.atStart = false;
    }
    out.push(text);
  }

  private processCompleteLine(line: string, out: string[]): void {
    const alreadyEmittedPartOfLine = this.emittedPrefixOnCurrentLine;
    this.emittedPrefixOnCurrentLine = false;

    if (this.pendingFenceLines !== null) {
      if (isOutcomeFenceClose(line, this.fenceChar, this.fenceLen)) {
        const block = [...this.pendingFenceLines, line].join('\n');
        const hadMarker = this.pendingFenceHadMarker;
        this.pendingFenceLines = null;
        this.pendingFenceHadMarker = false;
        const text = hadMarker ? stripTaskOutcomeMarker(block) : block;
        if (text) {
          this.emit(`${text}\n`, out);
        } else if (this.atStart) {
          this.droppedLeadingMarker = true;
          this.leadingBlanks = '';
        }
        return;
      }
      if (line.includes(OUTCOME_MARKER)) {
        this.pendingFenceHadMarker = true;
        this.pendingFenceLines.push(line);
        return;
      }
      if (line.trim() === '') {
        this.pendingFenceLines.push(line);
        return;
      }
      const block = [...this.pendingFenceLines, line].join('\n');
      const hadMarker = this.pendingFenceHadMarker;
      this.pendingFenceLines = null;
      this.pendingFenceHadMarker = false;
      const text = hadMarker ? stripTaskOutcomeMarker(block) : block;
      if (text) this.emit(`${text}\n`, out);
      return;
    }

    if (!alreadyEmittedPartOfLine) {
      const opening = matchOutcomeFenceOpen(line);
      if (opening) {
        this.pendingFenceLines = [line];
        this.fenceChar = opening.char;
        this.fenceLen = opening.len;
        this.pendingFenceHadMarker = line.includes(OUTCOME_MARKER);
        return;
      }
    }

    if (line.includes(OUTCOME_MARKER)) {
      const stripped = stripTaskOutcomeMarker(line);
      if (stripped) {
        this.emit(`${stripped}\n`, out);
      } else if (alreadyEmittedPartOfLine) {
        this.emit('\n', out);
      } else if (this.atStart) {
        this.droppedLeadingMarker = true;
        this.leadingBlanks = '';
      }
      return;
    }

    if (this.atStart && !alreadyEmittedPartOfLine && line.trim() === '') {
      if (!this.droppedLeadingMarker) {
        this.leadingBlanks += `${line}\n`;
      }
      return;
    }

    this.emit(`${line}\n`, out);
  }

  private processIncompleteLine(out: string[]): void {
    if (!this.partialLine) return;

    if (this.pendingFenceLines !== null) {
      if (
        this.partialLine.trim() !== ''
        && !this.partialLine.includes(OUTCOME_MARKER)
        && markerPrefixTailLength(this.partialLine) === 0
        && !couldBeClosingFencePrefix(this.partialLine, this.fenceChar)
      ) {
        const block = [...this.pendingFenceLines, this.partialLine].join('\n');
        const hadMarker = this.pendingFenceHadMarker;
        this.pendingFenceLines = null;
        this.pendingFenceHadMarker = false;
        this.partialLine = '';
        this.emittedPrefixOnCurrentLine = true;
        const text = hadMarker ? stripTaskOutcomeMarker(block) : block;
        if (text) this.emit(text, out);
      }
      return;
    }

    if (this.partialLine.includes(OUTCOME_MARKER)) return;
    if (!this.emittedPrefixOnCurrentLine && couldStartFenceLine(this.partialLine)) return;

    const tail = markerPrefixTailLength(this.partialLine);
    const safe = tail > 0 ? this.partialLine.slice(0, this.partialLine.length - tail) : this.partialLine;
    if (!safe) return;
    if (!this.emittedPrefixOnCurrentLine && safe.trim() === '') return;

    this.emit(safe, out);
    this.emittedPrefixOnCurrentLine = true;
    this.partialLine = tail > 0 ? this.partialLine.slice(this.partialLine.length - tail) : '';
  }
}

interface StreamSlot {
  buffer: DeltaOutcomeBuffer;
  lastEvent: AgentEvent | null;
  lastEventEmitted: boolean;
}

function flushSlot(slot: StreamSlot): AgentEvent | null {
  const remaining = slot.buffer.flush();
  const base = slot.lastEvent;
  const alreadyEmitted = slot.lastEventEmitted;
  slot.lastEvent = null;
  slot.lastEventEmitted = false;
  if (!remaining || !base) return null;

  if (base.type === 'message_delta') {
    const { deltaSeq, ...rest } = base.data;
    const data = alreadyEmitted
      ? { ...rest, text: remaining }
      : { ...rest, ...(deltaSeq !== undefined ? { deltaSeq } : {}), text: remaining };
    return { ...base, data };
  }
  if (base.type === 'stream_chunk' || base.type === 'stream_reasoning') {
    return { ...base, data: { ...base.data, content: remaining } };
  }
  return null;
}

/** TaskManager.handleAgentEvent 的出口过滤：缓冲/剥除流式与整条消息中的结局标记。 */
export class BackgroundRunEventFilter {
  private streamsByKey = new Map<string, Map<string, StreamSlot>>();

  apply(eventKey: string, event: AgentEvent): AgentEvent[] {
    if (event.type === 'turn_start') {
      this.streamsByKey.delete(eventKey);
      return [event];
    }

    if (event.type === 'message_delta' && event.data.role === 'assistant') {
      const slotKey = `delta:${event.data.path}|${event.data.turnId ?? ''}|${event.data.messageId ?? ''}`;
      const slot = this.getOrCreateSlot(eventKey, slotKey);
      if (event.data.op === 'replace') {
        slot.buffer.reset();
        slot.lastEvent = null;
        slot.lastEventEmitted = false;
        const text = stripTaskOutcomeMarker(event.data.text);
        return text === event.data.text ? [event] : [{ ...event, data: { ...event.data, text } }];
      }
      const emitted = slot.buffer.push(event.data.text);
      slot.lastEvent = event;
      if (!emitted) {
        slot.lastEventEmitted = false;
        return [];
      }
      slot.lastEventEmitted = true;
      return emitted === event.data.text ? [event] : [{ ...event, data: { ...event.data, text: emitted } }];
    }

    if (event.type === 'stream_chunk' || event.type === 'stream_reasoning') {
      const slotKey = `${event.type}:${event.data.turnId ?? ''}`;
      const slot = this.getOrCreateSlot(eventKey, slotKey);
      const emitted = slot.buffer.push(event.data.content);
      slot.lastEvent = event;
      if (!emitted) {
        slot.lastEventEmitted = false;
        return [];
      }
      slot.lastEventEmitted = true;
      return emitted === event.data.content ? [event] : [{ ...event, data: { ...event.data, content: emitted } }];
    }

    if (event.type === 'message') {
      const flushed = this.flushKey(eventKey);
      const data = withoutTaskOutcomeMarker(event.data);
      const nextEvent: AgentEvent = data === event.data ? event : { ...event, data };
      return [...flushed, nextEvent];
    }

    if (event.type === 'message_snapshot') {
      const data = stripTaskOutcomeSnapshot(event.data);
      if (!data || data === event.data) return [event];
      return [{ ...event, data }];
    }

    if (
      event.type === 'turn_end'
      || event.type === 'agent_complete'
      || event.type === 'agent_cancelled'
      || event.type === 'error'
    ) {
      const flushed = this.flushKey(eventKey);
      return [...flushed, event];
    }

    return [event];
  }

  clear(eventKey: string): void {
    this.streamsByKey.delete(eventKey);
  }

  private getOrCreateSlot(eventKey: string, slotKey: string): StreamSlot {
    let slots = this.streamsByKey.get(eventKey);
    if (!slots) {
      slots = new Map();
      this.streamsByKey.set(eventKey, slots);
    }
    let slot = slots.get(slotKey);
    if (!slot) {
      slot = { buffer: new DeltaOutcomeBuffer(), lastEvent: null, lastEventEmitted: false };
      slots.set(slotKey, slot);
    }
    return slot;
  }

  private flushKey(eventKey: string): AgentEvent[] {
    const slots = this.streamsByKey.get(eventKey);
    this.streamsByKey.delete(eventKey);
    if (!slots) return [];
    const flushed: AgentEvent[] = [];
    for (const slot of slots.values()) {
      const event = flushSlot(slot);
      if (event) flushed.push(event);
    }
    return flushed;
  }
}
