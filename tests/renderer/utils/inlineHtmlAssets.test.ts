// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { inlineHtmlAssets, savedCopyFolder, savedCopyReader } from '../../../src/renderer/utils/inlineHtmlAssets';

const DIR = '/Users/x/.code-agent/work/todo-app';

const FILES: Record<string, string> = {
  [`${DIR}/style.css`]: 'body{color:red}',
  [`${DIR}/app.js`]: 'console.log("hi $1 $& done")', // 含 $ 验证不被当替换模式
};

function reader(absPath: string): Promise<string> {
  if (absPath in FILES) return Promise.resolve(FILES[absPath]);
  return Promise.reject(new Error('ENOENT ' + absPath));
}

describe('inlineHtmlAssets — Bug: 多文件产物预览丢样式/脚本', () => {
  it('reads only the assets saved inside the folder of a saved copy', async () => {
    const folder = savedCopyFolder('/data/item-versions/item-1/version-2/0/docs/page.html');
    expect(folder).toBe('/data/item-versions/item-1/version-2');
    expect(savedCopyFolder('/data/item-versions/item-1/version-2')).toBeUndefined();
    expect(savedCopyFolder('/work/docs/page.html')).toBeUndefined();
    const read = vi.fn().mockResolvedValue('.x{}');
    const html = [
      '<link rel="stylesheet" href="page.css">',
      '<link rel="stylesheet" href="../../../item-2/version-1/page.css">',
      '<link rel="stylesheet" href="../../../../../work/notes/secret.css">',
    ].join('\n');
    const out = await inlineHtmlAssets(html, `${folder}/0/docs`, savedCopyReader(folder!, read));
    expect(read.mock.calls).toEqual([['/data/item-versions/item-1/version-2/0/docs/page.css']]);
    expect(out).toContain('<style data-inlined-from="page.css">');
    expect(out).toContain('href="../../../item-2/version-1/page.css"');
    expect(out).toContain('href="../../../../../work/notes/secret.css"');
  });

  it('refuses a backslash reference that climbs out of a saved copy on Windows', async () => {
    const folder = savedCopyFolder('C:\\data\\item-versions\\item-1\\version-2\\0\\docs\\page.html');
    expect(folder).toBe('C:/data/item-versions/item-1/version-2');
    const read = vi.fn().mockResolvedValue('.x{}');
    const html = ['..\\..\\..\\..\\..\\work\\secret.css', 'sub/..\\..\\..\\..\\other.css', 'theme\\page.css']
      .map(ref => `<link rel="stylesheet" href="${ref}">`).join('\n');
    const out = await inlineHtmlAssets(html, `${folder}/0/docs`, savedCopyReader(folder!, read));
    expect(read.mock.calls).toEqual([[`${folder}/0/docs/theme\\page.css`]]);
    expect(out).toContain('href="..\\..\\..\\..\\..\\work\\secret.css"');
  });

  it('finds the version folder when a folder above or inside it has the same name', () => {
    expect(savedCopyFolder('/work/item-versions/a/b/.neo/item-versions/item-1/version-2/0/page.html'))
      .toBe('/work/item-versions/a/b/.neo/item-versions/item-1/version-2');
    expect(savedCopyFolder('/data/item-versions/item-1/version-2/0/item-versions/page.html')).toBe('/data/item-versions/item-1/version-2');
    expect(savedCopyFolder('/data/item-versions/item-1/version-2/file-1/page.html')).toBe('/data/item-versions/item-1/version-2');
    // A project folder that only shares the name holds ordinary files.
    expect(savedCopyFolder('/work/item-versions/docs/drafts/pages/page.html')).toBeUndefined();
  });

  it('inlines same-dir relative <link> and <script src> resolved against the file dir', async () => {
    const html = [
      '<head><link rel="stylesheet" href="style.css"></head>',
      '<body><script src="app.js"></script></body>',
    ].join('\n');

    const out = await inlineHtmlAssets(html, DIR, reader);

    expect(out).toContain('<style data-inlined-from="style.css">');
    expect(out).toContain('body{color:red}');
    expect(out).not.toContain('href="style.css"');
    expect(out).toContain('<script data-inlined-from="app.js">');
    expect(out).toContain('console.log("hi $1 $& done")'); // $ 原样保留
    expect(out).not.toContain('src="app.js"');
  });

  it('leaves external/absolute refs and unreadable files untouched', async () => {
    const html = [
      '<link rel="stylesheet" href="https://cdn.example.com/x.css">',
      '<link rel="stylesheet" href="/abs/site.css">',
      '<script src="https://cdn.example.com/lib.js"></script>',
      '<link rel="stylesheet" href="missing.css">',
    ].join('\n');

    const out = await inlineHtmlAssets(html, DIR, reader);

    expect(out).toContain('href="https://cdn.example.com/x.css"');
    expect(out).toContain('href="/abs/site.css"');
    expect(out).toContain('src="https://cdn.example.com/lib.js"');
    expect(out).toContain('href="missing.css"'); // 读不到 → 原样保留
  });

  it('keeps a script whose comment quotes its own tag, and the page after it, intact', async () => {
    const html = '<body><h1 id="headline"></h1><script src="app.js"></script><p>Next steps</p></body>';
    const code = '// Loaded with <script src="app.js"></script>\ndocument.getElementById("headline").textContent = "On track";';
    const body = new DOMParser().parseFromString(await inlineHtmlAssets(html, DIR, async () => code), 'text/html').body;
    expect(body.querySelector('script')?.textContent).toContain('textContent = "On track"');
    expect([...body.children].map(node => node.tagName)).toEqual(['H1', 'SCRIPT', 'P']);
  });

  it('resolves ../ relative paths against the file dir', async () => {
    const read = vi.fn().mockResolvedValue('.x{}');
    const out = await inlineHtmlAssets('<link rel="stylesheet" href="../shared/a.css">', DIR, read);
    expect(read).toHaveBeenCalledWith('/Users/x/.code-agent/work/shared/a.css');
    expect(out).toContain('<style');
  });
});
