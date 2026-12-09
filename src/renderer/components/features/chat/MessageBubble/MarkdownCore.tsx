// MarkdownCore — 唯一静态 import react-markdown 及其插件家族的地方。
// 同 mermaidLoader.ts 的设计动机：react-markdown/remark-gfm(vendor-markdown) 与
// katex/remark-math/rehype-katex(vendor-katex) 由调用方动态 import，移出首屏 modulepreload。
// 聊天通过 markdownCoreLoader 在首屏渲染后预热，具体启用哪些插件由 props 决定。

import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import type { Components } from 'react-markdown';
import { remarkCurrencyDollarGuard } from './remarkCurrencyDollarGuard';
import { remarkMathPandoc } from './remarkMathPandoc';
import { remarkTrimCjkAutolink } from './remarkTrimCjkAutolink';

export interface MarkdownCoreProps {
  content: string;
  /** 默认开启（多数调用方需要表格/删除线等 GFM 语法），个别历史调用方需显式关闭以保持原行为 */
  gfm?: boolean;
  /** 开启后同时挂载 remarkMath + rehypeKatex，渲染 LaTeX 公式 */
  math?: boolean;
  breaks?: boolean;
  /** 额外放行的 URL scheme（如聊天内 IACT 卡片的 neo://），其余仍走 react-markdown 默认净化 */
  allowSchemes?: string[];
  /** Additional destinations consumed by a custom link renderer. */
  allowHrefPrefixes?: string[];
  /** Local file URLs are consumed by the chat image renderer. */
  allowLocalImageSources?: boolean;
  components?: Components;
}

const MarkdownCore = ({
  content,
  gfm = true,
  math = false,
  breaks = false,
  allowSchemes,
  allowHrefPrefixes,
  allowLocalImageSources,
  components,
}: MarkdownCoreProps) => {
  const remarkPlugins = [
    // 紧跟在 gfm 之后：它负责把 autolink 尾部被吞进 URL 的全角标点退回正文。
    ...(gfm ? [remarkGfm, remarkTrimCjkAutolink] : []),
    ...(math ? [remarkMathPandoc, remarkCurrencyDollarGuard] : []),
    ...(breaks ? [remarkBreaks] : []),
  ];
  const rehypePlugins = math ? [rehypeKatex] : [];
  const urlTransform: React.ComponentProps<typeof ReactMarkdown>['urlTransform'] = (url, key, node) => {
    if (allowSchemes?.some((scheme) => url.startsWith(scheme))) return url;
    if (key === 'href' && node.tagName === 'a'
      && allowHrefPrefixes?.some((prefix) => url.startsWith(prefix))) return url;
    if (allowLocalImageSources && components?.img && typeof components.img !== 'string'
      && key === 'src' && node.tagName === 'img'
      && /^(?:file:\/\/|[a-z]:(?:\/|%5c))/i.test(url)) return url;
    return defaultUrlTransform(url);
  };

  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      urlTransform={urlTransform}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
};

export default MarkdownCore;
