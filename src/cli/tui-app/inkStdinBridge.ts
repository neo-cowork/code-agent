// ============================================================================
// Ink 8 输入桥。两处和 Ink 7 不兼容，都在进编辑器之前处理：
// 1. modifyOtherKeys 的 Shift+Enter（ESC [27;2;13~ 等）是完整 CSI，但
//    parseKeypress 给不出 key name，Ink 8 直接丢弃，useInput 收不到。
//    在 stdin.read 上改写成 Kitty CSI-u（ESC [13;2u），现有
//    key.return && key.shift 分支就会插入换行，且和同一 chunk 里的文字保序。
//    不改写 bracketed-paste 正文，避免把粘贴内容里的同形字节当成按键。
// 2. bracketed paste 走独立 paste 通道，不再把 ESC [200~ 标记交给 useInput。
//    不订阅 usePaste 时，长单行正文会变成普通输入，到不了 chip。
// ============================================================================

import { useEffect } from 'react';
import { usePaste, useStdin } from 'ink';

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
/** xterm modifyOtherKeys：Shift / Shift+Alt + CR/LF。Ink 8 会丢掉这些序列。 */
const DROPPED_SHIFT_ENTER = [
  '\x1b[27;2;13~',
  '\x1b[27;2;10~',
  '\x1b[27;4;13~',
  '\x1b[27;4;10~',
] as const;
/** Ink 8 能解析成 key.return && key.shift 的 CSI-u。 */
const KITTY_SHIFT_ENTER = '\x1b[13;2u';

function isStrictPrefix(rest: string, sequences: readonly string[]): boolean {
  return sequences.some((sequence) => sequence.startsWith(rest) && rest.length < sequence.length);
}

/** 跨 read() 调用保持 paste 内外状态和未写完的 CSI 前缀。 */
function createShiftEnterRewriter(): { push: (chunk: string) => string } {
  let held = '';
  let inPaste = false;
  return {
    push(chunk: string): string {
      const input = held + chunk;
      held = '';
      let output = '';
      let index = 0;
      while (index < input.length) {
        const rest = input.slice(index);
        if (inPaste) {
          if (rest.startsWith(PASTE_END)) {
            output += PASTE_END;
            index += PASTE_END.length;
            inPaste = false;
            continue;
          }
          if (isStrictPrefix(rest, [PASTE_END])) {
            held = rest;
            break;
          }
          output += rest[0];
          index += 1;
          continue;
        }
        if (rest.startsWith(PASTE_START)) {
          output += PASTE_START;
          index += PASTE_START.length;
          inPaste = true;
          continue;
        }
        const shiftEnter = DROPPED_SHIFT_ENTER.find((sequence) => rest.startsWith(sequence));
        if (shiftEnter) {
          output += KITTY_SHIFT_ENTER;
          index += shiftEnter.length;
          continue;
        }
        if (isStrictPrefix(rest, [PASTE_START, ...DROPPED_SHIFT_ENTER])) {
          held = rest;
          break;
        }
        output += rest[0];
        index += 1;
      }
      return output;
    },
  };
}

interface ReadableRead {
  read: (size?: number) => string | Buffer | null;
}

/** 包住 Ink 正在读的 stdin.read。卸载时还原，避免串到下一次 render。 */
function installDroppedShiftEnterRewrite(stdin: NodeJS.ReadableStream): () => void {
  // Node 的 read 重载不接受 null；这里只按运行时实际返回值收窄。
  const stream = stdin as unknown as ReadableRead;
  const originalRead = stream.read.bind(stream);
  const rewriter = createShiftEnterRewriter();
  stream.read = (size?: number) => {
    const chunk = originalRead(size);
    if (typeof chunk !== 'string' && !Buffer.isBuffer(chunk)) return chunk;
    const output = rewriter.push(typeof chunk === 'string' ? chunk : chunk.toString());
    return output ? output : null;
  };
  return () => {
    stream.read = originalRead;
  };
}

function normalizePastedText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * 订阅 Ink 8 的 paste 通道，并改写会被丢掉的 Shift+Enter。
 * onPaste 收到的已是去掉 bracket 标记、CRLF 归一后的正文。
 */
export function useInkPasteBridge(onPaste: (text: string) => void): void {
  const { stdin } = useStdin();
  useEffect(() => installDroppedShiftEnterRewrite(stdin), [stdin]);
  usePaste((text) => {
    const normalized = normalizePastedText(text);
    if (normalized) onPaste(normalized);
  });
}

export interface TypedChunkSink {
  insertChar: (ch: string) => void;
  insertNewline: () => void;
  backspace: () => void;
  applyPaste: (text: string) => void;
  submitReturn: () => void;
  clearWelcome: () => void;
}

/**
 * useInput 仍可能收到的文本块：漏网的 bracket 标记、含换行的合批、逐字符打字。
 * Ink 8 在有 usePaste 监听时不会把 bracketed paste 送进这里。
 */
export function dispatchTypedChunk(text: string, sink: TypedChunkSink): void {
  const insertTyped = (value: string) => {
    sink.clearWelcome();
    for (const ch of value) {
      if (ch === '\n') {
        sink.insertNewline();
        continue;
      }
      if (ch === '\x7f' || ch === '\b') {
        sink.backspace();
        continue;
      }
      if (ch < ' ') continue;
      sink.insertChar(ch);
    }
  };

  // bracket 标记可能和前一个合批按键粘在同 chunk 里，且旧路径会剥掉开头的 ESC。
  // 多字符 chunk 里的 \r 不再当提交（真实 Enter 是单字符，走 key.return）。
  // eslint-disable-next-line no-control-regex -- ANSI bracketed-paste 标记必须匹配 ESC
  const startMatch = /\x1b?\[200~/.exec(text);
  if (startMatch && startMatch.index <= 8) {
    if (startMatch.index > 0) insertTyped(text.slice(0, startMatch.index));
    // eslint-disable-next-line no-control-regex -- 结束标记含 ESC
    const body = text.slice(startMatch.index + startMatch[0].length).replace(/\x1b?\[201~$/, '');
    const normalized = normalizePastedText(body);
    if (normalized) sink.applyPaste(normalized);
    return;
  }
  if (text.length > 1 && /[\r\n]/.test(text) && !/[\x7f\b]/.test(text)) {
    // 含退格的 chunk 是打字合批不是粘贴。末尾恰好一个 \r：打字+Enter 合批，先插入再提交。
    const breaks = text.match(/[\r\n]/g) ?? [];
    if (breaks.length === 1 && text.endsWith('\r')) {
      insertTyped(text.slice(0, -1));
      sink.submitReturn();
      return;
    }
    const normalized = normalizePastedText(text);
    if (normalized) sink.applyPaste(normalized);
    return;
  }
  insertTyped(text);
}
