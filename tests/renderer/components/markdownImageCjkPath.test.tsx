// @vitest-environment jsdom
// 中文（及一切非 ASCII）文件名的正文图片 404 —— 双重编码。
//
// 链路：markdown 渲染器按 CommonMark 把 URL 里的非 ASCII 编码一次 →
// 该已编码串被当成文件路径存进 asset.path → resolveFileUrl 的 URLSearchParams 再编码一次 →
// 服务器只解一次 → 拿到字面量 `%E4%B8%AD…` 当文件名 → fs.stat 找不到 → 404。
// 英文名没东西可编码，所以长期没被发现。
//
// 探针纪律：光测解码函数不够——那只证明函数会解码，不证明产品链路对。
// 所以下面第二组直接断言**渲染出来的 img src 只解一次就等于真实路径**，
// 这一条在修复前必红（会解出还带 % 转义的中间态）。
import React from 'react';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import {
  decodeMarkdownImagePath,
  MarkdownMediaImage,
  sanitizePlainTextFallback,
} from '../../../src/renderer/components/features/chat/MessageBubble/messageContentParts';
import { MemberOutputMarkdown } from '../../../src/renderer/components/features/expert/MemberOutputMarkdown';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const CJK = '/tmp/x/这是一张中文名图片.png';

const { hostHomeDir, language } = useAppStore.getState();
afterEach(() => {
  cleanup();
  useAppStore.setState({ hostHomeDir, language });
});

it('shows only image labels while the Markdown renderer is loading', () => {
  const content = 'Before ![Sketch](</abs/uploads/图 标(1).png> "Preview") after.';
  expect(sanitizePlainTextFallback(content)).toBe('Before Sketch after.');
  expect(sanitizePlainTextFallback('`![example](/tmp/example.png)`')).toBe('`![example](/tmp/example.png)`');
});

describe('decodeMarkdownImagePath', () => {
  it('把渲染器编码过的中文路径解回真实路径', () => {
    expect(decodeMarkdownImagePath(encodeURI(CJK))).toBe(CJK);
  });

  it('data: / http(s): / blob: 原样返回——它们的百分号编码是 URL 语义的一部分', () => {
    for (const u of ['data:image/png;base64,AAA%20BBB', 'https://e.com/a%20b.png', 'blob:http://x/y%2Fz']) {
      expect(decodeMarkdownImagePath(u)).toBe(u);
    }
  });

  it('文件名里有裸 % 时不抛异常，原样返回', () => {
    // decodeURIComponent('50%off.png') 会抛 URIError
    expect(decodeMarkdownImagePath('/tmp/50%off.png')).toBe('/tmp/50%off.png');
  });

  it('已经是真实路径（未编码）时不动它', () => {
    expect(decodeMarkdownImagePath(CJK)).toBe(CJK);
    expect(decodeMarkdownImagePath('/tmp/plain.png')).toBe('/tmp/plain.png');
  });
});

