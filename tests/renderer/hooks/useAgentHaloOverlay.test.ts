// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const haloRustSource = readFileSync('src-tauri/src/agent_halo.rs', 'utf8');

function extractHaloHtml(): string {
  const match = haloRustSource.match(/const HALO_HTML: &str = r#"([\s\S]*?)"#;/);
  if (!match) {
    throw new Error('Could not extract HALO_HTML from src-tauri/src/agent_halo.rs');
  }
  return match[1];
}

function mountHaloOverlay() {
  const html = extractHaloHtml();
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  const bodyMatch = html.match(/<body>([\s\S]*?)<script>/);
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!styleMatch || !bodyMatch || !scriptMatch) {
    throw new Error('HALO_HTML is missing style, body, or script block');
  }
  document.head.innerHTML = `<style>${styleMatch[1]}</style>`;
  document.body.innerHTML = bodyMatch[1];
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
  window.eval(scriptMatch[1]);
}

type HaloOverlayWindow = Window & {
  __haloHud?: (payload: {
    mode?: string;
    showBorder?: boolean;
    statusLabel?: string | null;
    appName?: string | null;
    targetRect?: { x: number; y: number; width: number; height: number } | null;
  }) => void;
  __haloMode?: (mode: string) => void;
  __haloInit?: (x: number, y: number, mode: string) => void;
  __haloPos?: (x: number, y: number) => void;
  __haloResume?: () => void;
};

describe('agent_halo.rs foreground perimeter border, top-center pill, and capture exclusion', () => {
  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    mountHaloOverlay();
  });

  it('shows glowing perimeter border and top-center status pill in foreground/takeover modes', () => {
    const win = window as HaloOverlayWindow;
    const border = document.getElementById('halo-border')!;
    const pill = document.getElementById('halo-pill')!;
    const pillText = document.getElementById('halo-pill-text')!;

    expect(border.classList.contains('visible')).toBe(false);
    expect(pill.classList.contains('visible')).toBe(false);

    win.__haloHud?.({
      mode: 'foreground',
      showBorder: true,
      statusLabel: 'Agent Neo 正在操作 Safari · 双按 Esc 停止',
      appName: 'Safari',
      targetRect: null,
    });

    expect(border.classList.contains('visible')).toBe(true);
    expect(border.classList.contains('window-rect')).toBe(false);
    expect(border.style.width).toBe('100vw');
    expect(border.style.height).toBe('100vh');
    expect(pill.classList.contains('visible')).toBe(true);
    expect(pillText.textContent).toBe('Agent Neo 正在操作 Safari · 双按 Esc 停止');
    expect(pill.style.left).toBe('50%');
    expect(pill.style.top).toBe('42px');
  });

  it('wraps a supplied target window rect and resets cleanly to full-screen when cleared', () => {
    const win = window as HaloOverlayWindow;
    const border = document.getElementById('halo-border')!;
    const pill = document.getElementById('halo-pill')!;

    win.__haloHud?.({
      mode: 'takeover',
      showBorder: true,
      statusLabel: 'Agent Neo is controlling Notes · Press Esc twice to stop',
      targetRect: { x: 120, y: 80, width: 800, height: 600 },
    });

    expect(border.classList.contains('visible')).toBe(true);
    expect(border.classList.contains('window-rect')).toBe(true);
    expect(border.style.left).toBe('120px');
    expect(border.style.top).toBe('80px');
    expect(border.style.width).toBe('800px');
    expect(border.style.height).toBe('600px');
    expect(pill.style.left).toBe('520px');
    expect(pill.style.top).toBe('92px');

    win.__haloHud?.({
      mode: 'foreground',
      showBorder: true,
      statusLabel: 'Agent Neo is controlling your computer · Press Esc twice to stop',
      targetRect: null,
    });

    expect(border.classList.contains('window-rect')).toBe(false);
    expect(border.style.left).toBe('0px');
    expect(border.style.width).toBe('100vw');
    expect(pill.style.left).toBe('50%');
  });

  it('hides perimeter border and status pill in background and idle modes', () => {
    const win = window as HaloOverlayWindow;
    const border = document.getElementById('halo-border')!;
    const pill = document.getElementById('halo-pill')!;
    const pillText = document.getElementById('halo-pill-text')!;

    win.__haloHud?.({
      mode: 'foreground',
      showBorder: true,
      statusLabel: 'Agent Neo 正在操作 Safari · 双按 Esc 停止',
    });
    expect(border.classList.contains('visible')).toBe(true);
    expect(pill.classList.contains('visible')).toBe(true);

    win.__haloHud?.({ mode: 'background', showBorder: false, statusLabel: null, targetRect: null });
    expect(border.classList.contains('visible')).toBe(false);
    expect(pill.classList.contains('visible')).toBe(false);
    expect(pillText.textContent).toBe('');

    // Backward-compatible __haloMode("active") / __haloMode("idle")
    win.__haloMode?.('active');
    expect(border.classList.contains('visible')).toBe(true);
    expect(pill.classList.contains('visible')).toBe(false);

    win.__haloMode?.('idle');
    expect(border.classList.contains('visible')).toBe(false);
  });

  it('renders status pill text via textContent so HTML in app names is never interpreted', () => {
    const win = window as HaloOverlayWindow;
    const pillText = document.getElementById('halo-pill-text')!;

    win.__haloHud?.({
      mode: 'foreground',
      showBorder: true,
      statusLabel: 'Agent Neo is controlling <img src=x onerror=alert(1)> · Press Esc twice to stop',
    });

    expect(pillText.children).toHaveLength(0);
    expect(pillText.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('enforces macOS and Windows capture exclusion in agent_halo.rs', () => {
    expect(haloRustSource).toContain('.content_protected(true)');
    expect(haloRustSource).toContain('window.set_content_protected(true)');
    expect(haloRustSource).toContain('window.setSharingType(NSWindowSharingType::None)');
    expect(haloRustSource).toContain('const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;');
    expect(haloRustSource).toContain('SetWindowDisplayAffinity(hwnd.0, WDA_EXCLUDEFROMCAPTURE)');
  });
});
