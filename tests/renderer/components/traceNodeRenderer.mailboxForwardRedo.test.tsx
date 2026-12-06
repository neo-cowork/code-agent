// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { mailboxForwardCopy } from '../../../src/shared/i18n/mailboxForward';
import { languages } from '../../../src/renderer/i18n';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const invokeDomainMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: invokeDomainMock },
}));

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  invokeDomainMock.mockReset();
});

describe('mail forwarding redo notice', () => {
  it.each(['zh', 'en'] as const)('opens the redo picker, translates a rejection and restores the receipt in %s', async (language) => {
    useAppStore.setState({ language });
    const copy = languages[language].settings.mailboxConnector.forward;
    let saved: { roleId: string | null } | null = null;
    let accept = false;
    invokeDomainMock.mockImplementation(async (_domain: string, action: string) => {
      if (action === 'mailboxForwardRedoGet') return saved;
      if (action === 'mailboxForwardGet') return { sendCapableRoleIds: [] };
      if (action === 'mailboxForwardRedo') {
        if (!accept) return { ok: false, code: 'sender_not_allowed' };
        saved = { roleId: null };
        return { ok: true, receipt: saved };
      }
      return [];
    });
    const notice: Message = {
      id: 'notice', role: 'system', content: mailboxForwardCopy.zh.replyWithheldNotice, timestamp: 1,
      metadata: {
        mailForwardReplyWithheld: true,
        mailForwardReference: { jobId: 'forward', account: 'test@example.invalid', mailbox: 'INBOX',
          uid: 42, uidValidity: 1, senderAddress: 'test@example.invalid' },
      },
    };
    const [node] = projectTurns([notice], 'session', false).turns.flatMap((turn) => turn.nodes);
    const draw = () => render(<TraceNodeRenderer node={node} sessionId="session" />);
    const original = draw();
    expect(screen.getByText(mailboxForwardCopy[language].replyWithheldNotice)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: copy.redo }));
    const start = await screen.findByRole('button', { name: copy.redoStart });
    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: copy.switchReplyExpert });
    expect(Array.from(picker.options, (option) => option.textContent)).toEqual(['Neo']);
    fireEvent.click(start);
    expect(await screen.findByText(copy.redoSenderNotAllowed)).toBeTruthy();
    accept = true;
    fireEvent.click(start);
    const success = copy.redoSuccess.replace('{expert}', 'Neo');
    expect(await screen.findByText(success)).toBeTruthy();
    expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, 'mailboxForwardRedo', {
      sessionId: 'session', messageId: 'notice', roleId: null,
    });
    original.unmount();
    draw();
    expect(await screen.findByText(success)).toBeTruthy();
    expect(screen.queryByRole('button', { name: copy.redo })).toBeNull();
  });
});
