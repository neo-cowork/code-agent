// ============================================================================
// Ink 8 真实 useInput 路径：CSI-u Shift+Enter 必须在草稿里插入换行，不是提交。
// PassThrough 伪 TTY 驱动真 <App>；不走 editorState 的纯函数捷径。
// ============================================================================

import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render, type Instance } from 'ink';
import { afterEach, describe, expect, it } from 'vitest';
import type { CLIAgent } from '../../../../src/cli/adapter';
import { App, type InkChatOptions } from '../../../../src/cli/tui-app/App';

type TtyInput = PassThrough & {
  isTTY: boolean;
  setRawMode: (mode: boolean) => void;
  ref: () => void;
  unref: () => void;
};

/** readableHighWaterMark 0 和 tty.ReadStream 一致：缓冲里有字节就不再往下读，直到有一次 read 读空。 */
function createTtyInput(): TtyInput {
  const input = new PassThrough({ readableHighWaterMark: 0 }) as TtyInput;
  input.isTTY = true;
  input.setRawMode = () => {};
  input.ref = () => {};
  input.unref = () => {};
  return input;
}

function createOptions(): InkChatOptions {
  return {
    cwd: '/tmp',
    model: 'test-model',
    provider: 'test-provider',
    version: 'test',
    gitBranch: 'test-branch',
    onCommand: async () => ({}),
    onShellCommand: async () => ({ success: true }),
    slashItems: [],
    modelItems: [],
  };
}

function createAgent(): CLIAgent {
  return {
    setEventObserver: () => {},
    run: async () => ({ success: true }),
    cancel: () => {},
  } as unknown as CLIAgent;
}

/** run() 一直挂着，直到 cancel()：模拟模型还在回复的 turn。 */
function createPendingAgent(): { agent: CLIAgent; cancelCount: () => number } {
  let cancels = 0;
  let finish: (() => void) | undefined;
  const agent = {
    setEventObserver: () => {},
    run: () => new Promise((resolve) => {
      finish = () => resolve({ success: true });
    }),
    cancel: () => {
      cancels += 1;
      finish?.();
    },
  } as unknown as CLIAgent;
  return { agent, cancelCount: () => cancels };
}

