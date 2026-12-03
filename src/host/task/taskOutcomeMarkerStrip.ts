// ============================================================================
// taskOutcomeMarkerStrip - 无运行时依赖的 __NEO_TASK_OUTCOME__ 剥除原语
// 放在叶子模块供 streamSnapshot / backgroundRunOutcome / backgroundRunEventFilter 共享，
// 避免把 taskDeliveryVerdict / toolResolver / services/core 引入轻量级运行态恢复链。
// ============================================================================

export const TASK_OUTCOME_MARKER = '__NEO_TASK_OUTCOME__';

export function matchOutcomeFenceOpen(line: string): { char: '`' | '~'; len: number } | null {
  const backtick = /^\s*(`{3,})[^`]*$/.exec(line);
  if (backtick) return { char: '`', len: backtick[1].length };
  const tilde = /^\s*(~{3,}).*$/.exec(line);
  if (tilde) return { char: '~', len: tilde[1].length };
  return null;
}

export function isOutcomeFenceClose(line: string, char: '`' | '~', len: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < len) return false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== char) return false;
  }
  return true;
}

export function markerPrefixTailLength(text: string): number {
  const maxLen = Math.min(text.length, TASK_OUTCOME_MARKER.length - 1);
  for (let len = maxLen; len >= 1; len--) {
    if (TASK_OUTCOME_MARKER.startsWith(text.slice(text.length - len))) {
      return len;
    }
  }
  return 0;
}

export function dropOutcomeMarkerLines(source: string): string {
  const lines = source.split('\n');
  const kept: string[] = [];
  let fence: { openLine: string; char: '`' | '~'; len: number; inner: string[]; hadMarker: boolean } | null = null;

  const flushFence = (closeLine?: string): void => {
    if (!fence) return;
    const isEmpty = fence.inner.every((l) => l.trim() === '');
    if (!(fence.hadMarker && isEmpty)) {
      const openLine = fence.openLine.includes(TASK_OUTCOME_MARKER)
        ? fence.char.repeat(fence.len)
        : fence.openLine;
      kept.push(openLine, ...fence.inner);
      if (closeLine !== undefined) kept.push(closeLine);
    }
    fence = null;
  };

  for (const line of lines) {
    if (fence) {
      if (isOutcomeFenceClose(line, fence.char, fence.len)) {
        flushFence(line);
        continue;
      }
      if (line.includes(TASK_OUTCOME_MARKER)) {
        fence.hadMarker = true;
        continue;
      }
      fence.inner.push(line);
      continue;
    }

    const opening = matchOutcomeFenceOpen(line);
    if (opening) {
      fence = { openLine: line, char: opening.char, len: opening.len, inner: [], hadMarker: line.includes(TASK_OUTCOME_MARKER) };
      continue;
    }

    if (line.includes(TASK_OUTCOME_MARKER)) continue;
    kept.push(line);
  }
  flushFence();
  return kept.join('\n');
}

/** 剥掉进行中流式快照里的完整结局标记行及尾部未完的标记前缀，避免重水合/切会话时露出半截标记。 */
export function stripStreamingTaskOutcomeMarker(text: string, isFinal = false): string {
  const stripped = text.includes(TASK_OUTCOME_MARKER) ? dropOutcomeMarkerLines(text).trim() : text;
  if (isFinal) return stripped;
  const tail = markerPrefixTailLength(stripped);
  if (tail === 0) return stripped;
  const withoutTail = stripped.slice(0, stripped.length - tail);
  const nonBlank = withoutTail.split('\n').filter((l) => l.trim() !== '');
  if (nonBlank.length === 0) return '';
  if (nonBlank.length === 1 && matchOutcomeFenceOpen(nonBlank[0])) return '';
  return withoutTail;
}
