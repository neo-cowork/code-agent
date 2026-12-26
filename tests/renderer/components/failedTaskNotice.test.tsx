// @vitest-environment jsdom
// The failed line under a chat reply also says when the last desktop change was not confirmed.
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskProgressData } from '../../../src/shared/contract';
import { FailedTaskNotice } from '../../../src/renderer/components/features/chat/FailedTaskNotice';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const failed: TaskProgressData = { turnId: 'turn', phase: 'failed', step: 'Some steps did not work.' };

describe('FailedTaskNotice', () => {
  afterEach(cleanup);

  it.each([
    ['zh', '任务失败', '未核对'],
    ['en', 'Task failed', 'Unverified'],
  ] as const)('labels an unconfirmed desktop change next to the failure (%s)', (language, label, unverified) => {
    useAppStore.setState({ language });
    const { rerender } = render(<FailedTaskNotice progress={{ ...failed, desktopVerification: 'unverified' }} />);
    expect(screen.getByRole('status').textContent).toBe(`${label} · ${unverified}Some steps did not work.`);
    rerender(<FailedTaskNotice progress={failed} />);
    expect(screen.getByRole('status').textContent).toBe(`${label}Some steps did not work.`);
  });

  it('stays hidden for a turn that did not fail', () => {
    render(<FailedTaskNotice progress={{ turnId: 'turn', phase: 'completed' }} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
