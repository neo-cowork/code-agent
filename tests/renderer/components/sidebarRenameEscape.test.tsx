// @vitest-environment jsdom
import React, { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DecisionCard, DecisionCollapsedBar } from '../../../src/renderer/components/DecisionCard';
import { UserQuestionCard } from '../../../src/renderer/components/UserQuestionCard';
import { SidebarSessionItem } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { useSidebarRowActions } from '../../../src/renderer/components/features/sidebar/useSidebarRowActions';
import { zh } from '../../../src/renderer/i18n/zh';

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: zh, language: 'zh' }),
}));

afterEach(cleanup);

const request = {
  id: 'paper', sessionId: 'A', timestamp: 1,
  questions: [{
    question: 'Choose paper', header: 'Paper',
    options: [{ label: 'White', description: '' }, { label: 'Blue', description: '' }],
  }],
};

function SidebarRow({ renameSession }: { renameSession: (id: string, title: string) => void }) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const actions = useSidebarRowActions({
    renamingId, setRenamingId, renameValue, setRenameValue, renameInputRef, renameSession,
    t: zh, showToast: vi.fn(), canOpenSessionReplay: false,
    setReplayDialog: vi.fn(), setVoiceAuditDialog: vi.fn(), setContextMenu: vi.fn(),
  });
  return (
    <SidebarSessionItem
      {...actions}
      session={{
        id: 'B', title: 'Weekend', createdAt: 1, updatedAt: 1, messageCount: 2, turnCount: 1,
        modelConfig: { provider: 'openai', model: 'test' },
      }}
      currentSessionId="A"
      renamingId={renamingId}
      renameValue={renameValue}
      setRenameValue={setRenameValue}
      renameInputRef={renameInputRef}
      unreadSessionIds={new Set()}
      selectedSessionIds={new Set()}
      pinnedSessionIds={new Set()}
      automationSummariesBySessionId={{}}
      sessionRuntimes={new Map()}
      backgroundSessionMap={new Map()}
      sessionStates={{}}
      hasNeedsInputForSession={() => false}
      searchQuery=""
      messageSearchHitsBySessionId={{}}
      replayEvidenceBySessionId={new Map()}
      reviewItemsBySessionId={{}}
      trajectoryQualityBySessionId={{}}
      multiSelectMode={false}
      hoveredSession={null}
      setHoveredSession={vi.fn()}
      handleSelectSession={vi.fn()}
      handleSelectMessageSearchHit={vi.fn()}
      handleArchiveSession={vi.fn()}
    />
  );
}

function Approval() {
  const [collapsed, setCollapsed] = useState(false);
  return collapsed
    ? <DecisionCollapsedBar label="Pending" expandLabel="Expand" count={1} onExpand={() => setCollapsed(false)} />
    : <DecisionCard icon={null} title="Approval" question="Proceed?" confirmLabel="Confirm"
        options={[{ id: 'yes', label: 'Yes' }]} selectedId={null} onSelect={vi.fn()}
        onConfirm={vi.fn()} onCollapse={() => setCollapsed(true)} />;
}

function edit(card?: React.ReactNode) {
  const renameSession = vi.fn();
  render(<><SidebarRow renameSession={renameSession} />{card}</>);
  fireEvent.doubleClick(screen.getByText('Weekend'));
  const input = screen.getByDisplayValue('Weekend');
  input.focus();
  fireEvent.change(input, { target: { value: 'Trip' } });
  expect(screen.getByDisplayValue('Trip')).toBe(input);
  return { input, renameSession };
}

it.each([
  ['question expanded', <UserQuestionCard request={request} />, 'user-question-card', 'user-question-collapsed'],
  ['question collapsed', <UserQuestionCard request={request} />, 'user-question-collapsed', 'user-question-card'],
  ['approval expanded', <Approval />, 'decision-card', 'decision-collapsed-bar'],
  ['approval collapsed', <Approval />, 'decision-collapsed-bar', 'decision-card'],
] as const)('rename Escape cancels before blur with %s', (name, card, visible, absent) => {
  const { input, renameSession } = edit(card);
  if (name.endsWith('collapsed')) fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByTestId(visible)).toBeTruthy();
  fireEvent.keyDown(input, { key: 'Escape' });
  const exited = !input.isConnected;
  fireEvent.blur(input);
  expect.soft(exited).toBe(true);
  expect(screen.getByText('Weekend')).toBeTruthy();
  expect.soft(renameSession).not.toHaveBeenCalled();
  expect(screen.getByTestId(visible)).toBeTruthy();
  expect(screen.queryByTestId(absent)).toBeNull();
});

it.each(['Escape', 'Enter', 'blur'])('rename without card: %s', action => {
  const { input, renameSession } = edit();
  if (action !== 'blur') fireEvent.keyDown(input, { key: action });
  fireEvent.blur(input);
  expect(input.isConnected).toBe(false);
  if (action === 'Escape') expect(renameSession).not.toHaveBeenCalled();
  else expect(renameSession).toHaveBeenCalledExactlyOnceWith('B', 'Trip');
});

it.each(['window', 'other', 'composer'])('question swallows Escape from %s', source => {
  render(<><UserQuestionCard request={request} /><div contentEditable data-testid="composer" /></>);
  if (source === 'other') fireEvent.click(screen.getByTestId('user-question-other-row'));
  const target = source === 'window' ? window : source === 'other'
    ? screen.getByPlaceholderText(zh.userQuestion.otherPlaceholder)
    : screen.getByTestId('composer');
  // jsdom does not derive isContentEditable from the attribute.
  if (source === 'composer') Object.defineProperty(target, 'isContentEditable', { value: true });
  expect(fireEvent.keyDown(target, { key: 'Escape' })).toBe(false);
  expect(screen.getByTestId('user-question-collapsed')).toBeTruthy();
});
