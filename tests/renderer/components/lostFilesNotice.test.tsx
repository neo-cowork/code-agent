// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { LostFileRecord } from '../../../src/shared/contract/fileRestore';

const invokeDomain = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: { invokeDomain } }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: toastError } }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});

import { LostFilesNotice } from '../../../src/renderer/components/features/chat/MessageBubble/LostFilesNotice';

const record = (over: Partial<LostFileRecord> = {}): LostFileRecord => ({
  id: 'r1', sessionId: 's', createdAt: 150, root: '/w',
  files: [
    { path: '合同.docx', kind: 'deleted', restored: false },
    { path: '预算.xlsx', kind: 'overwritten', restored: false },
  ],
  ...over,
});
const show = async (props: Partial<React.ComponentProps<typeof LostFilesNotice>> = {}) => {
  render(<LostFilesNotice sessionId="s" startTime={100} running={false} {...props} />);
  await act(async () => undefined);
};

beforeEach(() => { invokeDomain.mockReset(); toastError.mockReset(); });
afterEach(cleanup);

describe('LostFilesNotice', () => {
  it('没弄丢文件、不属于这一轮、还在跑时都不显示', async () => {
    invokeDomain.mockResolvedValue([]);
    await show();
    invokeDomain.mockResolvedValue([record({ createdAt: 50 }), record({ createdAt: 300 })]);
    await show({ nextTurnStartTime: 300 });
    expect(screen.queryByTestId('lost-files-notice')).toBeNull();
    invokeDomain.mockClear();
    await show({ running: true });
    expect(invokeDomain).not.toHaveBeenCalled();
  });

  it('说清删了几个、改了几个，点一次恢复，再点换回改后的版本', async () => {
    invokeDomain.mockResolvedValueOnce([record()]);
    await show();
    expect(screen.getByText('删了 1 个文件，改了 1 个原有文件')).toBeTruthy();
    expect(screen.getByText('合同.docx').textContent).toContain('已删');
    const restored = record({ files: record().files.map((file) => ({ ...file, restored: true, swappable: file.kind === 'overwritten' })) });
    invokeDomain.mockResolvedValueOnce({ record: restored, failed: [] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '恢复' })); });
    expect(invokeDomain).toHaveBeenLastCalledWith('domain:session', 'restoreLostFiles', { sessionId: 's', recordId: 'r1' });
    expect(screen.getByText('已恢复')).toBeTruthy();
    expect(screen.getByRole('button', { name: '换回改后的版本' })).toBeTruthy();
  });

  it('只删没改的，恢复后不再给按钮；没恢复成功要说出来并能再点', async () => {
    const files: LostFileRecord['files'] = [{ path: 'a.txt', kind: 'deleted', restored: false }];
    invokeDomain.mockResolvedValueOnce([record({ files })]).mockResolvedValueOnce({ record: record({ files }), failed: ['a.txt'] });
    await show();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '恢复' })); });
    expect(toastError).toHaveBeenCalledWith('有 1 个文件没恢复成功，可以再试一次');
    invokeDomain.mockResolvedValueOnce({ record: record({ files: [{ ...files[0], restored: true }] }), failed: [] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '恢复' })); });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('同一个文件留过两版：只数一个，恢复从晚到早，换回从早到晚', async () => {
    const version = (id: string, restored: boolean) => record({ id, files: [{ path: 'F', kind: 'overwritten', restored, swappable: restored }] });
    invokeDomain.mockImplementation(async (_domain: string, action: string, payload: { recordId: string }) => (
      action === 'listLostFiles' ? [version('早', false), version('晚', false)] : { record: version(payload.recordId, true), failed: [] }
    ));
    await show();
    expect(screen.getByText('改了 1 个原有文件')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '恢复' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '换回改后的版本' })); });
    expect(invokeDomain.mock.calls.slice(1).map(([, , payload]) => payload.recordId)).toEqual(['晚', '早', '早', '晚']);
  });
});