async function waitForFrame(readOutput: () => string, predicate: (frame: string) => boolean): Promise<string> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const frame = stripVTControlCharacters(readOutput());
    if (predicate(frame)) return frame;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for Ink frame; last output:\n${stripVTControlCharacters(readOutput())}`);
}

let instance: Instance | null = null;

afterEach(() => {
  instance?.unmount();
  instance = null;
});

function renderApp(agent: CLIAgent = createAgent()): { stdin: TtyInput; readOutput: () => string } {
  const stdin = createTtyInput();
  const stdout = new PassThrough();
  let output = '';
  stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  instance = render(
    <App agent={agent} options={createOptions()} onExit={() => {}} />,
    { stdin, stdout, stderr: new PassThrough(), exitOnCtrlC: false, interactive: true, debug: true },
  );
  return { stdin, readOutput: () => output };
}

describe('Ink 8 useInput Shift+Enter', () => {
  it('CSI-u Shift+Enter 经真实 useInput 路径插入草稿换行', async () => {
    const { stdin, readOutput } = renderApp();

    stdin.write('one');
    await waitForFrame(readOutput, (frame) => frame.includes('❯ one'));
    stdin.write('\x1b[13;2u');
    stdin.write('two');

    const frame = await waitForFrame(
      readOutput,
      (text) => /❯ one\s+│\n│\s+two/.test(text),
    );
    expect(frame).toMatch(/❯ one\s+│\n│\s+two/);
  });

  it('modifyOtherKeys Shift+Enter（ESC [27;2;13~）经真实 stdin 插入草稿换行', async () => {
    const { stdin, readOutput } = renderApp();

    stdin.write('one');
    await waitForFrame(readOutput, (frame) => frame.includes('❯ one'));
    // 同一 chunk 里序列在「two」前面，换行必须插在中间而不是末尾。
    stdin.write('\x1b[27;2;13~two');

    const frame = await waitForFrame(
      readOutput,
      (text) => /❯ one\s+│\n│\s+two/.test(text),
    );
    expect(frame).toMatch(/❯ one\s+│\n│\s+two/);
    expect(frame).not.toContain('[27;2;13~');
  });

  it('分两次 read 到达的 modifyOtherKeys Shift+Enter 在等待窗口内补齐，仍插入换行', async () => {
    const { stdin, readOutput } = renderApp();

    stdin.write('one');
    await waitForFrame(readOutput, (frame) => frame.includes('❯ one'));
    // 前半段先被 Ink 读走，后半段在同一轮事件循环里到达（远早于放行超时）。
    stdin.write('\x1b[27;2');
    await new Promise((resolve) => setImmediate(resolve));
    stdin.write(';13~two');

    const frame = await waitForFrame(
      readOutput,
      (text) => /❯ one\s+│\n│\s+two/.test(text),
    );
    expect(frame).toMatch(/❯ one\s+│\n│\s+two/);
    expect(frame).not.toContain('[27;2');
  });

  it('bracketed paste 的长单行走 usePaste，折叠成 chip', async () => {
    const { stdin, readOutput } = renderApp();

    await waitForFrame(readOutput, (frame) => frame.includes('让 Neo 做点什么'));
    const payload = 'Z'.repeat(10 * 1024);
    stdin.write(`\x1b[200~${payload}\x1b[201~`);

    const frame = await waitForFrame(
      readOutput,
      (text) => text.includes('[Pasted: 1 lines]'),
    );
    expect(frame).toContain('[Pasted: 1 lines]');
    expect(frame).not.toContain(payload.slice(0, 80));
  });

  it('bracketed paste 的结束标记被拆开、某次 read 只读到它的前缀时，粘贴照常完成，后面的键照常到达', async () => {
    const { stdin, readOutput } = renderApp();

    await waitForFrame(readOutput, (frame) => frame.includes('让 Neo 做点什么'));
    stdin.write('\x1b[200~hello paste');
    await new Promise((resolve) => setTimeout(resolve, 50));
    // 这一次 read 整块都是结束标记的前缀，全部被扣住。
    stdin.write('\x1b[20');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write('1~');
    await waitForFrame(readOutput, (frame) => frame.includes('❯ hello paste'));
    stdin.write('x');

    const frame = await waitForFrame(readOutput, (text) => text.includes('❯ hello pastex'));
    expect(frame).toContain('❯ hello pastex');
  });
});

describe('Ink 8 单独按 Esc（终端只写一个 ESC 字节）', () => {
  it('运行中单独按 Esc：不等下一个键就取消当前 turn', async () => {
    const { agent, cancelCount } = createPendingAgent();
    const { stdin, readOutput } = renderApp(agent);

    stdin.write('hello');
    await waitForFrame(readOutput, (frame) => frame.includes('❯ hello'));
    stdin.write('\r');
    await waitForFrame(readOutput, (frame) => frame.includes('Thinking…'));
    stdin.write('\x1b');

    const frame = await waitForFrame(readOutput, (text) => text.includes('已取消当前 turn'));
    expect(frame).toContain('已取消当前 turn');
    expect(cancelCount()).toBe(1);
  });

  it('Esc 之后的下一个键按原义进草稿，不和 ESC 拼成 Meta+键', async () => {
    const { stdin, readOutput } = renderApp();

    await waitForFrame(readOutput, (frame) => frame.includes('让 Neo 做点什么'));
    stdin.write('\x1b');
    // 远大于分片等待窗口：Esc 早该作为单独的键交出去了。
    await new Promise((resolve) => setTimeout(resolve, 200));
    stdin.write('x');

    const frame = await waitForFrame(readOutput, (text) => text.includes('❯ x'));
    expect(frame).toContain('❯ x');
  });
});
