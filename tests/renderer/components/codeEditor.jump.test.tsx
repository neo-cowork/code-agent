// @vitest-environment jsdom
import React, { StrictMode } from 'react';
import { EditorView } from '@codemirror/view';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import CodeEditor from '../../../src/renderer/components/CodeEditor';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const source = (name: string, lines = 120) => Array.from({ length: lines }, (_, index) => `// ${name} ${index + 1}`).join('\n');
const editor = (value: string, tab: { jumpToLine?: number; jumpNonce?: number } = {}) => (
  <CodeEditor value={value} onChange={() => {}} onSave={() => {}} language="typescript" jumpToLine={tab.jumpToLine} jumpNonce={tab.jumpNonce} />
);
const view = () => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
const cursorLine = () => view().state.doc.lineAt(view().state.selection.main.head).number;
const moveTo = (line: number) => view().dispatch({ selection: { anchor: view().state.doc.line(line).from } });
/** Asks for a jump the way Live Preview does and returns the tab it lands on. */
const request = (path: string, line: number) => {
  useAppStore.getState().jumpToFileLine(path, line);
  return useAppStore.getState().previewTabs.find((tab) => tab.path === path)!;
};

describe('source jumps in the code editor', () => {
  beforeEach(() => useAppStore.setState({ previewTabs: [], activePreviewTabId: null, workbenchTabs: [] }));
  afterEach(cleanup);

  it('lands on the requested line when the editor mounts with the request', () => {
    render(editor(source('hero'), request('/demo/Hero.tsx', 42)));
    expect(cursorLine()).toBe(42);
    expect(document.activeElement).toBe(view().contentDOM);
  });

  it('survives the editor being built twice in strict mode', () => {
    render(<StrictMode>{editor(source('hero'), request('/demo/Hero.tsx', 42))}</StrictMode>);
    expect(cursorLine()).toBe(42);
  });

  it('repeats a request for the same line after the cursor moved', () => {
    const { rerender } = render(editor(source('hero'), request('/demo/Hero.tsx', 42)));
    moveTo(7);
    rerender(editor(source('hero'), request('/demo/Hero.tsx', 42)));
    expect(cursorLine()).toBe(42);
  });

  it('applies each request once, whichever tab or editor shows it later', () => {
    const hero = request('/demo/Hero.tsx', 42);
    const { rerender, unmount } = render(editor(source('hero'), hero));
    const menu = request('/demo/Menu.tsx', 9);
    rerender(editor(source('menu'), menu));
    expect(cursorLine()).toBe(9);

    // Same editor, back on the first tab.
    moveTo(3);
    rerender(editor(source('hero'), hero));
    expect(cursorLine()).not.toBe(42);

    // A new editor for the first tab.
    unmount();
    render(editor(source('hero'), hero));
    expect(cursorLine()).toBe(1);
  });

  it('drops a request that a newer one overtook before its editor existed', () => {
    const hero = request('/demo/Hero.tsx', 42);
    const menu = request('/demo/Menu.tsx', 9);
    const { unmount } = render(editor(source('menu'), menu));
    expect(cursorLine()).toBe(9);
    unmount();
    render(editor(source('hero'), hero));
    expect(cursorLine()).toBe(1);
  });

  it('stays put when the file has no such line', () => {
    render(editor(source('hero', 10), request('/demo/Hero.tsx', 42)));
    expect(cursorLine()).toBe(1);
  });
});
