// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src-tauri/src/agent_halo_annotate.js', 'utf8');

function draw(x: number, y: number, w: number, h: number, caption: string) {
  document.body.replaceChildren();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  window.eval(`(${source})(${x}, ${y}, ${w}, ${h}, ${JSON.stringify(caption)})`);
  const root = document.getElementById('mark');
  const arrow = root?.children[1];
  const label = root?.children[2];
  if (!(arrow instanceof HTMLElement) || !(label instanceof HTMLElement)) {
    throw new Error('production draw script did not build the arrow');
  }
  return {
    labelTop: Number.parseFloat(label.style.top),
    arrowTop: Number.parseFloat(arrow.style.top),
    transform: arrow.style.transform,
  };
}

describe('production screen annotation arrow', () => {
  it('points down when the caption is above the control', () => {
    const mark = draw(120, 220, 40, 28, 'Click here');
    expect(mark.labelTop).toBeLessThan(220);
    expect(mark.transform).toBe('rotate(180deg)');
    expect(mark.arrowTop).toBeGreaterThanOrEqual(mark.labelTop);
    expect(mark.arrowTop).toBeLessThan(220);
  });

  it('points up when the caption is below the control', () => {
    const mark = draw(120, 4, 40, 28, 'Click here');
    expect(mark.labelTop).toBeGreaterThan(4);
    expect(mark.transform).toBe('');
    expect(mark.arrowTop).toBeGreaterThanOrEqual(4 + 28);
    expect(mark.arrowTop).toBeLessThan(mark.labelTop);
  });
});
