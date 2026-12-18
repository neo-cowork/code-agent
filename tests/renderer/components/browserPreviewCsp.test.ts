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
// 要两处都放行：embed 本身（index.html 不写 object-src 会回落 default-src 'self'；tauri 配置的 default-src 已含 data:），
// 以及 PDF 查看器里面那层框（frame-src）。缺任何一处预览区都是一片空白（FB-5622）。
function readCsp(relativePath: string): string {
  const source = readFileSync(path.join(ROOT, relativePath), 'utf8');
  if (relativePath.endsWith('.json')) return (JSON.parse(source) as { app: { security: { csp: string } } }).app.security.csp;
  return /Content-Security-Policy" content="([^"]+)"/.exec(source)?.[1] ?? '';
}
function sources(csp: string, directive: string): string[] {
  const own = csp.split(';').map((part) => part.trim().split(/\s+/)).find(([name]) => name === directive);
  return own ?? csp.split(';').map((part) => part.trim().split(/\s+/)).find(([name]) => name === 'default-src') ?? [];
}

describe('PDF preview CSP', () => {
  it.each([
    'src/renderer/index.html',
    'src-tauri/tauri.conf.json',
    'src-tauri/tauri.dev.conf.json',
  ])('%s lets the preview panel embed data: PDFs', (relativePath) => {
    const csp = readCsp(relativePath);
    expect(sources(csp, 'object-src')).toContain('data:');
    expect(sources(csp, 'frame-src')).toContain('data:');
  });
});
