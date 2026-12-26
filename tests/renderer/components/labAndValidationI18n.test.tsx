// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/utils/inAppValidationExecutor', () => ({
  runInAppInteractions: vi.fn(async () => []),
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  ipcService: { invoke: vi.fn(async () => undefined), on: vi.fn(() => () => {}) },
  default: { invoke: vi.fn(async () => undefined), on: vi.fn(() => () => {}) },
}));

import { TokenizerStage } from '../../../src/renderer/components/features/lab/gpt1/stages/TokenizerStage';
import { InferenceTest } from '../../../src/renderer/components/features/lab/gpt1/stages/InferenceTest';
import { DataPreparation as NanoDataPrep } from '../../../src/renderer/components/features/lab/nanogpt/stages/DataPreparation';
import { Tokenizer as NanoTokenizer } from '../../../src/renderer/components/features/lab/nanogpt/stages/Tokenizer';
import { Inference as NanoInference } from '../../../src/renderer/components/features/lab/nanogpt/stages/Inference';
import { InAppValidationWorkspace } from '../../../src/renderer/components/features/inAppValidation/InAppValidationWorkspace';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { labSamplesEn } from '../../../src/renderer/i18n/labSamples';

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

function assertNoCjk(el: HTMLElement): void {
  expect(CJK_RE.test(el.textContent ?? ''), `Unexpected CJK in text: ${el.textContent}`).toBe(false);
  for (const attr of ['title', 'aria-label', 'placeholder'] as const) {
    for (const node of el.querySelectorAll(`[${attr}]`)) {
      const val = node.getAttribute(attr) ?? '';
      expect(CJK_RE.test(val), `Unexpected CJK in ${attr}: ${val}`).toBe(false);
    }
  }
}

