// ============================================================================
// inlineHtmlAssets - 把 HTML 里同目录(相对路径)的 <link>/<script src> 内联进来
//
// 背景：PreviewPanel 用 <iframe srcDoc={html}> 渲染产物。srcdoc iframe 没有文档
// URL 基准，相对引用 href="style.css" 会解析到 app 自身 origin(localhost:8180)
// → 404 → 多文件产物预览丢样式、丢脚本。这里在渲染前把相对的 css/js 读出来内联，
// 让 todo-app 这类 HTML+CSS+JS 分文件产物能正常预览。只用于预览渲染，不改写盘内容。
// ============================================================================

import { htmlAssetRefs } from '@shared/utils/htmlAssetRefs';
import { ITEM_VERSION_DIRECTORY } from '@shared/constants/itemVersions';

// The folder one saved version was written to: its item and its version under the shared root. The numbered
// folder below them tells it apart from any other folder with the same name as the shared root.
export function savedCopyFolder(file: string): string | undefined {
  const segments = file.split(/[\\/]/);
  const at = segments.findIndex((name, i) => name === ITEM_VERSION_DIRECTORY && /^(?:file-)?\d+$/.test(segments[i + 3] ?? ''));
  return at < 0 ? undefined : segments.slice(0, at + 3).join('/');
}

/**
 * A saved copy may only pull in what was saved beside it. A reference that climbs out of its version's
 * folder stays as written instead of reading a file that version never kept.
 */
export function savedCopyReader(folder: string, readText: (absPath: string) => Promise<string>) {
  return (absPath: string) => {
    // Windows also splits on a backslash, so a `..` behind one climbs out just the same.
    const segments = absPath.split(/[\\/]/);
    return segments.join('/').startsWith(`${folder}/`) && !segments.includes('..')
      ? readText(absPath) : Promise.reject(new Error('not_found'));
  };
}

// 把相对路径基于 HTML 文件所在目录解析成绝对路径（处理 ./ 和 ../）。
function resolveRelative(fileDir: string, rel: string): string {
  const stack = fileDir.replace(/\/+$/, '').split('/');
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 1) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return stack.join('/');
}

/**
 * 内联 HTML 中相对引用的样式表与脚本。
 * @param html      原始 HTML 内容
 * @param fileDir   该 HTML 文件所在目录（绝对路径）
 * @param readText  读取同目录文件文本的函数（失败时抛错，对应引用会原样保留）
 */
export async function inlineHtmlAssets(
  html: string,
  fileDir: string,
  readText: (absPath: string) => Promise<string>,
): Promise<string> {
  if (!fileDir) return html;
  let out = html;

  // <link rel="stylesheet" href="relative.css"> → <style>…</style>
  // <script src="relative.js"></script> → <script>…</script>（保留 type）
  for (const { tag, ref, kind } of htmlAssetRefs(html)) {
    try {
      // A comment in the file can quote its own closing tag, which would end the inlined element early.
      const text = (await readText(resolveRelative(fileDir, ref))).replace(/<\/(?=script|style)/gi, '<\\/');
      const type = kind === 'script' ? tag.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1] : undefined;
      const typeAttr = type ? ` type="${type}"` : '';
      // 用函数替换避免内容里的 $ 被当成替换模式
      out = out.replace(tag, () => `<${kind}${typeAttr} data-inlined-from="${ref}">\n${text}\n</${kind}>`);
    } catch {
      /* 读不到就原样保留该引用 */
    }
  }

  return out;
}
