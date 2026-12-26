// @vitest-environment jsdom
// N-FIX-DENIED-STEP-GREEN-DOT-RECOVERED-LABEL：执行前被关卡拦下、从未跑过的步骤
//（success false + bounced，且 executed 不为 true）即使被投影层标成 recovered，
// 行上的点也必须是静音色，组头不得出现「已恢复 / Recovered」。
// 同一处重试成功的 Edit 仍保留绿点、脚注和徽标。
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const STORED_META = { skipped: true, bounced: true, code: 'TOOL_DISABLED_FOR_RUN' };
const STORED_USER_MESSAGE = 'The command did not run, and nothing was changed. I can inspect the affected items first or hand it to a background task, which will ask you before acting.';
const MUTED_DOT = 'text-[var(--cc-muted)]';
const SUCCESS_DOT = 'text-[var(--cc-success)]';

function node(id: string, over: Partial<NonNullable<TraceNode['toolCall']>>): TraceNode {
  return {
    id: `n-${id}`, type: 'tool_call', content: '', timestamp: 1,
    toolCall: { id, name: 'Read', args: { file_path: 'notes.txt' }, success: true, result: 'x', ...over },
  } as TraceNode;
}

function refused(id: string, name: 'ExcelAutomate' | 'Write'): TraceNode {
  const args = name === 'ExcelAutomate'
    ? { action: 'edit', file_path: 'quarterly-results.xlsx' }
    : { file_path: 'quarterly-results.xlsx', content: '104' };
  return node(id, {
    name,
    args,
    success: false,
    result: 'denied',
    userMessage: STORED_USER_MESSAGE,
    duration: 0,
    metadata: STORED_META,
    recovered: true,
  });
}

const recoveredEdit = (id: string): TraceNode => node(id, {
  name: 'Edit',
  args: { file_path: '/tmp/report.md', edits: [{ old_text: '旧', new_text: '新' }] },
  success: false,
  result: 'File must be read before editing',
  recovered: true,
});

const retriedEdit = (id: string): TraceNode => node(id, {
  name: 'Edit',
  args: { file_path: '/tmp/report.md', edits: [{ old_text: '旧', new_text: '新' }] },
  success: true,
  result: 'updated',
});

function headButton(): HTMLElement {
  return screen.getByTestId('tool-group-head-label').closest('button') as HTMLElement;
}

function rowDot(container: HTMLElement, toolName: string): HTMLElement {
  const row = container.querySelector(`[data-testid="tool-call-row-${toolName}"]`);
  const dot = row?.querySelector('span');
  if (!(dot instanceof HTMLElement)) throw new Error(`missing status dot for ${toolName}`);
  return dot;
}

