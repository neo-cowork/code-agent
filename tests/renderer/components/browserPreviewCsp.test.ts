import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const EXPECTED_FRAME_SRC = "frame-src 'self' https: http://localhost:* http://127.0.0.1:*";

describe('browser preview frame CSP', () => {
  it.each([
    'src-tauri/tauri.conf.json',
    'src/renderer/index.html',
  ])('%s allows HTTPS pages while retaining local HTTP previews', (relativePath) => {
    const source = readFileSync(path.join(ROOT, relativePath), 'utf8');
    expect(source).toContain(EXPECTED_FRAME_SRC);
  });
});

// 预览面板用 <embed src="data:application/pdf;…"> 显示 PDF。Chrome 系浏览器（网页版、Windows 的 WebView2）
// 要两处都放行：object-src 管 embed 本身（不写会回落 default-src 'self'），frame-src 管 PDF 查看器里面那层框。
// 缺任何一处预览区都是一片空白（FB-5622）。
describe('PDF preview object CSP', () => {
  it('lets the preview panel embed data: PDFs', () => {
    const source = readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(source)?.[1] ?? '';
    const objectSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('object-src '));
    const frameSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('frame-src '));
    expect(objectSrc?.split(/\s+/)).toContain('data:');
    expect(frameSrc?.split(/\s+/)).toContain('data:');
  });
});