describe('English lab components and reactive untouched inputs', () => {
  beforeEach(() => {
    useAppStore.setState({ language: 'en', pendingInAppValidationRequest: null });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAppStore.setState({ language: 'zh', pendingInAppValidationRequest: null });
  });

  it('GPT-1 TokenizerStage splits English default into whole words, follows language switch when untouched, keeps user edits', () => {
    const { container } = render(<TokenizerStage onComplete={() => {}} onBack={() => {}} />);
    assertNoCjk(container);

    const input = screen.getByPlaceholderText('Enter any text…') as HTMLInputElement;
    expect(input.value).toBe('Hello, how is the weather today?');
    const pillTokens = Array.from(container.querySelectorAll('span.text-sm.text-zinc-200.font-medium')).map(
      (el) => el.textContent,
    );
    const pillIds = Array.from(container.querySelectorAll('span.text-xs.text-badge-info.font-mono')).map((el) =>
      Number(el.textContent),
    );
    expect(pillTokens).toEqual([
      'Hello', ',', '␣', 'how', '␣', 'is', '␣', 'the', '␣', 'weather', '␣', 'today', '?',
    ]);
    expect(pillIds).toEqual([42, 5, 0, 156, 0, 34, 0, 8, 0, 123, 0, 67, 6]);
    // Computed token count matches 13 (no unknown splits)
    expect(container.querySelector('div.text-xl.font-bold.text-badge-info')?.textContent).toBe('13');

    // Untouched default follows language switch
    act(() => useAppStore.getState().setLanguage('zh'));
    expect(input.value).toBe('你好，今天天气怎么样？');

    // User-typed text stays across language switch
    fireEvent.change(input, { target: { value: 'custom sentence' } });
    act(() => useAppStore.getState().setLanguage('en'));
    expect(input.value).toBe('custom sentence');

    // Inherited Object.prototype property names like __proto__ must not crash React rendering
    fireEvent.change(input, { target: { value: '__proto__ Hello' } });
    const protoIds = Array.from(container.querySelectorAll('span.text-xs.text-badge-info.font-mono')).map((el) =>
      el.textContent,
    );
    expect(protoIds.every((id) => /^\d+$/.test(id ?? ''))).toBe(true);
    expect(protoIds[protoIds.length - 1]).toBe('42');
  });

  it('GPT-1 InferenceTest English suggestion buttons all return specific answers instead of fallback', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const initial = render(<InferenceTest onBack={() => {}} />);
    assertNoCjk(initial.container);
    initial.unmount();

    const { suggestions, defaults } = labSamplesEn.labSamples.gpt1.inference;
    for (const suggestion of suggestions) {
      const { container: c, unmount } = render(<InferenceTest onBack={() => {}} />);
      fireEvent.click(screen.getByRole('button', { name: suggestion }));
      const textbox = c.querySelector('input[type="text"]') as HTMLInputElement;
      expect(textbox.value).toBe(suggestion);
      fireEvent.keyDown(textbox, { key: 'Enter' });
      await waitFor(
        () => {
          const replies = c.querySelectorAll('p.text-sm');
          expect(replies.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 2500 },
      );
      const replyTexts = Array.from(c.querySelectorAll('p.text-sm')).map((el) => el.textContent ?? '');
      const assistantReply = replyTexts[replyTexts.length - 1];
      expect(defaults).not.toContain(assistantReply);
      expect(CJK_RE.test(assistantReply)).toBe(false);
      unmount();
    }
    vi.restoreAllMocks();
  });

  it('nanoGPT DataPreparation, Tokenizer, and Inference render English samples with zero CJK and reactive untouched inputs', () => {
    const rData = render(<NanoDataPrep onComplete={() => {}} />);
    assertNoCjk(rData.container);
    expect(rData.container.textContent).toContain('First Citizen:');
    expect(rData.container.textContent).toContain('#18');
    expect(rData.container.textContent).toContain('#47');
    rData.unmount();

    const rTok = render(<NanoTokenizer onComplete={() => {}} onBack={() => {}} />);
    assertNoCjk(rTok.container);
    const tokInput = rTok.container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(tokInput.value).toBe('Learning!');
    act(() => useAppStore.getState().setLanguage('zh'));
    expect(tokInput.value).toBe('今天天气真好！');
    fireEvent.change(tokInput, { target: { value: 'edited tok' } });
    act(() => useAppStore.getState().setLanguage('en'));
    expect(tokInput.value).toBe('edited tok');
    rTok.unmount();

    const rInf = render(<NanoInference onBack={() => {}} />);
    assertNoCjk(rInf.container);
    const infInput = rInf.container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(infInput.value).toBe('She was a');
    act(() => useAppStore.getState().setLanguage('zh'));
    expect(infInput.value).toBe('她是一个');
    fireEvent.change(infInput, { target: { value: 'Custom prompt $&' } });
    act(() => useAppStore.getState().setLanguage('en'));
    expect(infInput.value).toBe('Custom prompt $&');
    // Prompt containing $& replacement sequence must be rendered literally, not expanded to {prompt}
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: /Start writing/ }));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(rInf.container.textContent).toContain('Custom prompt $&');
    expect(rInf.container.textContent).not.toContain('{prompt}');
    vi.useRealTimers();
    rInf.unmount();
  });

  it('InAppValidationWorkspace loads current language demo and never overwrites user edits on language switch', () => {
    const { container } = render(<InAppValidationWorkspace />);
    assertNoCjk(container);

    const htmlArea = container.querySelectorAll('textarea')[0] as HTMLTextAreaElement;
    const stepsArea = screen.getByTestId('steps-editor-textarea') as HTMLTextAreaElement;
    expect(htmlArea.value).toContain('Now visible');
    expect(stepsArea.value).toContain('Hello, Test User!');

    // User edits content
    fireEvent.change(htmlArea, { target: { value: '<html>my custom page</html>' } });
    // Language switch must NOT overwrite edited content
    act(() => useAppStore.getState().setLanguage('zh'));
    expect(htmlArea.value).toBe('<html>my custom page</html>');

    // Explicit "Load demo" loads current language (zh)
    fireEvent.click(screen.getByRole('button', { name: '载入 Demo' }));
    expect(htmlArea.value).toContain('已切换为可见');
    expect(stepsArea.value).toContain('你好, 测试用户!');

    // Explicit "Load demo" in en loads en demo
    act(() => useAppStore.getState().setLanguage('en'));
    fireEvent.click(screen.getByRole('button', { name: 'Load demo' }));
    expect(htmlArea.value).toContain('Now visible');
    expect(stepsArea.value).toContain('Hello, Test User!');
  });
});
