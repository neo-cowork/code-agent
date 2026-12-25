// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedInput, QueuedInputSettledEvent } from '../../../src/shared/contract/queuedInput';

const ipc = vi.hoisted(() => ({
  invokeDomain: vi.fn(),
  on: vi.fn(),
  settledHandler: null as ((event: QueuedInputSettledEvent) => void) | null,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: ipc.invokeDomain,
    on: ipc.on,
  },
}));

const i18nState = vi.hoisted(() => ({
  waitingInputTray: {
    title: '排队中 · {count}',
    collapse: '收起',
    expand: '展开',
    edit: '编辑',
    retract: '撤回',
    redirectNow: '立即改道',
    failed: '没发出去',
    retry: '重试',
    delete: '删除',
    editing: '编辑中',
    attachmentPreviewMore: '{name}（另有 {count} 个文件）',
  },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({
    t: {
      waitingInputTray: i18nState.waitingInputTray,
    },
  }),
}));

import { QueuedInputTray } from '../../../src/renderer/components/features/chat/ChatInput/QueuedInputTray';

function input(id: string, overrides: Partial<QueuedInput> = {}): QueuedInput {
  return {
    id,
    sessionId: 'session-1',
    envelope: { content: `content-${id}` },
    status: 'queued',
    retryCount: 0,
    position: 0,
    pausedReason: null,
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

describe('QueuedInputTray', () => {
  let items: QueuedInput[];

  beforeEach(() => {
    items = [];
    ipc.invokeDomain.mockReset().mockImplementation(async (_domain, action, payload) => {
      if (action === 'list') return items;
      if (action === 'retract') {
        items = items.filter((item) => item.id !== payload.id);
        return { retracted: true };
      }
      if (action === 'sendNow') {
        items = items.filter((item) => item.id !== payload.id);
        return { status: 'consumed', retryCount: 0 };
      }
      throw new Error(`Unexpected action: ${action}`);
    });
    ipc.settledHandler = null;
    ipc.on.mockReset().mockImplementation((_channel, handler) => {
      ipc.settledHandler = handler;
      return vi.fn();
    });
  });

  afterEach(() => cleanup());

  it('没有条目时不渲染，有条目后才显示标题', async () => {
    const view = render(
      <QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />,
    );
    await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalled());
    expect(screen.queryByTestId('queued-input-tray')).toBeNull();

    items = [input('one')];
    view.rerender(
      <QueuedInputTray sessionId="session-1" revision={1} editingId={null} onEdit={vi.fn()} />,
    );
    expect(await screen.findByText('排队中 · 1')).toBeTruthy();
  });

  it('排队消息带的隐藏 <appshot> 块不外露，只显示用户可见文字', async () => {
    items = [input('shot', {
      envelope: { content: '<appshot app="" name="图片批注" captured="2026-11-24T03:42:49.687Z">\n区域 1（左侧）：单位不对\n</appshot>\n\n我在图片上框出了 1 处' },
    })];
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />);
    const row = await screen.findByTestId('queued-input-row-shot');
    expect(row.textContent).toContain('我在图片上框出了 1 处');
    expect(row.textContent).not.toContain('<appshot');
  });

  it('编辑中的标记在收起排队条后仍在（批注弹窗据此拒发）', async () => {
    items = [input('one')];
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId="one" onEdit={vi.fn()} />);
    const tray = await screen.findByTestId('queued-input-tray');
    expect(tray.getAttribute('data-editing')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /排队中/ }));
    expect(screen.queryByTestId('queued-input-row-one')).toBeNull();
    expect(screen.getByTestId('queued-input-tray').getAttribute('data-editing')).toBe('true');
  });

  it('不暴露拖拽排序，动作默认淡出且 hover/focus 时可见并保持可聚焦', async () => {
    items = [input('one'), input('two', { position: 1 })];
    const { container } = render(
      <QueuedInputTray sessionId="session-1" revision={0} editingId="one" onEdit={vi.fn()} />,
    );
    const firstRow = await screen.findByTestId('queued-input-row-one');
    const actions = screen.getByTestId('queued-input-actions-one');

    expect(container.querySelector('[draggable]')).toBeNull();
    expect(firstRow.hasAttribute('draggable')).toBe(false);
    expect(actions.className).toContain('opacity-0');
    expect(actions.className).toContain('group-hover:opacity-100');
    expect(actions.className).toContain('group-focus-within:opacity-100');
    expect(actions.textContent).toBe('编辑撤回');
    expect(screen.getByText('编辑中').className).not.toContain('bg-');
    fireEvent.mouseEnter(firstRow);
    expect(actions.className).toContain('group-hover:opacity-100');
    const redirect = screen.getAllByRole('button', { name: '立即改道' })[0];
    expect(redirect.getAttribute('title')).toBe('立即改道');
    redirect.focus();
    expect(document.activeElement).toBe(redirect);
  });

  it('普通行的编辑和撤回都走对应入口', async () => {
    items = [input('one'), input('two', { position: 1 }), input('three', { position: 2 })];
    const onEdit = vi.fn();
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={onEdit} />);
    await screen.findByTestId('queued-input-row-one');

    fireEvent.click(screen.getAllByText('编辑')[0]);
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'one' }));

    fireEvent.click(screen.getAllByText('撤回')[0]);
    await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalledWith(
      expect.anything(), 'retract', { id: 'one' },
    ));
    await waitFor(() => expect(screen.queryByTestId('queued-input-row-one')).toBeNull());

  });

  it('改道指定条目时只取出该条，其余排队条保持不变', async () => {
    items = [input('one'), input('two', { position: 1 }), input('three', { position: 2 })];
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />);
    await screen.findByTestId('queued-input-row-one');

    fireEvent.click(screen.getByTestId('queued-input-redirect-two'));
    await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalledWith(
      expect.anything(), 'sendNow', { id: 'two' },
    ));
    await waitFor(() => expect(screen.queryByTestId('queued-input-row-two')).toBeNull());
    expect(screen.getByTestId('queued-input-row-one')).toBeTruthy();
    expect(screen.getByTestId('queued-input-row-three')).toBeTruthy();
    expect(items.map((item) => item.id)).toEqual(['one', 'three']);
  });

  it('paused 行只显示警告图标且无黄底 pill，动作收敛为重试和删除', async () => {
    items = [input('paused', { pausedReason: 'restart' })];
    const view = render(
      <QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />,
    );
    const row = await screen.findByTestId('queued-input-row-paused');
    expect(screen.getByTitle('没发出去').textContent).toBe('⚠');
    expect(row.querySelector('[class*="bg-amber"]')).toBeNull();
    expect(screen.queryByText('编辑')).toBeNull();

    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalledWith(
      expect.anything(), 'sendNow', { id: 'paused' },
    ));
    await waitFor(() => expect(screen.queryByTestId('queued-input-tray')).toBeNull());

    items = [input('failed', { status: 'failed' })];
    view.rerender(
      <QueuedInputTray sessionId="session-1" revision={1} editingId={null} onEdit={vi.fn()} />,
    );
    await screen.findByTestId('queued-input-row-failed');
    fireEvent.click(screen.getByText('删除'));
    await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalledWith(
      expect.anything(), 'retract', { id: 'failed' },
    ));
  });

  it.each(['撤回', '删除'])('%s releases only the matching edit, once', async label => {
    items = [input('a', { pausedReason: label === '删除' ? 'paused' : null }), input('b')];
    const onEditingGone = vi.fn();
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId="a" onEdit={vi.fn()} onEditingGone={onEditingGone} />);
    await screen.findByTestId('queued-input-row-a');
    await act(async () => { fireEvent.click(within(screen.getByTestId('queued-input-row-b')).getByText('撤回')); });
    expect(onEditingGone).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByText(label)); });
    expect(onEditingGone.mock.calls).toEqual([['withdrawn']]);
  });

  it('refreshes after a withdrawal even if an earlier list arrived during the action', async () => {
    items = [input('a')];
    const onEditingGone = vi.fn();
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId="a" onEdit={vi.fn()} onEditingGone={onEditingGone} />);
    const withdraw = await screen.findByText('撤回');
    const pending = Promise.withResolvers<{ retracted: boolean }>();
    ipc.invokeDomain.mockImplementationOnce(() => pending.promise);
    fireEvent.click(withdraw);
    await act(async () => {
      ipc.settledHandler?.({ sessionId: 'session-1', id: 'b', status: 'consumed' });
    });
    items = [];
    expect(onEditingGone).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ retracted: true }));
    expect(screen.queryByTestId('queued-input-tray')).toBeNull();
    expect(onEditingGone.mock.calls).toEqual([['withdrawn']]);
  });

  it('ignores an older list after a stale update refresh removes just the target', async () => {
    items = [input('a'), input('b')];
    const onEditingGone = vi.fn();
    const tray = (revision: number) => (
      <QueuedInputTray sessionId="session-1" revision={revision} editingId={revision ? null : 'a'}
        onEdit={vi.fn()} onEditingGone={onEditingGone} />
    );
    const view = render(tray(0));
    await screen.findByTestId('queued-input-row-a');
    const old = Promise.withResolvers<QueuedInput[]>();
    ipc.invokeDomain.mockImplementationOnce(() => old.promise);
    await act(async () => ipc.settledHandler?.({ sessionId: 'session-1', id: 'a', status: 'sending' }));
    items = [input('b')];
    view.rerender(tray(1));
    await waitFor(() => expect(screen.queryByTestId('queued-input-row-a')).toBeNull());
    await act(async () => old.resolve([input('a'), input('b')]));
    expect(screen.queryByTestId('queued-input-row-a')).toBeNull();
    expect(screen.getByTestId('queued-input-row-b')).toBeTruthy();
    expect(onEditingGone).not.toHaveBeenCalled();
  });

  it('reports a settled edit even when the list is folded and other rows remain', async () => {
    items = [input('a'), input('b')];
    const onEditingGone = vi.fn();
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId="a" onEdit={vi.fn()} onEditingGone={onEditingGone} />);
    fireEvent.click(await screen.findByText('排队中 · 2'));
    items = [input('a', { status: 'sending' }), input('b')];
    await act(async () => {
      ipc.settledHandler?.({ sessionId: 'session-1', id: 'a', status: 'sending' });
    });
    expect(onEditingGone).not.toHaveBeenCalled();
    expect(screen.getByText('排队中 · 1')).toBeTruthy();
    items = [input('a', { status: 'consumed' }), input('b')];
    await act(async () => ipc.settledHandler?.({ sessionId: 'session-1', id: 'a', status: 'consumed' }));
    expect(onEditingGone.mock.calls).toEqual([['gone']]);
    expect(screen.getByText('排队中 · 1')).toBeTruthy();
  });

  it('收到 settled 事件后重新拉取列表', async () => {
    items = [input('one')];
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />);
    expect(await screen.findByText('content-one')).toBeTruthy();
    items = [];

    await act(async () => {
      ipc.settledHandler?.({ sessionId: 'session-1', id: 'one', status: 'consumed' });
    });
    await waitFor(() => expect(screen.queryByTestId('queued-input-tray')).toBeNull());
    expect(ipc.invokeDomain.mock.calls.filter((call) => call[1] === 'list')).toHaveLength(2);
  });

  it('出队 sending 通知立刻清掉排队计数，不必等 consumed', async () => {
    items = [input('one', { envelope: { content: '酒店什么时候订合适？' } })];
    render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />);
    expect(await screen.findByText('排队中 · 1')).toBeTruthy();

    items = [input('one', { status: 'sending', envelope: { content: '酒店什么时候订合适？' } })];
    await act(async () => {
      ipc.settledHandler?.({ sessionId: 'session-1', id: 'one', status: 'sending' });
    });
    await waitFor(() => expect(screen.queryByTestId('queued-input-tray')).toBeNull());
  });

  // 委托行（ADR-072 K1C gap 4）
    it('委托行隐藏编辑入口，改道与撤回保留；普通行不受影响', async () => {
      items = [
        input('delegated', { origin: 'delegation' }),
        input('plain', { position: 1 }),
      ];
      const onEdit = vi.fn();
      render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={onEdit} />);
      await screen.findByTestId('queued-input-row-delegated');

      // 委托行：无编辑按钮（INV-5：载荷不可经 renderer 改写），改道/撤回仍在
      expect(screen.queryByTestId('queued-input-actions-delegated')?.textContent).not.toContain('编辑');
      expect(onEdit).not.toHaveBeenCalled();
      expect(screen.getByTestId('queued-input-actions-delegated').textContent).toContain('撤回');

      // 普通行：编辑按钮照旧
      fireEvent.click(screen.getByTestId('queued-input-actions-plain').querySelector('button:not([title])')!);
      expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'plain' }));

      // 委托行撤回入口可用（撤回是允许的用户动作）
      const retractButton = Array.from(
        screen.getByTestId('queued-input-actions-delegated').querySelectorAll('button'),
      ).find((button) => button.textContent === '撤回');
      expect(retractButton).toBeTruthy();
      fireEvent.click(retractButton!);
      await waitFor(() => expect(ipc.invokeDomain).toHaveBeenCalledWith(
        expect.anything(), 'retract', { id: 'delegated' },
      ));
    });

    it('sendNow（立即改道）对委托行仍暴露（解停只经复核后的 sendNow）', async () => {
      items = [input('delegated', { origin: 'delegation' })];
      render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />);
      await screen.findByTestId('queued-input-row-delegated');
      const redirect = screen.getAllByRole('button', { name: '立即改道' })[0];
      expect(redirect).toBeTruthy();
    });

    it('仅附件无文字的排队行显示首个附件名，多个附件追加剩余计数（中英文）', async () => {
      const fileOne = {
        id: 'f-1', type: 'file' as const, category: 'text' as const,
        name: '/workspace/会议纪要.md', size: 120, mimeType: 'text/markdown',
      };
      const fileTwo = {
        id: 'f-2', type: 'file' as const, category: 'text' as const,
        name: '项目周报.md', size: 240, mimeType: 'text/markdown',
      };
      items = [
        input('one-file', { envelope: { content: '', attachments: [fileOne] } }),
        input('two-files', { position: 1, envelope: { content: '   ', attachments: [fileOne, fileTwo] } }),
        input('with-text', { position: 2, envelope: { content: '比对这两份文件', attachments: [fileOne, fileTwo] } }),
      ];

      const view = render(<QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />);
      expect((await screen.findByTestId('queued-input-row-one-file')).textContent).toContain('会议纪要.md');
      expect(screen.getByTestId('queued-input-row-one-file').textContent).not.toContain('/workspace/');
      expect(screen.getByTestId('queued-input-row-two-files').textContent).toContain('会议纪要.md（另有 1 个文件）');
      expect(screen.getByTestId('queued-input-row-with-text').textContent).toContain('比对这两份文件');

      const prevMore = i18nState.waitingInputTray.attachmentPreviewMore;
      i18nState.waitingInputTray.attachmentPreviewMore = '{name} (+{count} more)';
      try {
        view.rerender(<QueuedInputTray sessionId="session-1" revision={1} editingId={null} onEdit={vi.fn()} />);
        await waitFor(() => {
          expect(screen.getByTestId('queued-input-row-two-files').textContent).toContain('会议纪要.md (+1 more)');
        });
      } finally {
        i18nState.waitingInputTray.attachmentPreviewMore = prevMore;
      }
    });
});