describe.each(['zh', 'en'] as const)('ToolStepGroup · bounced never-run row (%s)', (lang) => {
  beforeEach(() => useAppStore.setState({ language: lang }));
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });
  const denied = { executionStarted: false, failureCode: 'permission-denied', denialSource: 'user' };
  const skipped = { skipped: true, blocked: true, deferred: true, code: 'BATCH_TERMINATED' };
  const badge = lang === 'zh' ? '已恢复' : 'Recovered';
  const footnote = lang === 'zh' ? '后续修改已成功' : 'A later edit succeeded';

  it.each(['ExcelAutomate', 'Write'] as const)('refused %s stays muted in collapsed and expanded states and is not counted recovered', (toolName) => {
    const collapsed = render(<ToolStepGroup nodes={[refused('a', toolName)]} sessionId="s1" />);
    expect(collapsed.container.querySelector(`[class*="${SUCCESS_DOT}"]`), 'collapsed success dot').toBeNull();
    expect(within(headButton()).queryByText(badge), 'collapsed recovered badge').toBeNull();
    cleanup();

    const expanded = render(
      <ToolStepGroup nodes={[refused('a', toolName)]} sessionId="s1" defaultExpanded />,
    );
    const dot = rowDot(expanded.container, toolName);
    expect(headButton().dataset.recoveredCount).toBe('0');
    expect(dot.className, 'expanded dot class').toContain(MUTED_DOT);
    expect(dot.className, 'expanded dot is not success').not.toContain(SUCCESS_DOT);
    expect(dot.textContent).toBe('●');
    expect(expanded.container.querySelector(`[class*="${SUCCESS_DOT}"]`), 'expanded success dot').toBeNull();
    expect(within(headButton()).queryByText(badge), 'expanded recovered badge').toBeNull();
    expect(expanded.container.querySelector('[data-testid="tool-call-recovered-note"]')).toBeNull();
  });

  it.each([
    ['denied Write', 'Write', denied],
    ['denied Edit before same-target success', 'Edit', denied],
    ['skipped Edit before same-target success', 'Edit', skipped],
  ] as const)('%s stays muted with zero recoveries and no hints', (_, name, metadata) => {
    const first = name === 'Write' ? refused('first', name) : recoveredEdit('first');
    const call = node('first', { ...first.toolCall, metadata, result: metadata === denied ? 'denied' : 'deferred', userMessage: undefined });
    const nodes = name === 'Edit' ? [call, retriedEdit('retry')] : [call];
    const { container } = render(<ToolStepGroup nodes={nodes} sessionId="s1" />);
    const head = headButton();
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector(`[class*="${SUCCESS_DOT}"]`)).toBeNull();
    if (name === 'Write') {
      expect(head.textContent).toContain(lang === 'zh' ? '未成功' : 'Could not write');
    }
    fireEvent.mouseEnter(head);
    expect(within(head).queryByText(badge)).toBeNull();
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    const dot = rowDot(container, name);
    expect(dot.className).toContain(MUTED_DOT);
    expect(dot.className).not.toContain(SUCCESS_DOT);
    expect(dot.textContent).toBe('●');
    fireEvent.mouseEnter(head);
    expect(head.dataset.recoveredCount).toBe('0');
    expect(screen.queryByText(badge)).toBeNull();
    expect(screen.queryByText(footnote)).toBeNull();
    fireEvent.click(dot);
    expect(screen.queryByText(footnote)).toBeNull();
    expect(screen.queryByTestId('tool-call-recovered-note')).toBeNull();
  });

  it('counts only one genuine recovery alongside denied Write and skipped Edit', () => {
    const nodes = [
      node('w', { ...refused('w', 'Write').toolCall, metadata: denied }),
      node('s', { ...recoveredEdit('s').toolCall, metadata: skipped }),
      recoveredEdit('e'), retriedEdit('ok'),
    ];
    render(<ToolStepGroup nodes={nodes} sessionId="s1" defaultExpanded />);
    fireEvent.mouseEnter(headButton());
    expect(headButton().dataset.recoveredCount).toBe('1');
    expect(within(headButton()).getByText(badge)).toBeTruthy();
    expect(screen.getAllByText(footnote)).toHaveLength(1);
  });

  it('keeps an executed call recovered after a read-loop seal', () => {
    const call = node('seal', { ...recoveredEdit('seal').toolCall, metadata: { skipped: true, executed: true } });
    const { container } = render(<ToolStepGroup nodes={[call, retriedEdit('ok')]} sessionId="s1" defaultExpanded />);
    expect(rowDot(container, 'Edit').className).toContain(SUCCESS_DOT);
    expect(headButton().dataset.recoveredCount).toBe('1');
    expect(screen.getByText(footnote)).toBeTruthy();
  });

  it('an Edit that failed and was retried at the same place keeps the green dot, footnote, and badge', () => {
    const view = render(
      <ToolStepGroup nodes={[recoveredEdit('e'), retriedEdit('ok')]} sessionId="s1" defaultExpanded />,
    );
    const note = view.container.querySelector('[data-testid="tool-call-recovered-note"]');
    expect(note?.textContent).toBe(footnote);
    const editDot = note?.parentElement?.querySelector(`[data-testid="tool-call-row-Edit"] span`);
    expect(editDot instanceof HTMLElement ? editDot.className : '', 'retried edit dot class').toContain(SUCCESS_DOT);
    expect(editDot instanceof HTMLElement ? editDot.className : '').not.toContain(MUTED_DOT);
    expect(within(headButton()).getByText(badge)).toBeTruthy();
  });

  it('a refused row plus one recovered Edit shows a single badge from the Edit', () => {
    const view = render(
      <ToolStepGroup nodes={[refused('a', 'ExcelAutomate'), recoveredEdit('e')]} sessionId="s1" defaultExpanded />,
    );
    expect(headButton().dataset.recoveredCount).toBe('1');
    const badges = within(headButton()).getAllByText(badge);
    expect(badges, 'recoveredCount badge count').toHaveLength(1);
    const refusedDot = rowDot(view.container, 'ExcelAutomate');
    expect(refusedDot.className).toContain(MUTED_DOT);
    expect(refusedDot.className).not.toContain(SUCCESS_DOT);
    const note = view.container.querySelector('[data-testid="tool-call-recovered-note"]');
    expect(note?.textContent).toBe(footnote);
    const editDot = note?.parentElement?.querySelector('[data-testid="tool-call-row-Edit"] span');
    expect(editDot instanceof HTMLElement ? editDot.className : '', 'edit dot class').toContain(SUCCESS_DOT);
    expect(view.container.querySelectorAll('[data-testid="tool-call-recovered-note"]')).toHaveLength(1);
  });
});
