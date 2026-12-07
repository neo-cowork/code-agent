// ============================================================================
// Ink 8 输入桥。两处和 Ink 7 不兼容，都在进编辑器之前处理：
// 1. modifyOtherKeys 的 Shift+Enter（ESC [27;2;13~ 等）是完整 CSI，但
//    parseKeypress 给不出 key name，Ink 8 直接丢弃，useInput 收不到。
//    在 stdin.read 上改写成 Kitty CSI-u（ESC [13;2u），现有
//    key.return && key.shift 分支就会插入换行，且和同一 chunk 里的文字保序。
//    不改写 bracketed-paste 正文，避免把粘贴内容里的同形字节当成按键。
//    分片到达的前缀先扣住等补齐，超时原样放行（单独按 Esc 只有一个 ESC 字节）。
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
/**
 * 扣住的前缀最多等这么久，没补齐就原样交给 Ink。和 Ink 8 自己等分片转义序列的
 * 20ms 一致（components/App.js pendingInputFlushDelayMilliseconds）；之后 Ink 再按
 * 它的规则把单独的 ESC 识别成 Esc 键。不放行的话 Esc 永远不生效，还会和下一个键
 * 拼成 Meta+键。
 */
const HELD_PREFIX_RELEASE_MS = 20;

function isStrictPrefix(rest: string, sequences: readonly string[]): boolean {
  return sequences.some((sequence) => sequence.startsWith(rest) && rest.length < sequence.length);
}

interface ShiftEnterRewriter {
  push: (chunk: string) => string;
  /** paste 外正扣着没补齐的前缀（需要定时放行）。paste 内 Ink 自己也一直等结束标记，不放行。 */
  holdsOutsidePaste: () => boolean;
  /** 交出 paste 外扣着的前缀，原样不改写。 */
  releaseHeld: () => string;
}

/** 跨 read() 调用保持 paste 内外状态和未写完的 CSI 前缀。 */
function createShiftEnterRewriter(): ShiftEnterRewriter {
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
    holdsOutsidePaste: () => held !== '' && !inPaste,
    releaseHeld(): string {
      if (inPaste) return '';
      const output = held;
      held = '';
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
  let released = '';
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  const releaseAfterTimeout = () => {
    releaseTimer = undefined;
    released += rewriter.releaseHeld();
    // Ink 只在 'readable' 时 read()；没有新字节到达，就自己通知一次让它取走。
    if (released) stdin.emit('readable');
  };
  stream.read = (size?: number) => {
    // read(0) 是 Node 内部的补货/通知调用，不取数据，原样转发。
    if (size === 0) return originalRead(0);
    // 已放行的前缀排在新字节前面，保持按键顺序。
    let output = released;
    released = '';
    // 整块都被扣住时接着读，直到底层返回 null：TTY 的 highWaterMark 是 0，
    // 只有读空的那次 read 才让它恢复从终端读；提前返回 null 会让之后的按键全收不到。
    for (let chunk = originalRead(size); typeof chunk === 'string' || Buffer.isBuffer(chunk); chunk = originalRead(size)) {
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
      output += rewriter.push(typeof chunk === 'string' ? chunk : chunk.toString());
      if (output) break;
    }
    if (releaseTimer === undefined && rewriter.holdsOutsidePaste()) {
      releaseTimer = setTimeout(releaseAfterTimeout, HELD_PREFIX_RELEASE_MS);
    }
    return output ? output : null;
  };
  return () => {
    clearTimeout(releaseTimer);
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