describe.each([
  { surface: 'MessageContent', renderMarkdown: (markdown: string) => <MessageContent content={markdown} /> },
  { surface: 'MemberOutputMarkdown', renderMarkdown: (markdown: string) => <MemberOutputMarkdown output={markdown} fallback="Empty" /> },
])('$surface local Markdown images', ({ renderMarkdown }) => {
  const path = '/abs/.code-agent-dev/uploads/chat-copy/x.png';
  const cases = [
    ['file:// upload path', `file://${path}`, path],
    ['absolute upload path', path, path],
    ['CJK filename', CJK, CJK],
    ['percent-encoded file URL', 'file:///tmp/%E5%9B%BE%20%E6%A0%87%23.png', '/tmp/图 标#.png'],
    ['home-relative path', '~/uploads/x.png', '/abs/host-home/uploads/x.png'],
    ['Windows drive path', 'C:\\test\\x.png', 'C:\\test\\x.png'],
  ];

  it.each(cases)('routes a %s to the existing file API', async (_label, src, expectedPath) => {
    useAppStore.setState({ hostHomeDir: '/abs/host-home' });
    const { container } = render(renderMarkdown(`![Original](${src})`));
    const image = await within(container).findByRole('img', { name: 'Original' });
    const request = new URL(image.getAttribute('src') || '/', location.href);
    expect(request.origin).toBe(location.origin);
    expect(request.pathname).toBe('/api/workspace/file');
    expect(request.searchParams.get('path')).toBe(expectedPath);
    expect(container.textContent).not.toContain('![');
  });

  it('shows the caption and localized placeholder on image error', async () => {
    useAppStore.setState({ language: 'en' });
    const { container } = render(renderMarkdown(`![Original](${path})`));
    const image = await within(container).findByRole('img', { name: 'Original' });
    fireEvent.error(image);
    expect(within(container).getByText('Original')).toBeTruthy();
    expect(within(container).getByText('This image could not be displayed')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).not.toContain('![');
    expect(container.textContent).not.toContain(path);
  });

  it('does not request a remote file URL or turn it into a clickable file link', async () => {
    useAppStore.setState({ language: 'en' });
    const { container } = render(renderMarkdown(
      '![Network image](file://example.test/image.png) [File link](file:///tmp/image.png)',
    ));
    expect(await within(container).findByText('This image could not be displayed')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(within(container).getByText('File link').getAttribute('href') || '').toBe('');
  });
});

describe('正文中文名图片的实际 src', () => {
  // 正对照：英文名走同一条路，任何时候都该是对的。它要是也红，说明测试本身坏了。
  const srcOf = (path: string): string => {
    const html = renderToStaticMarkup(
      <MarkdownMediaImage src={encodeURI(path)} alt="x" messageId="m1" />,
    );
    return html.match(/src="([^"]*)"/)?.[1]?.replace(/&amp;/g, '&') ?? '';
  };

  it('中文名：src 解一次码后等于真实路径（修复前会剩下 % 转义 → 服务器 404）', () => {
    const src = srcOf(CJK);
    const pathParam = new URLSearchParams(src.split('?')[1] ?? '').get('path');
    expect(pathParam).toBe(CJK);
    expect(pathParam).not.toContain('%');
  });

  it('正对照·英文名：同一条路径本来就是对的', () => {
    const ascii = '/tmp/x/plain-name.png';
    const pathParam = new URLSearchParams(srcOf(ascii).split('?')[1] ?? '').get('path');
    expect(pathParam).toBe(ascii);
  });
});

describe('MessageContent sample previews', () => {
  it('renders three bare absolute sample PNG paths with spaces', async () => {
    const content = [
      '![corporate](/tmp/Q3 Review/theme-samples/corporate.png)',
      '![minimal](/tmp/Q3 Review/theme-samples/minimal.png)',
      '![bold-editorial](/tmp/Q3 Review/theme-samples/bold-editorial.png)',
    ].join('\n\n');
    const { container } = render(<MessageContent content={content} />);
    const images = await within(container).findAllByRole('img');
    expect(images).toHaveLength(3);
    for (const [index, theme] of ['corporate', 'minimal', 'bold-editorial'].entries()) {
      const request = new URL(images[index].getAttribute('src') || '/', location.href);
      expect(request.origin).toBe(location.origin);
      expect(request.pathname).toBe('/api/workspace/file');
      expect(request.searchParams.getAll('path')).toEqual([`/tmp/Q3 Review/theme-samples/${theme}.png`]);
    }
    expect(container.textContent).not.toContain('![');
    expect(container.textContent).not.toContain('/tmp/');
  });

  it('preserves wrapped and encoded images, code examples and unrelated destinations', async () => {
    const example = '![sample](/tmp/Q3 Review/a.png)';
    const content = [
      '![wrapped](</tmp/Q3 Review/a.png>)',
      '![encoded](/tmp/Q3%20Review/b.png)',
      '`' + example + '`',
      '~~~md\n' + example + '\n~~~',
      '[notes](/tmp/Q3 Review/c.png)',
      '![remote](https://example.test/Q3 Review/d.png)',
      '![network](//example.test/Q3 Review/e.png)',
    ].join('\n\n');
    const { container } = render(<MessageContent content={content} />);
    const images = await within(container).findAllByRole('img');
    expect(images.map(image => new URL(image.getAttribute('src') || '/', location.href).searchParams.get('path')))
      .toEqual(['/tmp/Q3 Review/a.png', '/tmp/Q3 Review/b.png']);
    expect(container.textContent?.split(example)).toHaveLength(3);
    expect(container.textContent).toContain('[notes](/tmp/Q3 Review/c.png)');
    expect(container.textContent).toContain('![remote](https://example.test/Q3 Review/d.png)');
    expect(container.textContent).toContain('![network](//example.test/Q3 Review/e.png)');
  });
});
