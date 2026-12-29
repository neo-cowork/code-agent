// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RolePanelMemory } from '../../../src/shared/contract/roleAssets';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const { invokeDomain } = vi.hoisted(() => ({ invokeDomain: vi.fn() }));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain },
}));

import { MemoryRow } from '../../../src/renderer/components/features/expert/RoleMemoryRow';

const roleId = 'researcher';
const memory: RolePanelMemory = {
  filename: 'skill_weekly.md',
  name: 'Weekly skill',
  description: 'Weekly procedure',
  content: 'Keep this line\nNew method\n',
  updatedAt: '2026-12-01T00:00:00Z',
};

afterEach(() => {
  cleanup();
  invokeDomain.mockReset();
});

describe('MemoryRow skill history', () => {
  it('shows no previous-version actions when the file has no snapshot', async () => {
    invokeDomain.mockResolvedValue(false);
    await act(async () => { render(<MemoryRow roleId={roleId} memory={memory} onChanged={vi.fn()} />); });
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.ROLES, 'hasSkillHistory', {
      roleId, filename: memory.filename,
    });
    expect(screen.queryByRole('button', { name: '查看改动' })).toBeNull();
    expect(screen.queryByRole('button', { name: '恢复上一版本' })).toBeNull();
  });

  it('renders line changes and refreshes the row after a successful one-click restore', async () => {
    const previous = 'Keep this line\nOriginal method\n';
    invokeDomain.mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ previous, current: memory.content })
      .mockResolvedValueOnce({ restored: true })
      .mockResolvedValueOnce(false);
    const onChanged = vi.fn(() => row.rerender(
      <MemoryRow roleId={roleId} memory={{ ...memory, content: previous }} onChanged={onChanged} />,
    ));
    const row = render(<MemoryRow roleId={roleId} memory={memory} onChanged={onChanged} />);

    fireEvent.click(await screen.findByRole('button', { name: '查看改动' }));
    const diff = await screen.findByText('− Original method');
    expect(diff.parentElement?.textContent).toBe('  Keep this line\n− Original method\n+ New method\n');
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.ROLES, 'readSkillDiff', {
      roleId, filename: memory.filename,
    });

    fireEvent.click(screen.getByRole('button', { name: '恢复上一版本' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.ROLES, 'restoreSkillVersion', {
      roleId, filename: memory.filename,
    });
    expect(screen.getByText('Keep this line Original method')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '恢复上一版本' })).toBeNull();
  });

  it('shows changed titles and descriptions without storage fields', async () => {
    const revision = (name: string, description: string, body: string) =>
      `---\r\nname: ${name}\r\ndescription: ${description}\r\nscope: role\r\ncreated: 2026-12-01\r\n---\r\n\r\n${body}\r\n`;
    invokeDomain.mockResolvedValueOnce(true).mockResolvedValueOnce({
      previous: revision('Review', 'Friday retro. Keywords: old', 'List blockers'),
      current: revision('Plan', 'Monday forecast. Keywords: new', 'Estimate spend'),
    });
    const { container } = render(<MemoryRow roleId={roleId} memory={memory} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '查看改动' }));
    await waitFor(() => expect(container.querySelector('pre[id]')?.textContent).toBe(
      '− 标题：Review\n+ 标题：Plan\n− 描述：Friday retro\n+ 描述：Monday forecast\n− List blockers\n+ Estimate spend\n',
    ));
  });

  it('reports a failed restore and keeps the previous version available for retry', async () => {
    invokeDomain.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('restore failed'));
    const onChanged = vi.fn();
    render(<MemoryRow roleId={roleId} memory={memory} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: '恢复上一版本' }));
    expect((await screen.findByRole('alert')).textContent).toBe('未能查看或恢复上一版本，请重试。');
    expect(screen.getByRole('button', { name: '恢复上一版本' })).toBeTruthy();
    expect(onChanged).not.toHaveBeenCalled();
  });
});
