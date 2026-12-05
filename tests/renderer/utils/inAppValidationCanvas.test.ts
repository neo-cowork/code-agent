// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { runInAppInteractionStep } from '../../../src/renderer/utils/inAppValidationExecutor';
import { wrapInAppValidationHtml } from '../../../src/renderer/utils/inAppValidationSandbox';
import type {
  BrowserInteractionStep,
  BrowserInteractionStepResult,
} from '../../../src/shared/contract/browserInteraction';

type CanvasKind = 'transparent seam' | 'black seam' | 'transparent' | 'black' | 'tainted';

function appendCanvas(doc: Document, kind: CanvasKind): void {
  const canvas = doc.createElement('canvas');
  canvas.width = 18;
  canvas.height = 18;
  const grid = kind === 'transparent seam' || kind === 'black seam';
  const backgroundAlpha = kind === 'black' || kind === 'black seam' ? 255 : 0;

  vi.spyOn(canvas, 'getContext').mockImplementation(() => ({
    getImageData(x: number, y: number, width: number, height: number) {
      if (kind === 'tainted') throw new DOMException('Tainted canvas', 'SecurityError');

      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row += 1) {
        for (let col = 0; col < width; col += 1) {
          const offset = (row * width + col) * 4;
          // Colored cells at even coordinates, separated by one-pixel seams.
          const colored = grid && (x + col) % 2 === 0 && (y + row) % 2 === 0;
          data[offset] = colored ? 180 : 0;
          data[offset + 3] = colored ? 255 : backgroundAlpha;
        }
      }
      return { data };
    },
  }) as RenderingContext);
  doc.body.append(canvas);
}

function runDriver(iframe: HTMLIFrameElement, step: BrowserInteractionStep): Promise<BrowserInteractionStepResult> {
  const win = iframe.contentWindow!;
  const doc = iframe.contentDocument!;
  const wrapped = new DOMParser().parseFromString(wrapInAppValidationHtml(''), 'text/html');
  const script = wrapped.querySelector('script[data-neo-in-app-driver]')!;
  const execute = new Function('window', 'document', script.textContent ?? '');
  execute(win, doc);
  return new Promise((resolve) => {
    win.dispatchEvent(new MessageEvent('message', {
      data: { type: 'neo-in-app-step', id: 'canvas-test', step },
      source: {
        postMessage(payload: { result: BrowserInteractionStepResult }) {
          resolve(payload.result);
        },
      } as Window,
    }));
  });
}

describe.each([
  { name: 'same-origin executor', run: runInAppInteractionStep, prefix: '[in-app] ' },
  { name: 'sandbox driver script', run: runDriver, prefix: '' },
])('$name canvas validation', ({ run, prefix }) => {
  const cases: Array<{ name: string; canvases: CanvasKind[]; count: number }> = [
    { name: 'counts a grid with a transparent center seam', canvases: ['transparent seam'], count: 1 },
    { name: 'counts a grid with a black center seam', canvases: ['black seam'], count: 1 },
    { name: 'leaves an all-transparent canvas blank', canvases: ['transparent'], count: 0 },
    { name: 'leaves an all-black canvas blank', canvases: ['black'], count: 0 },
    { name: 'skips a tainted canvas and still counts the following grid', canvases: ['tainted', 'transparent seam'], count: 1 },
  ];

  it.each(cases)('$name', async ({ canvases, count }) => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    try {
      for (const kind of canvases) appendCanvas(iframe.contentDocument!, kind);
      const result = await run(iframe, {
        action: { type: 'wait', ms: 0 },
        expect: { nonblankCanvasMin: 1 },
      });
      if (count === 1) {
        expect(result.failures).toEqual([]);
        expect(result.passed).toBe(true);
        expect(result.checks).toContain(prefix + 'nonblank canvas 1 ≥ 1');
      } else {
        expect(result.passed).toBe(false);
        expect(result.failures).toEqual([prefix + 'nonblank canvas count 0 < required 1']);
      }
    } finally {
      iframe.remove();
    }
  });
});
