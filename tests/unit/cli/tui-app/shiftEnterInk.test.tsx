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

function createTtyInput(): TtyInput {
  const input = new PassThrough() as TtyInput;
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

async function waitForFrame(readOutput: () => string, predicate: (frame: string) => boolean): Promise<string> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const frame = stripVTControlCharacters(readOutput());
    if (predicate(frame)) return frame;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for Ink frame; last output:\n${stripVTControlCharacters(readOutput())}`);
}

describe('Ink 8 useInput Shift+Enter', () => {
  let instance: Instance | null = null;

  afterEach(() => {
    instance?.unmount();
    instance = null;
  });

  it('CSI-u Shift+Enter 经真实 useInput 路径插入草稿换行', async () => {
    const stdin = createTtyInput();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let output = '';
    stdout.on('data', (chunk) => {
      output += chunk.toString();
    });

    instance = render(
      <App agent={createAgent()} options={createOptions()} onExit={() => {}} />,
      {
        stdin,
        stdout,
        stderr,
        exitOnCtrlC: false,
        interactive: true,
        debug: true,
      },
    );

    stdin.write('one');
    await waitForFrame(() => output, (frame) => frame.includes('❯ one'));
    stdin.write('\x1b[13;2u');
    stdin.write('two');

    const frame = await waitForFrame(
      () => output,
      (text) => /❯ one\s+│\n│\s+two/.test(text),
    );
    expect(frame).toMatch(/❯ one\s+│\n│\s+two/);
  });

  it('modifyOtherKeys Shift+Enter（ESC [27;2;13~）经真实 stdin 插入草稿换行', async () => {
    const stdin = createTtyInput();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let output = '';
    stdout.on('data', (chunk) => {
      output += chunk.toString();
    });

    instance = render(
      <App agent={createAgent()} options={createOptions()} onExit={() => {}} />,
      {
        stdin,
        stdout,
        stderr,
        exitOnCtrlC: false,
        interactive: true,
        debug: true,
      },
    );

    stdin.write('one');
    await waitForFrame(() => output, (frame) => frame.includes('❯ one'));
    // 同一 chunk 里序列在「two」前面，换行必须插在中间而不是末尾。
    stdin.write('\x1b[27;2;13~two');

    const frame = await waitForFrame(
      () => output,
      (text) => /❯ one\s+│\n│\s+two/.test(text),
    );
    expect(frame).toMatch(/❯ one\s+│\n│\s+two/);
    expect(frame).not.toContain('[27;2;13~');
  });

  it('bracketed paste 的长单行走 usePaste，折叠成 chip', async () => {
    const stdin = createTtyInput();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let output = '';
    stdout.on('data', (chunk) => {
      output += chunk.toString();
    });

    instance = render(
      <App agent={createAgent()} options={createOptions()} onExit={() => {}} />,
      {
        stdin,
        stdout,
        stderr,
        exitOnCtrlC: false,
        interactive: true,
        debug: true,
      },
    );

    await waitForFrame(() => output, (frame) => frame.includes('让 Neo 做点什么'));
    const payload = 'Z'.repeat(10 * 1024);
    stdin.write(`\x1b[200~${payload}\x1b[201~`);

    const frame = await waitForFrame(
      () => output,
      (text) => text.includes('[Pasted: 1 lines]'),
    );
    expect(frame).toContain('[Pasted: 1 lines]');
    expect(frame).not.toContain(payload.slice(0, 80));
  });
});
