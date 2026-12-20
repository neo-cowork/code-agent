import { vi } from 'vitest';

export const pngData = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGNQqL1DU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAHO75Ez8ERFVAAAAAElFTkSuQmCC';

export function stubImage() {
  const decode = vi.fn((src: string) => src.endsWith(pngData));
  vi.stubGlobal('Image', class {
    onload: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;

    set src(value: string) {
      queueMicrotask(() => {
        if (decode(value)) this.onload?.(new Event('load'));
        else this.onerror?.(new Event('error'));
      });
    }
  });
  return decode;
}
