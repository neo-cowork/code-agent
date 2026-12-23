// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const source = readFileSync('src-tauri/src/agent_halo_takeover.js', 'utf8');

function draw(text: string | null, x = 100, y = 100) {
  window.eval(`(${source})(...${JSON.stringify([text, x, y])})`);
  return document.querySelectorAll<HTMLElement>('#takeover');
}

describe('production hint beside the halo', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  });

  it('follows the pointer as one element, replaces its text and goes away', () => {
    draw('连按两次 Esc 停止');
    const [hint, ...more] = draw('已停下，电脑交还给你', 300, 200);
    expect(more).toHaveLength(0);
    expect(hint.textContent).toBe('已停下，电脑交还给你');
    expect([hint.style.left, hint.style.top]).toEqual(['322px', '224px']);
    expect(hint.style.pointerEvents).toBe('none');
    expect(draw(null)).toHaveLength(0);
    expect(draw(null)).toHaveLength(0);
  });

  it('treats the text as text and stays on screen near the bottom edge', () => {
    const [hint] = draw('<b>Press Esc</b>', 1270, 795);
    expect(hint.children).toHaveLength(0);
    expect(hint.textContent).toBe('<b>Press Esc</b>');
    expect(Number.parseFloat(hint.style.left)).toBeLessThanOrEqual(1272);
    expect(Number.parseFloat(hint.style.top)).toBeLessThan(795);
  });
});
