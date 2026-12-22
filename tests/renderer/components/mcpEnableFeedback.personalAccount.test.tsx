// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const mocks = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en', invokeDomain: vi.fn() }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: mocks.language === 'en' ? en : zh, language: mocks.language }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { invokeDomain: mocks.invokeDomain } }));

import { McpEnableFeedback, useMcpEnable } from '../../../src/renderer/components/features/settings/tabs/McpEnableFeedback';

const onComplete = vi.fn();
function Card() {
  const { states, toggle } = useMcpEnable(onComplete);
  return (
    <>
      <button type="button" onClick={() => { void toggle('kdocs', true); }}>switch</button>
      <McpEnableFeedback state={states.kdocs} oauth onCancel={() => {}} onRetry={() => { void toggle('kdocs', true); }} />
    </>
  );
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('signing in to Kingsoft Docs with a business account', () => {
  it.each([
    ['zh', zh, '个人账号'],
    ['en', en, 'personal account'],
  ] as const)('explains it in %s and keeps the sign-in button', async (language, copy, advice) => {
    mocks.language = language;
    mocks.invokeDomain.mockResolvedValue({ success: true, status: 'personal_account_required' });
    render(<Card />);
    await act(async () => { fireEvent.click(screen.getByText('switch')); });

    const message = screen.getByRole('status').textContent;
    expect(message).toBe(copy.settings.mcpPersonalAccount.required);
    expect(message).toContain(advice);
    expect(onComplete).toHaveBeenCalledWith('kdocs', false);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.settings.mcp.management.enableSignInRetry })); });
    expect(mocks.invokeDomain).toHaveBeenCalledTimes(2);
  });
});
