import type { createHtmlLocalitySelection, HtmlLocalitySelectionController } from './htmlLocality';

type Capture = (target: HTMLElement, maxPixels: number, imageTimeout: number) => Promise<HTMLCanvasElement>;

// This function runs as an inline script in the sandbox. Pass dependencies as arguments.
export function runPreviewFrameDriver(
  makeSelection: typeof createHtmlLocalitySelection,
  revision: number,
  maxPixels: number,
  imageTimeout: number,
  maxPngLength: number,
) {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      void window[name];
    } catch {
      const values = new Map<string, string>();
      const storage: Storage = {
        get length() { return values.size; },
        key: (index) => Array.from(values.keys())[index] ?? null,
        getItem: (key) => values.get(String(key)) ?? null,
        setItem: (key, value) => { values.set(String(key), String(value)); },
        removeItem: (key) => { values.delete(String(key)); },
        clear: () => { values.clear(); },
      };
      Object.defineProperty(window, name, { configurable: true, value: storage });
    }
  }

  const { attachHtmlLocalitySelection } = makeSelection();
  // A fragment in srcdoc otherwise resolves against the embedding app URL.
  window.addEventListener('click', (event) => {
    if (selection || event.defaultPrevented || event.button !== 0 || event.metaKey ||
        event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const href = link?.getAttribute('href');
    if (!link || !href?.startsWith('#') || link.hasAttribute('download') ||
        (link.getAttribute('target') || '_self').toLowerCase() !== '_self' ||
        document.querySelector('base[href],base[target]')) return;
    event.preventDefault();
    let name = href.slice(1);
    try { name = decodeURIComponent(name); } catch { /* literal percent in an id */ }
    const target = document.getElementById(name) ??
      Array.from(document.getElementsByName(name)).find((node) => node.tagName === 'A');
    if (target) {
      target.scrollIntoView();
      target.focus({ preventScroll: true });
    } else if (!name || name.toLowerCase() === 'top') {
      window.scrollTo(0, 0);
    }
  });
  const reply = (message: object) => window.parent.postMessage({ ...message, revision }, '*');
  const reportScroll = (type: string) => reply({ type, x: window.scrollX, y: window.scrollY });
  let scrollPending = false;
  window.addEventListener('scroll', () => {
    if (scrollPending) return;
    scrollPending = true;
    window.requestAnimationFrame(() => {
      scrollPending = false;
      reportScroll('neo-preview-scroll');
    });
  }, { passive: true });

  function restoreScroll(x: number, y: number) {
    const apply = () => window.scrollTo({ left: x, top: y, behavior: 'instant' });
    const finish = () => {
      apply();
      reportScroll('neo-preview-scroll-restored');
    };
    window.requestAnimationFrame(() => {
      apply();
      if (window.scrollY < y || window.scrollX < x) {
        const retry = () => window.requestAnimationFrame(finish);
        if (document.readyState === 'complete') retry();
        else window.addEventListener('load', retry, { once: true });
      } else {
        reportScroll('neo-preview-scroll-restored');
      }
    });
  }

  const target = window as Window & { __neoPreviewCapture?: Capture };
  let capture = target.__neoPreviewCapture;
  delete target.__neoPreviewCapture;
  let selection: HtmlLocalitySelectionController | undefined;

  async function screenshot(id: number, source?: string) {
    const type = 'neo-preview-screenshot-done';
    try {
      if (!capture && source) {
        const script = document.createElement('script');
        script.textContent = source;
        (document.head || document.documentElement).appendChild(script);
        script.remove();
        capture = target.__neoPreviewCapture;
        delete target.__neoPreviewCapture;
      }
      if (!capture) throw new Error('Screenshot renderer unavailable');
      const canvas = await capture(document.documentElement, maxPixels, imageTimeout);
      const png = canvas.toDataURL('image/png');
      if (png.length > maxPngLength || png === 'data:,') throw new Error('Invalid screenshot size');
      reply({ type, id, png });
    } catch (error) {
      reply({ type, id, failure: error instanceof DOMException && error.name === 'SecurityError' ? 'cors' : 'capture' });
    }
  }

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== window.parent) return;
    if (!event.data || typeof event.data !== 'object') return;
    const message = event.data as Record<string, unknown>;
    switch (message.type) {
      case 'neo-preview-restore-scroll': {
        const { x, y } = message;
        if (message.revision === revision && typeof x === 'number' && Number.isFinite(x)
          && typeof y === 'number' && Number.isFinite(y)) restoreScroll(x, y);
        break;
      }
      case 'neo-preview-select':
        if (message.on === false) {
          selection?.destroy();
          selection = undefined;
        } else if (message.on === true && !selection) {
          selection = attachHtmlLocalitySelection(document, (next) => {
            reply(next ? { type: 'neo-preview-selection', ...next } : { type: 'neo-preview-selection-cleared' });
          });
        }
        break;
      case 'neo-preview-clear':
        selection?.clear();
        break;
      case 'neo-preview-screenshot':
        if (typeof message.id === 'number') {
          void screenshot(message.id, typeof message.source === 'string' ? message.source : undefined);
        }
        break;
    }
  });
}
