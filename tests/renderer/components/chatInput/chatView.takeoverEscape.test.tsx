// @vitest-environment jsdom
import { registerOfflineSendHarness, seedExistingSession } from './offlineSendHarness';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatView } from '../../../../src/renderer/components/ChatView';
import { useTakeoverStopStore } from '../../../../src/renderer/stores/takeoverStopStore';
import { useI18n } from '../../../../src/renderer/hooks/useI18n';

let rewindTitle = '';
const Copy: React.FC = () => {
  rewindTitle = useI18n().t.taskStatusPanels.rewind.title;
  return null;
};

async function pressEscapeTwice() {
  await act(async () => {
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: 'Escape' });
  });
}

describe('two Esc presses in Neo while it operates the computer', { timeout: 60_000 }, () => {
  registerOfflineSendHarness({ healthReachable: true });

  it('stop Neo instead of opening the rewind panel, which still opens otherwise', async () => {
    seedExistingSession('sess-existing');
    useTakeoverStopStore.setState({ listening: true, releasedAt: 0, stoppedSessionId: null });
    render(<><Copy /><ChatView /></>);
    await screen.findByTestId('chat-composer-textarea');
    await pressEscapeTwice();
    expect(screen.queryByRole('dialog', { name: rewindTitle })).toBeNull();

    act(() => { useTakeoverStopStore.setState({ listening: false, releasedAt: 0 }); });
    await pressEscapeTwice();
    expect(await screen.findByRole('dialog', { name: rewindTitle })).toBeTruthy();
  });

  it('shows the stop in the conversation it belongs to', async () => {
    seedExistingSession('sess-existing');
    render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    act(() => { useTakeoverStopStore.getState().showStopped('sess-somewhere-else'); });
    expect(screen.queryByText('已停下，电脑交还给你')).toBeNull();
    act(() => { useTakeoverStopStore.getState().showStopped('sess-existing'); });
    expect(await screen.findByText('已停下，电脑交还给你')).toBeTruthy();
  });
});
