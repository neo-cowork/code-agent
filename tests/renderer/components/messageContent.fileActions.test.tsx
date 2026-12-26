// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { zh } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: zh, language: 'zh' }) }));
afterEach(cleanup);

beforeAll(async () => {
  const view = render(<MessageContent content="**Markdown ready**" isUser={false} />);
  await waitFor(() => expect(view.container.querySelector('strong')?.textContent).toBe('Markdown ready'));
  view.unmount();
});

function renderHtml(content: string): string {
  return renderToStaticMarkup(<MessageContent content={content} isUser={false} />);
}

describe('MessageContent file actions', () => {
  it.each([
    ['S1', '番茄钟做好了，单文件直接打开就能用：[pomodoro.html](!preview)\n\n- 大圆环倒计时 + 开始/暂停按钮，空格键也能切换\n- 已补上 `prefers-reduced-motion` 降级，减少动效偏好下不会闪动', 'pomodoro.html', 'pomodoro.html'],
    ['S2', '[打开预览](!preview pomodoro.html)', '打开预览', 'pomodoro.html'],
    ['spaces', '[打开预览](!preview my timer.html)', '打开预览', 'my timer.html'],
    ['open', '[打开](!open  out/my timer (1).html)', '打开', 'out/my timer (1).html'],
    ['encoded', '[打开预览](!preview my%20timer.html)', '打开预览', 'my timer.html'],
    ['normal', '[a.html](!preview)', 'a.html', 'a.html'],
  ])('%s opens the delivered file', async (_, content, label, target) => {
    const { openPreview, workingDirectory } = useAppStore.getState();
    const preview = vi.fn();
    useAppStore.setState({ openPreview: preview, workingDirectory: '' });
    try {
      const view = render(<MessageContent content={content} isUser={false} />);
      const chip = await view.findByRole('button', { name: label });
      expect(view.container.textContent).not.toMatch(/!preview|!open/);
      fireEvent.click(chip);
      expect(preview).toHaveBeenCalledExactlyOnceWith(target);
    } finally {
      act(() => useAppStore.setState({ openPreview, workingDirectory }));
    }
  });

  it.each(['!open', '!preview'])('warns without opening a label-only %s', async (action) => {
    const { openPreview } = useAppStore.getState();
    const preview = vi.fn();
    useAppStore.setState({ openPreview: preview });
    try {
      const view = render(<MessageContent content={'[打开预览](' + action + ')'} isUser={false} />);
      fireEvent.click(await view.findByRole('button', { name: '打开预览' }));
      expect(preview).not.toHaveBeenCalled();
      expect(useToastStore.getState().toasts.at(-1)?.message).toBe('没能确定要预览哪个文件，请让 Neo 重新给一次预览链接。');
    } finally {
      useToastStore.setState({ toasts: [] });
      act(() => useAppStore.setState({ openPreview }));
    }
  });

  it.each(['Makefile', 'Dockerfile', 'LICENSE', 'out/', 'src/host', '.env', 'build script', '资料'])(
    'opens the workspace entry in a saved [%s](!open) link',
    async (label) => {
      const { workingDirectory } = useAppStore.getState();
      const filePath = '/project/' + label;
      const invoke = vi.fn(async (_domain, action, payload) =>
        action === 'getFileMetadata' && payload.filePath === filePath
          ? { success: true, data: { path: filePath, size: 0, modifiedAt: 0 } }
          : { success: false });
      vi.stubGlobal('domainAPI', { invoke });
      useAppStore.setState({ workingDirectory: '/project' });
      try {
        const view = render(<MessageContent content={'[' + label + '](!open)'} isUser={false} />);
        fireEvent.click(await view.findByRole('button', { name: label }));
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('workspace', 'openPath', expect.objectContaining({ filePath })));
        expect(useToastStore.getState().toasts).toHaveLength(0);
      } finally {
        act(() => useAppStore.setState({ workingDirectory }));
        useToastStore.setState({ toasts: [] });
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([1, 2])('resolves a bare Dockerfile only with one nested match (found %i)', async (count) => {
    const { workingDirectory } = useAppStore.getState();
    const paths = ['/project/docker/Dockerfile', '/project/dev/Dockerfile'];
    const invoke = vi.fn(async (_domain, action) => action === 'findFile'
      ? { success: true, data: paths.slice(0, count).map(path => ({ path })) }
      : { success: false });
    vi.stubGlobal('domainAPI', { invoke });
    useAppStore.setState({ workingDirectory: '/project' });
    try {
      const view = render(<MessageContent content="[Dockerfile](!open)" isUser={false} />);
      fireEvent.click(await view.findByRole('button', { name: 'Dockerfile' }));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('workspace', 'findFile', { dirPath: '/project', name: 'Dockerfile' }));
      if (count === 1) {
        expect(invoke).toHaveBeenCalledWith('workspace', 'openPath', expect.objectContaining({ filePath: paths[0] }));
      } else {
        expect(invoke).not.toHaveBeenCalledWith('workspace', 'openPath', expect.anything());
        expect(useToastStore.getState().toasts.at(-1)?.message).toBe(zh.chat.previewTargetUnknown);
      }
    } finally {
      act(() => useAppStore.setState({ workingDirectory }));
      useToastStore.setState({ toasts: [] });
      vi.unstubAllGlobals();
    }
  });

  it('does not pass an unresolved caption to openPath', async () => {
    const { workingDirectory } = useAppStore.getState();
    const invoke = vi.fn().mockRejectedValue(new Error('ENOENT'));
    vi.stubGlobal('domainAPI', { invoke });
    useAppStore.setState({ workingDirectory: '/project' });
    try {
      const view = render(<MessageContent content="[Open file](!open)" isUser={false} />);
      fireEvent.click(await view.findByRole('button', { name: 'Open file' }));
      await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toBe(zh.chat.previewTargetUnknown));
      expect(invoke.mock.calls).toEqual([
        ['workspace', 'getFileMetadata', { filePath: '/project/Open file' }],
        ['workspace', 'findFile', { dirPath: '/project', name: 'Open file' }],
      ]);
    } finally {
      act(() => useAppStore.setState({ workingDirectory }));
      useToastStore.setState({ toasts: [] });
      vi.unstubAllGlobals();
    }
  });

  it('opens an explicit extensionless file without guessing from its label', async () => {
    const invoke = vi.fn();
    const original = Object.getOwnPropertyDescriptor(window, 'domainAPI');
    Object.defineProperty(window, 'domainAPI', { configurable: true, value: { invoke } });
    try {
      const view = render(<MessageContent content="[Open](!open:Makefile)" isUser={false} />);
      fireEvent.click(await view.findByRole('button', { name: 'Open' }));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('workspace', 'openPath', expect.objectContaining({ filePath: 'Makefile' })));
    } finally {
      if (original) Object.defineProperty(window, 'domainAPI', original);
      else Reflect.deleteProperty(window, 'domainAPI');
    }
  });

  it('keeps spaced action examples literal in code', () => {
    const example = '[打开预览](!preview my timer.html)';
    expect(renderHtml('`' + example + '`')).toContain(example);
  });

  it.each([
    ['!open:a.html', '打开文件'],
    ['!open?path=a.html', '打开文件'],
    ['!preview:a.html', '预览文件'],
    ['!preview?path=a.html', '预览文件'],
  ])('renders %s as one file action button', (href, title) => {
    const html = renderHtml('[a.html](' + href + ')');
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('title="' + title + '"');
    expect(html).toContain('a.html</button>');
    expect(html).not.toMatch(/!open|!preview/);
  });

  it.each([
    ['!open:sub/quarter%20one.html', '打开文件', 'sub/quarter one.html'],
    ['!open?path=sub%2Fa%2Bb.html', '打开文件', 'sub/a+b.html'],
    ['!open?path=notes/C++.html', '打开文件', 'notes/C++.html'],
    ['!preview:Makefile', '预览文件', 'Makefile'],
    ['!preview:%20report.html%20', '预览文件', ' report.html '],
    ['!preview:report%20draft.html', '预览文件', 'report draft.html'],
    ['!preview?unused=wrong&path=report%2Bdraft.html', '预览文件', 'report+draft.html'],
    ['!preview?path=q3+final.html', '预览文件', 'q3+final.html'],
    ['!open:out/data(v2)/target.html', '打开文件', 'out/data(v2)/target.html'],
    ['!preview:out/one`two`/target.html', '预览文件', 'out/one`two`/target.html'],
    ['!preview:raw%ZZ.html', '预览文件', 'raw%ZZ.html'],
    ['!open:', '打开文件', 'label.html'],
    ['!preview?path=', '预览文件', 'label.html'],
    ['!preview?other=ignored.html', '预览文件', 'label.html'],
    ['!open', '打开文件', 'label.html'],
    ['!preview', '预览文件', 'label.html'],
  ])('uses the right target when clicking %s', async (href, title, target) => {
    const { openPreview, workingDirectory } = useAppStore.getState();
    const preview = vi.fn();
    useAppStore.setState({ openPreview: preview, workingDirectory: '' });
    try {
      const view = render(<MessageContent content={'[label.html](' + href + ')'} isUser={false} />);
      const button = await view.findByRole('button', { name: 'label.html' });
      expect(button.getAttribute('title')).toBe(title);
      expect(preview).not.toHaveBeenCalled();
      fireEvent.click(button);
      await waitFor(() => expect(preview).toHaveBeenCalledExactlyOnceWith(target));
    } finally {
      act(() => useAppStore.setState({ openPreview, workingDirectory }));
    }
  });

  it('repairs the stored dogfood sentence without leaking the open target', () => {
    const html = renderHtml('抓好了，`example.html`(!open:example.html) 已保存在当前任务文件夹里，577 字节。');
    expect(html).not.toMatch(/\(!open|!open:/);
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('example.html</button>');
    expect(html).toContain('已保存在当前任务文件夹里，577 字节。');
  });

  it.each([
    ['`notes)final.html`(!open:notes)final.html)', 'notes)final.html', 'notes)final.html'],
    ['`notes)draft)final.html`(!open:notes)draft)final.html)', 'notes)draft)final.html', 'notes)draft)final.html'],
    ['`Report`(!preview?path=out/q3%29final.html)', 'Report', 'out/q3)final.html'],
    ['`docs/notes))final.html`(!preview?unused=yes&path=docs%2Fnotes))final.html)', 'docs/notes))final.html', 'docs/notes))final.html'],
    ['`notes)final`(!preview:notes)final)', 'notes)final', 'notes)final'],
  ])('repairs an unmatched closing parenthesis in %s without truncating the path', async (content, label, target) => {
    const { openPreview, workingDirectory } = useAppStore.getState();
    const preview = vi.fn();
    useAppStore.setState({ openPreview: preview, workingDirectory: '' });
    try {
      const view = render(<MessageContent content={content} isUser={false} />);
      fireEvent.click(await view.findByRole('button', { name: label }));
      expect.soft(view.container.textContent).toBe(label);
      expect.soft(preview).toHaveBeenCalledExactlyOnceWith(target);
    } finally {
      act(() => useAppStore.setState({ openPreview, workingDirectory }));
    }
  });

  it.each([
    ['`example.html`(!open:example.html)已保存。', 'example.html已保存。'],
    ['`example.html`(!open:example.html)。后续说明)', 'example.html。后续说明)'],
    ['(`example.html`(!open:example.html))', '(example.html)'],
  ])('keeps adjacent prose punctuation out of the destination: %s', async (content, expectedText) => {
    const view = render(<MessageContent content={content} isUser={false} />);
    expect(await view.findByRole('button', { name: 'example.html' })).toBeTruthy();
    expect(view.container.textContent).toBe(expectedText);
  });

  it.each([
    ['`example.html`(!open:example.html)已保存。详见第1)节。', 'example.html', '已保存。详见第1)节。'],
    ['(`Example`(!open:example.html)see appendix)', 'Example', 'see appendix)'],
    ['`example.html`(!open:example.html)appendix.md)', 'example.html', 'appendix.md)'],
    ['`Example`(!open:example.html)已保存。详见1.md)', 'Example', '已保存。详见1.md)'],
    ['`Example`(!open:example.html)详见1.md)', 'Example', '详见1.md)'],
    ['(`Example`(!open:example.html)see.appendix)', 'Example', 'see.appendix)'],
  ])('preserves prose after a complete file action: %s', async (content, label, prose) => {
    const { openPreview, workingDirectory } = useAppStore.getState();
    const preview = vi.fn();
    useAppStore.setState({ openPreview: preview, workingDirectory: '' });
    try {
      const view = render(<MessageContent content={content} isUser={false} />);
      fireEvent.click(await view.findByRole('button', { name: label }));
      expect.soft(view.container.textContent).toContain(prose);
      expect.soft(preview).toHaveBeenCalledExactlyOnceWith('example.html');
    } finally {
      act(() => useAppStore.setState({ openPreview, workingDirectory }));
    }
  });

  it.each([
    ['`example.html`(!open)', 'example.html'],
    ['`example.html`(!open?path=example.html)', 'example.html'],
    ['`report.html`(!preview:report(v2).html)', 'report.html'],
    ['``report_[v2].html``(!preview?path=report.html)', 'report_[v2].html'],
    ['`report.html`(!preview)', 'report.html'],
  ])('repairs %s while preserving the literal label', (content, label) => {
    const html = renderHtml(content);
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain(label + '</button>');
    expect(html).not.toMatch(/!open|!preview/);
  });

  it.each([
    ['```text\n', '\n```'],
    ['~~~~text\n', '\n~~~~'],
    ['> ```text\n> ', '\n> ```'],
    ['`` ', ' ``'],
  ])('keeps the example inside %j as literal code', (before, after) => {
    const literal = '`example.html`(!open:example.html)';
    const html = renderHtml(before + literal + after);
    expect(html).toContain(literal);
    expect(html).not.toContain('title="打开文件"');
  });

  it('leaves nested paths in a fenced file action example intact', () => {
    const literal = '`example.html`(!open:out/example.html)';
    const html = renderHtml('~~~~text\n' + literal + '\n~~~~');
    expect(html).toContain(literal);
    expect(html).not.toContain('title="打开文件"');
  });
});
