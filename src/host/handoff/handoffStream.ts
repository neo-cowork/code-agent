const HANDOFF_OPEN_TAGS = ['<handoff-proposal>', '<handoff_proposal>'];

function findOpenTagIndex(text: string, openTags: readonly string[]): number {
  const lower = text.toLowerCase();
  let firstIndex = -1;

  for (const tag of openTags) {
    const index = lower.indexOf(tag.toLowerCase());
    if (index >= 0 && (firstIndex < 0 || index < firstIndex)) {
      firstIndex = index;
    }
  }

  return firstIndex;
}

function getOpenTagPrefixSuffixLength(text: string, openTags: readonly string[]): number {
  const lower = text.toLowerCase();
  let best = 0;

  for (const tag of openTags) {
    const lowerTag = tag.toLowerCase();
    const maxLength = Math.min(lower.length, lowerTag.length - 1);
    for (let length = maxLength; length > best; length--) {
      if (lower.endsWith(lowerTag.slice(0, length))) {
        best = length;
        break;
      }
    }
  }

  return best;
}

/** Holds back a block that belongs to the host, from its opening tag to the end of the reply. */
export function createHandoffTailStreamFilter(
  emit: (text: string) => void,
  openTags: readonly string[] = HANDOFF_OPEN_TAGS,
): {
  push: (text: string | undefined) => void;
  flush: () => void;
  /** The stream broke off. Returns the text held back so far. If there was any, the rest is held back too. */
  breakOff: () => string;
} {
  let pending = '';
  let withheld = '';
  let suppressing = false;

  return {
    push: (text) => {
      if (!text) return;
      if (suppressing) {
        withheld += text;
        return;
      }
      pending += text;

      const openTagIndex = findOpenTagIndex(pending, openTags);
      if (openTagIndex >= 0) {
        const visibleText = pending.slice(0, openTagIndex);
        withheld = pending.slice(openTagIndex);
        pending = '';
        suppressing = true;
        emit(visibleText);
        return;
      }

      const keepLength = getOpenTagPrefixSuffixLength(pending, openTags);
      const visibleLength = pending.length - keepLength;
      if (visibleLength <= 0) return;

      const visibleText = pending.slice(0, visibleLength);
      pending = keepLength > 0 ? pending.slice(-keepLength) : '';
      emit(visibleText);
    },

    flush: () => {
      if (suppressing || !pending) return;
      emit(pending);
      pending = '';
    },

    breakOff: () => {
      const held = withheld + pending;
      withheld = '';
      pending = '';
      if (held) suppressing = true;
      return held;
    },
  };
}
